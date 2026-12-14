// 模板引擎自身的行为：换模板不改代码、回退与作废、中断续跑、异常输入。
import './env.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRun, drive } from '../../src/engine/driver.ts';
import { USER_TEMPLATES } from '../../src/paths.ts';
import { finalAttempt, loadRun, outputFile } from '../../src/state.ts';
import { runDir } from '../../src/store.ts';
import { makeRepo, readCalls, useFake, useFakeWith, type FakeResponse } from './helpers.ts';
import { ScriptedDesk, type ScriptedAnswer } from './scripted-desk.ts';

Math.random = () => 0.1;

// 测试用模板放进用户模板目录，和真实用法一样按编号取
cpSync(join(import.meta.dirname, '..', 'fixtures', 'templates', 'three-planners'), join(USER_TEMPLATES, 'three-planners'), { recursive: true });

const passOnly = (rs: FakeResponse[]) => rs.filter((r) => !(r.when === '你是复核工程师' && r.times === 1));
const Y = (title: string): ScriptedAnswer => ({ title, answer: { key: 'y' } });

test('小改动模板：主笔 → 复核 → 合并', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '把问候语改成你好', 'quick');
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), Y('合并到仓库')] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  const calls = readCalls(script);
  assert.equal(calls.length, 2);
  assert.match(calls[0].prompt, /^## 需求\n把问候语改成你好\n\n没有单独的实施方案/);
  assert.match(calls[1].prompt, /## 需求\n把问候语改成你好\n\n## 主笔的执行日志\n/);
  assert.ok(existsSync(join(repo, 'greet.js')), '选了合并，改动应该进了仓库');
  assert.deepEqual(run.decisions.map((d) => [d.stage, d.action]), [['exec', 'approve'], ['verify', 'accept'], ['merge', 'merged']]);
});

const three = (rs: FakeResponse[]) => passOnly(rs).map((r) => {
  if (r.when === '独立出一份实施方案') return { ...r, text: '# 一份方案\n- S1' };
  if (r.when === '你是方案评审') return { ...r, structured: { ...r.structured, scores: [{ criterion: '需求覆盖', jia: 8, yi: 7, bing: 6, note: '甲更完整' }] } };
  return r;
});

test('三规划者、跳过创意：不改引擎代码，只换模板', async () => {
  const repo = makeRepo();
  const script = useFakeWith(three);
  const run = await createRun(repo, '加一个问候函数', 'three-planners');
  const desk = new ScriptedDesk({ answers: [
    { title: '三份方案', answer: { key: 'nb' } },
    Y('三份方案'), Y('定稿方案'), Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } },
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);

  assert.deepEqual(desk.cards[0].actions, ['全部交给评审', '淘汰 A', '淘汰 B', '淘汰 C', '附意见，三份全部重新生成']);
  assert.equal(desk.cards[0].artifacts.length, 3);
  assert.deepEqual(desk.cards[1].actions.slice(0, 3), ['全部交给评审', '淘汰 A，保留 C', '淘汰 C，保留 A']);

  const calls = readCalls(script);
  const plans = calls.slice(0, 3);
  assert.ok(plans.every((c) => c.prompt === plans[0].prompt && c.resume === null), '三个规划者拿到的提示词必须完全相同，且各开新会话');
  assert.match(plans[0].prompt, /^下面是已定稿的需求。/);

  const judge = calls[3];
  assert.match(judge.system, /^你是方案评审。两份方案/);
  assert.equal((judge.prompt.match(/^## 方案[甲乙丙]$/gm) ?? []).length, 2, '淘汰 B 之后只比较两份');
  assert.ok(!/claude|codex|方案 [ABC]/.test(judge.prompt), '评审不该看到模型名和候选的原名');
});

test('三规划者：三份全部交给评审时，评分表多一列', async () => {
  const repo = makeRepo();
  const script = useFakeWith(three);
  const run = await createRun(repo, '加一个问候函数', 'three-planners');
  const desk = new ScriptedDesk({ answers: [Y('三份方案'), { title: '定稿方案', answer: { key: 'uc' } }, Y('定稿方案'), Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } }] });
  await drive(run, desk);
  const judge = readCalls(script)[3];
  assert.match(judge.prompt, /推荐（甲 \/ 乙 \/ 丙 \/ 合并）/);
  assert.match(judge.prompt, /取三份之长/);
  const report = readFileSync(outputFile(run, finalAttempt(run, 'review')!, 'report'), 'utf8');
  assert.match(report, /\| 维度 \| 甲 \| 乙 \| 丙 \| 说明 \|/);
  assert.match(report, /\| 需求覆盖 \| 8 \| 7 \| 6 \| 甲更完整 \|/);
  assert.ok(desk.cards[1].actions.includes('不采纳评审结果，直接采用方案 C 原文'));
  assert.equal(readFileSync(outputFile(run, finalAttempt(run, 'review')!, 'main'), 'utf8'), '# 一份方案\n- S1');
});

test('从复核回退到规划：主笔从基线重新来，不续接会话', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '加一个问候函数');
  const desk = new ScriptedDesk({ chat: [null], answers: [
    Y('方向简报'), Y('两份方案'), Y('定稿方案'), Y('主笔产出'),
    { title: '复核结论', answer: { key: 'b', stage: 'plan' } },
    Y('两份方案'), Y('定稿方案'), Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } },
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  const execs = readCalls(script).filter((c) => c.system.startsWith('你是主笔工程师'));
  assert.equal(execs.length, 2);
  assert.equal(execs[1].resume, null);
  const events = readFileSync(join(runDir(run.id), 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.filter((e) => e.type === 'reopen').map((e) => e.stage), ['plan']);
  // 工作区只留下最后一轮的提交：基线之上一个提交
  assert.equal(execFileSync('git', ['rev-list', '--count', `${run.workspace.baseSha}..HEAD`], { cwd: run.workspace.path }).toString().trim(), '1');
});

test('主笔运行中被打断后续跑', async () => {
  const repo = makeRepo();
  useFakeWith((rs) => passOnly(rs).flatMap((r) => (r.when === '你是主笔工程师'
    ? [{ ...r, times: 1, writes: { 'half.txt': '写到一半' }, fail: '进程被杀' }, r]
    : [r])));
  const run = await createRun(repo, '加一个问候函数', 'quick');
  await assert.rejects(drive(run, new ScriptedDesk({ answers: [] })), /进程被杀/);
  assert.ok(existsSync(join(run.workspace.path, 'half.txt')));

  const again = await loadRun(run.id);
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } }] });
  await drive(again, desk);
  assert.ok(desk.exhausted && again.done);
  assert.deepEqual(again.nodes.exec.attempts.map((a) => a.status), ['interrupted', 'done']);
  assert.ok(!existsSync(join(again.workspace.path, 'half.txt')), '上次的半成品应该被清掉');
});

