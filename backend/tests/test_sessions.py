"""Unity 場次寫入 API 的行為測試。"""

from __future__ import annotations

import json
from datetime import datetime

import pymysql
import pytest
from fastapi.testclient import TestClient as BaseTestClient
from datetime import timedelta, timezone
from uuid import UUID, uuid4

import queries

import main
import score_ticket
from routers import sessions
from ticket_helpers import with_ticket



class TestClient(BaseTestClient):
    __test__ = False

    def __init__(self, *args, **kwargs):
        kwargs.setdefault("headers", {"Authorization": "Bearer owner", "X-Partner-Authorization": "Bearer partner"})
        super().__init__(*args, **kwargs)


@pytest.fixture(autouse=True)
def session_writer_login(request, monkeypatch):
    # 格式與轉換測試使用可驗證的學生。整合測試登入實際的測試資料庫。
    if "db" in request.fixturenames or "client" in request.fixturenames:
        login = request.getfixturevalue("login_as_student")
        _, owner = login(grade="G1", case_id="S03", school="測試場域")
        _, partner = login(grade="G2", case_id="S04", school="測試場域")
        client = request.getfixturevalue("client")
        client.headers.update(owner)
        client.headers["X-Partner-Authorization"] = partner["Authorization"]
    else:
        expires_at = datetime.now(timezone.utc) + timedelta(hours=1)
        students = {
            "owner": ("G1", "S03", "測試場域"),
            "partner": ("G2", "S04", "測試場域"),
            "third": ("G3", "S06", "測試場域"),
            "stranger": ("G2", "S05", "其他場域"),
        }
        monkeypatch.setattr(queries, "fetch_login_session", lambda token: {
            "subject_type": "student", "grade": students[token][0],
            "case_id": students[token][1], "school": students[token][2],
            "expires_at": expires_at,
        } if token in students else None)


DEFAULT_SUBMISSION_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7"


def dccs_payload() -> dict:
    return {
        "planId": "plan-ignored",
        "deviceId": "device-ignored",
        "lessonId": "lesson25_DCCS",
        "data": {
            "grade": "G1",
            "caseId": "S03",
            "school": "測試場域",
            "currentDay": 1,
            "startStage": 1,
            "submissionId": DEFAULT_SUBMISSION_ID,
            "startTime": 1782877200000,
            "endTime": 1782877560000,
            "stats": [
                {"apiname": "DCCS_correct", "value": 10},
                {"apiname": "DCCS_wrong", "value": 2},
                {"apiname": "DCCS_accuracy", "value": 0.83},
                {"apiname": "DCCS_duration", "value": 360000},
                {"apiname": "DCCS_stage", "value": 5},
                {"apiname": "DCCS_frameWrongCount", "value": 99},
            ],
            "unlockedAchievements": [{"apiname": "DCCS_first", "unlocktime": 1}],
        },
    }


@pytest.fixture(autouse=True)
def _register_school(request):
    """POST 整合測試使用 db／client fixture，並執行實際寫入流程。
須先登記「測試場域」，否則 student.school 的外鍵會拒絕寫入。
"""
    if "db" not in request.fixturenames and "client" not in request.fixturenames:
        return
    request.getfixturevalue("db").insert_school("測試場域")


@pytest.fixture
def write_calls(monkeypatch):
    calls = []

    def record_write(**kwargs):
        calls.append(kwargs)

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", record_write)
    return calls


def test_post_session_returns_created_response(write_calls):
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(dccs_payload()))

    assert response.status_code == 201
    assert response.json() == {
        "sessionId": write_calls[0]["session_id"],
        "message": "已接收",
    }


def test_post_session_missing_core_stat_returns_400_without_writing(monkeypatch):
    def unexpected_write(**kwargs):
        raise AssertionError("缺少 Core Value 時不應進入寫入層")

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", unexpected_write)
    payload = dccs_payload()
    payload["data"]["stats"] = [{"apiname": "DCCS_correct", "value": 10}]

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert response.json() == {"detail": "缺少必要統計：DCCS_wrong"}


@pytest.mark.parametrize("suffix", ["correct", "wrong", "accuracy", "duration", "stage"])
def test_post_session_null_core_stat_is_missing_not_zero(write_calls, suffix):
    payload = dccs_payload()
    for stat in payload["data"]["stats"]:
        if stat["apiname"] == f"DCCS_{suffix}":
            stat["value"] = None

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert response.json() == {"detail": f"缺少必要統計：DCCS_{suffix}"}
    assert write_calls == []


@pytest.mark.parametrize(
    ("game_name", "db_game_type"),
    [
        ("DCCS", "DCCS"),
        ("DAT", "DAT"),
        ("EFT", "EFT"),
        ("IM", "IM"),
        ("TGame", "TGAME"),
    ],
)
def test_post_session_maps_each_unity_game_to_db_type(
    write_calls, game_name, db_game_type
):
    payload = dccs_payload()
    payload["lessonId"] = f"lesson25_{game_name}"
    for stat in payload["data"]["stats"]:
        stat["apiname"] = stat["apiname"].replace("DCCS_", f"{game_name}_")

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["game_type"] == db_game_type


def test_post_session_stores_per_level_accuracy(write_calls):
    payload = dccs_payload()
    payload["data"]["stats"].append(
        {"apiname": "DCCS_levelAccuracy", "value": "1,0.5,0"}
    )

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["stats"]["level_accuracy"] == "1.0000,0.5000,0.0000"
    assert write_calls[0]["stats"]["accuracy"] == 0.83


