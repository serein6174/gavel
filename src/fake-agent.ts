// 假模型：设置 GAVEL_FAKE_AGENTS=<脚本.json> 后，所有模型调用按脚本返回，不启动任何命令行。只用于测试。
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentCall, AgentResult } from './agents.ts';

interface FakeResponse {
  // 在「system + 换行 + prompt」里查找的子串
  when: string;
  text?: string;
  structured?: unknown;
  // 相对 cwd 的路径 → 文件内容
  writes?: Record<string, string>;
  // 最多用几次，不写则不限
  times?: number;
  // 写完文件后抛出这条错误，模拟运行中途被打断
  fail?: string;
}

interface Script { responses: FakeResponse[]; used: number[]; calls: number }

// 每个脚本文件各自计数：测试给每个场景拷一份脚本，互不影响
const scripts = new Map<string, Script>();

function load(path: string): Script {
  let s = scripts.get(path);
  if (!s) {
    const responses: FakeResponse[] = JSON.parse(readFileSync(path, 'utf8')).responses;
    s = { responses, used: responses.map(() => 0), calls: 0 };
    scripts.set(path, s);
  }
  return s;
}

export async function callFake(c: AgentCall): Promise<AgentResult> {
  const path = process.env.GAVEL_FAKE_AGENTS!;
  const s = load(path);
  const n = ++s.calls;
  const haystack = `${c.system ?? ''}\n${c.prompt}`;
  await appendFile(`${path}.calls.jsonl`, JSON.stringify({
    agent: c.agent, access: c.access, cwd: c.cwd, system: c.system ?? '', prompt: c.prompt, resume: c.resume ?? null, hasSchema: !!c.schema,
  }) + '\n');

  const i = s.responses.findIndex((r, k) => haystack.includes(r.when) && (r.times === undefined || s.used[k] < r.times));
  if (i < 0) throw new Error(`假模型：没有匹配的响应。提示词开头：${haystack.trim().slice(0, 200)}`);
  s.used[i] += 1;
  const r = s.responses[i];
  const fill = (t: string) => t.replaceAll('{{n}}', String(n)).replaceAll('{{agent}}', c.agent);

  for (const [rel, content] of Object.entries(r.writes ?? {})) {
    const f = join(c.cwd, rel);
    await mkdir(dirname(f), { recursive: true });
    await writeFile(f, fill(content));
  }
  if (r.fail) throw new Error(r.fail);
  const text = fill(r.text ?? '');
  c.onEvent?.('text', text.slice(0, 100));
  return { text, structured: c.schema ? r.structured : undefined, sessionId: c.resume ?? `fake-${n}`, costUsd: 0 };
}
