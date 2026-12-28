// 案例共用的東西：每個案例一份全新的後端與外面的世界（Bot），以及使用者在 LINE 上做得到的動作。

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { expect, test as base, type APIRequest, type APIRequestContext, type APIResponse } from '@playwright/test';
import { BOND, DEER, DIGIT, HIGH, LATIN, WHALE, type Stock } from './market.ts';
import { Garage, Outside, type Backend } from './service.ts';

export { expect };
export { EVERYWHERE, BOND, DEER, DIGIT, HIGH, LATIN, WHALE, type Stock } from './market.ts';
export { Refusal, until } from './service.ts';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** bot 固定的回覆。 */
export const NO_PERMISSION = '這個帳號沒有使用權限。';
export const CANNOT_CHECK = '暫時無法確認使用權限，請稍後再試。';
export const UNAVAILABLE = '現在查不到資料，可能是證交所或櫃買中心的網站暫時連不上，請稍後再試。';
export const YAHOO_NOTE = '\n※ 證交所暫時連不上，價格改用 Yahoo 股市的資料';
/** 格式說明的第一行；查配息的說明只有配息那一段。 */
export const HELP = /^【查股價】\n/;
export const DIVIDEND_HELP = /^【查下次配息會領多少】\n/;

export const SECRET = 'playwright-channel-secret';
export const ACCESS_TOKEN = 'playwright-access-token';
/** 其他專案也在同一個服務裡，這裡只測這幾支。 */
export const API = '/mama-stocker';

export type Event = Record<string, any>;
/** 使用者收到的：一句話、一張圖的網址，或什麼都沒有。 */
export type Reply = string | { image: string; preview: string } | null;

/** LINE 給的 ID 有固定的形狀：一個字母加 32 個十六進位字元。同一個名字永遠是同一串。 */
const lineId = (letter: string, name: string) => letter + createHash('md5').update(name).digest('hex');

export class Person {
  readonly id: string;
  constructor(readonly bot: Bot, readonly name: string) { this.id = lineId('U', name); }

  /** 私訊 bot 的一則訊息。 */
  private(message: string | Event): Event {
    return this.bot.event('message', { type: 'user', userId: this.id }, { message: typeof message === 'string' ? { type: 'text', id: '1', text: message } : message });
  }
  /** 私訊一句話，回傳收到的回覆。 */
  async asks(text: string): Promise<Reply> { return (await this.bot.tell(this.private(text)))[0]; }
  /** 封鎖 bot。 */
  blocks(): Event { return this.bot.event('unfollow', { type: 'user', userId: this.id }, { replyToken: undefined }); }
}

export class Group {
  readonly id: string;
  constructor(readonly bot: Bot, name: string, readonly type: 'group' | 'room' = 'group') { this.id = lineId(type === 'group' ? 'C' : 'R', name); }
  #source(person?: Person) { return { type: this.type, [this.type === 'group' ? 'groupId' : 'roomId']: this.id, ...(person ? { userId: person.id } : {}) }; }

  /**
   * 有人在群組裡說話。文字裡的 {bot} 是 @ 了 bot，{某某} 是 @ 了別人，{所有人} 是 @ 全部的人；
   * LINE 會另外附上每一段 @ 在哪裡，位置用 UTF-16 算，跟 JavaScript 的字串長度一樣。
   */
  message(person: Person, template: string): Event {
    let text = '';
    const mentionees: Event[] = [];
    for (const piece of template.split(/(\{[^}]+\})/)) {
      const who = /^\{(.+)\}$/.exec(piece)?.[1];
      if (!who) { text += piece; continue; }
      const shown = `@${who === 'bot' ? '股票小幫手' : who}`;
      mentionees.push({ index: text.length, length: shown.length, ...(who === '所有人' ? { type: 'all' } : { type: 'user', userId: lineId('U', who), isSelf: who === 'bot' }) });
      text += shown;
    }
    return this.bot.event('message', this.#source(person), { message: { type: 'text', id: '1', text, ...(mentionees.length ? { mention: { mentionees } } : {}) } });
  }
  async asks(person: Person, template: string): Promise<Reply> { return (await this.bot.tell(this.message(person, template)))[0]; }

