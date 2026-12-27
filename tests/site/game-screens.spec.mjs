// 五款遊戲共用的畫面規矩：過關與結算畫面上按得到「離開」、打完後離開不再問、結算出現時焦點在結算上、
// 減少動態效果、漂浮泡泡作答區的字看得清楚、提示音在第一次點擊或按鍵時就啟動。
/* global finishGame, state -- IM/app.js 的頂層變數與函式，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, leaveDialog, loginAs, pressStart, recordWrites, waitForPageScripts } from '../support/helpers.mjs';

async function open(page, path, session = STUDENT) {
  await recordWrites(page);
  await loginAs(page, session);
  await page.goto(path);
  await waitForPageScripts(page);
  // 開局前的等待畫面收起來了才算數。
  await expect(page.locator('.webgame-image-wait')).toHaveCount(0, { timeout: 20_000 });
  if (/^(EFT|TGame)/.test(path)) await pressStart(page);
}

/** 離開鈕正中間點下去，最上面的是不是它。 */
const leaveOnTop = (page) => page.evaluate(() => {
  const { left, top, width, height } = document.getElementById('leave-btn').getBoundingClientRect();
  return document.elementFromPoint(left + width / 2, top + height / 2)?.id;
});

const GAMES = [
  ...['DAT', 'EFT', 'TGame', 'DCCS'].flatMap((game) => [[`${game}/single.html`, STUDENT], [`${game}/double.html`, DOUBLE]]),
  ['IM/single.html', STUDENT],
];
for (const [path, session] of GAMES) {
  test(`${path}：過關與中場畫面上按得到「離開」，照常先問`, async ({ page }) => {
    await open(page, path, session);
    await page.evaluate(() => { void window.showStageClear(1); });
    expect(await leaveOnTop(page)).toBe('leave-btn');
    await page.click('#leave-btn');
    await leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true }).click();
    await expect(page.locator('#stage-clear')).toBeVisible();

    await page.locator('#stage-continue').click();
    await page.evaluate(() => { void window.showMidBreak(() => {}); });
    expect(await leaveOnTop(page)).toBe('leave-btn');
  });
}

test('指令出擊：結算出現時焦點在結算上，後面的門與物品選不到；按「離開」不再問', async ({ page }) => {
  await open(page, 'IM/single.html');
  await page.locator('#start-stage-btn').click();
  await page.evaluate(() => { state.stageLive = false; finishGame(); });
  const result = page.getByRole('dialog', { name: '挑戰完成！' });
  await expect(result).toBeFocused();
  // 打完時學生可能還在按空白鍵（拿放物品的鍵）：不能直接按到「再玩一次」。
  await page.keyboard.press('Space');
  await expect(result).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.locator('#replay-btn')).toBeFocused();
  for (const area of ['#doors', '#zones']) expect(await page.locator(area).evaluate((el) => el.inert)).toBe(true);

  await page.click('#leave-btn');
  await expect(page).toHaveURL(/\/Select\/index\.html$/);
});

test('指令出擊：再玩一次後門與物品又能操作', async ({ page }) => {
  await open(page, 'IM/single.html');
  await page.evaluate(() => finishGame());
  await page.locator('#replay-btn').click();
  await expect(page.locator('#start-stage-btn')).toBeVisible();
  for (const area of ['#doors', '#zones']) expect(await page.locator(area).evaluate((el) => el.inert)).toBe(false);
});

for (const path of ['TGame/single.html', 'IM/single.html', 'EFT/single.html', 'DAT/single.html']) {
  test(`${path}：系統設定減少動態效果時，畫面沒有轉場與動畫`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, path);
    expect(await page.evaluate(() => {
      document.querySelector('.player')?.classList.add('is-walk-left');
      return [...document.body.querySelectorAll('*')].filter((el) => {
        const { transitionDuration, transitionProperty, animationName } = getComputedStyle(el);
        return animationName !== 'none' || (transitionProperty !== 'none' && transitionDuration.split(', ').some((value) => value !== '0s'));
      }).map((el) => el.className || el.tagName);
    })).toEqual([]);
  });
}

test('動物追擊令說明頁：主要按鈕是練習，直接挑戰是次要；兩個都到得了', async ({ page }) => {
  for (const [session, file] of [[STUDENT, 'single'], [DOUBLE, 'double']]) {
    await loginAs(page, session);
    await page.goto('DAT/tutorial.html');
    const [first, second] = await page.locator('.action-buttons a.btn:visible').all();
    await expect(first).toHaveText('先練習');
    await expect(first).toHaveClass(/btn-green/);
    await expect(first).toHaveAttribute('href', `${file}.html?mode=practice`);
    await expect(second).toHaveText('直接挑戰');
    await expect(second).toHaveClass(/btn-quiet/);
    await expect(second).toHaveAttribute('href', `${file}.html?mode=game`);
  }
});

