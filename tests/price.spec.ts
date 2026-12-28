import { DIGIT, EVERYWHERE, HELP, LATIN, MINUTE, SECOND, UNAVAILABLE, WHALE, YAHOO_NOTE, expect, test, until, type Stock } from './app.ts';

/** 沒有特別的地方的一支股票。 */
const plain = (code: string, name: string, last: number): Stock => ({ code, name, market: 'tse', close: last, before: last, last, yahoo: last });
/** 官方的表上「沒有這個數字」的各種寫法。 */
const NOTHING = ['--', '----', '', '-'];

// ---------------------------------------------------------------- 找股票

test('上市、上櫃與 ETF，用名稱或代號都查得到', { tag: '@FIND-1' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const [name, code, price] of [['藍鯨電', '9971', '102.5'], ['小鹿科', '9982', '58'], ['測試高息', '00999', '20'], ['測試美債', '00999B', '30.2'], ['測試美債', '00999b', '30.2']]) {
    for (const text of [name, code]) expect(await amy.asks(text), text).toBe(`盤中即時價：${price}`);
  }
});

test('名稱要完全相同，不替使用者猜', { tag: '@FIND-2' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const text of ['藍鯨', '藍鯨電子', '鯨電', '藍鯨 利率', '997', '99710']) expect(await amy.asks(text), text).toMatch(HELP);
  expect(bot.outside.count('即時行情'), '沒有去問像的那一支').toBe(0);
  bot.market.list(plain('9976', '藍鯨', 7));
  await bot.later(5 * 60 * MINUTE);
  expect(await amy.asks('藍鯨'), '真的有這一支時才是它').toBe('當前收盤價：7');
});

test('名稱裡沒有中文字的股票，打名稱也查得到', { tag: '@FIND-3' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const text of [LATIN.name, 'qtk-ky', LATIN.code]) expect(await amy.asks(text), text).toBe('盤中即時價：42');
  for (const text of [DIGIT.name, 'm77', DIGIT.code]) expect(await amy.asks(text), text).toBe('盤中即時價：77');
  expect(await amy.asks('QTK')).toMatch(HELP);
});

test('全形的字與空白跟半形的一樣，多打幾個空白或換行也可以', { tag: '@FIND-4' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const text of ['９９７１', ' 藍鯨電 ', '　藍鯨電　', '藍鯨電\n']) expect(await amy.asks(text), text).toBe('盤中即時價：102.5');
  for (const text of ['００９９９Ｂ', '００９９９ｂ']) expect(await amy.asks(text), text).toBe('盤中即時價：30.2');
  expect(await amy.asks('ＱＴＫ－ＫＹ')).toBe('盤中即時價：42');
  for (const text of ['藍鯨電　利率', '藍鯨電    利率', '藍鯨電\n利率', '９９７１　利率']) expect(await amy.asks(text), text).toBe('配息方式：三個月配\n預估年利率：3.21%');
  for (const text of ['藍鯨電 配息 ３張', '藍鯨電　配息　３０００股', '藍鯨電 配息 ３．０張']) expect(await amy.asks(text), text).toContain('預期配息金額：3,750 元');
  expect(await bot.stranger('小李').asks('我的　ＩＤ')).toContain(bot.stranger('小李').id);
});

// ---------------------------------------------------------------- 股價

