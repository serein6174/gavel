// 给模型用的浏览器工具：打开工作区里的页面，看、点、填、执行脚本、截图。
// 浏览器由宿主提供（桌面版的隐藏窗口）。走接口的模型直接当工具用；订阅命令行经一个本地的工具服务（bin/gavel-browser-mcp.mjs）转过来。
// 只有用户勾选了「真实环境验收」、宿主又提供得了浏览器时才给。
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

export interface BrowserHost {
  // 每个会话一个隐藏窗口。open 之后其余操作都作用在这个页面上
  open(session: string, file: string, width: number, height: number): Promise<string>;
  eval(session: string, js: string): Promise<string>;
  click(session: string, selector: string): Promise<string>;
  type(session: string, selector: string, text: string): Promise<string>;
  screenshot(session: string, file: string): Promise<string>;
  console(session: string): Promise<string>;
  close(session: string): Promise<void>;
}

let host: BrowserHost | undefined;
// 订阅命令行的工具服务要连回来的地址和口令（宿主起了转接服务才有）
// node：用什么程序跑工具服务。装好的应用里没有单独的 node，用应用自己（带上 ELECTRON_RUN_AS_NODE 就是一个 node）
let bridge: { url: string; token: string; server: string; node?: { command: string; env: Record<string, string> } } | undefined;
export const setBrowserHost = (h: BrowserHost | undefined, b?: typeof bridge) => { host = h; bridge = b; };
export const browserAvailable = () => !!host;
export const browserBridge = () => bridge;

const str = (description: string) => ({ type: 'string', description });
// 工具的说明。readOnly：只看不改页面状态的（codex 默认只放行声明了只读的工具）
export const BROWSER_TOOLS = [
  { name: 'browser_open', readOnly: true, description: '在隐藏的浏览器里打开工作区里的一个本地网页（会重新加载）。返回页面标题和加载时的控制台报错。页面不能联网。', properties: { path: str('页面文件，相对当前工作目录，比如 index.html'), width: { type: 'integer', description: '窗口宽度，默认 1280；手机宽度用 375' }, height: { type: 'integer', description: '窗口高度，默认 860' } }, required: ['path'] },
  { name: 'browser_eval', readOnly: false, description: '在已打开的页面里执行一段 JavaScript，返回结果（会转成 JSON）。用来读页面上的文字、检查元素、量尺寸。', properties: { script: str('要执行的表达式或语句；想返回值就让最后一个表达式是它，或者写成立即执行的函数') }, required: ['script'] },
  { name: 'browser_click', readOnly: false, description: '点击页面上第一个匹配选择器的元素。', properties: { selector: str('CSS 选择器') }, required: ['selector'] },
  { name: 'browser_type', readOnly: false, description: '往输入框、下拉框或文本框里填内容（会触发 input 和 change 事件）。', properties: { selector: str('CSS 选择器'), text: str('要填的内容；下拉框填选项的值') }, required: ['selector', 'text'] },
  { name: 'browser_console', readOnly: true, description: '读取页面打开以来的控制台报错（脚本异常、console.error、资源加载失败）。', properties: {}, required: [] },
  { name: 'browser_screenshot', readOnly: true, description: '给当前页面截图，存成工作目录里的一个 PNG 文件。你看不到图片内容，截图是留给用户看的；要判断页面状态请用 browser_eval。', properties: { path: str('存到哪，相对当前工作目录，默认 gavel-screenshot.png') }, required: [] },
] as const;

export const isBrowserTool = (name: string) => BROWSER_TOOLS.some((t) => t.name === name);

// 路径必须在工作目录里
async function inside(cwd: string, path: string, mustExist: boolean): Promise<string> {
  const root = await realpath(cwd);
  const target = resolve(root, path);
  const real = mustExist ? await realpath(target).catch(() => { throw new Error(`找不到 ${path}`); }) : target;
  const r = relative(root, real);
  if (r.startsWith('..') || isAbsolute(r)) throw new Error(`只能访问工作目录里面的内容，${path} 在外面`);
  return real;
}

// 执行一次。出错不抛出，把原因作为结果告诉模型。session：同一次模型调用用同一个，页面状态在几次工具调用之间保留
export async function runBrowserTool(session: string, cwd: string, name: string, args: any): Promise<string> {
  if (!host) return '出错：当前环境没有可用的浏览器';
  try {
    if (name === 'browser_open') return await host.open(session, await inside(cwd, String(args?.path ?? ''), true), Math.max(200, Math.min(2560, Math.floor(args?.width ?? 1280))), Math.max(200, Math.min(2000, Math.floor(args?.height ?? 860))));
    if (name === 'browser_eval') return (await host.eval(session, String(args?.script ?? ''))).slice(0, 20_000);
    if (name === 'browser_click') return await host.click(session, String(args?.selector ?? ''));
    if (name === 'browser_type') return await host.type(session, String(args?.selector ?? ''), String(args?.text ?? ''));
    if (name === 'browser_console') return await host.console(session);
    if (name === 'browser_screenshot') return await host.screenshot(session, await inside(cwd, String(args?.path || 'gavel-screenshot.png'), false));
    return `出错：没有名为 ${name} 的工具`;
  } catch (e: any) {
    return `出错：${e?.message ?? e}`;
  }
}

export const closeBrowser = (session: string) => host?.close(session).catch(() => {});
