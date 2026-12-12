#!/usr/bin/env node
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
import { askMultiline, c } from './ui.ts';

const USAGE = `用法：
  gavel run [选项] <仓库路径> [需求]   新建一次运行（需求不写则交互输入）
      --template <编号>               用哪个流程模板，默认 default
      --role <角色>=<模型>            指定某个角色用哪个模型，可以写多次
      --param <参数>=<值>             模板里除需求之外的参数，可以写多次
      --budget <美元>                 花费上限，到了会停下来问
  gavel resume [运行id]               继续某次运行（默认最近一次未完成的）
  gavel list                          列出所有运行
  gavel templates                     列出可用的流程模板
  gavel template check <目录>         检查一份流程模板写得对不对

数据目录：${HOME}（可用 GAVEL_HOME 覆盖）
自己的模板放在：${HOME}/templates/<编号>/template.yaml`;

async function cmdRun(args: string[]) {
  let template = 'default';
  const roles: Record<string, string> = {};
  const params: Record<string, string> = {};
  let budgetUsd: number | undefined;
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
    } else rest.push(args[i]);
  }
  const [repoArg, ...reqParts] = rest;
  if (!repoArg) throw new Error(USAGE);
  const request = reqParts.join(' ').trim() || (await askMultiline('你想在这个仓库里做什么？'));
  // 上次记住的模型选择里，模板现在已经没有的角色不带上
  const dir = templateDir(template);
  const known = dir ? Object.keys((await loadTemplate(dir, codePack)).roles) : [];
  const remembered = Object.fromEntries(Object.entries(rolesFor(await loadSettings(), template)).filter(([k]) => known.includes(k)));
  const run = await createRun(repoArg, request, template, { ...remembered, ...roles }, { params, budgetUsd });
  const w = run.workspace;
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
  else if (cmd === 'templates') await cmdTemplates();
  else if (cmd === 'template') await cmdTemplate(rest[0], rest[1]);
  else console.log(USAGE);
  process.exit(0);
} catch (e: any) {
  killAll();
  console.error(c.red(e?.message ?? String(e)));
  process.exit(1);
}