def test_post_session_applies_reference_conversion_rules(write_calls):
    payload = dccs_payload()
    payload["lessonId"] = "DCCS"
    payload["data"].update(
        {
            "grade": "  G1  ",
            "caseId": "  S03  ",
            "school": "  測試場域  ",
            "currentDay": "1",
            "startTime": "1782877200123",
            "endTime": "1782877560456",
        }
    )
    payload["data"]["stats"] = [
        {"apiname": "DCCS_correct", "value": 1},
        {"apiname": "DCCS_correct", "value": "10"},
        {"apiname": "DCCS_wrong", "value": "0"},
        {"apiname": "DCCS_accuracy", "value": "0.83"},
        {"apiname": "DCCS_duration", "value": "1"},
        {"apiname": "DCCS_stage", "value": "5"},
        {"apiname": "DCCS_frameWrongCount", "value": 99},
    ]

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0].pop("session_id") == response.json()["sessionId"]
    assert set(write_calls[0].pop("receipt")) == {"received_at", "clock_correction_seconds", "ticket_issued_at"}
    assert write_calls == [
        {
            "grade": "G1",
            "case_id": "S03",
            "school": "測試場域",
            "start_time": datetime(2026, 7, 1, 3, 40, 0, 123000),
            "game_type": "DCCS",
            "current_day": 1,
            "end_time": datetime(2026, 7, 1, 3, 46, 0, 456000),
            "stats": {
                "correct_count": 10,
                "wrong_count": 0,
                "accuracy": 0.83,
                "duration": 1.0,
                "stage": 5,
                "frameWrongCount": 99,
            },
            "mode": "single",
            "pair_id": None,
            "day_limit": sessions.MAX_SESSIONS_PER_DAY_GAME,
        }
    ]


def _dat_double_payload(grade: str = "G1", case_id: str = "S03", submission_id: str = DEFAULT_SUBMISSION_ID) -> dict:
    payload = dccs_payload()
    payload["lessonId"] = "lesson25_DAT"
    for stat in payload["data"]["stats"]:
        stat["apiname"] = stat["apiname"].replace("DCCS_", "DAT_")
    payload["data"].update(mode="double", grade=grade, caseId=case_id, submissionId=submission_id)
    return payload


# owner（G1_S03）與 partner（G2_S04）在「測試場域」用 DEFAULT_SUBMISSION_ID 玩的那一局。
# 寫死數值：PAIR_NAMESPACE 或推導方式被改掉時，已寫入的雙人場次會配不上之後的那一筆（#196）。
EXPECTED_PAIR_ID = "f6b44a5d-49b4-552c-a48a-862e086a2271"


def test_post_session_double_mode_derives_pair_id_on_the_server(write_calls):
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(_dat_double_payload()))

    assert response.status_code == 201
    assert write_calls[0]["mode"] == "double"
    assert write_calls[0]["pair_id"] == EXPECTED_PAIR_ID


def test_both_players_of_one_round_get_the_same_pair_id(write_calls):
    """兩位玩家各用自己的 token 送、搭檔互為對方、submissionId 相同：pair_id 相同，誰先送都一樣。"""
    with TestClient(main.app) as client:
        first = client.post("/api/sessions", json=with_ticket(_dat_double_payload()))
        second = client.post(
            "/api/sessions",
            json=with_ticket(_dat_double_payload("G2", "S04")),
            headers={"Authorization": "Bearer partner", "X-Partner-Authorization": "Bearer owner"},
        )

    assert first.status_code == second.status_code == 201
    assert first.json()["sessionId"] != second.json()["sessionId"]
    assert write_calls[0]["pair_id"] == write_calls[1]["pair_id"] == EXPECTED_PAIR_ID


def test_resend_with_another_partner_keeps_the_original_pair_id(write_calls):
    """owner 和 partner 玩的那一局沒送出去，之後和 third 登入才補送：pair_id 還是和 partner 那一筆相同。

    搭檔在開局拿票時簽進票裡；送出當下一起登入的是誰不影響。
    """
    with TestClient(main.app) as client:
        ticket = client.post(
            "/api/sessions/ticket", json={"gameId": "DAT", "submissionId": DEFAULT_SUBMISSION_ID},
        ).json()["ticket"]
        resent = client.post(
            "/api/sessions",
            json={**_dat_double_payload(), "ticket": ticket},
            headers={"X-Partner-Authorization": "Bearer third"},
        )
        partners = client.post(
            "/api/sessions",
            json=with_ticket(_dat_double_payload("G2", "S04"), partner=("G1", "S03")),
            headers={"Authorization": "Bearer partner", "X-Partner-Authorization": "Bearer owner"},
        )

    assert resent.status_code == partners.status_code == 201
    assert write_calls[0]["pair_id"] == write_calls[1]["pair_id"] == EXPECTED_PAIR_ID


def test_ticket_without_partner_falls_back_to_the_partner_logged_in_now(write_calls):
    """2026-12-25 以前簽的雙人票沒有搭檔，照舊用送出當下一起登入的那位算。"""
    with TestClient(main.app) as client:
        old = client.post("/api/sessions", json=with_ticket(_dat_double_payload()))
        with_third = client.post(
            "/api/sessions",
            json=with_ticket(_dat_double_payload(submission_id="0b8a3f9e-5d2c-4e6b-9a1f-3c7d8e2b4a60")),
            headers={"X-Partner-Authorization": "Bearer third"},
        )

    assert old.status_code == with_third.status_code == 201
    assert write_calls[0]["pair_id"] == EXPECTED_PAIR_ID
    assert write_calls[1]["pair_id"] not in (None, EXPECTED_PAIR_ID)


def test_single_ticket_request_has_no_partner():
    with TestClient(main.app, headers={"Authorization": "Bearer owner"}) as client:
        ticket = client.post(
            "/api/sessions/ticket", json={"gameId": "DAT", "submissionId": DEFAULT_SUBMISSION_ID},
        ).json()["ticket"]

    assert _ticket_partner(ticket) is None


@pytest.mark.parametrize("partner, status, detail", [
    ("owner", 400, "搭檔不可是本人"),
    ("stranger", 400, "搭檔必須是同一個場域的學生"),
    ("nobody", 401, None),
])
def test_ticket_request_rejects_a_bad_partner(partner, status, detail):
    with TestClient(main.app) as client:
        response = client.post(
            "/api/sessions/ticket", json={"gameId": "DAT", "submissionId": DEFAULT_SUBMISSION_ID},
            headers={"X-Partner-Authorization": f"Bearer {partner}"},
        )

    assert response.status_code == status
    if detail:
        assert response.json() == {"detail": detail}


def _ticket_partner(ticket: str):
    return score_ticket.verify(
        ticket, grade="G1", case_id="S03", school="測試場域", game="DAT",
        submission_id=DEFAULT_SUBMISSION_ID, now=datetime.now(timezone.utc),
    ).partner