test('把简报编辑成空文件：不算数，保留原来的版本', async () => {
  const repo = makeRepo();
  useFake('default');
  const run = await createRun(repo, '加一个问候函数');
  const desk = new ScriptedDesk({ chat: [null], answers: [
    { title: '方向简报', answer: { key: 'e' }, write: '  \n' },
    { title: '方向简报', answer: { key: 'e' }, write: '# 改过\n' },
    Y('方向简报'),
  ] });
  // 答案用完后规划的卡片会让脚本拍板台报错，正好停在那里
  await assert.rejects(drive(run, desk), /答案脚本用完了/);
  assert.deepEqual(desk.notices.filter((n) => n.level === 'warn').map((n) => n.text), ['编辑后的内容为空，已保留原版本']);
  assert.equal(readFileSync(outputFile(run, finalAttempt(run, 'brief')!, 'main'), 'utf8'), '# 改过\n');
  assert.deepEqual(run.nodes.brief.attempts.map((a) => a.by), ['ideator', 'human']);
});

test('仓库有未提交改动时合并不了：不算完成，处理后可以再来', async () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const run = await createRun(repo, '加一个问候函数', 'quick');
  writeFileSync(join(repo, 'dirty.txt'), 'x');
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), Y('合并到仓库')] });
  await drive(run, desk);
  assert.equal(run.done, false);
  assert.ok(desk.notices.some((n) => n.level === 'error' && n.text.includes('未提交的改动')));

  execFileSync('git', ['clean', '-fd'], { cwd: repo });
  const desk2 = new ScriptedDesk({ answers: [Y('合并到仓库')] });
  await drive(await loadRun(run.id), desk2);
  assert.ok(desk2.exhausted, '再来时应该直接回到合并这张卡，不重跑前面的积木');
  assert.ok(existsSync(join(repo, 'greet.js')));
});

test('同一次运行不能同时被驱动两次', async () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const run = await createRun(repo, '加一个问候函数', 'quick');
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } }] });
  const first = desk.decide.bind(desk);
  desk.decide = async (s, card) => { await hold; return first(s, card); };
  const running = drive(run, desk);
  await new Promise((r) => setTimeout(r, 200));
  await assert.rejects(drive(await loadRun(run.id), new ScriptedDesk({ answers: [] })), /正在另一个窗口或终端里进行/);
  release();
  await running;
  assert.ok(run.done);
});

