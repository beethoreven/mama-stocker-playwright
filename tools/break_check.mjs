// 故意弄壞：複製一份後端，一次改壞一個地方，對應的案例必須因此失敗。
// 用法：在這個 repo 執行 node tools/break_check.mjs [第幾項 ...]，不寫就全部做。原本的程式不會被動到。
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import database from '../database.ts';

const root = join(import.meta.dirname, '..', '..');
const tests = join(root, 'mama-stocker-playwright');
const backend = join(root, 'router-backend');
/** 同時做幾項；每一條線有自己的複本。 */
const LANES = Number(process.env.LANES ?? 2);

const at = (folder) => (name) => `apps/mama_stocker/${folder}${name}.py`;
const APP = at('')('app');
const [CLIENT, COMMANDS, EVENTS, HANDLER, IMAGES, SIGNATURE] = ['client', 'commands', 'events', 'handler', 'images', 'signature'].map(at('line_utils/'));
const [MARKET, SOURCES] = ['market', 'sources'].map(at('stock_utils/'));
const [SPEAKERS, USERS] = ['speakers', 'users'].map(at('db/'));
/** 檔案、弄壞什麼、原本的程式、改成什麼、哪些案例要失敗、失敗訊息裡要出現的字（確認是因為這個原因失敗）。 */
const BREAKS = [
  // ── 收到 LINE 的訊息 ──
  [SIGNATURE, '不比對簽章', 'return hmac.compare_digest(sign(body, secret).encode("ascii"), header.encode("utf-8", "replace"))', 'return True', ['HOOK-1'], /別人的鑰匙/],
  [APP, '一個事件出錯，後面的就不處理', '            log.warning("LINE 事件處理失敗：%s", type(exc).__name__, exc_info=True)', '            break', ['HOOK-3'], /盤中即時價：58/],
  [EVENTS, '同一個事件再處理一次', '            return False\n        _seen[key] = None', '            return True\n        _seen[key] = None', ['HOOK-5'], /只回了兩個問題|Expected: 1/],
  [EVENTS, '標著重送的一律不理', '    key = _id(event)\n    if key is None:', '    if event["deliveryContext"]["isRedelivery"]:\n        return False\n    key = _id(event)\n    if key is None:', ['HOOK-6'], /盤中即時價/],
  [APP, '先記人再回覆', '            _handle_line_event(event)\n        except', '            line_handler.track_group_members(event)\n            _handle_line_event(event)\n        except', ['LIST-11'], /已經回了/],
  // ── 誰能用 ──
  [HANDLER, '沒開通的人也給格式說明', '        return commands.NO_PERMISSION\n', '        return commands.USAGE\n', ['USER-1', 'USER-3'], /沒有使用權限/],
  [APP, '「我的ID」要先開通', 'if line_handler.is_my_id(event, text):', 'if line_handler.is_my_id(event, text) and line_handler.users.access(sender) == "allowed":', ['USER-2'], /沒有使用權限/],
  [USERS, '停用的人還能用', " AND status = 'active'", '', ['USER-1', 'USER-3'], /沒有使用權限/],
  [USERS, '舊名單一直沿用', '_MAX_STALE = 3600', '_MAX_STALE = 360000', ['USER-5'], /暫時無法確認/],
  [USERS, '沒開通的人沒有次數上限', 'STRANGER_RELOADS_PER_DAY = 20', 'STRANGER_RELOADS_PER_DAY = 2000', ['USER-6'], /今天的次數用完了/],
  [USERS, '每個人各讀一次名單', '    with _lock:\n        # 只看期限', '    with threading.Lock():\n        # 只看期限', ['USER-7'], /其他人等同一次的結果/],
  // ── 找股票、股價 ──
  [MARKET, '名稱開頭一樣就算', 'lambda s: s == name,', 'lambda s: s.startswith(name),', ['FIND-2'], /查股價/],
  [COMMANDS, '全形不換成半形', 'return unicodedata.normalize("NFKC", text).strip()', 'return text.strip()', ['FIND-4'], /９９７１/],
  [HANDLER, '沒有中文字的名稱只當代號', ' or market.by_name(wanted["code"])', '', ['FIND-3'], /M77/],
  [MARKET, '收盤後還說是盤中', '_OPEN <= t.time() < _CLOSE', '_OPEN <= t.time()', ['PRICE-2'], /當前收盤價/],
  [MARKET, '還沒有成交也說是盤中', 'return False, rt["prev_close"]', 'return trading, rt["prev_close"]', ['PRICE-3'], /當前收盤價：100/],
  [MARKET, '收盤表不看日期', 'if not row or row.get("date") != latest:', 'if not row:', ['PRICE-5'], /Yahoo/],
  [HANDLER, '用了 Yahoo 沒有註明', 'return f"{text}\\n{BACKUP_NOTE}" if backup else text', 'return text', ['PRICE-6', 'RATE-6'], /Yahoo/],
  [SOURCES, '抓不到就用舊的', '        except Exception as exc:  # noqa: BLE001 - 記下來再拋，見 _RETRY_AFTER\n', '        except Exception as exc:  # noqa: BLE001 - 記下來再拋，見 _RETRY_AFTER\n            if hit:\n                return hit[1]\n', ['PRICE-7'], /現在查不到資料/],
  [SOURCES, '每個人各問官方一次', 'lock = _locks.setdefault(key, threading.Lock())', 'lock = threading.Lock()', ['PRICE-8'], /Expected: 1/],
  [MARKET, '沒有日期的報價也照用', 'if not rt or not rt["date"] or not (', 'if not rt or not (', ['PRICE-9'], /沒有日期/],
  // ── 利率、配息 ──
  [MARKET, '超過一年的配息也算進年利率', 'if today - timedelta(days=365) < p.ex_date <= today)', 'if p.ex_date <= today)', ['RATE-3'], /6\.5%/],
  [HANDLER, '現價問不到就整則失敗', '        current, backup = None, False\n', '        raise\n', ['RATE-5', 'DIV-12'], /3\.21%|3,750/],
  [COMMANDS, '1 張當成 100 股', '("shares", amount * 1000)', '("shares", amount * 100)', ['DIV-1'], /3,750/],
  [HANDLER, '金額還沒公告時當成 0', '        second = estimate()\n', '        second = 0\n', ['DIV-3'], /975/],
  [MARKET, '預估的日子可以是過去的', '    while guess < today:\n        guess = add_months(guess, months)\n', '', ['DIV-4'], /2027\/1\/9/],
  [HANDLER, '除息日當天還說來得及買', 'if nxt.ex_date <= market.now().date():', 'if nxt.ex_date < market.now().date():', ['DIV-5'], /已過/],
  [MARKET, '推估的發放日沒有註明', 'Payout(ex, ex + gap, cash, pay_estimated=True)', 'Payout(ex, ex + gap, cash)', ['DIV-7'], /推估/],
  [COMMANDS, '數量沒有上限', 'if not 0 < amount <= _MAX_AMOUNT:', 'if amount <= 0:', ['DIV-11'], /查下次配息/],
  [HANDLER, '沒有現價就當成 0 去估', '            raise LookupError(f"{sym.code} 沒有現價，估不出配息金額")\n        return shares * current', '            pass\n        return shares * (current or 0)', ['DIV-13'], /現在查不到資料/],
  [SOURCES, '把特別股的現金加進去', '(c[7:10] if _PREFERRED.fullmatch(c[0]) else c[7:9])', 'c[7:10]', ['DIV-14'], /3,750/],
  // ── 走勢圖 ──
  [IMAGES, '網址永遠有效', 'if not -_CLOCK_SKEW <= age <= MAX_AGE:', 'if age < -_CLOCK_SKEW:', ['TREND-3'], /超過 30 天/],
  [IMAGES, '網址的簽名沒有比對', 'if not hmac.compare_digest(sig, _mac(secret, f"{spec}.{issued}")):', 'if False:', ['TREND-3'], /Expected: 404/],
  [IMAGES, '畫好的圖沒有留著', '    _drawn[key] = png\n', '', ['TREND-5'], /半小時後再問/],
  [APP, '說明的圖被當成走勢圖留著', 'resp.headers["Cache-Control"] = "no-store"', 'resp.headers["Cache-Control"] = "public, max-age=31536000"', ['TREND-6'], /no-store/],
  [MARKET, '轉上市之前的年份沒有問另一邊', '        by_year.update(_monthly_many(other, sym.code, empty))\n', '        pass\n', ['TREND-7'], /只問沒有資料的那幾年/],
  // ── 說明、群組 ──
  [COMMANDS, '照著說明抄的那一行看不懂', '(股|張)?(?:\\(.*\\))?"', '(股|張)?"', ['HELP-2'], /價值1千元/],
  [HANDLER, '@ 別人也回', 'if any(m.get("isSelf") is True for m in mentionees):', 'if mentionees:', ['GROUP-1'], /爸爸/],
  [HANDLER, '只拿掉 @ bot 的那一段', 'commands.strip_mentions(text, mentionees)', 'commands.strip_mentions(text, [m for m in mentionees if m.get("isSelf")])', ['GROUP-2'], /配息方式/],
  [HANDLER, '「群組名單」在群組裡也回', 'if private and text.replace', 'if text.replace', ['GROUP-3'], /群組名單/],
  // ── 群組名單 ──
  [SPEAKERS, '離開一個群組就全部刪掉', '_delete([(uid, group_id) for uid in line_user_ids])', '_delete([(uid, None) for uid in line_user_ids])', ['LIST-3'], /toEqual/],
  [HANDLER, '封鎖 bot 沒有刪', '            speakers.forget([uid])\n', '            pass\n', ['LIST-4'], /toEqual/],
  [HANDLER, 'bot 被移出群組沒有刪', '            speakers.forget_group(group_id)\n', '            pass\n', ['LIST-5'], /toEqual/],
  [SPEAKERS, '同時送來的每一句都記', 'if line_user_id in _recording or already_recorded(line_user_id):', 'if already_recorded(line_user_id):', ['LIST-7'], /只問一次名字/],
  [SPEAKERS, '一天記幾次沒有上限', 'RECORDS_PER_DAY = 20', 'RECORDS_PER_DAY = 2000', ['LIST-8'], /Expected: 20/],
  [HANDLER, '記完之後沒有再看他是不是離開了', '        if speakers.has_left(uid, group_id, at):\n            speakers.forget([uid], group_id=group_id)\n', '', ['LIST-9'], /toEqual/],
  [SPEAKERS, '沒刪成的就算了', '            _pay(cur, owed)\n            _prune(cur)\n            cur.execute(\n', '            _prune(cur)\n            cur.execute(\n', ['LIST-10'], /toEqual/],
  // ── 官方的資料、預抓、紀錄 ──
  [SOURCES, '千分位看不懂', 'float(str(s).replace(",", "").strip())', 'float(str(s))', ['DATA-4'], /2,390/],
  [SOURCES, '一列缺欄位就整張表失敗', '            broken = exc\n            continue\n', '            raise\n', ['DATA-5'], /102\.5/],
  [SOURCES, '空的表也算數', '        raise ValueError("官方給了空的表")\n', '        pass\n', ['DATA-6'], /現在查不到資料/],
  [SOURCES, '「查詢過於頻繁」當成沒有配息', '            raise ValueError("公開資訊觀測站回的不是配息的表格")\n', '            pass\n', ['DATA-6'], /115 年/],
  [SOURCES, '日期看不懂當成沒有', '        raise ValueError("官方的資料換了寫法")\n', '        pass\n', ['DATA-6'], /測試高息 利率/],
  [MARKET, '一張表抓不到就都不找', '            failed = failed or exc\n            continue\n', '            raise\n', ['DATA-7'], /盤中即時價：58/],
  [APP, '殖利率沒有先抓', '        ("twse_yields", sources.twse_yields), ("tpex_yields", sources.tpex_yields),\n', '', ['WARM-2'], /常用的資料都抓了/],
  [CLIENT, '紀錄裡寫了 replyToken', 'log.warning("LINE reply 失敗 %s: %s", r.status_code, r.text[:300])', 'log.warning("LINE reply 失敗 %s: %s %s", r.status_code, r.text[:300], reply_token)', ['PRIV-2'], /not\.toContain/],
  [CLIENT, '回覆失敗沒有留下紀錄', '            log.warning("LINE reply 失敗 %s: %s", r.status_code, r.text[:300])\n', '', ['PRIV-3'], /回覆失敗的原因/],
];