  joined(...people: Person[]): Event { return this.bot.event('memberJoined', this.#source(), { joined: { members: people.map(({ id }) => ({ type: 'user', userId: id })) } }); }
  left(...people: Person[]): Event { return this.bot.event('memberLeft', this.#source(), { replyToken: undefined, left: { members: people.map(({ id }) => ({ type: 'user', userId: id })) } }); }
  /** bot 被移出群組。 */
  removesBot(): Event { return this.bot.event('leave', this.#source(), { replyToken: undefined }); }
}

export class Bot {
  readonly outside = new Outside();
  #api!: APIRequestContext;
  #ahead = 0;

  constructor(readonly backend: Backend, readonly requests: APIRequest) {}

  async open(settings: Record<string, string | null>, now: string): Promise<void> {
    this.outside.accessToken = ACCESS_TOKEN;
    this.outside.market.list(WHALE, DEER, HIGH, BOND, LATIN, DIGIT);
    await this.outside.open();
    this.#ahead = Date.parse(`${now}+08:00`) - Date.now();
    const { port } = await this.backend.ask<{ port: number }>({
      do: 'begin', outside: this.outside.port, now: this.now() / 1000,
      settings: { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: ACCESS_TOKEN, ...settings },
    });
    // 後端只在這台電腦上；不帶任何登入資訊。
    this.#api = await this.requests.newContext({ baseURL: `http://127.0.0.1:${port}`, extraHTTPHeaders: {}, storageState: { cookies: [], origins: [] } });
  }

  async close(): Promise<void> {
    const { escaped } = await this.backend.ask<{ escaped: string[] }>({ do: 'escaped' });
    await this.outside.close();
    await this.#api.dispose();
    await this.backend.end();
    expect(escaped, '後端只連得到假的 LINE 與假的官方網站').toEqual([]);
    expect(this.outside.visits.filter(({ spot }) => spot === null).map(({ url }) => url.href), '沒有問到不認得的地方').toEqual([]);
  }

  // ------------------------------------------------------------ 時間與資料庫

  /** 後端看到的現在（Unix 毫秒）。 */
  now(): number { return Date.now() + this.#ahead; }
  /** 把後端的時間設成台北的這一刻，例如 2026-11-12T18:00。 */
  async at(time: string): Promise<void> { await this.later(Date.parse(`${time}+08:00`) - this.now()); }
  /** 過了這麼久（毫秒）。 */
  async later(time: number): Promise<void> {
    this.#ahead += time;
    await this.backend.ask({ do: 'clock', now: this.now() / 1000 });
  }

  async sql(text: string, values: unknown[] = []): Promise<any[][]> { return (await this.backend.ask<{ rows: any[][] }>({ do: 'sql', text, values })).rows; }
  async database(up: boolean): Promise<void> { await this.backend.ask({ do: 'database', up }); }
  /** 名單鎖住的時候，要讀它的都得等。 */
  async lock(table: string): Promise<void> { await this.backend.ask({ do: 'lock', table }); }
  async unlock(): Promise<void> { await this.backend.ask({ do: 'unlock' }); }
  /** 現在有幾條連線在等被鎖住的表。 */
  async waiting(): Promise<number> { return (await this.sql("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"))[0][0]; }

  // ------------------------------------------------------------ 人

  /** 還沒開通的人。 */
  stranger(name: string): Person { return new Person(this, name); }
  /** 開通：跟真的一樣，在名單加一列。 */
  async enable(person: Person, status = 'active'): Promise<Person> {
    await this.sql('INSERT INTO users (name, line_user_id, status) VALUES (%s, %s, %s)', [person.name, person.id, status]);
    return person;
  }
  member(name = '小美'): Promise<Person> { return this.enable(this.stranger(name)); }
  group(name = '家人', type: 'group' | 'room' = 'group'): Group { return new Group(this, name, type); }
  get market() { return this.outside.market; }
  /** 市場上的一支股票，改了就是官方網站上的數字改了。 */
  stock({ code }: Stock): Stock { return this.market.stock(code); }

  // ------------------------------------------------------------ LINE 送來的事件

  event(type: string, source: Event, more: Event): Event {
    return { type, mode: 'active', timestamp: Math.round(this.now()), source, webhookEventId: `01${randomBytes(13).toString('hex').toUpperCase().slice(0, 24)}`, deliveryContext: { isRedelivery: false }, replyToken: randomBytes(16).toString('hex'), ...more };
  }

  /** 照字面送出去；簽章沒有另外寫就是對的。 */
  post(body: string | Buffer, headers: Record<string, string> = { 'X-Line-Signature': sign(body) }): Promise<APIResponse> {
    return this.#api.post(`${API}/line/webhook`, { data: Buffer.from(body), headers: { 'Content-Type': 'application/json', ...headers } });
  }
  send(...events: unknown[]): Promise<APIResponse> { return this.post(JSON.stringify({ destination: lineId('U', '股票小幫手'), events })); }
  /** 送出一包事件，回傳每一則各收到什麼回覆。 */
  async tell(...events: Event[]): Promise<Reply[]> {
    const response = await this.send(...events);
    expect(response.status(), await response.text()).toBe(200);
    return events.map(({ replyToken }) => this.replyTo(replyToken));
  }
  replyTo(replyToken: string | undefined): Reply {
    const sent = this.outside.replies.find((each) => each.replyToken === replyToken);
    if (!sent) return null;
    expect(sent.messages).toHaveLength(1);
    const [message] = sent.messages;
    if (message.type === 'text') return message.text;
    expect(message.type).toBe('image');
    return { image: message.originalContentUrl, preview: message.previewImageUrl };
  }

  get(path: string): Promise<APIResponse> { return this.#api.get(path); }
  /** 打開 bot 回的圖片網址。網址寫的是 https 與正式的網域，這裡只換掉前面那一段。 */
  picture(url: string): Promise<APIResponse> { return this.#api.get(new URL(url).pathname); }
}

export function sign(body: string | Buffer, secret = SECRET): string { return createHmac('sha256', secret).update(body).digest('base64'); }

type Options = { settings: Record<string, string | null>; startAt: string };

/** 沒有另外寫的話，現在是 2026/11/12（週四）早上 10 點，盤中。 */
export const test = base.extend<Options & { bot: Bot }, { garage: Garage }>({
  settings: [{}, { option: true }],
  startAt: ['2026-11-12T10:00', { option: true }],
  garage: [async ({}, use) => { const garage = new Garage(); await use(garage); garage.close(); }, { scope: 'worker' }],
  bot: async ({ garage, playwright, settings, startAt }, use, testInfo) => {
    const bot = new Bot(garage.start(), playwright.request);
    try {
      await bot.open(settings, startAt);
      await use(bot);
    } finally {
      try { await bot.close(); } finally {
        await testInfo.attach('LINE 收到的回覆', { body: JSON.stringify(bot.outside.replies, null, 2), contentType: 'application/json' });
        await testInfo.attach('後端的紀錄', { body: bot.backend.log, contentType: 'text/plain' });
      }
    }
  },
});
