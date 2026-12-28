"""給測試用的拋棄式後端：router-backend 的原始碼、這個案例專用的資料庫、導到本機的對外連線、可以設定的時鐘。

用 router-backend 自己的虛擬環境執行：

    <router-backend>/.venv/bin/python serve.py <router-backend 的位置>

先把套件匯入好（要一兩秒），之後從標準輸入每收到一行 {"control": 1234, "log": "<檔案>"}，就分岔出一個全新的後端。
那個後端連到 control 這個埠，一行一個 JSON 指令，各回一行 JSON；連線關掉就刪掉資料庫、結束：

    {"do": "begin", "outside": 1234, "now": 1794448800, "settings": {...}}
                                                 建資料庫、啟動後端，回傳埠。outside 是假服務的埠；
                                                 settings 是環境變數（不寫 MAMA_STOCKER__），null 是不設
    {"do": "clock", "now": 1794448800}           後端看到的現在（Unix 秒），之後照常往前走
    {"do": "sql", "text": "...", "values": []}   直接對測試的資料庫執行
    {"do": "database", "up": false}              資料庫連不上
    {"do": "lock", "table": "users"}             鎖住一張表，要讀它的都得等；{"do": "unlock"} 放開
    {"do": "escaped"}                            後端試著連到假服務以外的哪些地方

後端的紀錄都寫到 log 那個檔案。
"""

from __future__ import annotations

import json
import logging
import os
import signal
import socket
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

BACKEND = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(BACKEND))

import dotenv  # noqa: E402

# 後端啟動時會讀自己資料夾裡的 .env。這裡一律不讀：設定只用測試給的值。
dotenv.load_dotenv = lambda *_a, **_k: False

import psycopg  # noqa: E402
import requests  # noqa: E402
from psycopg import sql  # noqa: E402
from requests.adapters import HTTPAdapter  # noqa: E402
from werkzeug.serving import make_server  # noqa: E402

import apps.mama_stocker.app  # noqa: E402, F401
import apps.mama_stocker.line_utils.draw  # noqa: E402, F401
from apps.mama_stocker.db import connection as app_database  # noqa: E402
from router.root import build, mounted  # noqa: E402
from shared import timeutil  # noqa: E402

HERE = ("127.0.0.1", "localhost", "::1")
# 後端會連的網站，全部導到假服務。不在這裡面的一律連不出去，而且那個案例算失敗。
SITES = {
    "api.line.me", "openapi.twse.com.tw", "mis.twse.com.tw", "www.twse.com.tw", "mopsov.twse.com.tw",
    "www.tpex.org.tw", "info.tpex.org.tw", "tw.stock.yahoo.com",
}
SERVER = "127.0.0.1:5434"
PREFIX = "mama_stocker_playwright_"

escaped: list[str] = []


def keep_inside() -> None:
    """這個行程只連得到這台電腦：查別的網域、連別的位址都直接失敗，並記下來。"""
    connect, connect_ex, lookup = socket.socket.connect, socket.socket.connect_ex, socket.getaddrinfo

    def check(host) -> None:
        if host not in HERE:
            escaped.append(str(host))
            raise OSError("測試只能連到這台電腦")

    def checked_connect(self, address):
        if isinstance(address, tuple):
            check(address[0])
        return connect(self, address)

    def checked_connect_ex(self, address):
        if isinstance(address, tuple):
            check(address[0])
        return connect_ex(self, address)

    def checked_lookup(host, *args, **kwargs):
        check(host)
        return lookup(host, *args, **kwargs)

    socket.socket.connect = checked_connect
    socket.socket.connect_ex = checked_connect_ex
    socket.getaddrinfo = checked_lookup
    # 啟動伺服器時會反查自己的名稱，沒有網路時要等很久。
    socket.getfqdn = lambda name="": name or "localhost"


class Detour:
    """https://<網站>/… 改送到 http://127.0.0.1:<假服務>/…，原本的網站寫在 Host 標頭。

    只換掉最底層送出去的那一步，後端的網址、參數、逾時與錯誤處理都是真的。
    """

    def __init__(self) -> None:
        self.port = 0
        send = HTTPAdapter.send

        def detoured(adapter, request, **kwargs):
            url = urlsplit(request.url)
            if url.scheme != "https" or url.netloc not in SITES:
                escaped.append(f"{url.scheme}://{url.netloc}")
                raise requests.ConnectionError("測試只能連到這台電腦")
            request = request.copy()
            request.url = urlunsplit(("http", f"127.0.0.1:{self.port}", url.path, url.query, ""))
            request.headers["Host"] = url.netloc
            return send(adapter, request, **kwargs)

        HTTPAdapter.send = detoured