test('平日 9:00 到 13:30 是盤中即時價，其他時間是當前收盤價', { tag: ['@PRICE-1', '@PRICE-2'] }, async ({ bot }) => {
  const amy = await bot.member();
  const whale = bot.stock(WHALE);
  const day = async (time: string, trading: string, last: number | undefined, before: number, reply: string) => {
    bot.market.day = trading;
    Object.assign(whale, { last, before });
    await bot.at(time);
    expect(await amy.asks('藍鯨電'), time).toBe(reply);
  };
  await day('2026-11-12T13:29:30', '2026-11-12', 103, 100, '盤中即時價：103');
  await day('2026-11-12T13:30:05', '2026-11-12', 104, 100, '當前收盤價：104');
  await day('2026-11-12T23:00', '2026-11-12', 104, 100, '當前收盤價：104');
  await day('2026-11-13T08:40', '2026-11-13', undefined, 104, '當前收盤價：104'); // 週五開盤前，行情已經換成今天的
  await day('2026-11-13T09:00:10', '2026-11-13', 105, 104, '盤中即時價：105');
  await day('2026-11-14T11:00', '2026-11-13', 106, 104, '當前收盤價：106'); // 週六
  await day('2026-11-16T10:00', '2026-11-13', 106, 104, '當前收盤價：106'); // 週一放假，行情停在週五
  await day('2026-11-17T10:00', '2026-11-17', 107, 106, '盤中即時價：107');
});

test('最後一筆成交剛好在這一瞬間時，也是那個價格', { tag: '@PRICE-1' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.outside.swap('即時行情', (answer) => { answer.msgArray[0].z = '102.0000'; return answer; });
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102');
});

test('盤中還沒有成交時，回昨天的收盤價，不說是盤中', { tag: '@PRICE-3' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.stock(WHALE).last = undefined;
  expect(await amy.asks('藍鯨電')).toBe('當前收盤價：100');
});

test('價格有千分位、最多兩位小數，不留尾巴的 0', { tag: '@PRICE-4' }, async ({ bot }) => {
  const amy = await bot.member();
  const prices: [number, string][] = [[2500, '2,500'], [57.05, '57.05'], [57.1, '57.1'], [1234.5, '1,234.5'], [0.83, '0.83'], [100, '100'], [12345, '12,345']];
  prices.forEach(([price], i) => bot.market.list(plain(`880${i}`, `價格${'甲乙丙丁戊己庚'[i]}`, price)));
  for (const [i, [, shown]] of prices.entries()) expect(await amy.asks(`880${i}`)).toBe(`盤中即時價：${shown}`);
});

test('即時行情問不到時，收盤表是最近一次收盤的才用，不然改用 Yahoo 並註明', { tag: ['@PRICE-5', '@PRICE-6'] }, async ({ bot }) => {
  const amy = await bot.member();
  const whale = bot.stock(WHALE);
  bot.outside.down('即時行情');
  // 盤中：表上是昨天的收盤價，不能用。
  expect(await amy.asks('藍鯨電')).toBe(`盤中即時價：103${YAHOO_NOTE}`);
  // 剛收盤，表還沒更新。
  await bot.at('2026-11-12T14:00');
  expect(await amy.asks('藍鯨電')).toBe(`當前收盤價：103${YAHOO_NOTE}`);
  // 表更新了：用官方的，不用註明，也不問 Yahoo。
  const yahoo = bot.outside.count('Yahoo');
  bot.market.tableDay = '2026-11-12';
  whale.close = 103.5;
  await bot.at('2026-11-12T18:00');
  expect(await amy.asks('藍鯨電')).toBe('當前收盤價：103.5');
  await bot.at('2026-11-13T08:30');
  expect(await amy.asks('藍鯨電'), '隔天開盤前').toBe('當前收盤價：103.5');
  expect(bot.outside.count('Yahoo')).toBe(yahoo);
});

test('即時行情連得上卻一直不回應，也會改用 Yahoo 回答', { tag: '@PRICE-6' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.outside.hang('即時行情');
  const started = Date.now();
  expect(await amy.asks('藍鯨電')).toBe(`盤中即時價：103${YAHOO_NOTE}`);
  expect(Date.now() - started, '沒有一直等下去').toBeLessThan(15 * SECOND);
});

