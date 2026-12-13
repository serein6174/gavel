#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { callAgent, killAll } from './agents.ts';
import { createRun, drive } from './engine/driver.ts';
import { currentStage, runTemplate, stageViews } from './engine/status.ts';
import { convertLegacy } from './legacy.ts';
import { modelInfo, modelNames } from './models.ts';
import { codePack } from './packs/code/index.ts';
import { quotas } from './quota.ts';
import { sandboxAvailable } from './sandbox.ts';
import { applySettings, loadSettings, rememberRoles, rolesFor } from './settings.ts';
import { fillRoles, listModelChoices } from '../electron/model-choice.ts';
import { costLine, listRuns, loadRun, setLegacyConverter, unpricedNote, type RunV2 } from './state.ts';
import { HOME, runDir } from './store.ts';
import { listTemplates, loadTemplate, templateDir } from './template/load.ts';
import { BUNDLE_EXT, exportBundle, importBundle, previewBundle } from './template/bundle.ts';
import { order } from './template/validate.ts';
import { NeedsHuman, TerminalDesk } from './terminal-desk.ts';
import { addTodo, listTodos, removeTodo, updateTodo, type Todo } from './todos.ts';
import { initWorkspace, inspectWorkspace } from './workspace.ts';
import { repoRoot } from './git.ts';
import { askMultiline, c, input, select, tty } from './ui.ts';

const USAGE = `用法：
  gavel [需求]                        在当前目录开始一次运行；没写的（需求、流程、模型）会问你
  gavel resume [运行编号]              继续某次运行；不写编号时从未完成的里选
  gavel status                        所有运行：哪些在等你、哪些在进行、花了多少
  gavel show [运行编号]                某次运行的经过、每一步的状态和决定（默认最近一次）
  gavel ask <问题>                     就最近一次未完成的运行提问，不影响流程（--run <编号> 指定）
  gavel todo add <路径> <内容>         记一条待办（-t <编号> 指定建议的流程）
  gavel todo list | run <编号> | rm <编号>
  gavel templates                     列出流程模板
  gavel template check <目录>         检查一份流程模板
  gavel template export <编号> [文件]  导出成 .gavel-flow 文件，发给别人用
  gavel template import <文件>        导入别人的流程（先列出会执行的命令，确认后才导入；--id 改编号，--force 覆盖）
  gavel models [test <模型>]          可用的模型；test 实际调用一次
  gavel usage                         订阅额度
  gavel doctor                        检查环境：命令行装没装、沙箱、接口密钥
  gavel open                          打开桌面版

开始运行时的选项：
  -C <路径>                 在哪个仓库或文件夹里做，默认当前目录
  -t, --template <编号>     用哪个流程
  -m, --model <角色>=<模型>  某个角色用哪个模型，角色可以写编号或中文名，可以写多次
  -p, --param <参数>=<值>    流程的其他参数，可以写多次
  -b, --budget <美元>       花费上限
  --init                    文件夹不存在、不是 git 仓库或没有提交时，替你建好
  -y, --yes                 不问人：能自动定的都自动定，必须由你决定时停下并以状态 2 退出
  -v, --verbose             显示模型的每个动作
  --json                    status、show、models、usage 输出 JSON

退出状态：0 完成；2 停在需要你决定的地方；3 出错；130 被中断
原来的写法 gavel run <路径> <需求>、gavel list 继续可用。

数据目录：${HOME}（可用 GAVEL_HOME 覆盖）
自己的模板放在：${HOME}/templates/<编号>/template.yaml`;

interface Flags { repo?: string; template?: string; roles: Record<string, string>; params: Record<string, string>; budgetUsd?: number; init: boolean; yes: boolean; verbose: boolean; json: boolean; run?: string; rest: string[] }

