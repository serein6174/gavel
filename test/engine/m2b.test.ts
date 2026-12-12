// M2b：跑命令、自动通过 / 出状况才叫人、预算上限、对你匿名、原因标签。
import './env.ts';
import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRun, drive } from '../../src/engine/driver.ts';
import { USER_TEMPLATES } from '../../src/paths.ts';
import { loadSettings, saveSettings } from '../../src/settings.ts';
import { createGitWorkspace, openWorkspace } from '../../src/workspace.ts';
import { finalAttempt, loadRun, outputFile } from '../../src/state.ts';
import { makeRepo, readCalls, useFake, useFakeWith, type FakeResponse } from './helpers.ts';
import { ScriptedDesk, type ScriptedAnswer } from './scripted-desk.ts';

cpSync(join(import.meta.dirname, '..', 'fixtures', 'templates', 'checked'), join(USER_TEMPLATES, 'checked'), { recursive: true });

const passOnly = (rs: FakeResponse[]) => rs.filter((r) => !(r.when === '你是复核工程师' && r.times === 1));
const Y = (title: string): ScriptedAnswer => ({ title, answer: { key: 'y' } });
const N = (title: string): ScriptedAnswer => ({ title, answer: { key: 'n' } });
const acts = (run: { decisions: { stage: string; action: string; auto?: boolean }[] }) => run.decisions.map((d) => `${d.stage}:${d.action}${d.auto ? '(自动)' : ''}`);

test('检查不过自动打回，修好后一路自动走到合并：只有允许命令和合并两处叫人', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '加一个问候函数', 'checked');
  assert.equal(run.params.check_command, 'grep -q 修订 greet.js');
  const desk = new ScriptedDesk({ answers: [Y('允许「检查」执行这条命令吗？'), N('合并到仓库')] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.match(desk.cards[0].title, /允许「检查」执行这条命令吗/);

  assert.deepEqual(acts(run), [
    'exec:approve(自动)', 'check:command-allowed', 'check:send-back(自动)',
    'exec:approve(自动)', 'check:accept(自动)', 'verify:accept(自动)', 'merge:finish',
  ]);
  const calls = readCalls(script);
  assert.equal(calls.length, 3, '主笔、修复、复核各一次；检查不经过模型');
  assert.ok(calls[1].resume, '修复时续接主笔的会话');
  assert.match(calls[1].prompt, /命令 `grep -q 修订 greet\.js` 没有通过（退出码 1）/);
  assert.match(calls[2].prompt, /## 检查的结果\n# 检查：通过/);
  assert.equal(run.loops.fix.iter, 2);
  assert.ok(desk.notices.some((n) => n.text === '「检查」没有通过，已自动打回修复'));

  // 允许过的命令记住了：同一个仓库再跑不再问
  assert.equal((await loadSettings()).allowedCommands?.length, 1);
  useFakeWith(passOnly);
  const again = await createRun(repo, '再来一次', 'checked');
  const desk2 = new ScriptedDesk({ answers: [N('合并到仓库')] });
  await drive(again, desk2);
  assert.ok(desk2.exhausted && again.done);
});

test('到了循环上限必须叫人，并说明原因；可以带着原因忽略', async () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'checked', {}, { params: { check_command: 'echo 坏了; exit 3' } });
  const desk = new ScriptedDesk({ answers: [
    { title: '允许「检查」执行这条命令吗', answer: { key: 'o' } },
    { title: '允许「检查」执行这条命令吗', answer: { key: 'o' } },
    { title: '检查没有通过', answer: { key: 'y', reason: '环境问题' } },
    N('合并到仓库'),
  ] });
  const seen: (string | undefined)[] = [];
  const first = desk.decide.bind(desk);
  desk.decide = async (s, card) => { seen.push(card.why); return first(s, card); };
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.match(seen[2]!, /已经循环 2 轮，到了上限 2 轮。检查没有通过（退出码 3）/);
  assert.deepEqual(desk.cards[2].actions.slice(0, 2), ['仍然继续（忽略失败）', '打回主笔修复（已循环 2 轮）']);
  assert.equal(run.decisions.find((d) => d.stage === 'check' && d.action === 'accept')?.reason, '环境问题');
  assert.match(readFileSync(outputFile(run, finalAttempt(run, 'check')!, 'report'), 'utf8'), /退出码 3[\s\S]*坏了/);
  assert.equal((await loadSettings()).allowedCommands?.length ?? 0, 1, '「只允许这一次」不记住');
});