def test_another_round_of_the_same_pair_gets_another_pair_id(write_calls):
    """同一對學生再玩一局（新的 submissionId）不會併進上一局。"""
    with TestClient(main.app) as client:
        client.post("/api/sessions", json=with_ticket(_dat_double_payload()))
        client.post(
            "/api/sessions",
            json=with_ticket(_dat_double_payload(submission_id="0b8a3f9e-5d2c-4e6b-9a1f-3c7d8e2b4a60")),
        )

    assert write_calls[0]["pair_id"] == EXPECTED_PAIR_ID
    assert write_calls[1]["pair_id"] not in (None, EXPECTED_PAIR_ID)


def test_post_session_double_mode_ignores_client_pair_id(write_calls):
    """前端不再送 pairId（#196）；舊前端送了也不採用。"""
    payload = _dat_double_payload()
    payload["data"]["pairId"] = "client-chosen"

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["pair_id"] == EXPECTED_PAIR_ID


def test_post_session_double_mode_rejects_partner_from_another_school(write_calls):
    with TestClient(main.app) as client:
        response = client.post(
            "/api/sessions",
            json=with_ticket(_dat_double_payload()),
            headers={"X-Partner-Authorization": "Bearer stranger"},
        )

    # 400 而不是 403：前端會一直重送 403，擋住後面的成績。
    assert response.status_code == 400
    assert response.json() == {"detail": "搭檔必須是同一個場域的學生"}
    assert write_calls == []


def test_post_session_without_mode_defaults_to_single(write_calls):
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(dccs_payload()))

    assert response.status_code == 201
    assert write_calls[0]["mode"] == "single"
    assert write_calls[0]["pair_id"] is None


def test_post_session_double_mode_accepts_tgame(write_calls):
    payload = dccs_payload()
    payload["lessonId"] = "lesson25_TGame"
    for stat in payload["data"]["stats"]:
        stat["apiname"] = stat["apiname"].replace("DCCS_", "TGame_")
    payload["data"]["mode"] = "double"

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["mode"] == "double"
    assert write_calls[0]["game_type"] == "TGAME"


def test_post_session_double_mode_rejects_non_capable_game(write_calls):
    payload = dccs_payload()
    payload["lessonId"] = "lesson25_IM"
    for stat in payload["data"]["stats"]:
        stat["apiname"] = stat["apiname"].replace("DCCS_", "IM_")
    payload["data"]["mode"] = "double"

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert "雙人版僅支援" in response.json()["detail"]
    assert write_calls == []


def test_post_session_single_mode_ignores_stray_pair_id(write_calls):
    payload = dccs_payload()
    payload["data"]["pairId"] = "should-be-ignored"

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["pair_id"] is None


@pytest.mark.parametrize("bad_mode", ["x", "SOLO", "1"])
def test_post_session_rejects_invalid_mode(write_calls, bad_mode):
    payload = dccs_payload()
    payload["data"]["mode"] = bad_mode

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 422
    assert write_calls == []


def test_post_session_double_mode_persisted_and_retrievable(client, db):
    response = client.post("/api/sessions", json=with_ticket(_dat_double_payload()))

    assert response.status_code == 201
    session_id = response.json()["sessionId"]
    assert db.query(
        "SELECT mode, pair_id FROM assessment_result WHERE uuid = %s", [session_id]
    ) == [{"mode": "double", "pair_id": EXPECTED_PAIR_ID}]


@pytest.mark.parametrize("missing_field", ["currentDay", "endTime", "stats"])
def test_post_session_missing_required_field_returns_422(write_calls, missing_field):
    payload = dccs_payload()
    del payload["data"][missing_field]

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 422
    assert write_calls == []


@pytest.mark.parametrize("field", ["grade", "caseId", "school"])
def test_post_session_blank_identity_field_returns_422(write_calls, field):
    payload = dccs_payload()
    payload["data"][field] = "   "

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 422
    assert write_calls == []


@pytest.mark.parametrize("lesson_id", ["lesson25_UNKNOWN", "lesson25_TGAME", ""])
def test_post_session_rejects_unknown_or_invalid_game(write_calls, lesson_id):
    payload = dccs_payload()
    payload["lessonId"] = lesson_id

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert write_calls == []


@pytest.mark.parametrize("value", [True, False])
def test_post_session_rejects_bool_core_value(write_calls, value):
    """核心統計的 true／false 會被 float 當成 1／0，必須回 400、不寫入。"""
    payload = dccs_payload()
    payload["data"]["stats"][0]["value"] = value

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400, response.text
    assert write_calls == []


def test_post_session_rejects_unconvertible_core_value(write_calls):
    payload = dccs_payload()
    payload["data"]["stats"][0]["value"] = "not-a-number"

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert write_calls == []


@pytest.mark.parametrize(
    ("index", "value"),
    [
        (0, "nan"),
        (0, "Infinity"),
        (0, "__RAW__1e400"),  # JSON 數字 1e400 會被解析成 float inf
        (2, "__RAW__NaN"),  # Python json 接受 NaN／Infinity 字面值
        (3, "__RAW__Infinity"),
        (0, [10]),
        (0, {"n": 10}),
        (2, "nan"),
        (2, "-Infinity"),
        (3, "Infinity"),
        (3, [360000]),
        (4, {"stage": 5}),
    ],
)
def test_post_session_rejects_non_finite_or_non_numeric_core_value(write_calls, index, value):
    """NaN／Infinity／陣列／物件都是格式錯誤，回 400，不可變成 500「資料庫寫入失敗」。"""
    payload = dccs_payload()
    payload["data"]["stats"][index]["value"] = value
    body = json.dumps(payload)
    if isinstance(value, str) and value.startswith("__RAW__"):
        body = body.replace(f'"{value}"', value.removeprefix("__RAW__"))

    with TestClient(main.app) as client:
        response = client.post(
            "/api/sessions", content=body, headers={"Content-Type": "application/json"}
        )

    assert response.status_code == 400, response.text
    apiname = payload["data"]["stats"][index]["apiname"]
    assert response.json() == {"detail": f"{apiname} 必須是數字"}
    assert write_calls == []


def _post_with_optional_stat(apiname: str, value):
    payload = dccs_payload()
    payload["data"]["stats"].append({"apiname": apiname, "value": value})
    with TestClient(main.app) as client:
        return client.post("/api/sessions", json=with_ticket(payload))


