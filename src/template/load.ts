// 读取模板目录：解析 YAML、校验、算内容哈希。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { LineCounter, isNode, parseDocument } from 'yaml';
import { packs } from '../packs/index.ts';
import type { Pack } from '../packs/types.ts';
import { BUILTIN_TEMPLATES, USER_TEMPLATES } from '../paths.ts';
import { outlineOf, type OutlineNode } from './outline.ts';
import { TemplateError, isLoop, type Issue, type StageSpec, type Template } from './types.ts';
import { order, validate, type At } from './validate.ts';

const fmt = (at: At) => at.map((p, i) => (typeof p === 'number' ? `[${p}]` : i ? `.${p}` : p)).join('');

// 模板里引用的非内置提示词文件
function promptFiles(t: { stages: Template['stages'] }): string[] {
  const out = new Set<string>();
  for (const s of order(t)) {
    for (const v of [s.system, s.prompt, s.finalize, s.fix]) if (v && !v.startsWith('builtin:')) out.add(v);
  }
  return [...out].sort();
}

// 每块积木的每份提示词里能用哪些变量。写了用不上的变量，运行到那一步才会报错，而且那次运行救不回来，所以在这里拦住
function allowedVars(s: StageSpec, slot: 'system' | 'prompt' | 'finalize' | 'fix'): string[] {
  const inputs = ['inputs', ...s.inputs.flatMap((_r, i) => [`input${i + 1}`, `input${i + 1}.label`])];
  if (s.kind === 'parallel') return [...inputs, 'feedback'];
  if (s.kind === 'judge') return [...inputs, 'candidates', 'names', 'count', 'marks', 'feedback'];
  if (slot === 'system' || slot === 'finalize') return [];
  if (slot === 'fix') return ['feedback'];
  return s.kind === 'verify' ? [...inputs, 'base', 'files'] : inputs;
}

