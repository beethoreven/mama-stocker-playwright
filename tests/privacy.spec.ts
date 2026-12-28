import { ACCESS_TOKEN, BOND, DEER, EVERYWHERE, HIGH, MINUTE, SECOND, SECRET, UNAVAILABLE, WHALE, expect, test } from './app.ts';

test('只連 LINE 和公開的股票網站，送給股票網站的只有代號、市場與日期', { tag: '@PRIV-1' }, async ({ bot }) => {
  const [amy, lee, group] = [await bot.member(), bot.stranger('小李'), bot.group()];
  for (const { name } of [WHALE, DEER, HIGH, BOND]) {
    for (const what of ['', ' 利率', ' 配息 3張']) expect(await amy.asks(name + what), name + what).toMatch(/\d/);
    const { image } = await amy.asks(`${name} 走勢`) as { image: string };
    expect((await bot.picture(image)).status()).toBe(200);
  }
  bot.outside.down('即時行情');
  await bot.later(20 * SECOND);
  expect(await group.asks(amy, '{bot} 小鹿科')).toMatch(/\d/);
  await bot.tell(group.message(lee, '今天天氣真好'));
  expect(new Set(bot.outside.visits.map(({ spot }) => spot)), '每一條對外連線都到過假的服務').toEqual(new Set(['回覆', '成員名字', ...EVERYWHERE]));

  const secrets = [amy.id, lee.id, group.id, SECRET, ACCESS_TOKEN, WHALE.name, DEER.name, HIGH.name, BOND.name, '利率', '走勢', '天氣'];
  for (const { method, url, headers, body } of bot.outside.at(...EVERYWHERE)) {
    const sent = [method, decodeURIComponent(url.href), JSON.stringify(headers), decodeURIComponent(body)].join('\n');
    for (const secret of secrets) expect(sent).not.toContain(secret);
  }
});

test('紀錄裡沒有使用者打的字、ID、名字與任何憑證；回覆失敗時看得出原因', { tag: ['@PRIV-2', '@PRIV-3'] }, async ({ bot }) => {
  const [amy, lee, group] = [await bot.member('王小美'), bot.stranger('李小龍'), bot.group()];
  bot.outside.names.set(lee.id, '李小龍');
  await amy.asks('藍鯨電 配息 123456');
  await amy.asks('我的提款卡密碼忘記了');
  await lee.asks('可以給我用嗎');
  await bot.tell(group.message(lee, '晚上吃火鍋'), { ...amy.private('藍鯨電'), source: { type: 'user', userId: 'U-not-a-real-id' } });
  await bot.post('{}', { 'X-Line-Signature': 'wrong-signature' });

  // LINE 拒絕回覆、LINE 連不上、官方網站連不上、資料庫連不上。
  const [refused, lost] = [amy.private('藍鯨電'), amy.private('小鹿科')];
  bot.outside.swap('回覆', (answer) => answer);
  await bot.send(refused);
  bot.outside.down('回覆');
  await bot.send(lost);
  bot.outside.up();
  bot.outside.down(...EVERYWHERE);
  await bot.later(MINUTE);
  expect(await amy.asks('測試高息 利率')).toBe(UNAVAILABLE);
  await bot.database(false);
  expect(await amy.asks('群組名單')).toBe(UNAVAILABLE);
  await bot.send(lee.blocks(), group.removesBot());
  await bot.database(true);

  const { log } = bot.backend;
  for (const secret of ['123456', '提款卡', '可以給我用', '火鍋', '王小美', '李小龍', amy.id, lee.id, group.id, 'U-not-a-real-id', SECRET, ACCESS_TOKEN, 'playwright-database-password', 'wrong-signature', refused.replyToken, lost.replyToken]) expect(log).not.toContain(secret);
  expect(log, '回覆失敗的原因').toMatch(/reply.*400.*Invalid reply token/);
  expect(log.match(/reply/gi)?.length, 'LINE 連不上也有紀錄').toBeGreaterThanOrEqual(2);
});

test('資料庫只有使用者名單與群組名單，不存問了什麼', { tag: '@PRIV-4' }, async ({ bot }) => {
  const [amy, lee, group] = [await bot.member(), bot.stranger('小李'), bot.group()];
  await bot.tell(amy.private('藍鯨電 配息 123456'), group.message(amy, '{bot} 小鹿科 利率'), group.message(lee, '晚上吃火鍋'), lee.private('測試高息'));
  const tables = (await bot.sql("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1")).flat();
  expect(tables).toEqual(['group_speakers', 'users']);
  for (const table of tables) {
    const rows = JSON.stringify(await bot.sql(`SELECT t::text FROM "${table}" t`));
    expect(rows.length, table).toBeGreaterThan(10);
    for (const text of ['藍鯨電', '123456', '小鹿科', '火鍋', '測試高息']) expect(rows, table).not.toContain(text);
  }
});