@pytest.mark.parametrize("apiname", ["DCCS_questionCount", "DCCS_avgReactionMs", "DCCS_frameCorrectCount"])
def test_post_session_rejects_optional_stat_too_large_for_a_float(write_calls, apiname):
    """選填統計是大到轉不成 float 的整數時是格式錯誤（400），不可變成 500。"""
    response = _post_with_optional_stat(apiname, 10**400)

    assert response.status_code == 400, response.text
    assert write_calls == []


@pytest.mark.parametrize("apiname", ["DCCS_questionCount", "DCCS_frameCorrectCount"])
def test_post_session_rejects_optional_count_beyond_the_int_column(write_calls, apiname):
    """題數之類的選填計數存在 INT 欄位，超過就擋下（422），不可等資料庫拒絕寫入才回 500。"""
    assert _post_with_optional_stat(apiname, 2**31 - 1).status_code == 201
    write_calls.clear()

    response = _post_with_optional_stat(apiname, 2**31)

    assert response.status_code == 422, response.text
    assert write_calls == []


# DCCS 另送的細項（#195，DCCS/js/dccs.js 的 result）存進 dccs_result 的同名欄位。
DCCS_DETAILS = {
    "frameCorrectCount": 8,
    "frameWrongCount": 1,
    "categoryCorrectCount": 7,
    "categoryWrongCount": 2,
    "modelCorrectCount": 5,
    "modelWrongCount": 0,
    "levelsPlayed": "1,2,3",
}


def _with_dccs_details(payload: dict, **overrides) -> dict:
    values = {**DCCS_DETAILS, **overrides}
    payload["data"]["stats"] = [
        stat for stat in payload["data"]["stats"] if stat["apiname"] != "DCCS_frameWrongCount"
    ] + [{"apiname": f"DCCS_{name}", "value": value} for name, value in values.items()]
    return payload


def test_post_session_passes_dccs_details_to_writer(write_calls):
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(_with_dccs_details(dccs_payload())))

    assert response.status_code == 201
    assert {name: write_calls[0]["stats"][name] for name in DCCS_DETAILS} == DCCS_DETAILS


@pytest.mark.parametrize(
    ("sent", "stored"),
    [("3, 1,2", "1,2,3"), ([4, 5, 6], "4,5,6"), ("2,2", "2"), ("", None), (None, None)],
)
def test_post_session_normalizes_levels_played(write_calls, sent, stored):
    payload = _with_dccs_details(dccs_payload(), levelsPlayed=sent)

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["stats"]["levelsPlayed"] == stored


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("frameWrongCount", -1),
        ("modelCorrectCount", 1.5),
        ("categoryWrongCount", "many"),
        ("levelsPlayed", "0,1"),
        ("levelsPlayed", "1,7"),
        ("levelsPlayed", "1;2"),
    ],
)
def test_post_session_rejects_malformed_dccs_detail(write_calls, name, value):
    payload = _with_dccs_details(dccs_payload(), **{name: value})

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400, response.text
    assert f"DCCS_{name}" in response.json()["detail"]
    assert write_calls == []


def test_post_session_without_dccs_details_leaves_them_out(write_calls):
    """沒送細項的 DCCS 成績（例如 Unity）照收，細項存 NULL。"""
    payload = dccs_payload()
    payload["data"]["stats"] = payload["data"]["stats"][:5]

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert not set(DCCS_DETAILS) & set(write_calls[0]["stats"])


@pytest.mark.parametrize("game_name", ["DAT", "EFT", "IM", "TGame"])
def test_post_session_ignores_dccs_details_for_other_games(write_calls, game_name):
    payload = _with_dccs_details(dccs_payload())
    payload["lessonId"] = f"lesson25_{game_name}"
    for stat in payload["data"]["stats"]:
        stat["apiname"] = stat["apiname"].replace("DCCS_", f"{game_name}_")

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert not set(DCCS_DETAILS) & set(write_calls[0]["stats"])


@pytest.mark.parametrize("suffix", ["avgReactionMs", "aimRatio", "focusMs", "questionCount"])
def test_post_session_rejects_infinite_optional_stat(write_calls, suffix):
    payload = dccs_payload()
    payload["data"]["stats"].append({"apiname": f"DCCS_{suffix}", "value": "Infinity"})

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400, response.text
    assert write_calls == []


def test_post_session_rejects_reversed_time_range(write_calls):
    payload = dccs_payload()
    payload["data"]["endTime"] = payload["data"]["startTime"] - 1

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert response.json() == {"detail": "endTime 不可早於 startTime"}
    assert write_calls == []


def test_post_session_accepts_equal_start_and_end_time(write_calls):
    payload = dccs_payload()
    payload["data"]["endTime"] = payload["data"]["startTime"]

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["end_time"] == write_calls[0]["start_time"]


def test_post_session_rejects_out_of_range_timestamp(write_calls):
    payload = dccs_payload()
    payload["data"]["startTime"] = 10**30

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert response.json() == {"detail": "時間戳記無效"}
    assert write_calls == []


@pytest.mark.parametrize(
    ("error", "expected_status", "expected_detail"),
    [
        (
            pymysql.IntegrityError(1452, "foreign key"),
            400,
            "找不到這位學生，成績沒有存進系統",
        ),
        (pymysql.IntegrityError(1048, "column cannot be null"), 500, "資料庫寫入失敗"),
        (RuntimeError("host=secret-db user=root"), 500, "資料庫寫入失敗"),
    ],
)
def test_post_session_maps_write_errors_without_leaking_details(
    monkeypatch, error, expected_status, expected_detail
):
    def fail_write(**kwargs):
        raise error

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", fail_write)

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(dccs_payload()))

    assert response.status_code == expected_status
    assert response.json() == {"detail": expected_detail}
    assert "secret-db" not in response.text
    assert "root" not in response.text


def test_post_session_writes_session_retrievable_by_existing_api(
    client, db, login_as_teacher
):
    payload = _with_dccs_details(dccs_payload())
    payload["data"]["startTime"] += 123
    payload["data"]["endTime"] += 456

    post_response = client.post("/api/sessions", json=with_ticket(payload))

    assert post_response.status_code == 201
    session_id = post_response.json()["sessionId"]
    assert db.query(
        f"SELECT correct_count, {', '.join(queries.DCCS_DETAIL_COLUMNS)} FROM dccs_result WHERE uuid = %s",
        [session_id],
    ) == [{"correct_count": 10, **DCCS_DETAILS}]

    # 成績由登入學生寫入，再登入同場域老師查詢。
    _, headers = login_as_teacher(school="測試場域")
    get_response = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    )
    assert get_response.status_code == 200
    records = get_response.json()["records"]
    assert [{k: v for k, v in r.items() if k != "stats"} for r in records] == [
        {
            "sessionId": session_id,
            "gameType": "DCCS",
            "mode": "single",
            "currentDay": 1,
            "startTime": "2026-07-01T03:40:00Z",
            "endTime": "2026-07-01T03:46:00Z",
        }
    ]
    assert records[0]["stats"]["correctCount"] == 10


