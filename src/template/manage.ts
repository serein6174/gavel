// 模板的查看和编辑：读出文本、边改边检查、存成自己的模板。自带的模板只读，要改先复制一份。
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pack } from '../packs/types.ts';
import { BUILTIN_TEMPLATES, USER_TEMPLATES } from '../paths.ts';
import { loadTemplate, templateDir } from './load.ts';
import { TemplateError, isLoop, type Issue, type NodeSpec, type Template } from './types.ts';

// 给界面画流程图用的结构：步骤，或者包着几个步骤的循环
export type OutlineNode =
  | { type: 'stage'; id: string; name: string; kind: string; gate: string; models: number; human: boolean; roles: string[]; note?: string }
  | { type: 'loop'; id: string; name: string; max: number; backTo: string; children: OutlineNode[] };

export type CheckResult =
  | { ok: true; name: string; description?: string; outline: OutlineNode[] }
  | { ok: false; issues: Issue[] };

export function outlineOf(t: Template): OutlineNode[] {
  const roleLabel = (r: string) => t.roles[r]?.label ?? r;
  const walk = (nodes: NodeSpec[]): OutlineNode[] => nodes.map((n) => {
    if (isLoop(n)) return { type: 'loop', id: n.loop, name: n.name, max: n.max, backTo: n.feedback.to, children: walk(n.stages) };
    const roles = [n.role, ...(n.roles ?? [])].filter((r): r is string => !!r);
    return {
      type: 'stage', id: n.id, name: n.name, kind: n.kind, gate: n.gate,
      models: n.kind === 'run' || n.kind === 'deliver' ? 0 : roles.length,
      human: n.kind === 'chat' || n.kind === 'deliver',
      roles: roles.map(roleLabel),
      note: n.kind === 'run' ? n.command : n.kind === 'parallel' && n.blind !== false ? '对你匿名' : undefined,
    };
  });
  return walk(t.stages);
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
function checkId(id: string) {
  if (!ID.test(id)) throw new Error('模板编号只能用小写字母、数字和 -，不超过 40 个字符');
}

export const isBuiltin = (id: string) => !existsSync(join(USER_TEMPLATES, id, 'template.yaml')) && existsSync(join(BUILTIN_TEMPLATES, id, 'template.yaml'));

export async function readTemplateText(id: string): Promise<string> {
  const dir = templateDir(id);
  if (!dir) throw new Error(`没有名为 ${id} 的模板`);
  return readFile(join(dir, 'template.yaml'), 'utf8');
}

// 检查一段模板文本。id：它属于哪个已有的模板（用来找模板目录里的提示词文件），新模板传 null
export async function checkTemplateText(id: string | null, text: string, pack: Pack): Promise<CheckResult> {
  const tmp = await mkdtemp(join(tmpdir(), 'gavel-check-'));
  const dir = join(tmp, id ?? 'new');
  try {
    const from = id ? templateDir(id) : null;
    if (from) await cp(from, dir, { recursive: true });
    else await mkdir(dir);
    await writeFile(join(dir, 'template.yaml'), text);
    const t = await loadTemplate(dir, pack);
    return { ok: true, name: t.name, description: t.description, outline: outlineOf(t) };
  } catch (e) {
    if (e instanceof TemplateError) return { ok: false, issues: e.issues };
    throw e;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

// 存成自己的模板。有问题的模板不让存，免得列表里多出一份用不了的
export async function saveTemplate(id: string, text: string, pack: Pack): Promise<void> {
  checkId(id);
  const r = await checkTemplateText(existsSync(join(USER_TEMPLATES, id)) ? id : null, text, pack);
  if (!r.ok) throw new TemplateError(id, r.issues);
  await mkdir(join(USER_TEMPLATES, id), { recursive: true });
  await writeFile(join(USER_TEMPLATES, id, 'template.yaml'), text);
}

// 复制一份（连同提示词文件）到自己的模板里
export async function copyTemplate(fromId: string, newId: string): Promise<void> {
  checkId(newId);
  const from = templateDir(fromId);
  if (!from) throw new Error(`没有名为 ${fromId} 的模板`);
  const to = join(USER_TEMPLATES, newId);
  if (existsSync(to)) throw new Error(`已经有一份叫 ${newId} 的模板了`);
  await mkdir(USER_TEMPLATES, { recursive: true });
  await cp(from, to, { recursive: true });
}

export async function deleteTemplate(id: string): Promise<void> {
  checkId(id);
  const dir = join(USER_TEMPLATES, id);
  if (!existsSync(join(dir, 'template.yaml'))) throw new Error(isBuiltin(id) ? '自带的模板不能删' : `没有名为 ${id} 的模板`);
  await rm(dir, { recursive: true });
}
