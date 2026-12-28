import { DIVIDEND_HELP, EVERYWHERE, HELP, HOUR, MINUTE, CANNOT_CHECK, DAY, NO_PERMISSION, SECOND, UNAVAILABLE, WHALE, expect, sign, test, until } from './app.ts';

// ---------------------------------------------------------------- 收到 LINE 的訊息

test('簽章不對的一律不理，也不記任何人', { tag: '@HOOK-1' }, async ({ bot }) => {
  const [amy, lee, group] = [await bot.member(), bot.stranger('小李'), bot.group()];
  const body = JSON.stringify({ destination: 'x', events: [amy.private('藍鯨電'), group.message(lee, '大家好')] });
  const good = sign(body);
  const cases: [string, string, Record<string, string>][] = [
    ['沒有簽章', body, {}],
    ['空的簽章', body, { 'X-Line-Signature': '' }],
    ['別人的鑰匙', body, { 'X-Line-Signature': sign(body, 'someone-else') }],
    ['別的內容的簽章', body, { 'X-Line-Signature': sign('{}') }],
    ['少一個字', body, { 'X-Line-Signature': good.slice(0, -1) }],
    ['不是英數字', body, { 'X-Line-Signature': 'é' }],
    ['內容被改過', body.replace('藍鯨電', '小鹿科'), { 'X-Line-Signature': good }],
    ['多了一個空白', `${body} `, { 'X-Line-Signature': good }],
  ];
  for (const [what, sent, headers] of cases) {
    const reply = await bot.post(sent, headers);
    expect(reply.status(), what).toBe(401);
    expect(await reply.json(), what).toMatchObject({ code: 'bad_signature' });
  }
  expect(bot.outside.visits).toEqual([]);
  expect(await bot.sql('SELECT * FROM group_speakers')).toEqual([]);
  // 一字不差的同一包，簽章對了就照常。
  expect((await bot.post(body, { 'X-Line-Signature': good })).status()).toBe(200);
  expect(bot.outside.replies).toHaveLength(1);
  // 簽章算的是收到的內容，不是重新排過的：空白、順序、跳脫字元怎麼寫都可以。
  const odd = `{ "events" : [ ${JSON.stringify(amy.private('X')).replace('"X"', '"\\u5c0f\\u9e7f\\u79d1"')} ] ,"destination":"x"}`;
  expect((await bot.post(odd)).status()).toBe(200);
  expect(bot.outside.replies.at(-1)!.messages[0].text).toContain('58');
});

test('一包裡有一個事件出錯，其他的照樣回覆', { tag: '@HOOK-3' }, async ({ bot }) => {
  const amy = await bot.member();
  const [first, last] = [amy.private('藍鯨電'), amy.private('小鹿科')];
  const broken = [null, 'x', 5, {}, { type: 'message' }, { ...amy.private('藍鯨電'), message: 'x' }, { ...amy.private('藍鯨電'), source: 'x' }, { ...amy.private('藍鯨電'), message: { type: 'text' } }, bot.event('somethingNew', { type: 'user', userId: amy.id }, {})];
  expect((await bot.send(first, ...broken, last)).status()).toBe(200);
  expect(bot.replyTo(first.replyToken)).toBe('盤中即時價：102.5');
  expect(bot.replyTo(last.replyToken)).toBe('盤中即時價：58');
});

test('簽章對、但是看不懂的內容，回 200', { tag: '@HOOK-3' }, async ({ bot }) => {
  for (const body of ['', 'x', '"x"', '5', 'null', '[]', '[1]', '{}', '{"events":5}', '{"events":"x"}', '{"events":{"a":1}}', '{"events":null}']) expect((await bot.post(body)).status(), body).toBe(200);
  expect(bot.outside.visits).toEqual([]);
});

test('LINE 後台按 Verify 會成功', { tag: '@HOOK-4' }, async ({ bot }) => {
  expect((await bot.send()).status()).toBe(200);
  expect(bot.outside.visits).toEqual([]);
});

