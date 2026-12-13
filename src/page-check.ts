// 真实环境验收：在一个隐藏的浏览器里打开成品页面，收集控制台报错、检查窄屏下有没有横向溢出，并截图。
// 浏览器由宿主提供（桌面版用自己内置的内核开隐藏窗口，命令行版另起一个），引擎只管什么时候查、结果放哪。
// 用户在新建运行时勾选了才会做。
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface PageShot { name: string; width: number; height: number; file: string }
export interface PageCheckResult {
  // 页面自己报的错（脚本异常、console.error、资源加载失败）
  errors: string[];
  // 每个宽度下的情况：有没有横向溢出、截图存在哪
  views: (PageShot & { overflow: boolean; scrollWidth: number })[];
}

// 打开 file 这个本地页面，按 sizes 里的每个尺寸检查一遍，截图存进 outDir
export type PageChecker = (file: string, outDir: string, sizes: { name: string; width: number; height: number }[]) => Promise<PageCheckResult>;

let checker: PageChecker | undefined;
export const setPageChecker = (fn: PageChecker | undefined) => { checker = fn; };
export const pageCheckAvailable = () => !!checker;

export const SIZES = [{ name: '桌面', width: 1280, height: 860 }, { name: '手机', width: 375, height: 760 }];

// 入口页面：工作区根目录或常见子目录里的 index.html
export function entryPage(dir: string): string | undefined {
  return ['index.html', 'public/index.html', 'dist/index.html', 'src/index.html'].map((p) => join(dir, p)).find((p) => existsSync(p));
}

// 查一次。没有宿主提供浏览器、没有入口页面、或者中途出错，都返回一句说明而不是抛出：验收做不了不该让主笔这一步失败
export async function checkPage(dir: string, outDir: string): Promise<{ ok: true; entry: string; result: PageCheckResult } | { ok: false; reason: string }> {
  if (!checker) return { ok: false, reason: '当前环境没有可用的浏览器' };
  const entry = entryPage(dir);
  if (!entry) return { ok: false, reason: '没有找到入口页面 index.html（只支持可以直接打开的静态页面）' };
  try { return { ok: true, entry, result: await checker(entry, outDir, SIZES) }; } catch (e: any) { return { ok: false, reason: `打开页面时出错：${e?.message ?? e}` }; }
}

// 给模型看的文字版结果
export function describeCheck(entry: string, r: PageCheckResult): string {
  const lines = [`Gavel 在隐藏的浏览器里打开了 ${entry}，结果如下（这是实际运行的结果，不是推测）：`];
  lines.push(r.errors.length ? `- 控制台报错 ${r.errors.length} 条：\n${r.errors.slice(0, 10).map((e) => `  - ${e.slice(0, 300)}`).join('\n')}` : '- 控制台没有报错。');
  for (const v of r.views) lines.push(`- ${v.name}宽度（${v.width}px）：${v.overflow ? `有横向溢出，内容宽 ${v.scrollWidth}px` : '没有横向溢出'}。`);
  lines.push('- 只做了打开页面这一步，没有点击和输入。交互流程是否正常仍然需要人来确认。');
  return lines.join('\n');
}
