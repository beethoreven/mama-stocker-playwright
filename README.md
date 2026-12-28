# 中文

## mama-stocker-playwright — mama-stocker 的端對端測試

用 [Playwright](https://playwright.dev/) 從 LINE 的角度測 mama-stocker（LINE 查股票 bot）的後端：自己簽好事件送進 webhook，再看假的 LINE 收到什麼回覆、假的官方網站被問了什麼、資料庫裡真正留下什麼。只送請求，不開瀏覽器。

### 組成

| 位置 | 內容 |
|---|---|
| `tests/*.spec.ts` | 案例，一個檔案一組：收訊與權限、股價與官方的資料、利率與配息、走勢圖、群組、隱私 |
| `tests/app.ts` | 每個案例一份全新的後端，以及使用者在 LINE 上做得到的動作（私訊、在群組裡 @、離開、封鎖） |
| `tests/service.ts` | 後端的行程，以及假的 LINE 與官方網站；可以斷線、不回應、換掉回答、先扣住不回 |
| `tests/market.ts` | 假的證交所、櫃買中心、公開資訊觀測站與 Yahoo 股市：編出來的股票，欄位照各網站的樣子 |
| `service/serve.py` | 用後端的原始碼開一份拋棄式的後端，把對外連線導到假的服務，時間由測試設定 |
| `database.ts` | 測試前開一份暫存的 Postgres，測完關掉、刪掉 |
| `build.ts` | 記下測的是哪一版 |
| `test_plan.md` | 測試計畫：規格的每一條用什麼確認、每個案例的步驟和預期結果 |
| `tools/test_report.mjs` | 測完之後執行 `node tools/test_report.mjs`，把每一條規格和結果對在一起，寫成 `test_report.md` |
| `tools/break_check.mjs` | 故意弄壞程式的複本，確認案例抓得到 |

### 測試碰不到真的服務

- 後端的網址不改，只在它送出請求的最後一步，把 LINE 與官方網站的連線改送到本機。
- 後端的行程查不到任何網域、連不到這台電腦以外的位址；試著連的話，那個案例就算失敗。
- 後端只用測試的設定值，不讀 `.env`；資料庫是每個案例專用的，跑完就刪掉。
- 使用者、群組、股票與數字都是編的。

### 時間與同時發生的事

- 盤中、收盤後、假日、快取過期、隔天，都是把後端的時鐘撥過去，不真的等，也不受今天是星期幾影響。
- 好幾個請求同時做同一件事的案例，由測試扣住其中一步（LINE 的回覆、查名字、官方的回答、資料表的鎖）來決定先後，不靠時間剛好。

### 環境需求

- Node.js 26（`.nvmrc` 釘的版本）、macOS。
- 同一層要有 `router-backend`，照它的 README 建好 `.venv`，並安裝 PostgreSQL 18（`brew install postgresql@18`）。
- 暫存的 Postgres 用 5434 埠。這個埠本來就開著的話，會直接用它，在裡面建自己的資料庫。

### 執行

```bash
npm ci
npm test
npm run report
```

- 只跑一組：`npm test -- tests/price.spec.ts`；只跑一條：`npm test -- -g "@PRICE-5"`。
- `npm run report` 打開結果，每個案例都附上 LINE 收到的回覆與後端的紀錄。
- 失敗不會自動重試。

| 環境變數 | 說明 |
|---|---|
| `WORKERS` | 同時跑幾個，預設 2 |
| `BACKEND_DIR` | 改測別的位置的後端，預設是同一層的 `router-backend` |
| `PGBIN` | Postgres 程式的位置，預設問 Homebrew |

---

# English

## mama-stocker-playwright — End-to-end tests for mama-stocker

[Playwright](https://playwright.dev/) tests that look at the backend of mama-stocker (a LINE bot that answers questions about Taiwanese stocks) from LINE's side: they sign events, post them to the webhook, then check what the fake LINE received, what the fake stock sites were asked and what is really in the database. They only send requests; no browser is opened.

- Every test gets a backend process and a database of its own, in a temporary Postgres that is removed afterwards. The backend only sees test settings (never a `.env`). Its URLs are untouched: requests to LINE and the stock sites are redirected to local fakes at the last step before they leave, and any attempt to reach anything else fails the test. People, groups, stocks and numbers are made up.
- Trading hours, weekends, expired caches and "tomorrow" are reached by setting the backend's clock, not by waiting. Cases about several requests at once hold one step (a reply, a name lookup, an answer, a table lock) to decide the order; they never depend on timing.
- Requirements: Node.js 26 and macOS, plus `router-backend` (with its `.venv` and PostgreSQL 18) next to this folder. Port 5434 is used for the database; if something already listens there, that server is used as it is.

```bash
npm ci
npm test
npm run report
```

- Run one group with `npm test -- tests/price.spec.ts`, or one case with `npm test -- -g "@PRICE-5"`. Failures are never retried.
- `test_plan.md` (in Chinese) lists how each requirement is checked. After a run, `node tools/test_report.mjs` writes `test_report.md`, which matches every requirement with its result; `tools/break_check.mjs` breaks a copy of the code on purpose to confirm the tests notice.
- `WORKERS` sets how many run at once (default 2). `BACKEND_DIR` points the tests at another copy of the backend; `PGBIN` says where Postgres is when it isn't Homebrew's.
