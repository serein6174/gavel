// 所有领域包。模板里的 domain 写哪个名字，就用哪一套。
import { codePack } from './code/index.ts';
import { docsPack } from './docs/index.ts';
import type { Pack } from './types.ts';

export const packs: Record<string, Pack> = { code: codePack, docs: docsPack };
