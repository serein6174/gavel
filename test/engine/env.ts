// 必须是测试文件的第一个 import：数据目录在 store.ts 加载时就定了，要先把它指到临时目录。
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.GAVEL_HOME = mkdtempSync(join(tmpdir(), 'gavel-test-home-'));
