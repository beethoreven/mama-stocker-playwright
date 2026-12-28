import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const HERE = import.meta.dirname;

/** 要測的子 repo。後端直接拿原始碼來跑，不用建置。 */
const PARTS = [process.env.BACKEND_DIR ?? '../router-backend'];

/** 這份程式現在的樣子：提交編號，加上還沒提交的修改的指紋。 */
export function versionOf(dir: string): { commit: string; changes: string } {
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const added = git('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter(Boolean);
  const all = createHash('sha256').update(git('diff', 'HEAD', '--binary'));
  for (const f of added) all.update(f).update(readFileSync(join(dir, f)));
  return { commit: git('rev-parse', '--short', 'HEAD').trim(), changes: git('status', '--porcelain').trim() ? all.digest('hex').slice(0, 12) : '' };
}

/** 測的是哪一版記在 tested.json。 */
export default function build(): void {
  if (process.env.BUILT) return;
  const tested: Record<string, ReturnType<typeof versionOf>> = {};
  for (const part of [...PARTS, '.']) {
    const path = resolve(HERE, part);
    tested[basename(path)] = versionOf(path);
  }
  writeFileSync(join(HERE, 'tested.json'), JSON.stringify(tested, null, 2) + '\n');
}