function parseFlags(args: string[]): Flags {
  const f: Flags = { roles: {}, params: {}, init: false, yes: false, verbose: false, json: false, rest: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--template' || a === '-t') f.template = args[++i] ?? '';
    else if (a === '--role' || a === '--model' || a === '-m') {
      const [k, ...v] = (args[++i] ?? '').split('=');
      if (!k || !v.join('=')) throw new Error(`${a} 的写法是 <角色>=<模型>，比如 ${a} reviewer=codex`);
      f.roles[k] = v.join('=');
    } else if (a === '--param' || a === '-p') {
      const [k, ...v] = (args[++i] ?? '').split('=');
      if (!k || !v.length) throw new Error(`${a} 的写法是 <参数>=<值>，比如 ${a} test_command="npm test"`);
      f.params[k] = v.join('=');
    } else if (a === '--budget' || a === '-b') {
      f.budgetUsd = Number(args[++i]);
      if (!(f.budgetUsd > 0)) throw new Error(`${a} 后面写一个大于 0 的数字（美元）`);
    } else if (a === '-C') f.repo = args[++i];
    else if (a === '--run') f.run = args[++i];
    else if (a === '--init') f.init = true;
    else if (a === '--yes' || a === '-y') f.yes = true;
    else if (a === '--verbose' || a === '-v') f.verbose = true;
    else if (a === '--json') f.json = true;
    else f.rest.push(a);
  }
  return f;
}

// 跑完之后的退出状态
async function driveAndExit(run: RunV2, f: Flags): Promise<number> {
  const desk = new TerminalDesk({ verbose: f.verbose, yes: f.yes });
  try {
    await drive(run, desk);
  } catch (e) {
    desk.finish();
    if (e instanceof NeedsHuman) { console.log(c.yellow(e.message)); return 2; }
    throw e;
  }
  desk.finish();
  if (run.done && tty) console.log(c.green(`\n完成。${costLine(run)}`));
  return run.done ? 0 : 2;
}