class Clock:
    """後端看到的現在。資料庫自己的 now() 不受影響。"""

    def __init__(self) -> None:
        self._time, self._monotonic = time.time, time.monotonic
        self._ahead = self._later = 0.0
        time.time = lambda: self._time() + self._ahead
        time.monotonic = lambda: self._monotonic() + self._later
        timeutil.now = lambda: datetime.fromtimestamp(time.time(), timezone.utc)

    def start(self, now: float) -> None:
        self._ahead = now - self._time()

    def set(self, now: float) -> None:
        before = self._ahead
        self.start(now)
        # 計時用的時鐘跟著往後，但不會倒退。
        self._later += max(0.0, self._ahead - before)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def server_connection():
    return psycopg.connect(f"postgresql://postgres@{SERVER}/postgres", autocommit=True)


def drop_databases(*, mine: bool) -> None:
    """刪掉這個行程的資料庫；不然就是刪掉以前被強制結束、沒刪到的。"""
    with server_connection() as conn:
        names = [r[0] for r in conn.execute("SELECT datname FROM pg_database WHERE datname LIKE %s",
                                            (PREFIX.replace("_", r"\_") + "%",))]
        for name in names:
            pid = int(name.removeprefix(PREFIX))
            if pid == os.getpid() if mine else not _alive(pid):
                conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))


class Backend:
    def __init__(self) -> None:
        keep_inside()
        self.name = f"{PREFIX}{os.getpid()}"
        # 本機的 Postgres 不看密碼。寫一個進去，是為了檢查它不會出現在紀錄裡。
        self.url = f"postgresql://postgres:playwright-database-password@{SERVER}/{self.name}"
        self.detour, self.clock = Detour(), Clock()
        self.created = False
        self.locked = None

    def begin(self, outside: int, now: float, settings: dict) -> dict:
        drop_databases(mine=False)
        with server_connection() as conn:
            conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(self.name)))
        self.created = True
        self.detour.port = outside
        self.clock.start(now)
        # 預設不在背景預抓：官方網站什麼時候被問、問了幾次，由案例決定。
        values = {"DATABASE_URL": self.url, "START_WARM_UP": "0", **settings}
        environ = {f"MAMA_STOCKER__{key}": value for key, value in values.items() if value is not None}
        root = build(environ=environ)
        logging.getLogger("werkzeug").setLevel(logging.ERROR)
        if mounted(root)["/mama-stocker"].load() is None:
            raise RuntimeError("後端載入失敗，原因在它的紀錄裡")
        if app_database.enabled():
            with app_database.connection():
                pass   # 第一次連線時建表，之後才能放使用者進去
        web = make_server("127.0.0.1", 0, root, threaded=True)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        return {"port": web.server_port}

    def query(self, text: str, values: list) -> list:
        with psycopg.connect(self.url, autocommit=True) as conn:
            cur = conn.execute(text, values or None)
            return [list(row) for row in cur.fetchall()] if cur.description else []

    def set_database(self, up: bool) -> None:
        with server_connection() as conn:
            conn.execute(sql.SQL("ALTER DATABASE {} WITH ALLOW_CONNECTIONS {}").format(
                sql.Identifier(self.name), sql.Literal(up)))

    def lock(self, table: str) -> None:
        self.locked = psycopg.connect(self.url)
        self.locked.execute(sql.SQL("LOCK TABLE {} IN ACCESS EXCLUSIVE MODE").format(sql.Identifier(table)))

    def unlock(self) -> None:
        if self.locked:
            self.locked.close()
            self.locked = None

    def do(self, command: dict) -> dict:
        match command["do"]:
            case "begin":
                return self.begin(command["outside"], command["now"], command["settings"])
            case "clock":
                self.clock.set(command["now"])
            case "sql":
                return {"rows": self.query(command["text"], command.get("values", []))}
            case "database":
                self.set_database(command["up"])
            case "lock":
                self.lock(command["table"])
            case "unlock":
                self.unlock()
            case "escaped":
                return {"escaped": escaped}
            case other:
                raise ValueError(f"不認得的指令：{other}")
        return {}


def run(control: int, log: str) -> None:
    """分岔出來的那一個：照指令做，連線關掉就收拾好。"""
    signal.signal(signal.SIGCHLD, signal.SIG_DFL)
    output = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_APPEND)
    for stream in (1, 2):
        os.dup2(output, stream)
    commands = socket.create_connection(("127.0.0.1", control)).makefile("rw", encoding="utf-8")
    backend = Backend()
    try:
        for line in commands:
            try:
                reply = backend.do(json.loads(line))
            except Exception as exc:  # noqa: BLE001  原因交給測試那一邊顯示
                reply = {"error": f"{type(exc).__name__}: {exc}"}
            commands.write(json.dumps(reply, ensure_ascii=False, default=str) + "\n")
            commands.flush()
    finally:
        backend.unlock()
        if backend.created:
            drop_databases(mine=True)


def main() -> None:
    signal.signal(signal.SIGCHLD, signal.SIG_IGN)   # 結束的不用等
    for line in sys.stdin:
        if os.fork() == 0:
            try:
                run(**json.loads(line))
            finally:
                # 不等還卡在假服務上的執行緒。
                os._exit(0)


if __name__ == "__main__":
    main()