test('同一個事件又送來一次，不會再查、也不會再回', { tag: '@HOOK-5' }, async ({ bot }) => {
  const amy = await bot.member();
  const event = amy.private('藍鯨電');
  expect(await bot.tell(event)).toEqual(['盤中即時價：102.5']);
  await bot.later(MINUTE);
  for (const isRedelivery of [true, false]) expect((await bot.send({ ...event, deliveryContext: { isRedelivery } })).status()).toBe(200);
  // 放在同一包裡也一樣。
  const twice = amy.private('小鹿科');
  expect((await bot.send(twice, twice)).status()).toBe(200);
  expect(bot.outside.count('回覆'), '只回了兩個問題').toBe(2);
  expect(bot.outside.at('即時行情').filter(({ url }) => url.search.includes(WHALE.code)), '沒有再問一次價格').toHaveLength(1);
});

test('同一個事件兩次同時送到，只回一次', { tag: '@HOOK-5' }, async ({ bot }) => {
  const amy = await bot.member();
  const event = amy.private('藍鯨電');
  const reply = bot.outside.hold('回覆');
  const first = bot.send(event);
  await reply.reached();
  // 第一次還在回覆的時候，第二次就到了。
  const second = bot.send({ ...event, deliveryContext: { isRedelivery: true } });
  await Promise.race([second, until(() => bot.outside.count('回覆') > 1, '第二次也去回覆').catch(() => {})]);
  expect(bot.outside.count('回覆')).toBe(1);
  reply.release();
  expect([(await first).status(), (await second).status()]).toEqual([200, 200]);
  expect(bot.outside.replies).toHaveLength(1);
});

test('以前沒有收到、之後才重送過來的事件照常回覆', { tag: '@HOOK-6' }, async ({ bot }) => {
  const amy = await bot.member();
  const event = { ...amy.private('藍鯨電'), deliveryContext: { isRedelivery: true } };
  await bot.later(10 * MINUTE);
  expect(await bot.tell(event)).toEqual(['盤中即時價：102.5']);
});

test('有一則回覆送不出去，其他的照常，還是回 200', { tag: '@HOOK-7' }, async ({ bot }) => {
  const amy = await bot.member();
  const [used, next] = [amy.private('藍鯨電'), amy.private('小鹿科')];
  await bot.tell(used);
  // 同一個 replyToken 用第二次，LINE 會拒絕。
  expect(await bot.tell({ ...amy.private('測試高息'), replyToken: used.replyToken }, next)).toEqual(['盤中即時價：102.5', '盤中即時價：58']);
  bot.outside.down('回覆');
  expect((await bot.send(amy.private('藍鯨電'))).status()).toBe(200);
  bot.outside.up();
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
});

// ---------------------------------------------------------------- 誰能用

test('沒開通與停用的人不管傳什麼都只得到一句話，也不替他查資料', { tag: '@USER-1' }, async ({ bot }) => {
  const [lee, old, group] = [bot.stranger('小李'), await bot.enable(bot.stranger('阿舊'), 'disabled'), bot.group()];
  for (const person of [lee, old]) {
    for (const text of ['藍鯨電', '9971 利率', '藍鯨電 配息 3張', '藍鯨電 走勢', '群組名單', '你好', '？']) expect(await person.asks(text), text).toBe(NO_PERMISSION);
    expect(await group.asks(person, '{bot} 藍鯨電')).toBe(NO_PERMISSION);
  }
  expect(bot.outside.asked).toBe(0);
});

test('任何人私訊「我的ID」都拿得到自己的 userId', { tag: '@USER-2' }, async ({ bot }) => {
  for (const person of [bot.stranger('小李'), await bot.member()]) {
    for (const text of ['我的ID', '我的id', '我的 Id', ' MYID ', 'my id']) expect(await person.asks(text), text).toContain(person.id);
  }
});

test('開通與停用最慢一分鐘生效', { tag: '@USER-3' }, async ({ bot }) => {
  const [amy, lee] = [await bot.member(), bot.stranger('小李')];
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  expect(await lee.asks('藍鯨電')).toBe(NO_PERMISSION);
  await bot.enable(lee);
  await bot.sql("UPDATE users SET status = 'disabled' WHERE line_user_id = %s", [amy.id]);
  await bot.later(61 * SECOND);
  expect(await lee.asks('藍鯨電')).toBe('盤中即時價：102.5');
  expect(await amy.asks('藍鯨電')).toBe(NO_PERMISSION);
});

