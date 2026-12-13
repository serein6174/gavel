// 给走接口的模型用的工具：列目录、读文件、搜内容，以及（要动手的步骤才给）写文件、改文件。
// 模型说要用哪个，我们替它做了再把结果给它。
// 所有路径都限制在这次调用的工作目录之内。
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// 按 OpenAI 的 function calling 格式描述工具
export const READ_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: '列出一个目录下的文件和子目录（子目录名以 / 结尾）。路径相对当前工作目录，"." 是工作目录本身。',
      parameters: { type: 'object', properties: { path: { type: 'string', description: '目录路径，默认 "."' } }, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读一个文本文件。文件很长时用 offset 和 limit 分段读。返回的每一行前面带行号。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径，相对当前工作目录' },
          offset: { type: 'integer', description: '从第几行开始读，从 1 数起，默认 1' },
          limit: { type: 'integer', description: '最多读多少行，默认 400' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: '在文件内容里按正则表达式搜索，返回 路径:行号:那一行。用来找某个函数、某段文字在哪。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '正则表达式（JavaScript 语法）' },
          path: { type: 'string', description: '在哪个目录或文件里搜，默认整个工作目录' },
          ext: { type: 'string', description: '只搜这种扩展名的文件，比如 "ts" 或 "md"' },
        },
        required: ['pattern'],
      },
    },
  },
] as const;

// 要动手的步骤额外给这两个
export const WRITE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '新建一个文件，或者整个覆盖一个已有的文件。改已有文件里的一小段请用 edit_file。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '文件路径，相对当前工作目录' }, content: { type: 'string', description: '文件的完整内容' } },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: '把文件里的一段文字换成另一段。old 必须和文件里的原文一字不差（含缩进和换行），并且在文件里只出现一次；不止一处就多带几行上下文。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径，相对当前工作目录' },
          old: { type: 'string', description: '要被替换的原文' },
          new: { type: 'string', description: '替换成的内容' },
        },
        required: ['path', 'old', 'new'],
      },
    },
  },
] as const;

// 能跑命令的步骤再给这一个。真正怎么执行由调用方决定（沙箱里跑，或者先问用户）
export const RUN_TOOL = {
  type: 'function',
  function: {
    name: 'run_command',
    description: '在当前工作目录里执行一条 shell 命令（跑测试、检查、构建等），返回退出码和输出的末尾。只跑不带界面的命令：不要启动浏览器、模拟器或任何图形界面程序（包括 Playwright、Puppeteer 这类会拉起浏览器的工具），它们会在用户的屏幕上弹窗。',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string', description: '要执行的命令' }, timeout_sec: { type: 'integer', description: '最多跑多少秒，默认 300' } },
      required: ['command'],
    },
  },
} as const;

// 这些目录又大又没用，列目录和搜索都跳过
const SKIP = new Set(['.git', 'node_modules', '.venv', '__pycache__', 'dist', 'out', 'build', '.next', 'target']);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_RESULT = 30_000;

const clip = (s: string) => (s.length > MAX_RESULT ? `${s.slice(0, MAX_RESULT)}\n…（太长，后面的没有显示。缩小范围再试）` : s);

// 把模型给的路径解析到工作目录之内；想往外跑（.. 、绝对路径、指向外面的链接）就拒绝。
// 路径可以还不存在（要新建的文件）：这时看它最近的、已经存在的那一级目录实际指向哪里
async function inside(cwd: string, path: string): Promise<string> {
  const root = await realpath(cwd);
  const target = resolve(root, path || '.');
  let existing = target;
  const rest: string[] = [];
  for (;;) {
    const real = await realpath(existing).catch(() => null);
    if (real !== null) { existing = real; break; }
    const parent = dirname(existing);
    if (parent === existing) break;
    rest.unshift(existing.slice(parent.length).replace(/^[\\/]/, ''));
    existing = parent;
  }
  const real = join(existing, ...rest);
  for (const p of [target, real]) {
    const r = relative(root, p);
    if (r.startsWith('..') || isAbsolute(r)) throw new Error(`只能访问工作目录里面的内容，${path} 在外面`);
  }
  return real;
}

const looksBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);

async function listDir(cwd: string, args: { path?: string }): Promise<string> {
  const dir = await inside(cwd, args.path ?? '.');
  const entries = await readdir(dir, { withFileTypes: true });
  const names = entries
    .filter((e) => !(e.isDirectory() && SKIP.has(e.name)))
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b));
  return names.length ? clip(names.join('\n')) : '（空目录）';
}

async function readFileTool(cwd: string, args: { path?: string; offset?: number; limit?: number }): Promise<string> {
  if (!args.path) throw new Error('要给出 path');
  const file = await inside(cwd, args.path);
  const info = await stat(file);
  if (info.isDirectory()) throw new Error(`${args.path} 是目录，用 list_dir`);
  if (info.size > MAX_FILE) throw new Error(`${args.path} 太大（${Math.round(info.size / 1024)} KB），读不了`);
  const buf = await readFile(file);
  if (looksBinary(buf)) throw new Error(`${args.path} 不是文本文件`);
  const lines = buf.toString('utf8').split('\n');
  const from = Math.max(1, Math.floor(args.offset ?? 1));
  const count = Math.max(1, Math.min(2000, Math.floor(args.limit ?? 400)));
  const part = lines.slice(from - 1, from - 1 + count);
  const body = part.map((l, i) => `${from + i}\t${l}`).join('\n');
  const rest = lines.length - (from - 1 + part.length);
  return clip(body + (rest > 0 ? `\n…（后面还有 ${rest} 行，用 offset=${from + part.length} 接着读）` : ''));
}

