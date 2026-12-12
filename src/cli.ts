#!/usr/bin/env node
import { basename, resolve } from 'node:path';
import { killAll } from './agents.ts';
import { drive } from './stages.ts';
import { TerminalDesk } from './terminal-desk.ts';
import { createRun } from './runs.ts';
import { applySettings, loadSettings } from './settings.ts';
import { HOME, STAGE_NAMES, listRuns, loadState } from './store.ts';
import { codePack } from './packs/code/index.ts';
import { loadTemplate } from './template/load.ts';
import { order } from './template/validate.ts';
import { askMultiline, c } from './ui.ts';

const USAGE = `用法：
  gavel run <仓库路径> [需求]   新建一次运行（需求不写则交互输入）
  gavel resume [运行id]         继续某次运行（默认最近一次未完成的）
  gavel list                    列出所有运行
  gavel template check <目录>   检查一份流程模板写得对不对

数据目录：${HOME}（可用 GAVEL_HOME 覆盖）`;

async function cmdRun(repoArg: string | undefined, reqParts: string[]) {
  if (!repoArg) throw new Error(USAGE);
  const request = reqParts.join(' ').trim() || (await askMultiline('你想在这个仓库里做什么？'));
  const s = await createRun(repoArg, request, (await loadSettings()).defaultAgents);
  console.log(c.dim(`运行 ${s.id}　仓库 ${s.repo}　基线 ${s.baseBranch}@${s.baseSha.slice(0, 8)}`));
  await drive(s, new TerminalDesk());
}

async function cmdResume(id?: string) {
  const runs = await listRuns();
  const s = id ? await loadState(id) : runs.filter((r) => r.stage !== 'done').at(-1);
  if (!s) throw new Error('没有未完成的运行');
  console.log(c.dim(`继续运行 ${s.id}，当前阶段：${s.stage === 'done' ? '完成' : STAGE_NAMES[s.stage]}`));
  await drive(s, new TerminalDesk());
}

async function cmdList() {
  for (const r of await listRuns()) {
    const st = r.stage === 'done' ? c.green('完成') : STAGE_NAMES[r.stage];
    console.log(`${r.id}  ${st}  ${basename(r.repo)}  ${r.request.split('\n')[0].slice(0, 50)}`);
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
  applySettings(await loadSettings());
  if (cmd === 'run') await cmdRun(rest[0], rest.slice(1));
  else if (cmd === 'resume') await cmdResume(rest[0]);
  else if (cmd === 'list') await cmdList();
  else if (cmd === 'template') await cmdTemplate(rest[0], rest[1]);
  else console.log(USAGE);
  process.exit(0);
} catch (e: any) {
  killAll();
  console.error(c.red(e?.message ?? String(e)));
  process.exit(1);
}
