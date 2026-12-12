#!/usr/bin/env node
import { existsSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { killAll } from './agents.ts';
import { createRun, drive } from './engine/driver.ts';
import { currentStage, runTemplate } from './engine/status.ts';
import { convertLegacy } from './legacy.ts';
import { codePack } from './packs/code/index.ts';
import { applySettings, loadSettings, rolesFor } from './settings.ts';
import { listRuns, loadRun, setLegacyConverter, type RunV2 } from './state.ts';
import { HOME } from './store.ts';
import { listTemplates, loadTemplate, templateDir } from './template/load.ts';
import { order } from './template/validate.ts';
import { TerminalDesk } from './terminal-desk.ts';
import { addTodo, listTodos, removeTodo, updateTodo, type Todo } from './todos.ts';
import { initWorkspace, inspectWorkspace } from './workspace.ts';
import { repoRoot } from './git.ts';
import { askMultiline, c } from './ui.ts';

const USAGE = `用法：
  gavel run [选项] <仓库路径> [需求]   新建一次运行（需求不写则交互输入）；写文档的流程这里给文件夹路径
      --template <编号>               用哪个流程模板，默认 default
      --role <角色>=<模型>            指定某个角色用哪个模型，可以写多次
      --param <参数>=<值>             模板里除需求之外的参数，可以写多次
      --budget <美元>                 花费上限，到了会停下来问
      --init                          文件夹不存在、不是 git 仓库或没有提交时，替你建好（git init + 初始提交）
  gavel resume [运行id]               继续某次运行（默认最近一次未完成的）
  gavel list                          列出所有运行
  gavel todo add <仓库路径> <内容>     记一条待办（--template <编号> 指定建议的流程）
  gavel todo list                     列出待办和它们的进展
  gavel todo run <待办编号>            用待办的内容新建一次运行（--template、--role、--param、--budget 同 run）
  gavel todo rm <待办编号>             删掉一条待办
  gavel templates                     列出可用的流程模板
  gavel template check <目录>         检查一份流程模板写得对不对

数据目录：${HOME}（可用 GAVEL_HOME 覆盖）
自己的模板放在：${HOME}/templates/<编号>/template.yaml`;

async function cmdRun(args: string[], todo?: Todo) {
  let template = 'default';
  const roles: Record<string, string> = {};
  const params: Record<string, string> = {};
  let budgetUsd: number | undefined;
  let init = false;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--template') template = args[++i] ?? '';
    else if (args[i] === '--role') {
      const [k, v] = (args[++i] ?? '').split('=');
      if (!k || !v) throw new Error('--role 的写法是 <角色>=<模型>，比如 --role reviewer=codex');
      roles[k] = v;
    } else if (args[i] === '--param') {
      const [k, ...v] = (args[++i] ?? '').split('=');
      if (!k || !v.length) throw new Error('--param 的写法是 <参数>=<值>，比如 --param test_command="npm test"');
      params[k] = v.join('=');
    } else if (args[i] === '--budget') {
      budgetUsd = Number(args[++i]);
      if (!(budgetUsd > 0)) throw new Error('--budget 后面写一个大于 0 的数字（美元）');
    } else if (args[i] === '--init') init = true;
    else rest.push(args[i]);
  }
  // 跑待办：仓库和需求都来自待办，流程没指定就用待办建议的
  if (todo && !args.includes('--template')) template = todo.templateId ?? 'quick';
  const [repoArg, ...reqParts] = todo ? [todo.repo, todo.text] : rest;
  if (!repoArg) throw new Error(USAGE);
  const request = reqParts.join(' ').trim() || (await askMultiline('你想在这个仓库里做什么？'));
  // 这个地方还不能直接用（文件夹不存在、不是仓库、没有提交）：说清楚缺什么；加了 --init 就替你建好
  const tdir = templateDir(template);
  if (tdir) {
    const kind = (await loadTemplate(tdir, codePack)).pack.workspace;
    const need = await inspectWorkspace(repoArg, kind);
    if (!need.ok) {
      if (!init) throw new Error(`${need.message.split('\n')[0]}\n加上 --init，Gavel 会替你建好。`);
      await initWorkspace(repoArg, kind);
    }
  }
  // 上次记住的模型选择里，模板现在已经没有的角色不带上
  const dir = templateDir(template);
  const known = dir ? Object.keys((await loadTemplate(dir, codePack)).roles) : [];
  const remembered = Object.fromEntries(Object.entries(rolesFor(await loadSettings(), template)).filter(([k]) => known.includes(k)));
  const run = await createRun(repoArg, request, template, { ...remembered, ...roles }, { params, budgetUsd });
  const w = run.workspace;
  if (todo) await updateTodo(todo.id, { runId: run.id });
  console.log(c.dim(`运行 ${run.id}　模板 ${template}　仓库 ${w.repo}　基线 ${w.baseBranch}@${w.baseSha.slice(0, 8)}`));
  await drive(run, new TerminalDesk());
}

