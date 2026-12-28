import { DAY, MINUTE, Refusal, SECOND, WHALE, expect, test, type Bot, type Person } from './app.ts';

async function trend(person: Person, text = '藍鯨電 走勢'): Promise<string> {
  const reply = await person.asks(text) as { image: string; preview: string };
  expect(reply.preview, '預覽圖與原圖是同一張').toBe(reply.image);
  return reply.image;
}
/** 打開圖片，回傳內容；一定要是 PNG。 */
async function open(bot: Bot, url: string): Promise<{ png: Buffer; cache: string }> {
  const response = await bot.picture(url);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('image/png');
  const png = await response.body();
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return { png, cache: response.headers()['cache-control'] ?? '' };
}
/** PNG 開頭寫的寬與高。 */
const size = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

test('回一張圖：https 的網址，打開是大小正確的 PNG', { tag: '@TREND-1' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const text of ['藍鯨電 走勢', '9982 走勢', '測試高息 走勢', '00999b 走勢']) {
    const url = await trend(amy, text);
    expect(url, text).toMatch(/^https:\/\/[^/]+\/mama-stocker\/line\/img\/[\w.-]+\.png$/);
    const { png } = await open(bot, url);
    expect(size(png), text).toEqual([1440, 920]);
    expect(png.length, 'LINE 的預覽圖上限是 1 MB').toBeLessThan(1_000_000);
  }
});

test('網址 30 天內有效；過期或被改過的拿不到，也不替他去問官方網站', { tag: '@TREND-3' }, async ({ bot }) => {
  const amy = await bot.member();
  const url = await trend(amy);
  const other = await trend(amy, '小鹿科 走勢');
  const name = new URL(url).pathname.split('/').at(-1)!;
  const [stock, issued, mark] = name.replace('.png', '').split('.');
  const [otherStock, , otherMark] = new URL(other).pathname.split('/').at(-1)!.replace('.png', '').split('.');
  const swapped = mark.at(-1) === 'A' ? 'B' : 'A';
  const asked = bot.outside.asked;
  for (const forged of [`${otherStock}.${issued}.${mark}`, `${stock}.${Number(issued) + 1}.${mark}`, `${stock}.${Number(issued) + 86400}.${mark}`, `${stock}.${issued}.${mark.slice(0, -1)}${swapped}`, `${stock}.${issued}.${otherMark}`, `${stock}.${issued}.`, `${stock}.${issued}`, stock, 'x', '..%2F..%2Fwarm']) {
    expect((await bot.get(`/mama-stocker/line/img/${forged}.png`)).status(), forged).toBe(404);
  }
  await bot.later(29 * DAY);
  await open(bot, url);
  const before = bot.outside.asked;
  await bot.later(2 * DAY);
  expect((await bot.picture(url)).status(), '超過 30 天').toBe(404);
  expect([asked, before], '擋下的都沒有去問').toEqual([asked, bot.outside.asked]);
});

test('隔一會兒再問同一支，網址不一樣', { tag: '@TREND-4' }, async ({ bot }) => {
  const amy = await bot.member();
  const first = await trend(amy);
  await bot.later(2 * SECOND);
  expect(await trend(amy)).not.toBe(first);
});

test('好幾台裝置同時來抓同一張，只向官方問一次；一小時內不重畫', { tag: '@TREND-5' }, async ({ bot }) => {
  const amy = await bot.member();
  const url = await trend(amy);
  const months = bot.outside.hold('每月均價_上市');
  const all = Promise.all([1, 2, 3].map(() => open(bot, url)));
  await months.reached(6);
  await new Promise((done) => setTimeout(done, 400));
  expect(bot.outside.count('每月均價_上市'), '六年各問一次').toBe(6);
  months.release();
  const [first, ...others] = await all;
  for (const { png } of others) expect(png.equals(first.png)).toBe(true);
  await bot.later(30 * MINUTE);
  expect((await open(bot, await trend(amy))).png.equals(first.png), '半小時後再問').toBe(true);
  expect(bot.outside.count('每月均價_上市')).toBe(6);
});

for (const [what, answer] of [['連不上', new Refusal(503, {})], ['回的是說明，不是資料', { stat: '查詢過於頻繁，請稍後再試' }], ['欄位的寫法變了', { stat: 'OK', data: [['2022/01', '20.5']] }]] as const) {
  test(`有一年${what}時，不畫成「尚未上市」，圖片改成說明；恢復後是正常的圖`, { tag: '@TREND-6' }, async ({ bot }) => {
    const amy = await bot.member();
    // 最早的那一年沒有資料的話，圖上會標成尚未上市。
    bot.outside.swap('每月均價_上市', (page, { url }) => (/date=202[12]/.test(url.search) ? answer : page));
    const url = await trend(amy);
    const failed = await open(bot, url);
    expect(failed.cache, '說明不能被 LINE 留著當成走勢圖').toContain('no-store');
    bot.outside.up();
    await bot.later(31 * SECOND);
    const chart = await open(bot, url);
    expect(size(chart.png)).toEqual([1440, 920]);
    expect(chart.cache).toContain('max-age');
    expect(chart.png.equals(failed.png)).toBe(false);
  });
}

test('從上櫃轉上市的股票，轉之前的年份問另一邊', { tag: '@TREND-7' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.stock(WHALE).monthly = (year, month, market) => (market === (year < 2025 ? 'otc' : 'tse') ? year - 2000 + month : undefined);
  const { png } = await open(bot, await trend(amy));
  expect(size(png)).toEqual([1440, 920]);
  expect(bot.outside.at('每月均價_上市').map(({ url }) => url.searchParams.get('date')!.slice(0, 4)).sort()).toEqual(['2021', '2022', '2023', '2024', '2025', '2026']);
  expect(bot.outside.at('每月均價_上櫃').map(({ form }) => form.get('date')).sort(), '只問沒有資料的那幾年').toEqual(['2021', '2022', '2023', '2024']);
});