// legacyPath：gavel run <路径> <需求> 的老写法，第一个参数是路径
async function cmdRun(args: string[], todo?: Todo, legacyPath = false): Promise<number> {
  const f = parseFlags(args);
  let template = f.template ?? 'default';
  // 跑待办：仓库和需求都来自待办，流程没指定就用待办建议的
  if (todo && f.template === undefined) template = todo.templateId ?? 'quick';
  let repoArg: string;
  let request: string;
  if (todo) { repoArg = todo.repo; request = todo.text; }
  else if (legacyPath) {
    if (!f.rest.length) throw new Error(USAGE);
    repoArg = f.rest[0];
    request = f.rest.slice(1).join(' ').trim();
  } else {
    repoArg = f.repo ?? process.cwd();
    request = f.rest.join(' ').trim();
  }
  const interactive = tty && !f.yes;
  if (interactive && !todo) {
    console.log(c.bold('Gavel') + c.dim(` · ${basename(resolve(repoArg))}`));
    const open = (await listRuns()).filter(isRun).filter((r) => !r.done).length;
    if (open && !request) console.log(c.dim(`有 ${open} 次运行还没做完，gavel resume 可以继续。`));
  }
  if (!request) request = interactive ? await input('需求') : await askMultiline('你想在这个仓库里做什么？');

  // 没指定流程就让人选
  const all = (await listTemplates(codePack)).filter((t) => !t.error);
  if (interactive && f.template === undefined && !todo) {
    template = await select('流程', all.map((t) => ({ key: t.id, label: `${t.name}${c.dim(`　${(t.description ?? '').slice(0, 44)}`)}` })));
  }
  // 这个地方还不能直接用（文件夹不存在、不是仓库、没有提交）：说清楚缺什么；加了 --init 就替你建好
  const tdir = templateDir(template);
  if (tdir) {
    const kind = (await loadTemplate(tdir, codePack)).pack.workspace;
    const need = await inspectWorkspace(repoArg, kind);
    if (!need.ok) {
      const ok = f.init || (interactive && (await select(need.message, [{ key: 'y', label: '好，建好再开始' }, { key: 'n', label: '取消' }])) === 'y');
      if (!ok) throw new Error(`${need.message.split('\n')[0]}\n加上 --init，Gavel 会替你建好。`);
      await initWorkspace(repoArg, kind);
    }
  }
  // 上次记住的模型选择里，模板现在已经没有的角色不带上
  const tpl = tdir ? await loadTemplate(tdir, codePack) : undefined;
  const spec = tpl?.roles ?? {};
  const known = Object.keys(spec);
  const remembered = Object.fromEntries(Object.entries(rolesFor(await loadSettings(), template)).filter(([k]) => known.includes(k)));
  // -m 里的角色可以写中文名
  const given = Object.fromEntries(Object.entries(f.roles).map(([k, v]) => [known.find((id) => id === k || spec[id].label === k) ?? k, v]));
  let roles: Record<string, string> = { ...Object.fromEntries(known.map((k) => [k, spec[k].default])), ...remembered, ...given };
  // 默认的模型在这台机器上用不了（没装 claude、没有密钥……）就换成能用的；-m 指定的不动
  const choices = await listModelChoices();
  if (tpl) {
    const filled = await fillRoles(tpl, roles, Object.keys(given), choices);
    roles = filled.roles;
    for (const x of filled.replaced) console.log(c.yellow(`${spec[x.role]?.label ?? x.role}：${x.from} 在这台机器上用不了，换成 ${x.to}`));
    if (!choices.some((m) => m.available)) console.log(c.yellow('这台机器上还没有能用的模型：装好并登录 claude、codex、gemini 之一，或在桌面版添加 API 服务商（命令行要用，把密钥放进环境变量）。'));
  }

  // 没在参数里指定模型：把现在的选择摆出来，可以改
  if (interactive && !Object.keys(f.roles).length && known.length) {
    let changed = false;
    for (;;) {
      const show = known.map((k) => `${spec[k].label ?? k} ${c.teal(roles[k] || '不启用')}`).join(c.dim(' · '));
      const k = await select(`模型　${show}`, [{ key: 'y', label: '开始' }, { key: 'm', label: '修改模型' }, { key: 'x', label: '取消' }]);
      if (k === 'x') return 130;
      if (k === 'y') break;
      const role = await select('改哪个角色？', known.map((id) => ({ key: id, label: `${spec[id].label ?? id}　${c.dim(roles[id] || '不启用')}` })));
      roles[role] = await select(`${spec[role].label ?? role} 用哪个模型？`, [...(spec[role].optional ? [{ key: '', label: '不启用' }] : []), ...choices.filter((m) => m.available).map((m) => ({ key: m.name, label: m.label ?? m.name }))]);
      changed = true;
    }
    // 自己改过才记成这个流程的默认；自动换上的不记
    if (changed) await rememberRoles(template, roles);
  }

  const run = await createRun(repoArg, request, template, roles, { params: f.params, budgetUsd: f.budgetUsd });
  const w = run.workspace;
  if (todo) await updateTodo(todo.id, { runId: run.id });
  console.log(c.dim(`运行 ${run.id}　模板 ${template}　仓库 ${w.repo}　基线 ${w.baseBranch}@${w.baseSha.slice(0, 8)}`));
  return driveAndExit(run, f);
}

const isRun = (r: RunV2 | { id: string; error: string }): r is RunV2 => !('error' in r);

async function cmdResume(args: string[]): Promise<number> {
  const f = parseFlags(args);
  const open = (await listRuns()).filter(isRun).filter((r) => !r.done);
  let run = f.rest[0] ? await loadRun(f.rest[0]) : open.at(-1);
  // 有好几次没做完的：让人选
  if (!f.rest[0] && open.length > 1 && tty && !f.yes) {
    const id = await select('继续哪一次？', open.reverse().map((r) => ({ key: r.id, label: `${r.id}　${basename(r.workspace.repo)}　${(r.params.request ?? '').split('\n')[0].slice(0, 40)}` })));
    run = open.find((r) => r.id === id);
  }
  if (!run) throw new Error('没有未完成的运行');
  const at = currentStage(run, await runTemplate(run));
  console.log(c.dim(`继续运行 ${run.id}，当前阶段：${at?.name ?? '完成'}`));
  return driveAndExit(run, f);
}

