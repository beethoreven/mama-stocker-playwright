import { DEER, DIVIDEND_HELP, HIGH, SECOND, UNAVAILABLE, WHALE, YAHOO_NOTE, expect, test, type Stock } from './app.ts';

/** 一支只有配息不一樣的上市股票。 */
const payer = (code: string, name: string, payouts: Stock['payouts'], more: Partial<Stock> = {}): Stock => ({ code, name, market: 'tse', close: 50, before: 50, last: 50, yahoo: 50, yield: 4, payouts, ...more });
const lines = (...text: string[]) => text.join('\n');

// ---------------------------------------------------------------- 利率

test('配息方式與官方的殖利率', { tag: ['@RATE-1', '@RATE-2'] }, async ({ bot }) => {
  const amy = await bot.member();
  bot.market.list(
    payer('9975', '海獺食', [{ ex: '2025-07-10', pay: '2025-08-07', cash: 1 }, { ex: '2026-01-08', pay: '2026-02-05', cash: 1 }, { ex: '2026-07-09', pay: '2026-08-06', cash: 1 }], { yield: '4.00' }),
    payer('9977', '月月紅', ['07-09', '08-11', '09-10', '10-08'].map((day) => ({ ex: `2026-${day}`, pay: '2026-11-02', cash: 0.2 })), { yield: '12.34' }),
  );
  for (const [name, how, rate] of [['藍鯨電', '三個月配', '3.21'], ['小鹿科', '年配', '4.8'], ['海獺食', '六個月配', '4'], ['月月紅', '每個月配', '12.34']]) {
    expect(await amy.asks(`${name} 利率`)).toBe(`配息方式：${how}\n預估年利率：${rate}%`);
  }
});

test('ETF 與不在官方表上的個股，用過去 365 天實際配的現金除以現價', { tag: '@RATE-3' }, async ({ bot }) => {
  const amy = await bot.member();
  // 過去 365 天配了 1.3，現價 20；超過一年的 0.9 與還沒除息的不算。
  expect(await amy.asks('測試高息 利率')).toBe('配息方式：三個月配\n預估年利率：6.5%');
  // 1＋1＋1.1＋1.2＝4.3，現價 102.5。表上還有別的公司，只是沒有它。
  bot.market.list(payer('9960', '別的公司', []));
  bot.stock(WHALE).yield = undefined;
  expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：4.2%');
});

test('近兩年沒有配過息', { tag: ['@RATE-4', '@DIV-8'] }, async ({ bot }) => {
  const amy = await bot.member();
  bot.market.list(payer('9978', '不配息', [], { yield: '0.00' }));
  expect(await amy.asks('不配息 利率')).toBe('配息方式：近兩年沒有配息\n預估年利率：0%');
  expect(await amy.asks('不配息 配息 3張')).toBe('這支股票近兩年沒有配息紀錄。');
});

test('個股的利率用不到現價；ETF 要現價，用 Yahoo 的要註明，問不到不能回 0%', { tag: ['@RATE-5', '@RATE-6'] }, async ({ bot }) => {
  const amy = await bot.member();
  bot.outside.down('即時行情');
  expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：3.21%');
  expect(await amy.asks('測試高息 利率'), 'Yahoo 的價格是 25').toBe(`配息方式：三個月配\n預估年利率：5.2%${YAHOO_NOTE}`);
  bot.outside.down('Yahoo');
  await bot.later(31 * SECOND);
  expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：3.21%');
  expect(await amy.asks('測試高息 利率')).toBe(UNAVAILABLE);
});

test('剛上市幾個月、只配過幾次的月配 ETF 是每個月配', { tag: '@RATE-7' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.market.list({ ...HIGH, code: '00998', name: '新月配', payouts: ['07-16', '08-18', '09-16', '10-19'].map((day) => ({ ex: `2026-${day}`, pay: '2026-11-10', cash: 0.1 })) });
  expect(await amy.asks('新月配 利率')).toBe('配息方式：每個月配\n預估年利率：2%');
});

