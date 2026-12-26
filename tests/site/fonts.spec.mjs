// 字型集中到 shared/fonts 後，每一頁都要載得到，不能有 404。
import { test, expect } from '@playwright/test';
import { STUDENT, DOUBLE, loginAs } from '../support/helpers.mjs';
import { GUARDED_PAGES, DOUBLE_PAGES } from '../support/site.mjs';

async function expectFontLoaded(page) {
  const failed = [];
  page.on('response', (res) => {
    if (/MaokenAssortedSans/.test(res.url()) && !res.ok()) failed.push(res.url());
  });
  return async () => {
    const faces = await page.evaluate(async () => {
      await document.fonts.load('16px MaokenAssortedSans');
      return [...document.fonts].filter((face) => face.family.includes('MaokenAssortedSans')).map((face) => face.status);
    });
    expect(failed).toEqual([]);
    expect(faces).toContain('loaded');
  };
}

test('Home 載入共用字型', async ({ page }) => {
  const check = await expectFontLoaded(page);
  await page.goto('Home/index.html');
  await check();
});

for (const [session, pages] of [[STUDENT, GUARDED_PAGES], [DOUBLE, DOUBLE_PAGES]]) {
  for (const target of pages) {
    test(`${target} 載入共用字型`, async ({ page }) => {
      await loginAs(page, session);
      const check = await expectFontLoaded(page);
      await page.goto(target);
      await page.waitForFunction(() => document.documentElement.style.visibility !== 'hidden');
      await check();
    });
  }
}

test('平常只下載常用字的切片；畫面出現罕用字時才下載那一段', async ({ page }) => {
  const fonts = [];
  page.on('request', (request) => {
    if (/MaokenAssortedSans/.test(request.url())) fonts.push(request.url().match(/TC\.([\w-]+)\.[0-9a-f]{8}\.woff2/)[1]);
  });
  await loginAs(page, STUDENT);
  await page.goto('TGame/tutorial.html');
  await page.waitForFunction(() => document.documentElement.style.visibility !== 'hidden');
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => [...new Set(fonts)]).toEqual(['core']);

  // 龘：題庫、頁面都沒有的字。
  const loaded = await page.evaluate(async () => {
    const text = document.createElement('p');
    text.textContent = '龘';
    text.style.fontFamily = 'MaokenAssortedSans';
    document.body.append(text);
    const faces = await document.fonts.load('16px MaokenAssortedSans', '龘');
    return faces.map((face) => face.status);
  });
  expect(loaded).toContain('loaded');
  expect([...new Set(fonts)].filter((name) => name !== 'core')).toHaveLength(1);
});
