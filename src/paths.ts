// 应用自带文件（内置模板、提示词）和用户模板放在哪。
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HOME } from './store.ts';

// 从当前文件往上找，第一个带着内置模板的目录就是应用根目录。
// 直接跑源码时是 src 的上一级；桌面版构建后代码在 out/main 里，往上两级才是。
function findRoot(): string {
  for (let d = import.meta.dirname; ; d = dirname(d)) {
    if (existsSync(join(d, 'templates', 'default', 'template.yaml'))) return d;
    if (dirname(d) === d) throw new Error('找不到 Gavel 自带的模板目录 templates/');
  }
}

export const ROOT = process.env.GAVEL_ROOT ?? findRoot();
export const BUILTIN_TEMPLATES = join(ROOT, 'templates');
export const USER_TEMPLATES = join(HOME, 'templates');