const isRun = (r: RunV2 | { id: string; error: string }): r is RunV2 => !('error' in r);

async function cmdResume(id?: string) {
  const run = id ? await loadRun(id) : (await listRuns()).filter(isRun).filter((r) => !r.done).at(-1);
  if (!run) throw new Error('没有未完成的运行');
  const at = currentStage(run, await runTemplate(run));
  console.log(c.dim(`继续运行 ${run.id}，当前阶段：${at?.name ?? '完成'}`));
  await drive(run, new TerminalDesk());
}

async function cmdList() {
  for (const r of await listRuns()) {
    if (!isRun(r)) { console.log(`${r.id}  ${c.red('无法读取')}  ${r.error.split('\n')[0]}`); continue; }
    let at;
    try { at = currentStage(r, await runTemplate(r)); } catch (e: any) { console.log(`${r.id}  ${c.red('无法读取')}  ${String(e?.message ?? e).split('\n')[0]}`); continue; }
    console.log(`${r.id}  ${at ? at.name : c.green('完成')}  ${basename(r.workspace.repo)}  ${(r.params.request ?? '').split('\n')[0].slice(0, 50)}`);
  }
}

// 待办的进展看它对应的那次运行
async function todoStatus(t: Todo): Promise<string> {
  if (!t.runId) return '未开始';
  try {
    const run = await loadRun(t.runId);
    const at = currentStage(run, await runTemplate(run));
    return at ? `进行中（${at.name}）` : '已完成';
  } catch { return '运行已不在'; }
}

async function cmdTodo(sub: string | undefined, args: string[]) {
  if (sub === 'add') {
    const i = args.indexOf('--template');
    const templateId = i >= 0 ? args.splice(i, 2)[1] : undefined;
    const [repoArg, ...text] = args;
    if (!repoArg || !text.length) throw new Error(USAGE);
    // 写代码的待办在仓库里做，写文档的在文件夹里做：只要求是个存在的文件夹，是仓库就取根目录
    const dir = resolve(repoArg);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`不是一个文件夹：${repoArg}`);
    const repo = await repoRoot(dir).catch(() => dir);
    const t = await addTodo({ text: text.join(' '), repo, templateId });
    console.log(c.green(`已记下：${t.id}`));
  } else if (sub === 'list') {
    for (const t of await listTodos()) console.log(`${t.id}  ${await todoStatus(t)}  ${basename(t.repo)}  ${t.text.split('\n')[0].slice(0, 60)}`);
  } else if (sub === 'run') {
    const t = (await listTodos()).find((x) => x.id === args[0]);
    if (!t) throw new Error(`没有编号为 ${args[0]} 的待办`);
    if (t.runId) throw new Error(`这条待办已经跑过了（运行 ${t.runId}），用 gavel resume ${t.runId} 继续`);
    await cmdRun(args.slice(1), t);
  } else if (sub === 'rm') {
    await removeTodo(args[0] ?? '');
    console.log('已删除');
  } else throw new Error(USAGE);
}

async function cmdTemplates() {
  for (const t of await listTemplates(codePack)) {
    const from = t.builtin ? '内置' : '自己的';
    console.log(t.error ? `${t.id}  ${c.red('有问题')}  ${from}\n${c.dim(t.error)}` : `${t.id}  ${t.name}  ${c.dim(`${from}　${t.description ?? ''}`)}`);
  }
}

async function cmdTemplate(sub: string | undefined, dir: string | undefined) {
  if (sub !== 'check' || !dir) throw new Error(USAGE);
  const t = await loadTemplate(resolve(dir), codePack);
  console.log(c.green(`通过：${t.name}（${order(t).map((s) => s.name).join(' → ')}）`));
}

process.on('SIGINT', () => {
  killAll();
  console.log(c.yellow('\n已中断。用 gavel resume 从当前阶段继续。'));
  process.exit(130);
});

const [cmd, ...rest] = process.argv.slice(2);
try {
  setLegacyConverter(convertLegacy);
  applySettings(await loadSettings());
  if (cmd === 'run') await cmdRun(rest);
  else if (cmd === 'resume') await cmdResume(rest[0]);
  else if (cmd === 'list') await cmdList();
  else if (cmd === 'todo') await cmdTodo(rest[0], rest.slice(1));
  else if (cmd === 'templates') await cmdTemplates();
  else if (cmd === 'template') await cmdTemplate(rest[0], rest[1]);
  else console.log(USAGE);
  process.exit(0);
} catch (e: any) {
  killAll();
  console.error(c.red(e?.message ?? String(e)));
  process.exit(1);
}