# 前端逾時後重送同一筆成績時帶同一個 submissionId。後端用「學生身分 + submissionId」
# 推導出場次 UUID（uuid5）：同一位學生重送得到同一個 UUID，第二次寫入撞主鍵就當作
# 已收過；不同學生就算帶同一個 submissionId，UUID 也不會相同（uuid 在報表查詢裡
# 被當成全域唯一，見 queries.fetch_stats_for_rows）。
SUBMISSION_ID = "0b8f5c2e-6d1a-4f3b-9c7e-2a4d6e8f1b3c"


def _student_token_lookup(token):
    students = {
        "owner": ("G1", "S03"),
        "other": ("G1", "S04"),
    }
    if token not in students:
        return None
    grade, case_id = students[token]
    return {
        "subject_type": "student", "grade": grade, "case_id": case_id,
        "school": "測試場域", "expires_at": datetime.now(timezone.utc) + timedelta(hours=1),
    }


def test_post_session_derives_session_uuid_from_submission_id(write_calls):
    payload = dccs_payload()
    payload["data"]["submissionId"] = SUBMISSION_ID

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    session_id = write_calls[0]["session_id"]
    assert str(UUID(session_id)) == session_id
    # 不能直接拿 submissionId 當 uuid：別的學生可以送同一個值。
    assert session_id != SUBMISSION_ID
    assert response.json()["sessionId"] == session_id


def test_post_session_same_student_resend_maps_to_same_session_uuid(write_calls):
    """重送同一筆（大小寫不同也算）要推導出同一個 UUID，主鍵才擋得住重複。"""
    first = dccs_payload()
    first["data"]["submissionId"] = SUBMISSION_ID
    second = dccs_payload()
    second["data"]["submissionId"] = SUBMISSION_ID.upper()

    with TestClient(main.app) as client:
        assert client.post("/api/sessions", json=with_ticket(first)).status_code == 201
        assert client.post("/api/sessions", json=with_ticket(second)).status_code == 201

    assert write_calls[0]["session_id"] == write_calls[1]["session_id"]


def test_post_session_different_students_same_submission_id_get_different_uuids(
    write_calls, monkeypatch
):
    monkeypatch.setattr(queries, "fetch_login_session", _student_token_lookup)
    owner_payload = dccs_payload()
    owner_payload["data"]["submissionId"] = SUBMISSION_ID
    other_payload = dccs_payload()
    other_payload["data"]["caseId"] = "S04"
    other_payload["data"]["submissionId"] = SUBMISSION_ID

    with TestClient(main.app) as client:
        owner = client.post("/api/sessions", json=with_ticket(owner_payload))
        other = client.post(
            "/api/sessions", json=with_ticket(other_payload), headers={"Authorization": "Bearer other"}
        )

    assert owner.status_code == other.status_code == 201
    assert write_calls[0]["session_id"] != write_calls[1]["session_id"]
    assert owner.json()["sessionId"] != other.json()["sessionId"]


def test_post_session_without_submission_id_is_rejected(write_calls):
    payload = dccs_payload()
    del payload["data"]["submissionId"]

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 422
    assert write_calls == []


@pytest.mark.parametrize("bad_id", ["not-a-uuid", "123", "0b8f5c2e-6d1a-4f3b-9c7e-2a4d6e8f1b3c-extra"])
def test_post_session_rejects_malformed_submission_id(write_calls, bad_id):
    payload = dccs_payload()
    payload["data"]["submissionId"] = bad_id

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert write_calls == []


def test_post_session_replayed_submission_id_is_accepted_without_new_row(monkeypatch):
    attempted = []

    def duplicate_write(**kwargs):
        attempted.append(kwargs["session_id"])
        raise pymysql.IntegrityError(1062, "duplicate")

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", duplicate_write)
    # 同一筆重送：關卡沒有比較高，寫入層不會更新（中場檢查點的更新見 test_session_checkpoint_upgrade.py）。
    monkeypatch.setattr(sessions.writes, "upgrade_session_stats", lambda **kwargs: False)
    payload = dccs_payload()
    payload["data"]["submissionId"] = SUBMISSION_ID

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    # 回的是先前那一筆（同一個推導 UUID），不是原始 submissionId。
    assert response.json()["sessionId"] == attempted[0]
    assert attempted[0] != SUBMISSION_ID


def test_post_session_retry_with_same_submission_id_stores_one_row(client, db):
    payload = dccs_payload()
    payload["data"]["submissionId"] = SUBMISSION_ID

    first = client.post("/api/sessions", json=with_ticket(payload))
    second = client.post("/api/sessions", json=with_ticket(payload))

    assert first.status_code == 201
    assert second.status_code == 201
    session_id = first.json()["sessionId"]
    assert second.json()["sessionId"] == session_id
    assert session_id != SUBMISSION_ID
    assert db.query(
        "SELECT COUNT(*) AS n FROM assessment_result WHERE uuid = %s", [session_id]
    ) == [{"n": 1}]
    assert db.query(
        "SELECT COUNT(*) AS n FROM dccs_result WHERE uuid = %s", [session_id]
    ) == [{"n": 1}]


def test_post_session_two_students_same_submission_id_store_distinct_uuids(
    client, db, login_as_student
):
    _, other_headers = login_as_student(grade="G1", case_id="S05", school="測試場域")
    owner_payload = dccs_payload()
    owner_payload["data"]["submissionId"] = SUBMISSION_ID
    other_payload = dccs_payload()
    other_payload["data"]["caseId"] = "S05"
    other_payload["data"]["submissionId"] = SUBMISSION_ID

    owner = client.post("/api/sessions", json=with_ticket(owner_payload))
    other = client.post("/api/sessions", json=with_ticket(other_payload), headers=other_headers)

    assert owner.status_code == other.status_code == 201
    owner_id, other_id = owner.json()["sessionId"], other.json()["sessionId"]
    assert owner_id != other_id
    assert db.query(
        "SELECT COUNT(*) AS n FROM assessment_result WHERE uuid IN (%s, %s)",
        [owner_id, other_id],
    ) == [{"n": 2}]
    stats = queries.fetch_stats_for_rows([{"game_type": "DCCS"}], "測試場域")
    assert set(stats) == {owner_id, other_id}