test('名單從來沒有讀到過時，不說沒有權限；資料庫恢復後照常', { tag: '@USER-4' }, async ({ bot }) => {
  const [amy, lee] = [await bot.member(), bot.stranger('小李')];
  await bot.database(false);
  for (const person of [amy, lee]) expect(await person.asks('藍鯨電')).toBe(CANNOT_CHECK);
  await bot.database(true);
  await bot.later(61 * SECOND);
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  expect(await lee.asks('藍鯨電')).toBe(NO_PERMISSION);
});

test('資料庫連不上時，已開通的人最多再用一小時', { tag: '@USER-5' }, async ({ bot }) => {
  const [amy, lee] = [await bot.member(), bot.stranger('小李')];
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  await bot.database(false);
  await bot.later(58 * MINUTE);
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  expect(await lee.asks('藍鯨電')).toBe(NO_PERMISSION);
  await bot.later(4 * MINUTE);
  expect(await amy.asks('藍鯨電')).toBe(CANNOT_CHECK);
  await bot.database(true);
  await bot.later(61 * SECOND);
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
});

test('沒開通的人一天只能讓名單重讀 20 次，已開通的人不受影響，隔天恢復', { tag: '@USER-6' }, async ({ bot }) => {
  const [amy, fresh, late] = [await bot.member(), bot.stranger('新來的'), bot.stranger('更晚來的')];
  await amy.asks('藍鯨電');
  for (let i = 0; i < 20; i += 1) {
    await bot.later(61 * SECOND);
    expect(await bot.stranger(`路人${i}`).asks('藍鯨電')).toBe(NO_PERMISSION);
  }
  await bot.enable(fresh);
  await bot.later(61 * SECOND);
  expect(await fresh.asks('藍鯨電'), '今天的次數用完了，不會為他重讀').toBe(NO_PERMISSION);
  expect(await amy.asks('藍鯨電'), '已開通的人照常，名單也跟著重讀').toBe('盤中即時價：102.5');
  expect(await fresh.asks('藍鯨電')).toBe('盤中即時價：102.5');
  await bot.enable(late);
  await bot.later(61 * SECOND);
  expect(await late.asks('藍鯨電')).toBe(NO_PERMISSION);
  await bot.later(DAY);
  expect(await late.asks('藍鯨電'), '隔天').toMatch(/價：102.5$/);
});

test('名單過期時好幾個人同時傳訊息，只重讀一次', { tag: '@USER-7' }, async ({ bot }) => {
  const people = await Promise.all(['甲', '乙', '丙'].map((name) => bot.member(name)));
  const strangers = [bot.stranger('丁'), bot.stranger('戊')];
  await people[0].asks('藍鯨電');
  await bot.later(61 * SECOND);
  await bot.lock('users');
  const replies = Promise.all([...people, ...strangers].map((person) => person.asks('藍鯨電')));
  await until(async () => await bot.waiting() > 0, '有人在讀名單');
  await new Promise((done) => setTimeout(done, 400));
  expect(await bot.waiting(), '其他人等同一次的結果').toBe(1);
  await bot.unlock();
  expect(await replies).toEqual([...people.map(() => '盤中即時價：102.5'), ...strangers.map(() => NO_PERMISSION)]);
});

// ---------------------------------------------------------------- 說明與看不懂的訊息

test('看不懂的、查不到的、多打一段字的，都回格式說明', { tag: '@HELP-1' }, async ({ bot }) => {
  const amy = await bot.member();
  const help = await amy.asks('說明');
  expect(help).toMatch(HELP);
  for (const text of ['你好', '沒有這支股票', '9999', 'ABC', '藍鯨電 利率 現在', '藍鯨電 走勢 五年', '藍鯨電 賣出', '藍鯨電 9982', '！？', '。', '😀', '   ']) expect(await amy.asks(text), text).toBe(help);
});

