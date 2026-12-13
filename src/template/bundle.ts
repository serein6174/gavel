// 流程的导入导出：一份流程打包成一个文件（.gavel-flow），里面是 template.yaml 和模板目录里自己写的提示词。
// 导入前先给人看清楚：流程长什么样、会在本机执行哪些命令、带了哪些提示词。
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import type { Pack } from '../packs/types.ts';
import { USER_TEMPLATES } from '../paths.ts';
import { loadTemplate, templateDir } from './load.ts';
import { outlineOf, type OutlineNode } from './outline.ts';
import { TemplateError, type Issue } from './types.ts';
import { order } from './validate.ts';

export const BUNDLE_EXT = '.gavel-flow';
const FORMAT = 'gavel-flow';
// 只收文本：模板和提示词
const ALLOWED = /\.(ya?ml|md|txt)$/i;
const MAX_FILES = 50;
const MAX_BYTES = 512 * 1024;

export interface Bundle { format: typeof FORMAT; version: 1; id: string; exportedAt: string; app?: string; files: Record<string, string> }

export interface BundlePreview {
  id: string;
  // 已经有同编号的模板（自带的或自己的）
  exists: boolean;
  files: string[];
  check: { ok: true; name: string; description?: string; outline: OutlineNode[]; commands: { stage: string; command: string }[]; roles: { id: string; label: string; model: string }[] } | { ok: false; issues: Issue[] };
}

// 路径必须是模板目录里的相对路径，不能往别处写
function safePath(p: string): boolean {
  return !!p && !p.startsWith('/') && !p.includes('\\') && !/^[a-z]:/i.test(p) && !p.split('/').some((x) => x === '..' || x === '' || x === '.') && ALLOWED.test(p);
}

export async function exportBundle(id: string, app?: string): Promise<string> {
  const dir = templateDir(id);
  if (!dir) throw new Error(`没有名为 ${id} 的模板`);
  const files: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const name of await readdir(d)) {
      const full = join(d, name);
      if ((await stat(full)).isDirectory()) { await walk(full); continue; }
      const rel = relative(dir, full).split(sep).join('/');
      if (safePath(rel)) files[rel] = await readFile(full, 'utf8');
    }
  };
  await walk(dir);
  const bundle: Bundle = { format: FORMAT, version: 1, id, exportedAt: new Date().toISOString(), ...(app ? { app } : {}), files };
  return JSON.stringify(bundle, null, 2);
}

// 读出文件内容并做最基本的检查；格式不对抛出说得清的错误
export function readBundle(text: string): Bundle {
  let b: any;
  try { b = JSON.parse(text); } catch { throw new Error('不是 Gavel 流程文件（.gavel-flow）'); }
  if (b?.format !== FORMAT || b.version !== 1 || typeof b.files !== 'object' || !b.files) throw new Error('不是 Gavel 流程文件，或者是更新版本的格式');
  const names = Object.keys(b.files);
  if (!names.includes('template.yaml')) throw new Error('流程文件里没有 template.yaml');
  if (names.length > MAX_FILES) throw new Error(`流程文件里的文件太多（${names.length} 个）`);
  for (const n of names) {
    if (!safePath(n)) throw new Error(`流程文件里有不允许的文件：${n}`);
    if (typeof b.files[n] !== 'string') throw new Error(`流程文件里的 ${n} 不是文本`);
  }
  if (names.reduce((s, n) => s + Buffer.byteLength(b.files[n]), 0) > MAX_BYTES) throw new Error('流程文件太大');
  return { ...b, id: typeof b.id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(b.id) ? b.id : 'imported' };
}

async function writeFiles(dir: string, files: Record<string, string>) {
  for (const [n, body] of Object.entries(files)) {
    const to = join(dir, ...n.split('/'));
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, body);
  }
}

export async function previewBundle(text: string, pack: Pack): Promise<BundlePreview> {
  const b = readBundle(text);
  const tmp = await mkdtemp(join(tmpdir(), 'gavel-import-'));
  try {
    const dir = join(tmp, b.id);
    await writeFiles(dir, b.files);
    let check: BundlePreview['check'];
    try {
      const t = await loadTemplate(dir, pack);
      check = {
        ok: true, name: t.name, description: t.description, outline: outlineOf(t),
        commands: order(t).filter((s) => s.kind === 'run').map((s) => ({ stage: s.name, command: s.command!.replace(/\$\{params\.([\w-]+)\}/g, (m, k: string) => t.params[k]?.default ?? m) })),
        roles: Object.entries(t.roles).map(([id, r]) => ({ id, label: r.label ?? id, model: r.default })),
      };
    } catch (e) {
      if (!(e instanceof TemplateError)) throw e;
      check = { ok: false, issues: e.issues };
    }
    return { id: b.id, exists: !!templateDir(b.id), files: Object.keys(b.files).sort(), check };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

// 导入成自己的模板。id：存成哪个编号；overwrite：已有自己的同编号模板时是否覆盖
export async function importBundle(text: string, id: string, pack: Pack, overwrite = false): Promise<void> {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new Error('模板编号只能用小写字母、数字和 -，不超过 40 个字符');
  const p = await previewBundle(text, pack);
  if (!p.check.ok) throw new Error(`这份流程有问题，不能导入：\n${p.check.issues.map((i) => `- ${i.line ? `第 ${i.line} 行 ` : ''}${i.message}`).join('\n')}`);
  const dir = join(USER_TEMPLATES, id);
  if (existsSync(dir) && !overwrite) throw new Error(`已有编号为 ${id} 的模板`);
  await rm(dir, { recursive: true, force: true });
  await writeFiles(dir, readBundle(text).files);
}