# ---------------------------------------------------------------------------
# 數值範圍與場次數上限。身分綁在登入憑證上，學生寫不到別人的資料，
# 但自己送出的異常值會進到場域總覽的平均，所以超出範圍的整筆拒絕。
# ---------------------------------------------------------------------------


def _with_stat(suffix: str, value) -> dict:
    payload = dccs_payload()
    stats = [item for item in payload["data"]["stats"] if item["apiname"] != f"DCCS_{suffix}"]
    payload["data"]["stats"] = [*stats, {"apiname": f"DCCS_{suffix}", "value": value}]
    return payload


@pytest.mark.parametrize(
    "suffix,value",
    [
        ("accuracy", -0.01),
        ("accuracy", 1.01),
        ("correct", -1),
        ("wrong", -1),
        ("stage", -1),
        ("stage", 7),
        ("stage", 999),
        ("duration", -1),
        ("duration", 2 * 60 * 60 * 1000 + 1),
        ("avgReactionMs", 2 * 60 * 60 * 1000 + 1),
        ("focusMs", 2 * 60 * 60 * 1000 + 1),
    ],
)
def test_post_session_rejects_out_of_range_stat(write_calls, suffix, value):
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(_with_stat(suffix, value)))

    assert response.status_code == 422
    assert write_calls == []


@pytest.mark.parametrize(
    "suffix,value",
    [("accuracy", 0), ("accuracy", 1), ("correct", 0), ("stage", 0), ("stage", 6), ("duration", 0)],
)
def test_post_session_accepts_stat_on_range_boundary(write_calls, suffix, value):
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(_with_stat(suffix, value)))

    assert response.status_code == 201


def test_post_session_rejects_session_longer_than_two_hours(write_calls):
    payload = dccs_payload()
    payload["data"]["endTime"] = payload["data"]["startTime"] + 2 * 60 * 60 * 1000 + 1

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 422
    assert write_calls == []


def _now_ms() -> int:
    return int(datetime.now(timezone.utc).timestamp() * 1000)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _post_with_fast_clock(ahead_ms: int, duration_ms: int = 60_000):
    """送一筆裝置時鐘快 ahead_ms 的成績，回傳 (回應, 送出前後的伺服器時間)。"""
    payload = dccs_payload()
    payload["data"]["endTime"] = _now_ms() + ahead_ms
    payload["data"]["startTime"] = payload["data"]["endTime"] - duration_ms
    before = _utc_now()
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))
    return response, before, _utc_now()


@pytest.mark.parametrize("ahead_ms", [60_000, 10 * 60_000, 24 * 60 * 60_000])
def test_post_session_shifts_future_end_time_back_to_receive_time(write_calls, ahead_ms):
    response, before, after = _post_with_fast_clock(ahead_ms)

    assert response.status_code == 201
    stored = write_calls[0]
    # 結束時間改成伺服器收件時間，開始時間一起平移，時長不變。
    assert before <= stored["end_time"] <= after
    assert stored["end_time"] - stored["start_time"] == timedelta(milliseconds=60_000)


def test_post_session_clock_correction_fits_the_int_column(write_calls):
    # endTime 在西元 9999 年：起訖照樣移回收件時間；校正秒數超過 INT 欄位就存到上限，不讓寫入失敗。
    year_9999_ms = int(datetime(9999, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    response, before, after = _post_with_fast_clock(year_9999_ms - _now_ms())

    assert response.status_code == 201
    assert before <= write_calls[0]["end_time"] <= after
    assert write_calls[0]["receipt"]["clock_correction_seconds"] == -(2**31)


def test_post_session_keeps_times_that_are_not_in_the_future(write_calls):
    payload = dccs_payload()

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["start_time"] == sessions.ms_to_datetime(payload["data"]["startTime"])
    assert write_calls[0]["end_time"] == sessions.ms_to_datetime(payload["data"]["endTime"])


def test_post_session_warns_when_clock_is_more_than_five_minutes_fast(write_calls, caplog):
    with caplog.at_level("WARNING", logger=sessions.logger.name):
        response, _, _ = _post_with_fast_clock(10 * 60_000)

    assert response.status_code == 201
    warnings = [record.getMessage() for record in caplog.records if "裝置時鐘" in record.getMessage()]
    assert len(warnings) == 1
    assert response.json()["sessionId"] in warnings[0]
    assert "school=測試場域 grade=G1 caseId=S03" in warnings[0]


def test_post_session_does_not_warn_for_a_slightly_fast_clock(write_calls, caplog):
    with caplog.at_level("WARNING", logger=sessions.logger.name):
        response, _, _ = _post_with_fast_clock(60_000)

    assert response.status_code == 201
    assert not [record for record in caplog.records if "裝置時鐘" in record.getMessage()]


def test_post_session_still_rejects_too_long_session_from_a_fast_clock(write_calls):
    response, _, _ = _post_with_fast_clock(10 * 60_000, duration_ms=2 * 60 * 60 * 1000 + 1)

    assert response.status_code == 422
    assert write_calls == []


def test_post_session_replay_from_a_fast_clock_is_still_idempotent(monkeypatch):
    upgrades = []

    def duplicate_write(**kwargs):
        raise pymysql.IntegrityError(1062, "duplicate")

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", duplicate_write)
    monkeypatch.setattr(sessions.writes, "upgrade_session_stats", lambda **kwargs: upgrades.append(kwargs) or False)

    response, before, after = _post_with_fast_clock(10 * 60_000)

    assert response.status_code == 201
    # 第 3 關更新為第 6 關時蓋掉的結束時間，也是校正後的收件時間。
    assert before <= upgrades[0]["end_time"] <= after


# ---- sentAt：用送出當下的裝置時間校正裝置時鐘（issue #124） ----


def _post_from_device(clock_offset_ms: int, ended_ago_ms: int = 0, duration_ms: int = 60_000, sent_at="device"):
    """送一筆成績：裝置時鐘比伺服器快 clock_offset_ms（負值是慢），ended_ago_ms 前玩完、現在才送。

    回傳 (回應, 真實的結束時間, 送出前後的伺服器時間)。
    """
    payload = dccs_payload()
    real_end_ms = _now_ms() - ended_ago_ms
    payload["data"]["endTime"] = real_end_ms + clock_offset_ms
    payload["data"]["startTime"] = payload["data"]["endTime"] - duration_ms
    if sent_at == "device":
        payload["sentAt"] = _now_ms() + clock_offset_ms
    elif sent_at is not None:
        payload["sentAt"] = sent_at
    before = _utc_now()
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))
    return response, sessions.ms_to_datetime(real_end_ms), before, _utc_now(), payload