test('格式說明裡的每一個例子，照著打都有答案', { tag: '@HELP-2' }, async ({ bot }) => {
  bot.market.list({ ...WHALE, code: '2330', name: '台積電' }, { ...WHALE, code: '00918', name: '範例高息' });
  const amy = await bot.member();
  const examples = (await amy.asks('說明') as string).split('小提醒')[0].split('\n').filter((line) => line && !line.startsWith('【'));
  expect(examples.length).toBeGreaterThanOrEqual(7);
  for (const example of examples) {
    const reply = await amy.asks(example);
    if (typeof reply === 'string') expect(reply, `「${example}」`).toMatch(/^(盤中即時價|當前收盤價|配息方式|下次配息日)：/);
    else expect(reply?.image, `「${example}」`).toMatch(/^https:/);
  }
  // 查配息的說明也一樣。
  const more = (await amy.asks('台積電 配息') as string).split('\n').slice(1);
  expect(more.length).toBeGreaterThanOrEqual(3);
  for (const example of more) expect(await amy.asks(example), `「${example}」`).toMatch(/^下次配息日：/);
});

test('資料來源壞掉時每一句話都有回覆；貼圖、照片與語音不回', { tag: '@HELP-3' }, async ({ bot }) => {
  const amy = await bot.member();
  bot.outside.down(...EVERYWHERE);
  for (const text of ['藍鯨電', '9982', '藍鯨電 利率', '藍鯨電 配息 3張', '測試美債 走勢']) expect(await amy.asks(text), text).toBe(UNAVAILABLE);
  bot.outside.up();
  await bot.later(31 * SECOND);
  expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  await bot.database(false);
  expect(await amy.asks('群組名單')).toBe(UNAVAILABLE);
  const count = bot.outside.count('回覆');
  for (const type of ['sticker', 'image', 'audio', 'video', 'location', 'file']) expect(await bot.tell(amy.private({ type, id: '1' })), type).toEqual([null]);
  expect(bot.outside.count('回覆')).toBe(count);
});

test('查配息沒寫好時，只回配息的說明', { tag: '@DIV-10' }, async ({ bot }) => {
  const amy = await bot.member();
  for (const what of ['', ' 0', ' 0股', ' 0.0張', ' -5張', ' 三張', ' 5斤', ' 張', ' 3張 2股', ' 1.2.3', ' 3 張']) {
    const reply = await amy.asks(`藍鯨電 配息${what}`);
    expect(reply, `配息${what}`).toMatch(DIVIDEND_HELP);
    expect(reply, `配息${what}`).not.toContain('【查股價】');
  }
  expect(await amy.asks('沒有這支股票 配息'), '股票也查不到時回完整的說明').toMatch(HELP);
});

// ---------------------------------------------------------------- 預抓

test.describe('預抓打開', () => {
  test.use({ settings: { START_WARM_UP: '1' } });
  const prepared = ['收盤表_上市', '收盤表_上櫃', '殖利率_上市', '殖利率_上櫃', '個股配息', '上櫃除息結果', '上櫃除息預告'] as const;

  test('有請求進來就在背景先抓好，之後的人問就不用等；9 分鐘內不會再抓', { tag: '@WARM-2' }, async ({ bot }) => {
    const reply = await bot.get('/mama-stocker/warm');
    expect([reply.status(), await reply.json()]).toEqual([200, { ok: true }]);
    await until(() => prepared.every((spot) => bot.outside.count(spot) >= (spot === '個股配息' ? 4 : 1)), '常用的資料都抓了');
    const amy = await bot.member();
    expect(await amy.asks('藍鯨電 利率')).toBe('配息方式：三個月配\n預估年利率：3.21%');
    expect(await amy.asks('小鹿科 利率')).toBe('配息方式：年配\n預估年利率：4.8%');
    await bot.later(8 * MINUTE);
    await bot.get('/mama-stocker/warm');
    expect(bot.outside.count(...prepared), '沒有再抓一次').toBe(10);
  });

  test('官方網站全部連不上時，預抓失敗不影響收訊息', { tag: '@WARM-2' }, async ({ bot }) => {
    bot.outside.down(...EVERYWHERE);
    expect((await bot.get('/mama-stocker/warm')).status()).toBe(200);
    await until(() => prepared.every((spot) => bot.outside.count(spot) >= 1), '每一種都試過了');
    const amy = await bot.member();
    expect(await amy.asks('藍鯨電')).toBe(UNAVAILABLE);
    bot.outside.up();
    await bot.later(HOUR);
    expect(await amy.asks('藍鯨電')).toBe('盤中即時價：102.5');
  });
});
