"""唯讀：比對資料庫的實際結構和 schema.sql，印出不同的地方。

schema.sql 是資料庫結構的唯一定義，但正式庫是維護者執行 migrations/ 的 SQL 改的，不是照它重建，
兩邊可能不知不覺走樣。每次套用遷移後，對正式庫與測試庫各跑一次（docs/database-schema.md）。

    uv run python schema_diff.py           # 比對 DB_NAME
    uv run python schema_diff.py 庫名稱     # 比對另一個庫（讀取帳號要能 SELECT 那個庫）

連線用讀取帳號 DB_USER（db.get_read_connection；正式站是 app_ro），在唯讀交易裡只對
information_schema 下 SELECT。帳號沒有權限的表，information_schema 查不到，會顯示成「少了」。
一致時回傳 0；有不同時逐條印出，回傳 1。

比對：資料表；欄位的型別、可否 NULL、預設值、AUTO_INCREMENT；主鍵與索引（唯一與否、欄位順序）；
外鍵（欄位、參照的表與欄位、ON UPDATE／ON DELETE）。
不比對：欄位順序、字元集與排序規則（schema.sql 沒寫）、AUTO_INCREMENT 的下一個值、權限。

conftest.py 建完測試庫後也用 check() 確認測試庫和 schema.sql 一致。
"""

from __future__ import annotations

import pathlib
import re
import sys
from typing import NamedTuple

SCHEMA_PATH = pathlib.Path(__file__).parent / "schema.sql"


class Column(NamedTuple):
    type: str
    nullable: bool
    # 寫法同 information_schema.COLUMNS.COLUMN_DEFAULT：字串帶單引號，數字不帶；沒有預設值或預設 NULL 是 None。
    default: str | None
    auto_increment: bool


class Index(NamedTuple):
    unique: bool
    columns: tuple[str, ...]


class ForeignKey(NamedTuple):
    columns: tuple[str, ...]
    ref_table: str
    ref_columns: tuple[str, ...]
    on_update: str
    on_delete: str


class Table(NamedTuple):
    columns: dict[str, Column]
    indexes: dict[str, Index]
    foreign_keys: dict[str, ForeignKey]


# ---------------------------------------------------------------------------
# schema.sql
# ---------------------------------------------------------------------------

_CREATE_TABLE = re.compile(r"CREATE TABLE IF NOT EXISTS `(\w+)` \((.*)\)[^)]*", re.DOTALL)
_COLUMN = re.compile(r"`(\w+)`\s+(\w+(?:\([^)]*\))?)(.*)", re.DOTALL)
_PRIMARY_KEY = re.compile(r"PRIMARY KEY \(([^)]*)\)")
_KEY = re.compile(r"(UNIQUE )?KEY `(\w+)` \(([^)]*)\)")
_FOREIGN_KEY = re.compile(
    r"CONSTRAINT `(\w+)` FOREIGN KEY \(([^)]*)\)\s+REFERENCES `(\w+)` \(([^)]*)\)(.*)", re.DOTALL
)
_RULE = r"(CASCADE|SET NULL|SET DEFAULT|NO ACTION|RESTRICT)"


def _type(text: str) -> str:
    """int(11) 和 int 是同一個型別：括號裡只是顯示寬度，MariaDB 會自己補上。"""
    text = re.sub(r",\s+", ",", text.lower())
    return re.sub(r"^((?:tiny|small|medium|big)?int)\(\d+\)", r"\1", text)


def _default(value: str | None) -> str | None:
    return None if value is None or value.upper() == "NULL" else value


def _names(text: str) -> tuple[str, ...]:
    return tuple(re.findall(r"`(\w+)`", text))


def _split_top_level(body: str) -> list[str]:
    """依最外層的逗號切開；enum('a','b') 與 (`a`, `b`) 裡的逗號不算。"""
    parts, current, depth, quoted = [], [], 0, False
    for char in body:
        if char == "'":
            quoted = not quoted
        elif not quoted and char in "()":
            depth += 1 if char == "(" else -1
        if char == "," and depth == 0 and not quoted:
            parts.append("".join(current).strip())
            current = []
        else:
            current.append(char)
    parts.append("".join(current).strip())
    return [part for part in parts if part]


