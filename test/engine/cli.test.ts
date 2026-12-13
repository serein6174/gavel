// 命令行入口：真的起一个子进程，用假模型，从标准输入喂答案。
import './env.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BUILTIN_TEMPLATES, USER_TEMPLATES } from '../../src/paths.ts';
import { HOME, newRunId, runDir } from '../../src/store.ts';
import { makeRepo, readCalls, useFakeWith } from './helpers.ts';

const BIN = join(import.meta.dirname, '..', '..', 'bin', 'gavel');
const gavel = (args: string[], input = '') => {
  const r = spawnSync(BIN, args, { input, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  // 去掉终端颜色码，方便匹配文字
  return { code: r.status, out: (r.stdout + r.stderr).replace(/\x1B\[\d+m/g, '') };
};
const runs = () => (existsSync(join(HOME, 'runs')) ? readdirSync(join(HOME, 'runs')) : []);
const worktrees = () => (existsSync(join(HOME, 'worktrees')) ? readdirSync(join(HOME, 'worktrees')) : []);
const passOnly = (rs: any[]) => rs.filter((r) => !(r.when === '你是复核工程师' && r.times === 1));

test('gavel run --template quick 走完，list 显示完成', () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const r = gavel(['run', '--template', 'quick', repo, '把问候语改成你好'], 'y\ny\nn\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /模板 quick/);
  assert.match(r.out, /待确认：主笔产出[\s\S]*待确认：复核结论[\s\S]*合并到仓库当前分支 main？/);
  assert.equal(readCalls(script).length, 2);
  const list = gavel(['list']);
  assert.match(list.out, /完成 {2}gavel-test-repo-\S+ {2}把问候语改成你好/);
});

test('中途退出后 gavel resume 接着来，不重跑已经跑完的', () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  // 只喂一个答案：主笔产出通过后，复核跑完，等拍板时输入结束
  const first = gavel(['run', '--template', 'quick', repo, '需求'], 'y\n');
  assert.equal(first.code, 3);
  assert.match(first.out, /输入已结束/);
  assert.match(gavel(['list']).out, /复核 {2}gavel-test-repo/);
  const again = gavel(['resume'], 'y\nn\n');
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /继续运行 \S+，当前阶段：复核/);
  assert.equal(readCalls(script).length, 2, '续跑不应该再调模型');
});

test('模板不存在、模板写错、角色绑定不对：报错，不留运行目录和工作区', () => {
  const repo = makeRepo();
  const before = [runs().length, worktrees().length];
  assert.match(gavel(['run', '--template', 'nope', repo, '需求']).out, /没有名为 nope 的模板/);

  mkdirSync(join(USER_TEMPLATES, 'broken'), { recursive: true });
  const text = readFileSync(join(BUILTIN_TEMPLATES, 'quick', 'template.yaml'), 'utf8').replace('role: author', 'role: nobody');
  writeFileSync(join(USER_TEMPLATES, 'broken', 'template.yaml'), text);
  const line = text.split('\n').findIndex((l) => l.includes('role: nobody')) + 1;
  const bad = gavel(['run', '--template', 'broken', repo, '需求']);
  assert.equal(bad.code, 3);
  assert.match(bad.out, new RegExp(`第 ${line} 行 .*角色 nobody 没有定义`));
  assert.match(gavel(['templates']).out, /broken {2}有错误 {2}自定义/);

  assert.match(gavel(['run', '--template', 'quick', '--role', 'reviewer=gpt', repo, '需求']).out, /未知的模型 gpt/);
  assert.match(gavel(['run', '--role', 'reviewer', repo, '需求']).out, /--role 的写法/);
  assert.deepEqual([runs().length, worktrees().length], before);
});

test('主笔和复核选同一个模型：给出警告但照常开始', () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const r = gavel(['run', '--template', 'quick', '--role', 'reviewer=claude', repo, '需求'], 'y\ny\nn\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /注意：复核与主笔是同一个模型/);
});

test('gavel templates 列出内置模板；自己的同名模板优先', () => {
  const out = gavel(['templates']).out;
  assert.match(out, /default {2}默认五步 {2}内置/);
  assert.match(out, /quick {2}小改动 {2}内置/);
  cpSync(join(BUILTIN_TEMPLATES, 'quick'), join(USER_TEMPLATES, 'quick'), { recursive: true });
  assert.match(gavel(['templates']).out, /quick {2}小改动 {2}自定义/);
});

test('旧版运行：list 里正常显示，resume 能接着跑', () => {
  const id = newRunId();
  const repo = makeRepo();
  cpSync(join(import.meta.dirname, '..', 'fixtures', 'legacy', 'at-brief'), runDir(id), { recursive: true });
  const f = join(runDir(id), 'state.json');
  writeFileSync(f, readFileSync(f, 'utf8').replaceAll('<RUN>', id).replaceAll('<REPO>', repo).replaceAll('<WORKTREE>', join(HOME, 'worktrees', `legacy-${id}`))
    .replaceAll('<BASE>', spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim()));
  assert.match(gavel(['list']).out, new RegExp(`${id} {2}创意 {2}`));
  useFakeWith(passOnly);
  const r = gavel(['resume', id], 'y\ny\ny\ny\ny\nn\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /当前阶段：创意[\s\S]*待确认：方向简报[\s\S]*待确认：两份方案/);
});

test('某次运行的模板副本坏了：list 里单独标出来，其他运行照常显示', () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  gavel(['run', '--template', 'quick', repo, '好的运行'], 'y\ny\nn\n');
  const bad = gavel(['run', '--template', 'quick', repo, '坏的运行'], '');
  assert.equal(bad.code, 3);
  const id = runs().sort().at(-1)!;
  rmSync(join(runDir(id), 'template'), { recursive: true });
  const out = gavel(['list']).out;
  assert.match(out, new RegExp(`${id} {2}无法读取 {2}`));
  assert.match(out, /完成 {2}gavel-test-repo-\S+ {2}好的运行/);
});

test('--param 和 --budget：传给流程；终端里会显示叫你的原因', () => {
  cpSync(join(import.meta.dirname, '..', 'fixtures', 'templates', 'checked'), join(USER_TEMPLATES, 'checked'), { recursive: true });
  const repo = makeRepo();
  useFakeWith(passOnly);
  // 检查命令永远失败、上限 2 轮：两次「只允许这一次」，到上限后叫人，选「仍然继续」并跳过原因，最后不合并
  const r = gavel(['run', '--template', 'checked', '--param', 'check_command=exit 7', '--budget', '3', repo, '需求'], 'o\no\ny\n0\nn\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /允许「检查」执行这条命令吗？[\s\S]*exit 7/);
  assert.match(r.out, /需要确认的原因：已循环 2 轮，达到上限 2 轮。检查未通过（退出码 7）/);
  assert.match(r.out, /原因（留给以后的统计）/);
  assert.match(gavel(['run', '--budget', 'abc', repo, '需求']).out, /--budget 后面写一个大于 0 的数字/);
  assert.match(gavel(['run', '--template', 'checked', '--param', 'nope=1', repo, '需求']).out, /模板里没有参数 nope/);
});

test('在一个还不是仓库的文件夹里跑：先说缺什么；加上 --init 就替你建好再跑', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gavel-test-plain-'));
  writeFileSync(join(dir, 'notes.txt'), '已有的文件\n');
  useFakeWith(passOnly);
  const no = gavel(['run', '--template', 'quick', dir, '需求'], '');
  assert.equal(no.code, 3);
  assert.match(no.out, /不是 git 仓库[\s\S]*加上 --init/);
  assert.ok(!existsSync(join(dir, '.git')), '没说 --init 就不该动这个文件夹');

  const yes = gavel(['run', '--init', '--template', 'quick', dir, '需求'], 'y\ny\nn\n');
  assert.equal(yes.code, 0, yes.out);
  assert.ok(existsSync(join(dir, '.git')));
  assert.match(yes.out, /待确认：主笔产出/);
});

test('新写法：需求直接跟在 gavel 后面，仓库用 -C 或当前目录；-m 的角色可以写中文名', () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const r = gavel(['-C', repo, '-t', 'quick', '-m', '主笔=codex', '把问候语改成你好'], 'y\ny\nn\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /待确认：主笔产出[\s\S]*待确认：复核结论/);
  assert.equal(readCalls(script)[0].agent, 'codex');
});

test('-y：能自动定的自动定，复核没过自动退回；到了合并这种必须由人定的地方停下，状态 2', () => {
  const repo = makeRepo();
  const script = useFakeWith((rs) => rs);
  const r = gavel(['-C', repo, '-t', 'quick', '-y', '把问候语改成你好']);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /自动退回修复[\s\S]*停在「合并到仓库当前分支 main？」：这一步需要你来决定/);
  // 主笔、复核（不过）、主笔修、复核（过）
  assert.equal(readCalls(script).length, 4);

  // status 把它列在待确认里；--json 给机器读
  const status = gavel(['status']);
  assert.match(status.out, /待确认\n.*合并/);
  const rows = JSON.parse(gavel(['status', '--json']).out);
  const row = rows.find((x: any) => x.repo === repo);
  assert.deepEqual([row.state, row.stage, row.template], ['waiting', '合并', 'quick']);
  // show 看得到每一步和决定记录
  const show = gavel(['show', row.id]);
  assert.match(show.out, /待确认[\s\S]*步骤[\s\S]*主笔　claude[\s\S]*决定记录[\s\S]*send-back/);
});

test('models、usage、帮助', () => {
  const models = JSON.parse(gavel(['models', '--json']).out);
  assert.deepEqual(models.slice(0, 3).map((m: any) => [m.name, m.kind]), [['claude', 'subscription'], ['codex', 'subscription'], ['gemini', 'subscription']]);
  assert.match(gavel(['usage']).out, /还没有额度数据|claude|codex/);
  assert.match(gavel(['--help']).out, /gavel \[需求\][\s\S]*-y, --yes/);
});