test('新建运行失败时不留下任何东西', async () => {
  const repo = makeRepo();
  const before = existsSync(join(process.env.GAVEL_HOME!, 'runs')) ? execFileSync('ls', [join(process.env.GAVEL_HOME!, 'runs')]).toString() : '';
  await assert.rejects(createRun(repo, '需求', 'no-such'), /没有名为 no-such 的模板/);
  await assert.rejects(createRun(repo, '  ', 'quick'), /需求不能为空/);
  await assert.rejects(createRun('/tmp', '需求', 'quick'), /不是 git 仓库/);
  await assert.rejects(createRun(repo, '需求', 'quick', { reviewer: 'gpt' }), /未知的模型 gpt/);
  const after = existsSync(join(process.env.GAVEL_HOME!, 'runs')) ? execFileSync('ls', [join(process.env.GAVEL_HOME!, 'runs')]).toString() : '';
  assert.equal(after, before);
});

test('主笔和复核选了同一个模型：给出警告，照常开始', async () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const run = await createRun(repo, '加一个问候函数', 'quick', { reviewer: 'claude' });
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } }] });
  await drive(run, desk);
  assert.ok(run.done);
  assert.equal(desk.notices[0].text, '注意：复核与主笔是同一个模型');
});

test('复核设成只读：仍然在工作区里看改动，不是在原仓库里', async () => {
  const dir = join(USER_TEMPLATES, 'quick-readonly');
  cpSync(join(import.meta.dirname, '..', '..', 'templates', 'quick'), dir, { recursive: true });
  const f = join(dir, 'template.yaml');
  writeFileSync(f, readFileSync(f, 'utf8').replace('access: read+run', 'access: read'));
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'quick-readonly');
  await drive(run, new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } }] }));
  const verify = readCalls(script)[1];
  assert.equal(verify.access, 'read');
  assert.equal(verify.cwd, run.workspace.path);
});

test('空的修改意见、空的打回：不算数，不会让主笔从头重来', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'quick');
  const desk = new ScriptedDesk({ answers: [
    { title: '主笔产出', answer: { key: 'r', text: '  ' } },
    Y('主笔产出'),
    { title: '复核结论', answer: { key: 'f', issues: [], text: '' } },
    Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } },
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.equal(readCalls(script).length, 2, '主笔和复核各只跑一次');
  assert.deepEqual(desk.notices.filter((n) => n.level === 'warn').map((n) => n.text), ['未填写修改意见，未重新运行', '未选择要修复的问题，也未填写补充意见，未退回']);
  assert.equal(run.loops.fix.iter, 1);
});

test('复核开始前，工作区对齐到要复核的版本', async () => {
  const repo = makeRepo();
  useFakeWith(passOnly);
  const run = await createRun(repo, '需求', 'quick');
  const desk = new ScriptedDesk({ answers: [Y('主笔产出')] });
  const first = desk.decide.bind(desk);
  // 在主笔定稿之后、复核开始之前，往工作区里塞一个多余的提交和一个没跟踪的文件
  desk.decide = async (s, card) => {
    const a = await first(s, card);
    writeFileSync(join(run.workspace.path, 'stray.txt'), 'x');
    execFileSync('git', ['add', '-A'], { cwd: run.workspace.path });
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '-m', 'stray'], { cwd: run.workspace.path });
    writeFileSync(join(run.workspace.path, 'untracked.txt'), 'x');
    return a;
  };
  await assert.rejects(drive(run, desk), /答案脚本用完了/);
  assert.ok(!existsSync(join(run.workspace.path, 'stray.txt')) && !existsSync(join(run.workspace.path, 'untracked.txt')));
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: run.workspace.path }).toString().trim(), finalAttempt(run, 'exec')!.outputs.main.hash);
});

test('运行级拍板预设可跨重载，并将成果留在工作区', async () => {
  const repo = makeRepo();
  const script = useFakeWith(passOnly);
  const created = await createRun(repo, '加一个问候函数', 'default', {}, {
    decisionsByStage: { brief: 'auto', plan: 'auto', review: 'auto', exec: 'on-issue', verify: 'auto', merge: 'finish' },
  });
  const run = await loadRun(created.id);
  const desk = new ScriptedDesk({ answers: [] });
  await drive(run, desk);
  assert.ok(run.done);
  assert.equal(desk.cards.length, 0);
  assert.match(readCalls(script)[0].prompt, /加一个问候函数/);
  assert.deepEqual(run.decisions.map((d) => [d.stage, d.action, d.auto]), [
    ['brief', 'approve', true], ['plan', 'approve', true], ['review', 'approve', true],
    ['exec', 'approve', true], ['verify', 'accept', true], ['merge', 'finish', true],
  ]);
  assert.ok(existsSync(join(run.workspace.path, 'greet.js')));
  assert.ok(!existsSync(join(repo, 'greet.js')));
});
