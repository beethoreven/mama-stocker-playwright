import { DAY, MINUTE, NO_PERMISSION, SECOND, expect, test, type Bot, type Event, type Group, type Person, type Reply } from './app.ts';

const ANY_ID = /U[0-9a-f]{32}/;
/** 「群組名單」列出來的人，照順序：[顯示的名字, userId]。 */
function listed(reply: Reply): [string, string][] {
  const lines = (reply as string).split('\n');
  return lines.flatMap((line, i) => (ANY_ID.test(line) ? [[lines[i - 1], line] as [string, string]] : []));
}
const ids = async (amy: Person) => listed(await amy.asks('群組名單')).map(([, id]) => id);

/** 認識的人：LINE 查得到他的名字。 */
function known(bot: Bot, name: string): Person {
  const person = bot.stranger(name);
  bot.outside.names.set(person.id, name);
  return person;
}

// ---------------------------------------------------------------- @ 了才回

for (const type of ['group', 'room'] as const) {
  test(`${type === 'group' ? '群組' : '多人聊天室'}裡 @ 了 bot 才回`, { tag: '@GROUP-1' }, async ({ bot }) => {
    const [amy, group] = [await bot.member(), bot.group('家人', type)];
    expect(await group.asks(amy, '{bot} 藍鯨電')).toBe('盤中即時價：102.5');
    for (const text of ['藍鯨電', '{爸爸} 藍鯨電', '@股票小幫手 藍鯨電', '{所有人} 藍鯨電', '股票小幫手你好']) expect(await group.asks(amy, text), text).toBeNull();
    expect(bot.outside.count('回覆')).toBe(1);
  });
}

test('@ 放在哪裡都可以，有表情符號、同時 @ 別人也看得懂', { tag: '@GROUP-2' }, async ({ bot }) => {
  const [amy, group] = [await bot.member(), bot.group()];
  const answer = '配息方式：三個月配\n預估年利率：3.21%';
  for (const text of ['{bot} 藍鯨電 利率', '藍鯨電 {bot} 利率', '藍鯨電 利率 {bot}', '{bot}藍鯨電 利率', '{小寶😀🎉} {bot} 藍鯨電 利率', '{bot} {👨‍👩‍👧全家} 藍鯨電 利率', '{bot}\n藍鯨電 利率']) expect(await group.asks(amy, text), text).toBe(answer);
});

test('「群組名單」與「我的ID」在群組裡問，不會出現任何人的 userId', { tag: '@GROUP-3' }, async ({ bot }) => {
  const [amy, lee, group] = [await bot.member(), known(bot, '小李'), bot.group()];
  await bot.tell(group.message(lee, '大家好'));
  for (const text of ['{bot} 群組名單', '{bot} 群組 名單', '{bot} 我的ID', '{bot} MYID']) {
    for (const person of [amy, lee]) expect(await group.asks(person, text), text).not.toMatch(ANY_ID);
  }
  expect(await ids(amy), '私訊就問得到').toEqual([lee.id]);
});

// ---------------------------------------------------------------- 群組名單

test('列出說過話與剛加入的人，最近的在前面', { tag: '@LIST-1' }, async ({ bot }) => {
  const [amy, group] = [await bot.member(), bot.group()];
  const empty = await amy.asks('群組名單');
  expect(empty).not.toMatch(ANY_ID);
  expect(empty).toContain('說一句話');
  const [lee, wang, quiet] = [known(bot, '小李'), known(bot, '小王'), bot.stranger('查不到的人')];
  await bot.tell(group.message(lee, '大家好'));
  await bot.tell(group.joined(wang));
  await bot.tell(group.message(quiet, '嗨'));
  expect(listed(await amy.asks('群組名單'))).toEqual([['（查不到名字）', quiet.id], ['小王（剛加入）', wang.id], ['小李', lee.id]]);
  expect(await lee.asks('群組名單'), '沒開通的人問不到').toBe(NO_PERMISSION);
});

/** 離開的三種方式：退出群組、封鎖 bot、bot 被移出群組。 */
const LEAVING: [string, (group: Group, person: Person) => Event][] = [
  ['退出群組', (group, person) => group.left(person)],
  ['封鎖 bot', (_group, person) => person.blocks()],
  ['bot 被移出群組', (group) => group.removesBot()],
];

test('退出群組的人刪掉；記在別的群組的不刪', { tag: '@LIST-3' }, async ({ bot }) => {
  const [amy, lee, wang, home, work] = [await bot.member(), known(bot, '小李'), known(bot, '小王'), bot.group('家人'), bot.group('同事')];
  await bot.tell(home.message(lee, '大家好'), work.message(wang, '早安'));
  await bot.tell(work.left(lee, wang));
  expect(await ids(amy)).toEqual([lee.id]);
  await bot.tell(home.left(lee));
  expect(await ids(amy)).toEqual([]);
  expect(await bot.sql('SELECT * FROM group_speakers')).toEqual([]);
});

test('封鎖 bot 的人刪掉，別人留著', { tag: '@LIST-4' }, async ({ bot }) => {
  const [amy, lee, wang, group] = [await bot.member(), known(bot, '小李'), known(bot, '小王'), bot.group()];
  await bot.tell(group.message(lee, '大家好'), group.message(wang, '早安'));
  await bot.tell(lee.blocks());
  expect(await ids(amy)).toEqual([wang.id]);
  expect(await bot.sql('SELECT line_user_id FROM group_speakers')).toEqual([[wang.id]]);
});