async function checkPromptVars(raw: { stages: Template['stages'] }, dir: string, pack: Pack, lineOf: (at: At) => number | undefined): Promise<Issue[]> {
  const issues: Issue[] = [];
  const walk = async (nodes: Template['stages'], at: At) => {
    for (const [i, n] of nodes.entries()) {
      if (isLoop(n)) { await walk(n.stages, [...at, i, 'stages']); continue; }
      if (n.kind === 'run' || n.kind === 'deliver') continue;
      for (const slot of ['system', 'prompt', 'finalize', 'fix'] as const) {
        const ref = n[slot];
        if (!ref) continue;
        const text = ref.startsWith('builtin:') ? pack.prompts[ref.slice(8)] : await readFile(join(dir, ref), 'utf8');
        const allowed = allowedVars(n, slot);
        const used = new Set([...text.matchAll(/\{\{[#/]?([\w.]+)\}\}/g)].map((m) => m[1]));
        const bad = [...used].filter((v) => !allowed.includes(v));
        if (bad.length) {
          issues.push({
            path: fmt([...at, i, slot]), line: lineOf([...at, i, slot]),
            message: `提示词 ${ref} 里用了 ${bad.map((v) => `{{${v}}}`).join('、')}，但 ${n.kind} 的 ${slot} 里${allowed.length ? `只能用 ${allowed.map((v) => `{{${v}}}`).join('、')}` : '不能用变量'}`,
          });
        }
      }
    }
  };
  await walk(raw.stages, ['stages']);
  return issues;
}

export async function loadTemplate(dir: string, pack: Pack): Promise<Template> {
  const file = join(dir, 'template.yaml');
  if (!existsSync(file)) throw new TemplateError(dir, [{ path: '', message: '找不到 template.yaml' }]);
  const text = await readFile(file, 'utf8');
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc });
  if (doc.errors.length) {
    throw new TemplateError(dir, doc.errors.map((e) => ({ path: '', line: e.linePos?.[0].line, message: `YAML 写法有误：${e.message.split('\n')[0]}` })));
  }
  const lineOf = (at: At): number | undefined => {
    // 字段不存在（比如报「缺少 xx」）时退回到它所在的那一层
    for (let p = at; ; p = p.slice(0, -1)) {
      const node = p.length ? doc.getIn(p, true) : doc.contents;
      if (isNode(node) && node.range) return lc.linePos(node.range[0]).line;
      if (!p.length) return undefined;
    }
  };
  const raw = doc.toJS();
  // 模板写了领域就用那个领域的包；没写就用调用方给的（默认是写代码）
  const domain: string = typeof raw?.domain === 'string' ? raw.domain : pack.name;
  if (raw?.domain !== undefined && !packs[domain]) {
    throw new TemplateError(dir, [{ path: 'domain', line: lineOf(['domain']), message: `没有名为 ${raw.domain} 的领域（可用：${Object.keys(packs).join('、')}）` }]);
  }
  pack = packs[domain] ?? pack;
  const issues: Issue[] = validate(raw, pack).map((i) => ({ path: fmt(i.at), line: lineOf(i.at), message: i.message }));
  if (!issues.length) {
    for (const f of promptFiles(raw)) if (!existsSync(join(dir, f))) issues.push({ path: '', message: `找不到提示词文件 ${f}` });
  }
  if (!issues.length) issues.push(...(await checkPromptVars(raw, dir, pack, lineOf)));
  if (issues.length) throw new TemplateError(dir, issues);

  const h = createHash('sha256').update(text);
  for (const f of promptFiles(raw)) h.update(`\n--- ${f}\n`).update(await readFile(join(dir, f), 'utf8'));
  return {
    ...raw,
    params: raw.params ?? { request: { type: 'text' } },
    constraints: raw.constraints ?? [],
    domain,
    pack,
    id: basename(dir),
    dir,
    hash: h.digest('hex'),
  };
}

export interface TemplateInfo {
  id: string;
  name: string;
  description?: string;
  // 领域的名字，以及它在什么里面干活
  domainLabel: string;
  workspace: 'git' | 'folder';
  roles: { name: string; label: string; default: string; optional?: boolean }[];
  params: { name: string; label: string; default?: string }[];
  budgetUsd?: number;
  // 流程的结构，画流程图用
  outline: OutlineNode[];
  builtin: boolean;
  dir: string;
  // 模板有问题时这里是原因，其余字段尽量给出
  error?: string;
}

// 模板编号 → 目录；用户目录里的同名模板优先
export function templateDir(id: string): string | null {
  for (const base of [USER_TEMPLATES, BUILTIN_TEMPLATES]) {
    if (existsSync(join(base, id, 'template.yaml'))) return join(base, id);
  }
  return null;
}

export async function listTemplates(pack: Pack): Promise<TemplateInfo[]> {
  const out = new Map<string, TemplateInfo>();
  for (const [base, builtin] of [[BUILTIN_TEMPLATES, true], [USER_TEMPLATES, false]] as const) {
    if (!existsSync(base)) continue;
    for (const id of (await readdir(base)).sort()) {
      const dir = join(base, id);
      if (!existsSync(join(dir, 'template.yaml'))) continue;
      try {
        const t = await loadTemplate(dir, pack);
        out.set(id, { id, name: t.name, description: t.description, domainLabel: t.pack.label, workspace: t.pack.workspace, roles: Object.entries(t.roles).map(([name, r]) => ({ name, label: r.label ?? name, default: r.default, ...(r.optional ? { optional: true } : {}) })),
          params: Object.entries(t.params).filter(([k]) => k !== 'request').map(([name, p]) => ({ name, label: p.label ?? name, default: p.default })),
          budgetUsd: t.limits?.budget_usd, outline: outlineOf(t as Template), builtin, dir,
        });
      } catch (e: any) {
        out.set(id, { id, name: id, domainLabel: '', workspace: 'git', roles: [], params: [], outline: [], builtin, dir, error: e?.message ?? String(e) });
      }
    }
  }
  // 默认模板排最前
  return [...out.values()].sort((a, b) => Number(b.id === 'default') - Number(a.id === 'default'));
}