test('每個來源都問不到時說查不到，不回舊的價格', { tag: ['@PRICE-7', '@DATA-1'] }, async ({ bot }) => {
  const amy = await bot.member();
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  bot.outside.down('即時行情', 'Yahoo');
  await bot.later(20 * SECOND);
  expect(await amy.asks('藍鯨電')).toBe(UNAVAILABLE);
  // 收盤表也過期、又抓不到：連股票都不能認，還是說查不到。
  bot.outside.down(...EVERYWHERE);
  await bot.at('2026-11-12T15:00');
  expect(await amy.asks('藍鯨電')).toBe(UNAVAILABLE);
  bot.outside.up();
  bot.stock(WHALE).last = 104;
  await bot.later(31 * SECOND);
  expect(await amy.asks('藍鯨電')).toBe('當前收盤價：104');
});

test('好幾個人同時問同一支，只向官方問一次，每個人都得到答案', { tag: '@PRICE-8' }, async ({ bot }) => {
  const people = await Promise.all(['甲', '乙', '丙', '丁', '戊'].map((name) => bot.member(name)));
  const quote = bot.outside.hold('即時行情');
  const replies = Promise.all(people.map((person) => person.asks('藍鯨電')));
  await quote.reached();
  await new Promise((done) => setTimeout(done, 400));
  expect(bot.outside.count('即時行情')).toBe(1);
  quote.release();
  expect(await replies).toEqual(people.map(() => '盤中即時價：102.5'));
  expect([bot.outside.count('收盤表_上市'), bot.outside.count('即時行情')]).toEqual([1, 1]);
  await bot.later(8 * SECOND);
  await people[0].asks('9971');
  expect(bot.outside.count('即時行情'), '15 秒內接著問').toBe(1);
  bot.stock(WHALE).last = 104;
  await bot.later(8 * SECOND);
  expect(await people[1].asks('藍鯨電'), '過了 15 秒').toBe('盤中即時價：104');
  expect(bot.outside.count('即時行情')).toBe(2);
});

test('即時行情沒有日期、日期看不懂或沒有價格時，改問下一個來源', { tag: '@PRICE-9' }, async ({ bot }) => {
  const amy = await bot.member();
  const odd: [string, (row: any) => void][] = [
    ['沒有日期', (row) => { delete row.d; }],
    ['日期是空的', (row) => { row.d = ''; }],
    ['日期換了寫法', (row) => { row.d = '2026/11/12'; }],
    ['沒有任何價格', (row) => { row.y = '-'; delete row.trade; }],
    ['價格都是 0', (row) => { row.y = '0.0000'; row.z = '0.0000'; row.trade.z = '0.0000'; }],
  ];
  for (const [what, change] of odd) {
    bot.outside.swap('即時行情', (answer) => { change(answer.msgArray[0]); return answer; });
    await bot.later(31 * SECOND);
    expect(await amy.asks('藍鯨電'), what).toBe(`盤中即時價：103${YAHOO_NOTE}`);
  }
});

// ---------------------------------------------------------------- 官方的資料

test('數字有千分位與空白時算得對，「--」與空白不當作 0', { tag: '@DATA-4' }, async ({ bot }) => {
  const amy = await bot.member();
  const whale = bot.stock(WHALE);
  bot.outside.down('即時行情', 'Yahoo');
  bot.market.tableDay = '2026-11-12';
  NOTHING.forEach((close, i) => bot.market.list({ ...plain(`881${i}`, `停牌${'甲乙丙丁'[i]}`, 10), close }));
  Object.assign(whale, { close: ' 2,390.00 ', yield: ' 1.23 ' });
  await bot.at('2026-11-12T18:00');
  expect(await amy.asks('藍鯨電')).toBe('當前收盤價：2,390');
  expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：1.23%');
  for (let i = 0; i < 4; i += 1) expect(await amy.asks(`881${i}`), `收盤價寫「${NOTHING[i]}」`).toBe(UNAVAILABLE);
});

