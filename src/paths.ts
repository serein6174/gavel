// 应用自带文件（内置模板、提示词）和用户模板放在哪。
import { join, resolve } from 'node:path';
import { HOME } from './store.ts';

// 打包后的桌面版由主进程设 GAVEL_ROOT；直接跑源码时取 src 的上一级
export const ROOT = process.env.GAVEL_ROOT ?? resolve(import.meta.dirname, '..');
export const BUILTIN_TEMPLATES = join(ROOT, 'templates');
export const USER_TEMPLATES = join(HOME, 'templates');
