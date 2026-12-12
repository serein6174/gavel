// 走接口的模型（兼容 OpenAI 的 chat/completions）。没有工具，只能看提示词里给它的内容。
// 接口本身不记对话，续接靠本地存一份消息记录。
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentCall, AgentResult } from './agents.ts';
import type { ApiModel } from './models.ts';
import { HOME } from './store.ts';

type Msg = { role: 'system' | 'user' | 'assistant'; content: string };

const sessionFile = (id: string) => join(HOME, 'sessions', `${id}.json`);

// 模型有时会把 JSON 包在代码块里，或者前后加几句话
function parseJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('没有找到 JSON');
  return JSON.parse(fenced.slice(start, end + 1));
}

export async function callApi(c: AgentCall, m: ApiModel, signal?: AbortSignal): Promise<AgentResult> {
  const key = process.env[m.keyEnv];
  if (!key) throw new Error(`模型 ${m.name} 需要环境变量 ${m.keyEnv} 里的密钥，现在是空的`);

  const sessionId = c.resume ?? randomUUID();
  let messages: Msg[] = [];
  if (c.resume) {
    try { messages = JSON.parse(await readFile(sessionFile(c.resume), 'utf8')); } catch { /* 记录丢了就当新对话 */ }
  }
  if (!messages.length && c.system) messages.push({ role: 'system', content: c.system });
  // 不是每家都支持按 schema 输出，所以同时在提示词里把格式说清楚，拿到后自己解析
  const format = c.schema ? `\n\n只输出一个 JSON 对象，不要任何其他文字。它必须符合这个 JSON Schema：\n${JSON.stringify(c.schema)}` : '';
  messages.push({ role: 'user', content: c.prompt + format });

  let text = '';
  let structured: unknown;
  let costUsd = 0;
  // 输出不是合格的 JSON 时再要一次
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${m.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: m.model, messages, ...(c.schema ? { response_format: { type: 'json_object' } } : {}) }),
      signal,
    });
    const body = await res.text();
    if (c.logFile) await appendFile(c.logFile, JSON.stringify({ at: new Date().toISOString(), status: res.status, body: body.slice(0, 20000) }) + '\n');
    if (!res.ok) throw new Error(`模型 ${m.name} 的接口返回 ${res.status}：${body.slice(0, 300)}`);
    const data = JSON.parse(body);
    text = data.choices?.[0]?.message?.content ?? '';
    const u = data.usage ?? {};
    costUsd += ((u.prompt_tokens ?? 0) * (m.priceIn ?? 0) + (u.completion_tokens ?? 0) * (m.priceOut ?? 0)) / 1e6;
    if (!c.schema) break;
    try { structured = parseJson(text); break; } catch (e: any) {
      if (attempt >= 3) throw new Error(`模型 ${m.name} 连续 ${attempt} 次没有按格式输出：${e.message}`);
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: '上面的输出不是合格的 JSON。请只输出一个符合要求的 JSON 对象。' });
    }
  }
  messages.push({ role: 'assistant', content: text });
  await mkdir(join(HOME, 'sessions'), { recursive: true });
  await writeFile(sessionFile(sessionId), JSON.stringify(messages));
  c.onEvent?.('text', text.slice(0, 100));
  return { text, structured, sessionId, costUsd };
}
