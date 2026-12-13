// 一句话生成流程：把你想要的流程讲给模型听，它照着写法参考写出模板；写出来的先过一遍检查，有错就把错误交回去让它改。
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { callAgent, type AgentCall, type AgentResult } from '../agents.ts';
import type { Pack } from '../packs/types.ts';
import { BUILTIN_TEMPLATES } from '../paths.ts';
import { checkTemplateText, type CheckResult } from './manage.ts';

const MAX_TRIES = 3;

const SYSTEM = `你负责为 Gavel 写流程模板（YAML）。Gavel 让几个 AI 模型分工完成一件事，用户在关键处确认。
- 严格按下面的写法参考写，只用参考里出现的字段、步骤类型、产出类型和自带提示词。
- 只输出一份完整的 template.yaml，放在一个 \`\`\`yaml 代码块里，代码块外面不要写别的。
- 字段值里的中文不需要加引号；参数默认值要加引号。
- 用户没说清楚的地方，按自带模板的常见做法补上（比如主笔和复核用不同的模型、复核不通过退回主笔、最后合并）。`;

// 从回复里取出 YAML：有代码块取代码块，没有就整段
export function extractYaml(text: string): string {
  const m = /```(?:ya?ml)?\s*\n([\s\S]*?)```/.exec(text);
  return (m ? m[1] : text).trim() + '\n';
}

export interface Generated { text: string; check: CheckResult; tries: number }

// base：在这份模板的基础上改（不给就是新写一份）
export async function generateTemplate(
  opts: { request: string; model: string; base?: string },
  pack: Pack,
  call: (c: AgentCall) => Promise<AgentResult> = callAgent,
): Promise<Generated> {
  if (!opts.request.trim()) throw new Error('先说说想要什么样的流程');
  const reference = await readFile(join(BUILTIN_TEMPLATES, 'REFERENCE.md'), 'utf8');
  const examples = await Promise.all(['default', 'tested'].map(async (id) => `## 自带模板 ${id}\n\n\`\`\`yaml\n${await readFile(join(BUILTIN_TEMPLATES, id, 'template.yaml'), 'utf8')}\`\`\``));
  const system = `${SYSTEM}\n\n# 写法参考\n\n${reference}\n\n# 例子\n\n${examples.join('\n\n')}`;
  let prompt = opts.base
    ? `在下面这份模板的基础上修改：\n\n\`\`\`yaml\n${opts.base}\`\`\`\n\n要改成：${opts.request.trim()}`
    : `请写一份流程模板：${opts.request.trim()}`;
  let session: string | undefined;
  let last: Generated | undefined;
  for (let tries = 1; tries <= MAX_TRIES; tries++) {
    const r = await call({ agent: opts.model, cwd: homedir(), access: 'none', system: session ? undefined : system, prompt, resume: session });
    session = r.sessionId;
    const text = extractYaml(r.text);
    const check = await checkTemplateText(null, text, pack);
    last = { text, check, tries };
    if (check.ok) return last;
    prompt = `这份模板没有通过检查，问题如下。请改正后重新输出完整的 template.yaml：\n\n${check.issues.map((i) => `- ${i.line ? `第 ${i.line} 行 ` : ''}${i.path ? `${i.path}：` : ''}${i.message}`).join('\n')}`;
  }
  return last!;
}