test('出状况才叫人：复核没通过时出卡并说明原因，通过时不出卡', async () => {
  const repo = makeRepo();
  useFake('default');
  const run = await createRun(repo, '需求', 'checked', {}, { params: { check_command: 'true' } });
  const desk = new ScriptedDesk({ answers: [
    { title: '允许「检查」执行这条命令吗', answer: { key: 'o' } },
    { title: '复核结论', answer: { key: 'f', issues: ['补一个覆盖 greet 的测试'], text: '' } },
    { title: '允许「检查」执行这条命令吗', answer: { key: 'o' } },
    N('合并到仓库'),
  ] });
  const seen: (string | undefined)[] = [];
  const first = desk.decide.bind(desk);
  desk.decide = async (s, card) => { seen.push(card.why); return first(s, card); };
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.equal(seen[1], '复核没有通过：AC2 没有满足。');
  assert.deepEqual(acts(run).filter((x) => x.startsWith('verify')), ['verify:send-back', 'verify:accept(自动)']);
});

test('不同意执行命令：运行暂停，之后继续时再问一次', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'checked', {}, { params: { check_command: 'rm -rf build' } });
  const desk = new ScriptedDesk({ answers: [N('允许「检查」执行这条命令吗')] });
  await drive(run, desk);
  assert.equal(run.done, false);
  assert.ok(desk.notices.some((n) => n.level === 'warn' && n.text.includes('运行已暂停')));
  assert.equal(run.nodes.check.attempts[0].status, 'interrupted');
  assert.equal(readCalls(script).length, 1);

  const desk2 = new ScriptedDesk({ answers: [N('允许「检查」执行这条命令吗')] });
  await drive(await loadRun(run.id), desk2);
  assert.ok(desk2.exhausted);
  assert.equal(readCalls(script).length, 1, '主笔不重跑');
});

test('花费到了预算上限：停下来问；追加后继续', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'checked', {}, { params: { check_command: 'true' }, budgetUsd: 1 });
  assert.equal(run.budgetUsd, 1);
  run.costUsd = 1.5;
  const desk = new ScriptedDesk({ answers: [N('到了预算上限 $1.00')] });
  await drive(run, desk);
  assert.equal(run.done, false);
  assert.equal(readCalls(script).length, 0, '超了预算，一次模型都不该调');

  const back = await loadRun(run.id);
  const desk2 = new ScriptedDesk({ answers: [Y('到了预算上限 $1.00'), { title: '允许「检查」', answer: { key: 'o' } }, N('合并到仓库')] });
  await drive(back, desk2);
  assert.ok(desk2.exhausted && back.done);
  assert.equal(back.budgetUsd, 2);
  assert.deepEqual(desk2.cards[0].actions, ['追加 $1.00，继续', '先停在这里']);

  const fromTemplate = await createRun(repo, '需求', 'checked');
  assert.equal(fromTemplate.budgetUsd, 5, '没单独给预算时用模板里写的');
});

test('参数：缺了必填的、给了模板里没有的，都在新建时报错', async () => {
  const repo = makeRepo();
  await assert.rejects(createRun(repo, '需求', 'checked', {}, { params: { nope: 'x' } }), /模板里没有参数 nope/);
  const ok = await createRun(repo, '需求', 'quick');
  assert.deepEqual(ok.params, { request: '需求' });
});

test('对你匿名：字母和角色的对应是打乱的，拍板前不显示模型，定了再揭晓', async () => {
  const repo = makeRepo();
  const script = useFake('default');
  const saved = Math.random;
  Math.random = () => 0.9;
  try {
    const run = await createRun(repo, '加一个问候函数');
    const desk = new ScriptedDesk({ chat: [null], answers: [
      Y('方向简报'),
      { title: '两份方案', answer: { key: 'nb', reason: '太复杂' } },
    ] });
    await assert.rejects(drive(run, desk), /答案脚本用完了/);
    assert.deepEqual(desk.cards[1].artifacts.map((a) => a.label), ['方案 A', '方案 B']);
    // 0.9 会把两个角色对调：A 是第二个角色（codex）出的
    const plan = finalAttempt(run, 'plan')!;
    assert.deepEqual(Object.keys(plan.outputs), ['A']);
    assert.match(readFileSync(outputFile(run, plan, 'A'), 'utf8'), /方案（codex）/);
    assert.deepEqual(desk.notices.filter((n) => n.text.startsWith('揭晓')).map((n) => n.text), ['揭晓：方案 A 是 codex']);
    const reject = run.decisions.find((d) => d.action === 'reject-B')!;
    assert.equal(reject.reason, '太复杂');
    assert.equal(reject.note, 'planner_a=claude', '决策记录里留着被否掉的是谁，供以后统计');
    assert.equal(readCalls(script).filter((c) => c.system.includes('独立出一份实施方案')).length, 2);
  } finally {
    Math.random = saved;
  }
});