// 字與底色的對比：把字藏起來截圖，和字的顏色比，取那個範圍裡最差的一點。
async function worstContrast(page, selector) {
  const target = page.locator(selector).first();
  const color = await target.evaluate((el) => getComputedStyle(el).color);
  const box = await target.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const { x, y, width, height } = range.getBoundingClientRect();
    // 上下各去掉行高多出來的空白，只看字佔的地方。
    return { x, y: y + height * 0.15, width, height: height * 0.7 };
  });
  const style = await page.addStyleTag({ content: `${selector}{color:transparent!important;text-shadow:none!important}` });
  const png = (await page.screenshot({ clip: box })).toString('base64');
  await style.evaluate((el) => el.remove());
  return page.evaluate(async ({ png, color }) => {
    // CSP 不准 fetch data: 網址，自己解開。
    const bytes = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const luminance = (rgb) => rgb.map((value) => value / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const text = luminance(color.match(/[\d.]+/g).slice(0, 3).map(Number));
    let worst = 21;
    for (let at = 0; at < data.length; at += 4) {
      const back = luminance([...data.slice(at, at + 3)]);
      worst = Math.min(worst, (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05));
    }
    return worst;
  }, { png, color });
}

for (const [path, session, root] of [['EFT/single.html', STUDENT, ''], ['EFT/double.html', DOUBLE, '.player-1 '], ['EFT/double.html', DOUBLE, '.player-2 ']]) {
  test(`${path} ${root}作答區的字和底色至少 4.5:1（平常、答對、答錯）`, async ({ page }) => {
    await open(page, path, session);
    await page.evaluate(() => window.WebGameRuntime.pause('contrast-test'));
    for (const result of ['', 'correct', 'wrong']) {
      await page.locator(`${root}.answer-panel`).evaluate((panel, value) => { panel.dataset.result = value; }, result);
      for (const text of ['h1', '[data-ui="feedback"]', '.keyboard-hint']) {
        expect(await worstContrast(page, `${root}.answer-panel ${text}`), `${result || '平常'} ${text}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
}

// iPad 的 Safari 只准在點擊、按鍵的當下啟動聲音，切走 App 回來後狀態是 interrupted：等到要播放才啟動就沒有聲音。
for (const stopped of ['suspended', 'interrupted']) {
  test(`提示音：第一次點擊或按鍵就啟動，之後變成 ${stopped} 時下一次再啟動；靜音時不啟動`, async ({ page }) => {
    await page.addInitScript((state) => {
      window.__audio = { created: 0, resumed: 0, contexts: [] };
      window.AudioContext = class {
        constructor() {
          this.state = state;
          window.__audio.created += 1;
          window.__audio.contexts.push(this);
        }
        resume() {
          window.__audio.resumed += 1;
          this.state = 'running';
          return Promise.resolve();
        }
      };
    }, stopped);
    // 動物追擊令開局不必按按鈕，才看得到第一次點擊之前的狀態。
    await open(page, 'DAT/single.html');
    const audio = () => page.evaluate(() => [window.__audio.created, window.__audio.resumed]);
    expect(await audio()).toEqual([0, 0]);

    await page.mouse.click(5, 5);
    expect(await audio()).toEqual([1, 1]);
    await page.keyboard.press('Shift');
    expect(await audio()).toEqual([1, 1]);

    await page.evaluate((state) => { window.__audio.contexts[0].state = state; }, stopped);
    await page.keyboard.press('Shift');
    expect(await audio()).toEqual([1, 2]);

    await page.reload();
    await waitForPageScripts(page);
    await page.evaluate(() => localStorage.setItem('webgame_audio_muted', '1'));
    await page.keyboard.press('Shift');
    expect(await audio()).toEqual([0, 0]);
  });
}

test("點過聲音鈕之後，空白鍵與 Enter 照常作答，不會又切換聲音；用鍵盤按的焦點留著", async ({ page }) => {
  await loginAs(page, STUDENT);
  await page.goto("DAT/single.html");
  const toggle = page.locator(".webgame-audio-toggle");
  await toggle.click();
  await expect(toggle).toHaveText("🔇");
  await expect(toggle).not.toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveText("🔇");

  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveText("🔊");
  await page.keyboard.press("Space");
  await expect(toggle).toHaveText("🔇");
  await expect(toggle).toBeFocused();
});

for (const [path, session] of [["DAT/single.html", STUDENT], ["DAT/double.html", DOUBLE]]) {
  test(`${path} 的結算蓋住旁邊的進度條`, async ({ page }) => {
    await open(page, `${path}?mode=game`, session);
    const covered = await page.evaluate(() => {
      document.querySelectorAll('[data-ui="results"]').forEach((results) => { results.hidden = false; });
      return [...document.querySelectorAll('.progress-panel')].map((panel) => {
        panel.style.pointerEvents = 'auto'; // 平常不收點擊，elementFromPoint 會跳過它
        const { x, y, width, height } = panel.getBoundingClientRect();
        return Boolean(document.elementFromPoint(x + width / 2, y + height / 2)?.closest('[data-ui="results"]'));
      });
    });
    expect(covered.length).toBeGreaterThan(0);
    expect(covered).not.toContain(false);
  });
}
