// 读取模板目录：解析 YAML、校验、算内容哈希。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { LineCounter, isNode, parseDocument } from 'yaml';
import type { Pack } from '../packs/types.ts';
import { BUILTIN_TEMPLATES, USER_TEMPLATES } from '../paths.ts';
import { TemplateError, type Issue, type Template } from './types.ts';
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
  const issues: Issue[] = validate(raw, pack).map((i) => ({ path: fmt(i.at), line: lineOf(i.at), message: i.message }));
  if (!issues.length) {
    for (const f of promptFiles(raw)) if (!existsSync(join(dir, f))) issues.push({ path: '', message: `找不到提示词文件 ${f}` });
  }
  if (issues.length) throw new TemplateError(dir, issues);

  const h = createHash('sha256').update(text);
  for (const f of promptFiles(raw)) h.update(`\n--- ${f}\n`).update(await readFile(join(dir, f), 'utf8'));
  return {
    ...raw,
    params: raw.params ?? {},
    constraints: raw.constraints ?? [],
    id: basename(dir),
    dir,
    hash: h.digest('hex'),
  };
}

export interface TemplateInfo {
  id: string;
  name: string;
  description?: string;
  roles: { name: string; label: string; default: string }[];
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
        out.set(id, { id, name: t.name, description: t.description, roles: Object.entries(t.roles).map(([name, r]) => ({ name, label: r.label ?? name, default: r.default })), builtin, dir });
      } catch (e: any) {
        out.set(id, { id, name: id, roles: [], builtin, dir, error: e?.message ?? String(e) });
      }
    }
  }
  // 默认模板排最前
  return [...out.values()].sort((a, b) => Number(b.id === 'default') - Number(a.id === 'default'));
}
