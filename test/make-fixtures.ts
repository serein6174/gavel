// 给界面测试造数据（用假模型，不调真实模型）：node test/make-fixtures.ts <目录>
// 在 <目录> 下生成三个数据目录，各有一个仓库名为 demo 的运行：
//   brief/   停在「方向简报」的决策卡      → GAVEL_HOME=<目录>/brief  node test/gui-edit.mjs
//   verify/  停在「复核结论」的决策卡      → GAVEL_HOME=<目录>/verify node test/gui-cards.mjs
//   done/    已完成                        → GAVEL_HOME=<目录>/done   node test/gui-history.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const KINDS = ['brief', 'verify', 'done'] as const;
const base = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('用法：node test/make-fixtures.ts <目录>');

const kind = process.env.FIXTURE_KIND as (typeof KINDS)[number] | undefined;
if (!kind) {
  // 数据目录在引擎加载时就定了，所以每种数据各起一个子进程
  for (const k of KINDS) {
    rmSync(join(base, k), { recursive: true, force: true });
    rmSync(join(base, `${k}-repo`), { recursive: true, force: true });
    mkdirSync(join(base, k), { recursive: true });
    const script = join(base, k, 'fake.json');
    copyFileSync(join(import.meta.dirname, 'engine', 'fake', 'default.json'), script);
    const r = spawnSync(process.execPath, [import.meta.filename, base], { stdio: 'inherit', env: { ...process.env, FIXTURE_KIND: k, GAVEL_HOME: join(base, k), GAVEL_FAKE_AGENTS: script } });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  console.log(`已生成：${KINDS.map((k) => join(base, k)).join('  ')}`);
  process.exit(0);
}

const repo = join(base, `${kind}-repo`, 'demo');
mkdirSync(repo, { recursive: true });
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), '# demo\n');
git('add', '-A');
git('-c', 'user.name=test', '-c', 'user.email=test@localhost', 'commit', '-q', '-m', 'init');

const { createRun, drive } = await import('../src/engine/driver.ts');
const { ScriptedDesk } = await import('./engine/scripted-desk.ts');
Math.random = () => 0.1;
const Y = (title: string) => ({ title, answer: { key: 'y' } });
const answers = {
  brief: [],
  verify: [Y('方向简报'), Y('两份方案'), Y('定稿方案'), Y('主笔产出')],
  done: [Y('方向简报'), Y('两份方案'), Y('定稿方案'), Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } }],
}[kind];
const run = await createRun(repo, '加一个问候函数');
try {
  await drive(run, new ScriptedDesk({ chat: [null], answers }));
} catch (e: any) {
  // 答案用完时停在下一张卡上，正是想要的状态
  if (!/答案脚本用完了/.test(e?.message ?? '')) throw e;
}