def _close(actual: datetime, expected: datetime) -> bool:
    return abs(actual - expected) < timedelta(seconds=5)


def test_post_session_corrects_times_from_a_slow_device_clock(write_calls):
    # 完成條件：時鐘慢 30 分鐘的裝置送出的成績，存進去的時間接近真實時間。
    response, real_end, _, _, _ = _post_from_device(-30 * 60_000)

    assert response.status_code == 201
    stored = write_calls[0]
    assert _close(stored["end_time"], real_end)
    assert stored["end_time"] - stored["start_time"] == timedelta(milliseconds=60_000)


def test_post_session_keeps_times_of_an_old_score_resent_next_day(write_calls):
    # 完成條件：隔天補送的舊成績時間不被改動。裝置時鐘是準的，sentAt 是補送當下。
    response, _, _, _, payload = _post_from_device(0, ended_ago_ms=26 * 60 * 60_000)

    assert response.status_code == 201
    assert write_calls[0]["start_time"] == sessions.ms_to_datetime(payload["data"]["startTime"])
    assert write_calls[0]["end_time"] == sessions.ms_to_datetime(payload["data"]["endTime"])


def test_post_session_corrects_an_old_score_resent_from_a_slow_device_clock(write_calls):
    # 時鐘慢 30 分鐘，而且 2 小時前玩完現在才補送：只校正時鐘的 30 分鐘，不會變成現在。
    response, real_end, _, _, _ = _post_from_device(-30 * 60_000, ended_ago_ms=2 * 60 * 60_000)

    assert response.status_code == 201
    assert _close(write_calls[0]["end_time"], real_end)


def test_post_session_corrects_fast_clock_by_sent_at_instead_of_receive_time(write_calls):
    # 時鐘快 10 分鐘、20 分鐘前玩完才補送（結束時間仍在過去）：沒有 sentAt 時照原值存（快 10 分鐘），
    # 有 sentAt 就校正回真實時間。前半場晚補送也不會排到後半場之後。
    response, real_end, _, _, _ = _post_from_device(10 * 60_000, ended_ago_ms=20 * 60_000)

    assert response.status_code == 201
    assert _close(write_calls[0]["end_time"], real_end)


def test_post_session_ignores_small_offset_from_network_delay(write_calls):
    response, _, _, _, payload = _post_from_device(-20_000)

    assert response.status_code == 201
    assert write_calls[0]["end_time"] == sessions.ms_to_datetime(payload["data"]["endTime"])


@pytest.mark.parametrize("sent_at", [None, 10**30, -(10**30)])
def test_post_session_without_usable_sent_at_keeps_old_behaviour(write_calls, sent_at):
    # 舊前端不帶 sentAt、或 sentAt 不是合法時間：時鐘慢的成績照原值存，不拒收。
    response, _, _, _, payload = _post_from_device(-30 * 60_000, sent_at=sent_at)

    assert response.status_code == 201
    assert write_calls[0]["end_time"] == sessions.ms_to_datetime(payload["data"]["endTime"])


def test_post_session_ignores_sent_at_earlier_than_end_time(write_calls):
    # 送出時間早於結束時間不可能發生，這個 sentAt 不可信，不拿來校正。
    payload = dccs_payload()
    payload["sentAt"] = payload["data"]["endTime"] - 60 * 60_000

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["end_time"] == sessions.ms_to_datetime(payload["data"]["endTime"])