test('bot 被移出群組，那個群組的人全部刪掉', { tag: '@LIST-5' }, async ({ bot }) => {
  const [amy, home, work] = [await bot.member(), bot.group('家人'), bot.group('同事')];
  const [lee, wang, chen] = ['小李', '小王', '小陳'].map((name) => known(bot, name));
  await bot.tell(home.message(lee, '大家好'), home.joined(wang), work.message(chen, '早安'));
  await bot.tell(home.removesBot());
  expect(await ids(amy)).toEqual([chen.id]);
  expect(await bot.sql('SELECT line_user_id FROM group_speakers')).toEqual([[chen.id]]);
});

test('同一個人一天只記一次，同時送出好幾句也一樣', { tag: '@LIST-7' }, async ({ bot }) => {
  const [amy, lee, wang, group] = [await bot.member(), known(bot, '小李'), known(bot, '小王'), bot.group()];
  for (const text of ['大家好', '在嗎', '晚安']) await bot.tell(group.message(lee, text));
  expect(bot.outside.count('成員名字')).toBe(1);
  const lookup = bot.outside.hold('成員名字');
  const first = bot.send(group.message(wang, '第一句'));
  await lookup.reached(2);
  // 第一句還在記的時候，後面兩句就到了。
  const others = Promise.all(['第二句', '第三句'].map((text) => bot.send(group.message(wang, text))));
  await Promise.race([others, lookup.reached(3).catch(() => {})]);
  expect(bot.outside.count('成員名字'), '只問一次名字').toBe(2);
  lookup.release();
  await Promise.all([first, others]);
  expect(await ids(amy)).toEqual([wang.id, lee.id]);
  await bot.later(DAY + MINUTE);
  await bot.tell(group.message(lee, '早安'));
  expect(bot.outside.count('成員名字'), '隔天再記一次').toBe(3);
});

test('所有人加起來一天最多記 20 次，用完就不再問名字，隔天恢復', { tag: '@LIST-8' }, async ({ bot }) => {
  const [amy, group] = [await bot.member(), bot.group()];
  await amy.asks('藍鯨電');
  const people = Array.from({ length: 22 }, (_, i) => known(bot, `路人${i}`));
  for (const person of people) await bot.tell(group.message(person, '大家好'));
  expect(bot.outside.count('成員名字')).toBe(20);
  expect(await ids(amy)).toEqual(people.slice(0, 20).reverse().map(({ id }) => id));
  await bot.later(DAY);
  await bot.tell(group.message(people[21], '早安'));
  expect((await ids(amy))[0], '隔天').toBe(people[21].id);
});

for (const [what, leaves] of LEAVING) {
  test(`說話和「${what}」同時發生，離開的人不會留在名單上`, { tag: '@LIST-9' }, async ({ bot }) => {
    const [amy, lee, group] = [await bot.member(), known(bot, '小李'), bot.group()];
    const lookup = bot.outside.hold('成員名字');
    const said = bot.send(group.message(lee, '我先走了'));
    await lookup.reached();
    // 那句話還在記的時候他就離開了，而且離開先處理完。
    await bot.later(SECOND);
    expect((await bot.send(leaves(group, lee))).status()).toBe(200);
    lookup.release();
    await said;
    expect(await ids(amy)).toEqual([]);
    expect(await bot.sql('SELECT * FROM group_speakers')).toEqual([]);
    // 之後又回來說話，還是會記。
    await bot.later(MINUTE);
    await bot.tell(group.message(lee, '我回來了'));
    expect(await ids(amy)).toEqual([lee.id]);
  });

  test(`先收到「${what}」、之前的那句話後來才送到，也不會留在名單上`, { tag: '@LIST-9' }, async ({ bot }) => {
    const [amy, lee, group] = [await bot.member(), known(bot, '小李'), bot.group()];
    const said = group.message(lee, '我先走了');
    await bot.later(2 * SECOND);
    await bot.tell(leaves(group, lee));
    await bot.later(MINUTE);
    await bot.send({ ...said, deliveryContext: { isRedelivery: true } });
    expect(await ids(amy)).toEqual([]);
  });

  test(`「${what}」的時候資料庫連不上，恢復之後名單上也沒有他`, { tag: '@LIST-10' }, async ({ bot }) => {
    const [amy, lee, group] = [await bot.member(), known(bot, '小李'), bot.group()];
    await bot.tell(group.message(lee, '大家好'));
    expect(await ids(amy)).toEqual([lee.id]);
    await bot.database(false);
    expect((await bot.send(leaves(group, lee))).status()).toBe(200);
    await bot.database(true);
    expect(await ids(amy)).toEqual([]);
  });
}

test('查名字很慢、資料庫連不上，都不會擋住同一包裡的回覆', { tag: '@LIST-11' }, async ({ bot }) => {
  const [amy, lee, wang, group] = [await bot.member(), known(bot, '小李'), known(bot, '小王'), bot.group()];
  const lookup = bot.outside.hold('成員名字');
  const question = amy.private('藍鯨電');
  const done = bot.send(group.message(lee, '大家好'), question);
  await lookup.reached();
  expect(bot.replyTo(question.replyToken), '還在查名字的時候，已經回了').toBe('盤中即時價：102.5');
  lookup.release();
  expect((await done).status()).toBe(200);
  await bot.database(false);
  expect(await bot.tell(group.message(wang, '早安'), amy.private('小鹿科'))).toEqual([null, '盤中即時價：58']);
});
