import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** service/serve.py 連的埠。每個案例在裡面建一個自己的資料庫，結束時刪掉。 */
const PORT = 5434;

function listening(): Promise<boolean> {
  return new Promise((done) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('error', () => done(false));
  });
}

/**
 * 開一份測試專用的 Postgres，資料放在暫存資料夾，測完關掉、刪掉。
 * 這個埠本來就開著的話，直接用它，也不關它。
 */
export default async function database(): Promise<(() => void) | void> {
  if (await listening()) return;
  const bin = process.env.PGBIN ?? join(execFileSync('brew', ['--prefix', 'postgresql@18'], { encoding: 'utf8' }).trim(), 'bin');
  const folder = mkdtempSync(join(tmpdir(), 'mama-stocker-playwright-'));
  const data = join(folder, 'data');
  // 沒有設 LC_ALL 的話，macOS 上的 Postgres 會因為多了一條執行緒而不肯啟動。
  const run = (name: string, ...args: string[]) => execFileSync(join(bin, name), args, { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
  try {
    run('initdb', '-D', data, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C', '--no-sync');
    // 資料用完就丟，不用等它寫進磁碟。
    run('pg_ctl', '-D', data, '-l', join(folder, 'server.log'), '-w', '-o', `-p ${PORT} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off -c synchronous_commit=off -c full_page_writes=off`, 'start');
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return () => {
    run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
    rmSync(folder, { recursive: true, force: true });
  };
}