@pytest.mark.parametrize("year", [3000, 9999])
def test_post_session_ignores_sent_at_far_in_the_future(write_calls, year):
    # #55：sentAt 遠在未來會把起訖移到西元 1053 年、甚至 1000 年以前（寫入失敗、回 500）。
    # 校正後早於 2020 年就不採用 sentAt，照原值存。
    payload = dccs_payload()
    payload["sentAt"] = int(datetime(year, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["start_time"] == sessions.ms_to_datetime(payload["data"]["startTime"])
    assert write_calls[0]["end_time"] == sessions.ms_to_datetime(payload["data"]["endTime"])
    assert write_calls[0]["receipt"]["clock_correction_seconds"] == 0


def test_post_session_rejects_times_before_year_1000_as_400(write_calls):
    # MariaDB DATETIME 存不下 1000 年以前；以前會寫入失敗、回 500，前端當成可重送而一直卡著。
    payload = dccs_payload()
    start = int(datetime(500, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    payload["data"]["startTime"] = start
    payload["data"]["endTime"] = start + 60_000

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 400
    assert response.json()["detail"] == "時間戳記無效"
    assert write_calls == []


def test_post_session_records_receipt_from_the_server(write_calls):
    # #140：收件時間、校正秒數、開局票簽發時間都由後端填。時鐘慢 30 分鐘的裝置往後移約 1800 秒。
    response, _, before, after, payload = _post_from_device(-30 * 60_000)

    assert response.status_code == 201
    receipt = write_calls[0]["receipt"]
    assert before <= receipt["received_at"] <= after
    assert abs(receipt["clock_correction_seconds"] - 1800) <= 5
    issued = receipt["ticket_issued_at"]
    assert issued.tzinfo is None
    assert before - timedelta(seconds=1) <= issued <= after


def test_post_session_ignores_receipt_fields_sent_by_the_client(write_calls):
    payload = dccs_payload()
    payload["receivedAt"] = 0
    payload["data"]["receivedAt"] = 0
    payload["data"]["clockCorrectionSeconds"] = 999

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    receipt = write_calls[0]["receipt"]
    assert receipt["received_at"].year >= 2026
    assert receipt["clock_correction_seconds"] == 0


def test_post_session_warns_when_clock_is_more_than_five_minutes_slow(write_calls, caplog):
    with caplog.at_level("WARNING", logger=sessions.logger.name):
        response, _, _, _, _ = _post_from_device(-30 * 60_000)

    assert response.status_code == 201
    warnings = [record.getMessage() for record in caplog.records if "裝置時鐘" in record.getMessage()]
    assert len(warnings) == 1
    assert "裝置時鐘慢" in warnings[0]
    assert response.json()["sessionId"] in warnings[0]


def test_post_session_fast_clock_with_sent_at_keeps_duration_and_warns_fast(write_calls, caplog):
    with caplog.at_level("WARNING", logger=sessions.logger.name):
        response, real_end, _, after, _ = _post_from_device(10 * 60_000)

    assert response.status_code == 201
    stored = write_calls[0]
    assert _close(stored["end_time"], real_end)
    assert stored["end_time"] <= after
    assert stored["end_time"] - stored["start_time"] == timedelta(milliseconds=60_000)
    warnings = [record.getMessage() for record in caplog.records if "裝置時鐘" in record.getMessage()]
    assert len(warnings) == 1 and "裝置時鐘快" in warnings[0]


def test_post_session_double_mode_rejects_self_as_partner(write_calls):
    with TestClient(main.app) as client:
        response = client.post(
            "/api/sessions",
            json=with_ticket(_dat_double_payload()),
            headers={"X-Partner-Authorization": "Bearer owner"},
        )

    assert response.status_code == 400
    assert response.json() == {"detail": "搭檔不可是本人"}
    assert write_calls == []


def test_post_session_rejects_new_play_once_day_game_limit_is_reached(monkeypatch):
    limits = []

    def full(**kwargs):
        limits.append(kwargs["day_limit"])
        raise sessions.writes.DayLimitReached

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", full)

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(dccs_payload()))

    # 409 而不是 429：DCCS 的補送佇列會一直重送 429，卡住後面的成績。
    assert response.status_code == 409
    assert response.json() == {"detail": "這一天這款遊戲的場次已達上限"}
    assert limits == [sessions.MAX_SESSIONS_PER_DAY_GAME]


def test_day_game_limit_counts_only_that_day_and_game(client, db):
    def post(day: int, game: str = "DCCS") -> int:
        payload = dccs_payload()
        payload["lessonId"] = f"lesson25_{game}"
        payload["data"]["currentDay"] = day
        payload["data"]["submissionId"] = str(uuid4())
        payload["data"]["stats"] = [
            {**item, "apiname": item["apiname"].replace("DCCS_", f"{game}_")}
            for item in payload["data"]["stats"]
        ]
        return client.post("/api/sessions", json=with_ticket(payload)).status_code

    for _ in range(sessions.MAX_SESSIONS_PER_DAY_GAME):
        assert post(1) == 201

    assert post(1) == 409
    assert post(2) == 201
    assert post(1, "EFT") == 201


def test_day_game_limit_still_accepts_resend_and_final_of_a_stored_play(client, db):
    """已寫入的那一場重送、或由第 3 關更新為第 6 關，不算新的一場，額滿時也收。"""
    first = dccs_payload()
    first["data"]["stats"] = [
        {**item, "value": 3} if item["apiname"] == "DCCS_stage" else item for item in first["data"]["stats"]
    ]
    assert client.post("/api/sessions", json=with_ticket(first)).status_code == 201
    for _ in range(sessions.MAX_SESSIONS_PER_DAY_GAME - 1):
        other = dccs_payload()
        other["data"]["submissionId"] = str(uuid4())
        assert client.post("/api/sessions", json=with_ticket(other)).status_code == 201

    final = dccs_payload()  # 同一個 submissionId，第 5 關
    assert client.post("/api/sessions", json=with_ticket(first)).status_code == 201
    assert client.post("/api/sessions", json=with_ticket(final)).status_code == 201

    assert db.query("SELECT COUNT(*) AS n FROM assessment_result") == [{"n": sessions.MAX_SESSIONS_PER_DAY_GAME}]
    stages = db.query("SELECT stage FROM dccs_result WHERE uuid = %s", [sessions.submission_session_id(
        sessions.UnityGamePayload.model_validate(final["data"])
    )])
    assert stages == [{"stage": 5}]


# 素材紀錄（#154）：DAT／EFT 成績的 data.assets 驗證後放進 stats["assets_used"]。
def _game_payload(game_name: str) -> dict:
    payload = dccs_payload()
    payload["lessonId"] = f"lesson25_{game_name}"
    for stat in payload["data"]["stats"]:
        stat["apiname"] = stat["apiname"].replace("DCCS_", f"{game_name}_")
    return payload


@pytest.mark.parametrize("game_name", ["DAT", "EFT"])
def test_post_session_passes_valid_assets_to_writer(write_calls, game_name):
    payload = _game_payload(game_name)
    payload["data"]["assets"] = {"shown": ["貓.png", "builtin:dog.png"], "fallback": None}

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["stats"]["assets_used"] == '{"shown":["貓.png","builtin:dog.png"],"fallback":null}'


@pytest.mark.parametrize("bad_assets", ["garbage", 42, [], {"shown": "a.png"}, {"shown": [], "fallback": "boom"}])
def test_post_session_with_bad_assets_still_accepts_score(write_calls, bad_assets):
    payload = _game_payload("DAT")
    payload["data"]["assets"] = bad_assets

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert write_calls[0]["stats"]["assets_used"] is None


def test_post_session_without_assets_stores_null(write_calls):
    """舊前端與暫存中的舊成績沒有 assets。"""
    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(_game_payload("EFT")))

    assert response.status_code == 201
    assert write_calls[0]["stats"]["assets_used"] is None


@pytest.mark.parametrize("game_name", ["DCCS", "IM", "TGame"])
def test_post_session_ignores_assets_for_other_games(write_calls, game_name):
    payload = _game_payload(game_name)
    payload["data"]["assets"] = {"shown": ["a.png"], "fallback": None}

    with TestClient(main.app) as client:
        response = client.post("/api/sessions", json=with_ticket(payload))

    assert response.status_code == 201
    assert "assets_used" not in write_calls[0]["stats"]