def _parse_table(body: str) -> Table:
    columns: dict[str, Column] = {}
    indexes: dict[str, Index] = {}
    foreign_keys: dict[str, ForeignKey] = {}
    for part in _split_top_level(body):
        if match := _PRIMARY_KEY.fullmatch(part):
            indexes["PRIMARY"] = Index(True, _names(match.group(1)))
        elif match := _KEY.fullmatch(part):
            indexes[match.group(2)] = Index(bool(match.group(1)), _names(match.group(3)))
        elif match := _FOREIGN_KEY.fullmatch(part):
            name, own, ref_table, ref, rules = match.groups()
            on_update = re.search(r"ON UPDATE " + _RULE, rules)
            on_delete = re.search(r"ON DELETE " + _RULE, rules)
            foreign_keys[name] = ForeignKey(
                _names(own),
                ref_table,
                _names(ref),
                on_update.group(1) if on_update else "RESTRICT",
                on_delete.group(1) if on_delete else "RESTRICT",
            )
        elif match := _COLUMN.fullmatch(part):
            name, kind, attributes = match.groups()
            default = re.search(r"\bDEFAULT\s+('(?:[^']|'')*'|\S+)", attributes, re.IGNORECASE)
            columns[name] = Column(
                _type(kind),
                "NOT NULL" not in attributes.upper(),
                _default(default.group(1) if default else None),
                "AUTO_INCREMENT" in attributes.upper(),
            )
        else:
            raise ValueError(f"schema_diff.py 看不懂 schema.sql 的這一段，要先教它：{part}")

    for name in indexes.get("PRIMARY", Index(True, ())).columns:
        columns[name] = columns[name]._replace(nullable=False)
    # 外鍵要有一個以外鍵欄位開頭的索引；沒有現成的，MariaDB 會自動建一個和外鍵同名的。
    for name, foreign_key in foreign_keys.items():
        width = len(foreign_key.columns)
        if not any(index.columns[:width] == foreign_key.columns for index in indexes.values()):
            indexes[name] = Index(False, foreign_key.columns)
    return Table(columns, indexes, foreign_keys)


def parse(sql: str) -> dict[str, Table]:
    """把 schema.sql 的 CREATE TABLE IF NOT EXISTS 讀成 {表名: Table}。"""
    lines = [re.sub(r"--.*$", "", line) for line in sql.splitlines()]
    tables = {}
    for statement in "\n".join(lines).split(";"):
        statement = statement.strip()
        if not statement:
            continue
        match = _CREATE_TABLE.fullmatch(statement)
        if not match:
            raise ValueError(f"schema.sql 只該有 CREATE TABLE IF NOT EXISTS：{statement[:60]}")
        tables[match.group(1)] = _parse_table(match.group(2))
    return tables