// 一次运行现在的状况：完成、等你确认、进行中（有别的进程正在跑它），还是停着
async function stateOf(r: RunV2): Promise<{ state: 'done' | 'waiting' | 'running' | 'paused'; at?: string }> {
  if (r.done) return { state: 'done' };
  const views = stageViews(r, await runTemplate(r));
  const cur = views.find((v) => v.status !== 'final');
  if (existsSync(join(runDir(r.id), 'lock'))) return { state: cur?.status === 'awaiting' ? 'waiting' : 'running', at: cur?.name };
  return { state: cur?.status === 'awaiting' ? 'waiting' : 'paused', at: cur?.name };
}

const moneyOf = (r: RunV2) => {
  const api = r.costApiUsd ?? 0;
  return [api > 0 || r.unpricedModels?.length ? `接口 $${api.toFixed(2)}${unpricedNote(r)}` : '', r.costUsd - api > 0.005 ? `订阅折算 $${(r.costUsd - api).toFixed(2)}` : ''].filter(Boolean).join(' · ');
};

async function cmdStatus(args: string[]) {
  const f = parseFlags(args);
  const rows: { run: RunV2; state: string; at?: string }[] = [];
  for (const r of (await listRuns()).filter(isRun)) {
    try { rows.push({ run: r, ...(await stateOf(r)) }); } catch { /* 模板副本坏了的，gavel list 里会单独标出来 */ }
  }
  if (f.json) {
    console.log(JSON.stringify(rows.map(({ run: r, state, at }) => ({ id: r.id, state, stage: at ?? null, repo: r.workspace.repo, template: r.templateId, request: r.params.request ?? '', costUsd: r.costUsd, costApiUsd: r.costApiUsd ?? 0 })), null, 2));
    return;
  }
  const groups: [string, string, string][] = [['waiting', '待确认', c.yellow('●')], ['running', '进行中', c.teal('◐')], ['paused', '已暂停', '○'], ['done', '已完成', c.green('✓')]];
  const all = f.rest.includes('--all') || args.includes('--all');
  for (const [state, name, mark] of groups) {
    let list = rows.filter((x) => x.state === state).reverse();
    if (!list.length) continue;
    const more = state === 'done' && !all && list.length > 5 ? list.length - 5 : 0;
    if (more) list = list.slice(0, 5);
    console.log(c.bold(name) + (more ? c.dim(`（最近 5 个，另有 ${more} 个，--all 看全部）`) : ''));
    for (const { run: r, at } of list) {
      console.log(`  ${mark} ${r.id}  ${basename(r.workspace.repo).padEnd(14)}  ${(at ?? (r.done ? '完成' : '')).padEnd(6)}  ${c.dim((r.params.request ?? '').split('\n')[0].slice(0, 36))}  ${c.dim(moneyOf(r))}`);
    }
  }
  if (!rows.length) console.log('还没有运行。在项目目录里敲 gavel 开始。');
}

async function pickRun(id?: string): Promise<RunV2> {
  const run = id ? await loadRun(id) : (await listRuns()).filter(isRun).at(-1);
  if (!run) throw new Error('还没有运行');
  return run;
}