async function search(cwd: string, args: { pattern?: string; path?: string; ext?: string }): Promise<string> {
  if (!args.pattern) throw new Error('要给出 pattern');
  let re: RegExp;
  try { re = new RegExp(args.pattern); } catch (e: any) { throw new Error(`正则表达式写得不对：${e.message}`); }
  const root = await realpath(cwd);
  const start = await inside(cwd, args.path ?? '.');
  const ext = args.ext?.replace(/^\./, '').toLowerCase();
  const hits: string[] = [];
  let scanned = 0;
  const walk = async (p: string): Promise<void> => {
    if (hits.length >= 200 || scanned >= 5000) return;
    const info = await stat(p).catch(() => null);
    if (!info) return;
    if (info.isDirectory()) {
      for (const e of (await readdir(p, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.isDirectory() && SKIP.has(e.name)) continue;
        if (e.isSymbolicLink()) continue;
        await walk(join(p, e.name));
      }
      return;
    }
    if (ext && !p.toLowerCase().endsWith(`.${ext}`)) return;
    if (info.size > MAX_FILE) return;
    scanned += 1;
    const buf = await readFile(p);
    if (looksBinary(buf)) return;
    const rel = relative(root, p).split(sep).join('/');
    for (const [i, line] of buf.toString('utf8').split('\n').entries()) {
      if (re.test(line)) hits.push(`${rel}:${i + 1}:${line.trim().slice(0, 240)}`);
      if (hits.length >= 200) break;
    }
  };
  await walk(start);
  if (!hits.length) return '（没有找到）';
  return clip(hits.join('\n') + (hits.length >= 200 ? '\n…（只显示前 200 处，缩小范围再试）' : ''));
}

// 写之前的检查：路径在工作目录之内，而且不是版本库自己的文件
async function writable(cwd: string, path: unknown): Promise<string> {
  if (typeof path !== 'string' || !path.trim()) throw new Error('要给出 path');
  const file = await inside(cwd, path);
  const rel = relative(await realpath(cwd), file).split(sep);
  if (rel.includes('.git')) throw new Error('不能改 .git 里的东西，版本由外部流程负责');
  return file;
}

async function writeFileTool(cwd: string, args: { path?: string; content?: string }): Promise<string> {
  const file = await writable(cwd, args.path);
  if (typeof args.content !== 'string') throw new Error('要给出 content');
  if ((await stat(file).catch(() => null))?.isDirectory()) throw new Error(`${args.path} 是目录`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, args.content);
  return `已写入 ${args.path}（${args.content.split('\n').length} 行）`;
}

async function editFileTool(cwd: string, args: { path?: string; old?: string; new?: string }): Promise<string> {
  const file = await writable(cwd, args.path);
  if (typeof args.old !== 'string' || !args.old) throw new Error('要给出 old（要被替换的原文）');
  if (typeof args.new !== 'string') throw new Error('要给出 new');
  const text = await readFile(file, 'utf8');
  const count = text.split(args.old).length - 1;
  if (count === 0) throw new Error(`在 ${args.path} 里没有找到 old 这段原文。先用 read_file 看一下现在的内容，注意缩进和换行要一字不差`);
  if (count > 1) throw new Error(`old 这段在 ${args.path} 里出现了 ${count} 次，不知道改哪一处。多带几行上下文让它只出现一次`);
  await writeFile(file, text.replace(args.old, () => args.new!));
  return `已修改 ${args.path}`;
}

// 执行一次工具调用。出错不抛出，而是把原因作为结果告诉模型，让它自己换个办法。
// write：这一步是否允许改文件；不允许时写类工具一律拒绝（即使模型自己编出了调用）
export async function runTool(cwd: string, name: string, rawArgs: string, write = false): Promise<string> {
  let args: any;
  try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch { return '出错：参数不是合法的 JSON'; }
  try {
    if (name === 'list_dir') return await listDir(cwd, args);
    if (name === 'read_file') return await readFileTool(cwd, args);
    if (name === 'search') return await search(cwd, args);
    if (name === 'write_file' || name === 'edit_file') {
      if (!write) return '出错：这一步只能看，不能改文件';
      return name === 'write_file' ? await writeFileTool(cwd, args) : await editFileTool(cwd, args);
    }
    return `出错：没有名为 ${name} 的工具`;
  } catch (e: any) {
    return `出错：${e?.code === 'ENOENT' ? `找不到 ${args?.path ?? ''}` : (e?.message ?? e)}`;
  }
}

// 进度里显示的一句话
export function describeTool(name: string, rawArgs: string): string {
  let a: any = {};
  try { a = JSON.parse(rawArgs || '{}'); } catch { /* 原样显示名字 */ }
  if (name === 'read_file') return `读 ${a.path ?? ''}`;
  if (name === 'list_dir') return `看目录 ${a.path ?? '.'}`;
  if (name === 'search') return `搜 ${a.pattern ?? ''}${a.path ? ` 于 ${a.path}` : ''}`;
  if (name === 'run_command') return String(a.command ?? '');
  if (name === 'write_file') return `写 ${a.path ?? ''}`;
  if (name === 'edit_file') return `改 ${a.path ?? ''}`;
  return name;
}

// 只读场合的简写
export const runReadTool = (cwd: string, name: string, rawArgs: string) => runTool(cwd, name, rawArgs, false);