// ---------------------------------------------------------------- 下次配息會領多少

test('日期與金額都公告了：張、股、金額各會領多少', { tag: ['@DIV-1', '@DIV-2', '@DIV-9'] }, async ({ bot }) => {
  const amy = await bot.member();
  const amounts: [string, string][] = [
    ['3張', '3,750'], ['0.5張', '625'], ['3000股', '3,750'], ['500股', '625'], ['1000000股', '1,250,000'],
    // 用金額問：先用現價 102.5 換成股數。
    ['102500', '1,250'], ['1000', '12.2'], ['20500.0', '250'],
    // 100 元以上不寫小數，不到 100 元最多兩位。
    ['80股', '100'], ['79股', '98.75'], ['1股', '1.25'], ['1.2股', '1.5'],
  ];
  for (const [holding, money] of amounts) {
    expect(await amy.asks(`藍鯨電 配息 ${holding}`), holding).toBe(lines('下次配息日：2027/1/7', `預期配息金額：${money} 元`, '最晚何時前要購入：2026/12/9'));
  }
});

test('日期公告了、金額還沒', { tag: '@DIV-3' }, async ({ bot }) => {
  const amy = await bot.member();
  // 現價 20、年利率 6.5%、一年四次：3000 × 20 × 6.5% ÷ 4。
  expect(await amy.asks('測試高息 配息 3張')).toBe(lines('下次配息日：2027/2/23，金額尚未公告', '預期配息金額：975 元', '最晚何時前要購入：2027/1/19'));
});

test('下一次還沒公告：估金額與日期，日期不會是過去的', { tag: '@DIV-4' }, async ({ bot }) => {
  const amy = await bot.member();
  // 現價 58、年利率 4.8%、一年一次：3000 × 58 × 4.8%；上次 2026/8/13 發放。
  expect(await amy.asks('小鹿科 配息 3張')).toBe(lines('下次配息日：尚未公告', '預期配息金額：8,352 元', '非官方預估配息日：2027/8/13'));
  // 一季一次，但是 4 月之後就沒有再配：往後推到還沒過去的那一次。
  bot.market.list(payer('9979', '晚公告', [{ ex: '2025-09-10', pay: '2025-10-08', cash: 1 }, { ex: '2025-12-10', pay: '2026-01-08', cash: 1 }, { ex: '2026-03-11', pay: '2026-04-09', cash: 1 }]));
  await bot.at('2026-11-12T18:00');
  expect(await amy.asks('晚公告 配息 3張')).toBe(lines('下次配息日：尚未公告', '預期配息金額：1,500 元', '非官方預估配息日：2027/1/9'));
});

test('除息日過了、錢還沒發的仍然是下次配息，除息日當天起標（已過）', { tag: '@DIV-5' }, async ({ bot }) => {
  const amy = await bot.member();
  const last = { ex: '2025-11-06', pay: '2025-12-04', cash: 1.5 };
  bot.market.list(
    payer('9961', '上週除息', [last, { ex: '2026-11-05', pay: '2026-12-03', cash: 2 }]),
    payer('9962', '今天除息', [last, { ex: '2026-11-12', pay: '2026-12-10', cash: 2 }]),
    payer('9963', '明天除息', [last, { ex: '2026-11-13', pay: '2026-12-11', cash: 2 }]),
    payer('9964', '今天入帳', [last, { ex: '2026-10-15', pay: '2026-11-12', cash: 2 }]),
  );
  for (const [name, pay, ex] of [['上週除息', '2026/12/3', '2026/11/5（已過）'], ['今天除息', '2026/12/10', '2026/11/12（已過）'], ['明天除息', '2026/12/11', '2026/11/13'], ['今天入帳', '2026/11/12', '2026/10/15（已過）']]) {
    expect(await amy.asks(`${name} 配息 3張`)).toBe(lines(`下次配息日：${pay}`, '預期配息金額：6,000 元', `最晚何時前要購入：${ex}`));
  }
});