async function cmdShow(args: string[]) {
  const f = parseFlags(args);
  const run = await pickRun(f.rest[0]);
  const t = await runTemplate(run);
  const views = stageViews(run, t);
  const { state } = await stateOf(run);
  if (f.json) {
    console.log(JSON.stringify({ id: run.id, state, repo: run.workspace.repo, template: run.templateId, request: run.params.request ?? '', roles: run.roles, costUsd: run.costUsd, costApiUsd: run.costApiUsd ?? 0, stages: views.map((v) => ({ id: v.id, name: v.name, status: v.status })), decisions: run.decisions, dir: runDir(run.id) }, null, 2));
    return;
  }
  const NAME: Record<string, string> = { done: '已完成', waiting: '待确认', running: '进行中', paused: '已暂停' };
  console.log(`${c.bold(run.id)}  ${NAME[state]}  ${c.dim(`${t.name} · ${run.workspace.repo}`)}`);
  console.log((run.params.request ?? '').trim());
  console.log(c.dim(costLine(run)));
  console.log('\n' + c.bold('步骤'));
  const MARK: Record<string, string> = { final: c.green('✓'), awaiting: c.yellow('●'), running: c.teal('◐'), stale: c.yellow('↻'), pending: c.dim('·') };
  for (const v of views) {
    const spec = order(t).find((x) => x.id === v.id);
    const who = [spec?.role, ...(spec?.roles ?? [])].filter(Boolean).map((r) => run.roles[r!]).filter(Boolean).join('、');
    console.log(`  ${MARK[v.status] ?? ' '} ${v.name}${who ? c.dim(`　${who}`) : ''}`);
  }
  if (run.decisions.length) {
    console.log('\n' + c.bold('决定记录'));
    const names = Object.fromEntries(views.map((v) => [v.id, v.name]));
    for (const d of run.decisions) console.log(c.dim(`  ${String(d.at ?? '').slice(5, 16).replace('T', ' ')}  ${names[d.stage] ?? d.stage}　${d.action}${d.note ? `　${String(d.note).split('\n')[0].slice(0, 50)}` : ''}`));
  }
  console.log(c.dim(`\n产出和日志在 ${runDir(run.id)}`));
}

// 就某次运行问一句：另开一个只读的会话，不影响流程
async function cmdAsk(args: string[]) {
  const f = parseFlags(args);
  const q = f.rest.join(' ').trim() || (await input('想问什么？'));
  const run = f.run ? await loadRun(f.run) : (await listRuns()).filter(isRun).filter((r) => !r.done).at(-1) ?? (await pickRun());
  const t = await runTemplate(run);
  const at = currentStage(run, t);
  const model = run.roles[Object.keys(t.roles)[0]] || 'claude';
  const system = `用户有一个多步骤的流程在进行，现在就它问你一个问题。你和流程里干活的模型不是同一个会话。
- 只回答问题。不要修改任何文件，不要替用户做流程里的决定。
- 回答简短直接；需要了解现状时可以读当前目录里的文件，流程各步的产出在 ${runDir(run.id)}/stages 下。

流程是「${t.name}」，需求是：
${run.params.request ?? ''}

现在进行到：${at ? at.name : '已经全部走完'}。`;
  console.log(c.dim(`${model} · 只读，不影响流程`));
  const r = await callAgent({ agent: model, cwd: run.workspace.repo, access: 'read', system, prompt: q });
  console.log('\n' + (r.text.trim() || '（没有回答）'));
}

async function cmdModels(args: string[]) {
  const f = parseFlags(args);
  if (f.rest[0] === 'test') {
    const name = f.rest[1];
    if (!name || !modelInfo(name)) throw new Error(`没有名为 ${name ?? ''} 的模型。可用：${modelNames().join('、')}`);
    const r = await callAgent({ agent: name, cwd: process.cwd(), access: 'none', prompt: '只回复两个字：在线' });
    console.log(`${name}：回复「${r.text.trim().slice(0, 50)}」`);
    return;
  }
  const ready = new Map((await listModelChoices()).map((m) => [m.name, m]));
  const rows = [...ready.keys()].map((name) => {
    const m = modelInfo(name)!;
    return { name, label: ready.get(name)?.label, available: !!ready.get(name)?.available, kind: m.api ? 'api' : 'subscription', vendor: m.vendor, ...(m.api ? { model: m.api.model, keyReady: !!process.env[m.api.keyEnv], keyEnv: m.api.keyEnv } : {}) };
  });
  if (f.json) { console.log(JSON.stringify(rows, null, 2)); return; }
  console.log(c.bold('订阅（命令行）'));
  for (const r of rows.filter((x) => x.kind === 'subscription')) console.log(`  ${r.available ? (r.label ?? r.name) : c.dim(`${r.name}　未安装或未登录`)}`);
  const api = rows.filter((x) => x.kind === 'api');
  if (api.length) {
    console.log(c.bold('API 服务商'));
    for (const r of api) console.log(`  ${r.name}${r.model !== r.name ? c.dim(`　${r.model}`) : ''}${r.keyReady ? '' : c.yellow(`　没有密钥：设环境变量 ${r.keyEnv}`)}`);
    if (api.some((r) => !r.keyReady)) console.log(c.dim('\n在桌面版里填的密钥是加密保存的，命令行读不到；命令行要用，请把密钥放进对应的环境变量。'));
  }
  console.log(c.dim('\n增删服务商、设置订阅的可选模型在桌面版的「设置」里；gavel models test <模型> 可以试调用一次。'));
}