def expected_schema() -> dict[str, Table]:
    return parse(SCHEMA_PATH.read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# 資料庫
# ---------------------------------------------------------------------------


def read_database(cursor, database: str) -> dict[str, Table]:
    """從 information_schema 讀出 database 的結構。只有 SELECT。"""
    cursor.execute(
        "SELECT TABLE_NAME FROM information_schema.TABLES "
        "WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE'",
        [database],
    )
    tables = {row["TABLE_NAME"]: Table({}, {}, {}) for row in cursor.fetchall()}

    cursor.execute(
        "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA "
        "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = %s "
        "ORDER BY TABLE_NAME, ORDINAL_POSITION",
        [database],
    )
    for row in cursor.fetchall():
        if row["TABLE_NAME"] in tables:
            tables[row["TABLE_NAME"]].columns[row["COLUMN_NAME"]] = Column(
                _type(row["COLUMN_TYPE"]),
                row["IS_NULLABLE"] == "YES",
                _default(row["COLUMN_DEFAULT"]),
                "auto_increment" in (row["EXTRA"] or "").lower(),
            )

    cursor.execute(
        "SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME "
        "FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = %s "
        "ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
        [database],
    )
    for row in cursor.fetchall():
        if row["TABLE_NAME"] in tables:
            indexes = tables[row["TABLE_NAME"]].indexes
            index = indexes.get(row["INDEX_NAME"], Index(not int(row["NON_UNIQUE"]), ()))
            indexes[row["INDEX_NAME"]] = index._replace(columns=(*index.columns, row["COLUMN_NAME"]))

    cursor.execute(
        "SELECT r.TABLE_NAME, r.CONSTRAINT_NAME, r.REFERENCED_TABLE_NAME, r.UPDATE_RULE, "
        "r.DELETE_RULE, k.COLUMN_NAME, k.REFERENCED_COLUMN_NAME "
        "FROM information_schema.REFERENTIAL_CONSTRAINTS r "
        "JOIN information_schema.KEY_COLUMN_USAGE k "
        "ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA AND k.TABLE_NAME = r.TABLE_NAME "
        "AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME "
        "WHERE r.CONSTRAINT_SCHEMA = %s "
        "ORDER BY r.TABLE_NAME, r.CONSTRAINT_NAME, k.ORDINAL_POSITION",
        [database],
    )
    for row in cursor.fetchall():
        if row["TABLE_NAME"] in tables:
            foreign_keys = tables[row["TABLE_NAME"]].foreign_keys
            foreign_key = foreign_keys.get(
                row["CONSTRAINT_NAME"],
                ForeignKey((), row["REFERENCED_TABLE_NAME"], (), row["UPDATE_RULE"], row["DELETE_RULE"]),
            )
            foreign_keys[row["CONSTRAINT_NAME"]] = foreign_key._replace(
                columns=(*foreign_key.columns, row["COLUMN_NAME"]),
                ref_columns=(*foreign_key.ref_columns, row["REFERENCED_COLUMN_NAME"]),
            )
    return tables


# ---------------------------------------------------------------------------
# 比對
# ---------------------------------------------------------------------------


def _describe(item: Column | Index | ForeignKey) -> str:
    if isinstance(item, Column):
        text = f"{item.type} {'NULL' if item.nullable else 'NOT NULL'}"
        if item.default is not None:
            text += f" DEFAULT {item.default}"
        return text + (" AUTO_INCREMENT" if item.auto_increment else "")
    if isinstance(item, Index):
        return f"{'UNIQUE ' if item.unique else ''}({', '.join(item.columns)})"
    return (
        f"({', '.join(item.columns)}) → {item.ref_table} ({', '.join(item.ref_columns)}) "
        f"ON UPDATE {item.on_update} ON DELETE {item.on_delete}"
    )


def _diff_items(table: str, kind: str, expected: dict, actual: dict) -> list[str]:
    problems = []
    for name in sorted(expected.keys() | actual.keys()):
        if name not in actual:
            problems.append(f"{table}：少了{kind} {name}：{_describe(expected[name])}")
        elif name not in expected:
            problems.append(f"{table}：多了{kind} {name}：{_describe(actual[name])}")
        elif expected[name] != actual[name]:
            problems.append(
                f"{table}：{kind} {name} 不同\n"
                f"    schema.sql：{_describe(expected[name])}\n"
                f"    資料庫：    {_describe(actual[name])}"
            )
    return problems


def diff(expected: dict[str, Table], actual: dict[str, Table]) -> list[str]:
    """回傳兩邊不同的地方，一條一句；一致時是空串列。"""
    problems = []
    for table in sorted(expected.keys() | actual.keys()):
        if table not in actual:
            problems.append(f"少了資料表 {table}")
        elif table not in expected:
            problems.append(f"多了資料表 {table}（schema.sql 沒有）")
        else:
            want, have = expected[table], actual[table]
            problems += _diff_items(table, "欄位", want.columns, have.columns)
            problems += _diff_items(table, "索引", want.indexes, have.indexes)
            problems += _diff_items(table, "外鍵", want.foreign_keys, have.foreign_keys)
    return problems


def check(cursor, database: str) -> list[str]:
    return diff(expected_schema(), read_database(cursor, database))


def main(argv: list[str]) -> int:
    from dotenv import load_dotenv

    load_dotenv()
    from db import get_read_connection

    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            # 就算 DB_USER 是有寫入權限的帳號，這個交易裡也寫不進任何東西。
            cursor.execute("START TRANSACTION READ ONLY")
            if argv:
                database = argv[0]
            else:
                cursor.execute("SELECT DATABASE() AS name")
                database = cursor.fetchone()["name"]
            problems = check(cursor, database)
        connection.rollback()

    if not problems:
        print(f"{database} 和 schema.sql 一致。")
        return 0
    print(f"{database} 和 schema.sql 有 {len(problems)} 處不同：")
    for problem in problems:
        print(f"- {problem}")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