test('命令超时：按时返回，连它起的子进程一起杀掉', async () => {
  const ws = openWorkspace(await createGitWorkspace(makeRepo(), 'timeout'));
  await ws.ensure();
  const t0 = Date.now();
  const r = await ws.exec('sleep 30; echo 不该出现', 500);
  assert.equal(r.code, 124);
  assert.ok(Date.now() - t0 < 3000, `超时 0.5 秒，却等了 ${Date.now() - t0} 毫秒`);
  assert.match(r.output, /超过 1 秒|已终止/);
});

test('命令没能跑起来（找不到命令）：不打回给模型，直接叫人', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'checked', {}, { params: { check_command: 'no-such-command-xyz' } });
  const desk = new ScriptedDesk({ answers: [{ title: '允许「检查」', answer: { key: 'o' } }, { title: '检查没有通过', answer: { key: 'y' } }, N('合并到仓库')] });
  const seen: (string | undefined)[] = [];
  const first = desk.decide.bind(desk);
  desk.decide = async (s, card) => { seen.push(card.why); return first(s, card); };
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.match(seen[1]!, /没能正常跑起来（找不到命令，退出码 127）/);
  assert.equal(readCalls(script).filter((c) => c.system.startsWith('你是主笔工程师')).length, 1, '环境问题不该让主笔再跑一轮');
});

test('空命令不能当成通过：新建时就拦住', async () => {
  const repo = makeRepo();
  await assert.rejects(createRun(repo, '需求', 'checked', {}, { params: { check_command: '   ' } }), /「检查」要执行的命令是空的/);
});

test('点「以后不再问」时，不会把等卡片期间别处改的设置盖掉', async () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'checked', {}, { params: { check_command: 'true # 设置' } });
  const desk = new ScriptedDesk({ answers: [Y('允许「检查」'), N('合并到仓库')] });
  const first = desk.decide.bind(desk);
  desk.decide = async (s, card) => {
    if (card.title.includes('允许')) await saveSettings({ ...(await loadSettings()), claudePath: '/new/claude' });
    return first(s, card);
  };
  await drive(run, desk);
  const after = await loadSettings();
  assert.equal(after.claudePath, '/new/claude');
  await saveSettings({ ...after, claudePath: undefined });
});

test('预算到了也不拦合并这种不花钱的步骤', async () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'quick', {}, { budgetUsd: 1 });
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), N('合并到仓库')] });
  const first = desk.decide.bind(desk);
  // 复核拍板时把花费记到超过预算：下一步是合并，不该出预算卡
  desk.decide = async (s, card) => { if (card.title.includes('复核')) run.costUsd = 2; return first(s, card); };
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.equal((await createRun(repo, '需求', 'checked', {}, { budgetUsd: 0 })).budgetUsd, undefined, '明确给 0 表示不限，不回落到模板里写的上限');
});

test('匿名的并行积木：进度里不出现模型名和产出内容', async () => {
  const repo = makeRepo();
  useFake('default');
  const run = await createRun(repo, '加一个问候函数');
  const desk = new ScriptedDesk({ chat: [null], answers: [Y('方向简报')] });
  const progress: string[] = [];
  desk.progress = ((_s: unknown, ev: { label: string; text: string }) => { progress.push(`${ev.label}｜${ev.text}`); }) as any;
  await assert.rejects(drive(run, desk), /答案脚本用完了/);
  const plan = progress.filter((p) => p.startsWith('plan') || p.startsWith('规划'));
  assert.deepEqual(plan, ['plan｜2 个模型各自在出方案（匿名，过程不显示）']);
});

test('自动档下，修复轮什么都没改也算状况', async () => {
  const repo = makeRepo();
  // 修复时不写任何文件
  useFakeWith((rs) => rs.map((r) => (r.when === '请逐条修复' ? { ...r, writes: undefined } : r)));
  const dir = join(USER_TEMPLATES, 'checked-issue');
  cpSync(join(USER_TEMPLATES, 'checked'), dir, { recursive: true });
  const f = join(dir, 'template.yaml');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(f, readFileSync(f, 'utf8').replace('output: { type: changeset }\n        gate: auto', 'output: { type: changeset }\n        gate: on-issue'));
  const run = await createRun(repo, '需求', 'checked-issue');
  const desk = new ScriptedDesk({ answers: [{ title: '允许「检查」', answer: { key: 'o' } }, Y('主笔产出')] });
  const seen: (string | undefined)[] = [];
  const first = desk.decide.bind(desk);
  desk.decide = async (s, card) => { seen.push(card.why); return first(s, card); };
  await assert.rejects(drive(run, desk), /答案脚本用完了/);
  assert.equal(seen[1], '主笔这一轮没有产生任何改动');
});