async function cmdUsage(args: string[]) {
  const list = await quotas();
  if (parseFlags(args).json) { console.log(JSON.stringify(list, null, 2)); return; }
  if (!list.length) { console.log('还没有额度数据。codex 要装好并登录；claude 的要调用过一次之后才有。'); return; }
  const name = (m: number) => (m === 300 ? '5 小时' : m === 10080 ? '本周' : `${Math.round(m / 60)} 小时`);
  for (const q of list) {
    console.log(c.bold(q.cli) + (q.plan ? c.dim(`　${q.plan}`) : '') + (q.limited ? c.red('　已达上限') : ''));
    for (const w of q.windows) {
      const bar = '█'.repeat(Math.round(w.usedPercent / 5)).padEnd(20, '░');
      const color = w.usedPercent >= 90 ? c.red : w.usedPercent >= 70 ? c.yellow : (x: string) => x;
      console.log(`  ${name(w.minutes).padEnd(5)} ${color(bar)} ${String(w.usedPercent).padStart(3)}%${w.resetsAt ? c.dim(`　${new Date(w.resetsAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 重置`) : ''}`);
    }
    if (q.cli === 'claude') console.log(c.dim(`  数据来自最近一次调用（${new Date(q.at).toLocaleString('zh-CN')}）`));
  }
}

async function cmdDoctor() {
  const { checkEnv } = await import('../electron/env.ts');
  console.log(c.bold('订阅命令行'));
  for (const e of await checkEnv(false)) console.log(e.error ? `  ${c.red('✗')} ${e.agent}　${c.dim(e.error)}` : `  ${c.green('✓')} ${e.agent}　${c.dim(e.version ?? '')}`);
  console.log(c.bold('沙箱'));
  console.log((await sandboxAvailable()) ? `  ${c.green('✓')} 可用：接口模型要跑的命令在沙箱里执行` : `  ${c.yellow('!')} 不可用：接口模型要跑命令时会逐条问你`);
  const api = modelNames().map((n) => modelInfo(n)!).filter((m) => m.api);
  if (api.length) {
    console.log(c.bold('接口密钥'));
    for (const env of new Set(api.map((m) => m.api!.keyEnv))) console.log(process.env[env] ? `  ${c.green('✓')} ${env}` : `  ${c.yellow('!')} ${env} 没有设置（桌面版里填的密钥命令行读不到）`);
  }
  console.log(c.dim(`\n数据目录：${HOME}`));
}

// 打开桌面版。现在还没有安装包，从代码目录启动
function cmdOpen() {
  const root = resolve(import.meta.dirname, '..');
  const bin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron');
  if (!existsSync(bin) || !existsSync(join(root, 'out', 'main'))) throw new Error(`桌面版还没有构建。在 ${root} 里先运行 npm install && npm run build`);
  spawn(bin, ['.'], { cwd: root, detached: true, stdio: 'ignore', shell: process.platform === 'win32' }).unref();
  console.log('已打开桌面版');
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

async function cmdTodo(sub: string | undefined, args: string[]): Promise<number | void> {
  if (sub === 'add') {
    const i = Math.max(args.indexOf('--template'), args.indexOf('-t'));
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
    return cmdRun(args.slice(1), t);
  } else if (sub === 'rm') {
    await removeTodo(args[0] ?? '');
    console.log('已删除');
  } else throw new Error(USAGE);
}

async function cmdTemplates() {
  for (const t of await listTemplates(codePack)) {
    const from = t.builtin ? '内置' : '自定义';
    console.log(t.error ? `${t.id}  ${c.red('有错误')}  ${from}\n${c.dim(t.error)}` : `${t.id}  ${t.name}  ${c.dim(`${from}　${t.description ?? ''}`)}`);
  }
}

async function cmdTemplate(sub: string | undefined, dir: string | undefined, rest: string[] = []) {
  if (sub === 'export' && dir) {
    const file = resolve(rest[0] ?? `${dir}${BUNDLE_EXT}`);
    await writeFile(file, await exportBundle(dir));
    console.log(c.green(`已导出：${file}`));
    return;
  }
  if (sub === 'import' && dir) {
    const text = await readFile(resolve(dir), 'utf8');
    const p = await previewBundle(text, codePack);
    const i = rest.indexOf('--id');
    const id = i >= 0 ? rest[i + 1] ?? '' : p.id;
    if (!p.check.ok) throw new Error(`这份流程有问题，不能导入：\n${p.check.issues.map((x) => `  ${x.line ? `第 ${x.line} 行 ` : ''}${x.message}`).join('\n')}`);
    console.log(`${c.bold(p.check.name)}　${c.dim(p.check.description ?? '')}`);
    console.log(`步骤：${p.check.outline.flatMap((n) => (n.type === 'loop' ? n.children : [n])).map((n) => n.name).join(' → ')}`);
    console.log(`角色：${p.check.roles.map((r) => `${r.label}（默认 ${r.model || '不启用'}）`).join('、')}`);
    console.log(`文件：${p.files.join('、')}`);
    console.log(p.check.commands.length ? c.yellow(`会在你电脑上执行的命令：\n${p.check.commands.map((x) => `  [${x.stage}] ${x.command}`).join('\n')}`) : c.dim('不会执行任何命令'));
    const force = rest.includes('--force');
    if (tty && !rest.includes('-y') && (await select(`导入为 ${id}？`, [{ key: 'y', label: '导入' }, { key: 'n', label: '取消' }])) !== 'y') return;
    await importBundle(text, id, codePack, force);
    console.log(c.green(`已导入为 ${id}`));
    return;
  }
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
const argv = process.argv.slice(2);
try {
  setLegacyConverter(convertLegacy);
  applySettings(await loadSettings());
  let code: number | void = 0;
  if (cmd === 'run') code = await cmdRun(rest, undefined, true);
  else if (cmd === 'resume') code = await cmdResume(rest);
  else if (cmd === 'list') await cmdList();
  else if (cmd === 'status') await cmdStatus(rest);
  else if (cmd === 'show') await cmdShow(rest);
  else if (cmd === 'ask') await cmdAsk(rest);
  else if (cmd === 'todo') code = await cmdTodo(rest[0], rest.slice(1));
  else if (cmd === 'templates') await cmdTemplates();
  else if (cmd === 'template') await cmdTemplate(rest[0], rest[1], rest.slice(2));
  else if (cmd === 'models') await cmdModels(rest);
  else if (cmd === 'usage') await cmdUsage(rest);
  else if (cmd === 'doctor') await cmdDoctor();
  else if (cmd === 'open') cmdOpen();
  else if (cmd === 'help' || cmd === '--help' || cmd === '-h') console.log(USAGE);
  // 不是命令：整句就是需求，在当前目录开始。不带任何参数又不在终端里时，没法问，给用法
  else if (cmd === undefined && !tty) console.log(USAGE);
  else code = await cmdRun(argv);
  process.exit(code ?? 0);
} catch (e: any) {
  killAll();
  console.error(c.red(e?.message ?? String(e)));
  process.exit(3);
}
