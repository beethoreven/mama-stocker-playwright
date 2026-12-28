// 測試的舞台，全部在這台電腦上：
//
//   案例 ─（簽好的事件）→ 後端 ─（導到本機的對外連線）→ Outside：假的 LINE、假的官方網站
//
// Outside 記下後端送出的每一個請求；案例可以讓某個網站斷線、不回應、換掉回答，或先扣住不回。

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { EVERYWHERE, Market, PLACES, type Place } from './market.ts';

const REPO = resolve(import.meta.dirname, '..');
const BACKEND_DIR = resolve(REPO, process.env.BACKEND_DIR ?? '../router-backend');

// ---------------------------------------------------------------- 後端的行程

export class Backend {
  readonly #server = net.createServer();
  readonly #replies: Promise<AsyncIterator<string>>;
  #socket!: net.Socket;
  #turn: Promise<unknown> = Promise.resolve();

  /** start 收到控制用的埠，負責把後端叫起來。 */
  constructor(readonly logFile: string, start: (control: number) => void) {
    this.#replies = new Promise((ready) => {
      this.#server.once('connection', (socket) => { this.#socket = socket; ready(createInterface({ input: socket })[Symbol.asyncIterator]()); });
    });
    this.#server.listen(0, '127.0.0.1', () => start((this.#server.address() as net.AddressInfo).port));
  }

  /** 後端到目前為止寫的紀錄。 */
  get log(): string { return existsSync(this.logFile) ? readFileSync(this.logFile, 'utf8') : ''; }

  /** 一次只問一句，等到回答才問下一句。 */
  ask<T = Record<string, never>>(command: Record<string, unknown>): Promise<T> {
    const answer = this.#turn.then(async () => {
      const replies = await this.#replies;
      this.#socket.write(JSON.stringify(command) + '\n');
      const { value, done } = await replies.next();
      if (done) throw new Error(`後端的行程結束了：\n${this.log.slice(-2000)}`);
      const reply = JSON.parse(value);
      if (reply.error) throw new Error(`後端：${reply.error}\n${this.log.slice(-2000)}`);
      return reply as T;
    });
    this.#turn = answer.catch(() => undefined);
    return answer;
  }

  /** 結束，並刪掉它的資料庫。 */
  async end(): Promise<void> {
    await this.#replies;
    const ended = new Promise((done) => this.#socket.once('close', done));
    this.#socket.end();
    await ended;
    this.#server.close();
  }
}

/** 匯入套件要一兩秒，所以每個工作行程只匯入一次；每個案例再從它分岔出一個全新的後端，互不影響。 */
export class Garage {
  readonly #folder = mkdtempSync(join(tmpdir(), 'mama-stocker-backend-'));
  readonly #python: ChildProcess;
  #count = 0;