test('官方的表裡有一列缺欄位，其他股票照常', { tag: '@DATA-5' }, async ({ bot }) => {
  const amy = await bot.member();
  const broken = (rows: any[]) => [{}, { ...rows[0], Name: null, CompanyName: null }, { Date: rows[0].Date, Code: '8899', SecuritiesCompanyCode: '8899' }, ...rows.map((row) => ({ ...row }))];
  for (const spot of ['收盤表_上市', '收盤表_上櫃', '殖利率_上市', '殖利率_上櫃', '上櫃除息預告'] as const) bot.outside.swap(spot, broken);
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：3.21%');
  expect(await amy.asks('小鹿科 利率')).toBe('配息方式：年配\n預估年利率：4.8%');
  expect(await amy.asks('測試美債 配息 3張')).toContain('預期配息金額：360 元');
});

test('收盤表是空的時說查不到，不讓人以為自己打錯名稱', { tag: '@DATA-6' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const spot of ['收盤表_上市', '收盤表_上櫃'] as const) bot.outside.swap(spot, () => []);
  for (const text of ['藍鯨電', '9982', '藍鯨電 利率']) expect(await amy.asks(text), text).toBe(UNAVAILABLE);
  bot.outside.up();
  await bot.later(31 * SECOND);
  expect(await amy.asks('藍鯨電'), '不會一直記著空的表').toBe('盤中即時價：102.5');
});

test('配息的網頁回「查詢過於頻繁」時說查不到，不說成沒有配息', { tag: '@DATA-6' }, async ({ bot }) => {
  const amy = await bot.member();
  // 去年的先試：讀到之後會留著用一天。
  for (const year of ['114', '115']) {
    bot.outside.swap('個股配息', (page, { form }) => (form.get('year') === year ? '<html><body><center><h3>查詢過於頻繁，請稍後再試！</h3></center></body></html>' : page));
    for (const text of ['藍鯨電 利率', '藍鯨電 配息 3張']) expect(await amy.asks(text), `${year} 年：${text}`).toBe(UNAVAILABLE);
    bot.outside.up();
    await bot.later(31 * SECOND);
  }
  expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：3.21%');
});

test('配息的日期換了寫法時說查不到，不說成沒有配息', { tag: '@DATA-6' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.outside.swap('上市ETF配息', (answer) => ({ ...answer, data: answer.data.map((row: string[]) => row.map((cell) => cell.replace(/^(\d+)年(\d+)月(\d+)日$/, (_, y, m, d) => `${Number(y) + 1911}-${m}-${d}`))) }));
  for (const text of ['測試高息 利率', '測試高息 配息 3張']) expect(await amy.asks(text), text).toBe(UNAVAILABLE);
  bot.outside.swap('個股配息', (page) => page.replaceAll(/\b(\d{3})\/(\d\d)\/(\d\d)/g, (_: string, y: string, m: string, d: string) => `${Number(y) + 1911}.${m}.${d}`));
  for (const text of ['藍鯨電 利率', '小鹿科 配息 3張']) expect(await amy.asks(text), text).toBe(UNAVAILABLE);
});

test('剛過年、今年還沒有任何公告時，照常用去年的回答', { tag: '@DATA-6' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.market.day = bot.market.tableDay = '2026-12-31';
  bot.stock(WHALE).payouts = WHALE.payouts!.slice(0, -1);
  await bot.at('2027-01-01T10:00');
  expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：3.21%');
});

test('證交所的收盤表抓不到時，上櫃的股票照樣查得到', { tag: '@DATA-7' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.outside.down('收盤表_上市');
  for (const text of ['小鹿科', '9982']) expect(await amy.asks(text), text).toBe('盤中即時價：58');
  expect(await amy.asks('小鹿科 利率')).toBe('配息方式：年配\n預估年利率：4.8%');
  // 上市的，或不知道是不是打錯的：不能說查無此股。
  for (const text of ['藍鯨電', '沒有這支股票']) expect(await amy.asks(text), text).toBe(UNAVAILABLE);
});