const wanted = process.argv.slice(2).map(Number);
const queue = BREAKS.map(([file, what, from, to, cases, why], i) => ({ file, what, from, to, cases, why, number: i + 1 })).filter((b) => !wanted.length || wanted.includes(b.number));
const work = mkdtempSync(join(tmpdir(), 'break-check-'));

/** 照版控的清單複製一份後端（包含還沒提交的修改）。 */
function copyTo(folder) {
  for (const name of execFileSync('git', ['-C', backend, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean)) {
    if (existsSync(join(backend, name))) cpSync(join(backend, name), join(folder, name), { recursive: true });
  }
  symlinkSync(join(backend, '.venv'), join(folder, '.venv'));
}

function run(cases, folder, out) {
  return new Promise((done) => {
    spawn('npx', ['playwright', 'test', '-g', cases.map((c) => `@${c}\\b`).join('|'), '--reporter=json', '--workers=1', `--output=${out}-files`], {
      cwd: tests, env: { ...process.env, BUILT: '1', BACKEND_DIR: folder, PLAYWRIGHT_JSON_OUTPUT_NAME: out }, stdio: 'ignore',
    }).on('close', done);
  });
}

const lines = new Map();
let bad = 0;
async function lane(number) {
  const folder = join(work, `lane${number}`, 'router-backend');
  copyTo(folder);
  for (let b; (b = queue.shift());) {
    const path = join(folder, b.file);
    const good = readFileSync(path, 'utf8');
    if (good.split(b.from).length !== 2) { lines.set(b.number, [`❌ ${b.number}. ${b.what}：找不到要改的程式，程式改過了，這一項要更新`]); bad++; continue; }
    writeFileSync(path, good.replace(b.from, () => b.to));
    const out = join(work, `results_${b.number}.json`);
    await run(b.cases, folder, out);
    writeFileSync(path, good);
    const specs = [];
    (function walk(list) { for (const s of list) { specs.push(...(s.specs ?? [])); walk(s.suites ?? []); } })(JSON.parse(readFileSync(out, 'utf8')).suites);
    lines.set(b.number, b.cases.map((id) => {
      const errors = specs.filter((s) => s.tags.includes(id)).flatMap((s) => s.tests.flatMap((t) => t.results.flatMap((r) => r.errors.map((e) => e.message.replaceAll(/\u001b\[[\d;]*m/g, '')))));
      const caught = errors.find((e) => b.why.test(e));
      if (!caught) bad++;
      return `${caught ? '✅' : '❌'} ${b.number}. ${b.what} → ${id} ${caught ? '有抓到' : errors.length ? '失敗了，但不是因為這個原因' : '沒有失敗，案例寫得不夠好'}：${(caught ?? errors[0] ?? '').split('\n').filter((l) => l.trim()).slice(0, 4).join(' ｜ ').slice(0, 200)}`;
    }));
  }
}

const stop = await database();
try {
  await Promise.all(Array.from({ length: Math.min(LANES, queue.length) }, (_, i) => lane(i + 1)));
} finally {
  stop?.();
  rmSync(work, { recursive: true, force: true });
}
for (const [, text] of [...lines].sort(([a], [b]) => a - b)) console.log(text.join('\n'));
process.exitCode = bad ? 1 : 0;