  constructor() {
    // 這台電腦上的環境變數一律不帶進去，只留找得到程式需要的幾個。
    const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
    this.#python = spawn(join(BACKEND_DIR, '.venv/bin/python'), [join(REPO, 'service/serve.py'), BACKEND_DIR], {
      env: { ...env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1', NO_PROXY: '*', PGGSSENCMODE: 'disable', OBJC_DISABLE_INITIALIZE_FORK_SAFETY: 'YES' },
      stdio: ['pipe', 'inherit', 'inherit'],
    });
  }

  start(): Backend {
    const log = join(this.#folder, `${this.#count += 1}.log`);
    return new Backend(log, (control) => this.#python.stdin!.write(JSON.stringify({ control, log }) + '\n'));
  }

  close(): void { this.#python.stdin!.end(); rmSync(this.#folder, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- 外面的世界

/** LINE 的兩個地方，加上所有的股票網站。 */
export type Spot = Place | '回覆' | '成員名字';
const SPOTS: [Spot, string][] = [['回覆', 'api.line.me/v2/bot/message/reply'], ['成員名字', 'api.line.me/v2/bot/group/'], ...(Object.entries(PLACES) as [Place, string][])];

export type Visit = { spot: Spot | null; method: string; url: URL; headers: http.IncomingHttpHeaders; body: string; form: URLSearchParams };
export type Sent = { replyToken: string; messages: any[] };
type Rule = 'down' | 'hang' | ((answer: unknown, visit: Visit) => unknown);

/** 扣住一個地方的請求，等案例說好了才往下做。 */
export class Hold {
  readonly #go: () => void;
  readonly gone: Promise<void>;
  constructor(readonly outside: Outside, readonly spot: Spot) {
    let go = () => {};
    this.gone = new Promise((done) => { go = done; });
    this.#go = go;
  }
  /** 等到有請求停在這裡。 */
  async reached(count = 1): Promise<void> { await until(() => this.outside.count(this.spot) >= count, `有 ${count} 個請求到「${this.spot}」`); }
  release(): void { this.outside.holds.delete(this.spot); this.#go(); }
}

export async function until(ready: () => boolean | Promise<boolean>, what: string, limit = 10_000): Promise<void> {
  for (const end = Date.now() + limit; !(await ready());) {
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await sleep(10);
  }
}

export class Outside {
  readonly market = new Market();
  /** 後端送出的每一個請求，照順序。 */
  visits: Visit[] = [];
  /** LINE 收下的回覆，照順序。 */
  replies: Sent[] = [];
  /** 群組成員的顯示名稱；沒有的查不到。 */
  names = new Map<string, string>();
  /** LINE 的權杖；不對的一律拒絕。 */
  accessToken = '';
  readonly holds = new Map<Spot, Hold>();
  readonly #rules = new Map<Spot, Rule>();
  readonly #usedTokens = new Set<string>();
  port = 0;

  readonly #server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const url = new URL(`https://${req.headers.host}${req.url}`);
    const spot = SPOTS.find(([, start]) => (url.host + url.pathname).startsWith(start))?.[0] ?? null;
    const visit: Visit = { spot, method: req.method!, url, headers: req.headers, body, form: new URLSearchParams(body) };
    this.visits.push(visit);
    if (spot) await this.holds.get(spot)?.gone;
    const rule = spot && this.#rules.get(spot);
    if (rule === 'hang') return;
    if (rule === 'down') { req.socket.destroy(); return; }
    let [status, answer] = this.#answer(visit);
    if (rule) answer = rule(answer, visit);
    if (answer instanceof Refusal) { status = answer.status; answer = answer.body; }
    const page = typeof answer === 'string';
    res.writeHead(status, { 'Content-Type': page ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8' }).end(page ? answer as string : JSON.stringify(answer));
  });

  #answer(visit: Visit): [number, unknown] {
    const { spot, url, headers } = visit;
    if (spot === null) return [404, { message: 'Not found' }];
    if (spot !== '回覆' && spot !== '成員名字') return [200, this.market.answer(spot, url, visit.form)];
    if (headers.authorization !== `Bearer ${this.accessToken}`) return [401, { message: 'Authentication failed' }];
    if (spot === '成員名字') {
      const user = url.pathname.split('/').at(-1)!;
      const name = this.names.get(user);
      return name === undefined ? [404, { message: 'Not found' }] : [200, { userId: user, displayName: name }];
    }
    const sent = JSON.parse(visit.body) as Sent;
    // 一個 replyToken 只能用一次。
    if (this.#usedTokens.has(sent.replyToken) || this.#rules.has('回覆')) return [400, { message: 'Invalid reply token' }];
    this.#usedTokens.add(sent.replyToken);
    this.replies.push(sent);
    return [200, { sentMessages: sent.messages.map((_, i) => ({ id: String(i) })) }];
  }

  // ------------------------------------------------------------ 案例可以做的

  /** 連過去就斷線。 */
  down(...spots: Spot[]): void { for (const spot of spots) this.#rules.set(spot, 'down'); }
  /** 收下請求，但是不回應。 */
  hang(...spots: Spot[]): void { for (const spot of spots) this.#rules.set(spot, 'hang'); }
  /** 換掉原本的回答。 */
  swap(spot: Spot, rule: (answer: any, visit: Visit) => unknown): void { this.#rules.set(spot, rule); }
  /** 恢復正常；不寫是全部。 */
  up(...spots: Spot[]): void { for (const spot of spots.length ? spots : [...this.#rules.keys()]) this.#rules.delete(spot); }
  hold(spot: Spot): Hold { const hold = new Hold(this, spot); this.holds.set(spot, hold); return hold; }

  at(...spots: Spot[]): Visit[] { return this.visits.filter(({ spot }) => spot && spots.includes(spot)); }
  count(...spots: Spot[]): number { return this.at(...spots).length; }
  /** 問了股票網站幾次。 */
  get asked(): number { return this.count(...EVERYWHERE); }

  async open(): Promise<void> {
    await new Promise<void>((done, fail) => { this.#server.once('error', fail); this.#server.listen(0, '127.0.0.1', done); });
    this.port = (this.#server.address() as { port: number }).port;
  }

  async close(): Promise<void> {
    for (const hold of [...this.holds.values()]) hold.release();
    await new Promise((done) => { this.#server.close(() => done(undefined)); this.#server.closeAllConnections(); });
  }
}

/** 網站回錯誤的狀態碼。 */
export class Refusal { constructor(readonly status: number, readonly body: unknown) {} }