test('上櫃 ETF 的發放日用上一次的間隔推估，並寫明是推估', { tag: '@DIV-7' }, async ({ bot }) => {
  const amy = await bot.member();
  // 上一次除息後 21 天發放；這一次 2026/11/19 除息。
  expect(await amy.asks('測試美債 配息 3張')).toBe(lines('ETF推估下次配息日：約 2026/12/10', '預期配息金額：360 元', '最晚何時前要購入：2026/11/19'));
});

test('數量大得離譜時回配息的說明，不會回出不是數字的金額', { tag: '@DIV-11' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const holding of [`1${'0'.repeat(400)}`, `1${'0'.repeat(400)}張`, `${'9'.repeat(30)}股`, '1000000000001', '1000000000001股']) {
    const reply = await amy.asks(`藍鯨電 配息 ${holding}`);
    expect(reply, holding.slice(0, 20)).toMatch(DIVIDEND_HELP);
    expect(reply).not.toMatch(/inf|nan/i);
  }
  expect(await amy.asks('藍鯨電 配息 1000000000000'), '一兆元還算').toContain('預期配息金額：12,195,121,951 元');
});

test('現價問不到：金額公告了的，用股數或張數問照樣回答；用金額問的說明怎麼改', { tag: '@DIV-12' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.outside.down('即時行情', 'Yahoo');
  for (const holding of ['3張', '3000股']) expect(await amy.asks(`藍鯨電 配息 ${holding}`)).toBe(lines('下次配息日：2027/1/7', '預期配息金額：3,750 元', '最晚何時前要購入：2026/12/9'));
  const reply = await amy.asks('藍鯨電 配息 1000');
  for (const word of ['查不到股價', '股」', '張」']) expect(reply).toContain(word);
});

test('要用現價才估得出金額、現價又問不到時說查不到，不回 0 元', { tag: '@DIV-13' }, async ({ bot }) => {
  const amy = await bot.member();
  // 官方有回答，可是沒有任何價格；Yahoo 沒有這一支。
  Object.assign(bot.stock(DEER), { last: undefined, before: undefined, yahoo: undefined });
  expect(await amy.asks('小鹿科 配息 3張')).toBe(UNAVAILABLE);
  bot.outside.down('即時行情', 'Yahoo');
  await bot.later(31 * SECOND);
  for (const text of ['小鹿科 配息 3張', '測試高息 配息 3張']) expect(await amy.asks(text), text).toBe(UNAVAILABLE);
});

test('普通股不把特別股的股利算進去', { tag: '@DIV-14' }, async ({ bot }) => {
  const amy = await bot.member();
  const [first, ...rest] = [...WHALE.payouts!].reverse();
  bot.stock(WHALE).payouts = [...rest.reverse(), { ...first, preferred: 1.4 }, { ex: '2026-11-20', pay: '2026-12-18', cash: 0, preferred: 2 }];
  bot.market.list(payer('9971A', '藍鯨電甲特', [{ ex: '2025-12-10', pay: '2026-01-08', cash: 0, preferred: 1.4 }, { ex: '2026-12-09', pay: '2027-01-07', cash: 0, preferred: 1.4 }]));
  expect(await amy.asks('藍鯨電 配息 3張')).toBe(lines('下次配息日：2027/1/7', '預期配息金額：3,750 元', '最晚何時前要購入：2026/12/9'));
  expect(await amy.asks('藍鯨電甲特 配息 3張'), '問的就是特別股').toBe(lines('下次配息日：2027/1/7', '預期配息金額：4,200 元', '最晚何時前要購入：2026/12/9'));
});

test('同一次配息公告兩次時，用後面更正的那一次', { tag: '@DIV-15' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.stock(WHALE).payouts = [...WHALE.payouts!, { ex: '2026-12-09', pay: '2027-01-08', cash: 1.3 }];
  expect(await amy.asks('藍鯨電 配息 3張')).toBe(lines('下次配息日：2027/1/8', '預期配息金額：3,900 元', '最晚何時前要購入：2026/12/9'));
});
