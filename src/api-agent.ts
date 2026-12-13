// 走接口的模型（兼容 OpenAI 的 chat/completions）。
// 接口本身只会一问一答：要让它读文件，就由我们在外面转圈——它说要用哪个工具，我们做了把结果给它，直到它给出最终回答。
// 接口也不记对话，续接靠本地存一份消息记录。
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentCall, AgentResult } from './agents.ts';
import type { ApiModel } from './models.ts';
import { describeTool, READ_TOOLS, RUN_TOOL, runTool, WRITE_TOOLS } from './api-tools.ts';
import { HOME } from './store.ts';

type Msg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

// 一次调用里最多让模型用多少轮工具。到了就不再给工具，要它直接回答，免得没完没了地转下去
const MAX_TOOL_ROUNDS = 40;
const MAX_WRITE_ROUNDS = 120;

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
  // 允许读的步骤给它只读工具，要动手的步骤再加上写文件、改文件；模型能碰的范围就是这次调用的工作目录
  const canWrite = c.access === 'write' && !c.noFileWrites;
  const canRun = c.access === 'write' && !!c.runCommand;
  let useTools = c.access !== 'none';
  const tools = [...READ_TOOLS, ...(canWrite ? WRITE_TOOLS : []), ...(canRun ? [RUN_TOOL] : [])];
  if (!messages.length) {
    const about = !useTools ? '' : [
      canWrite
        ? '你可以用工具查看和修改当前工作目录里的文件（list_dir 列目录、read_file 读文件、search 搜内容、write_file 新建或整个覆盖、edit_file 改其中一段）。先看清现状再动手；改完用 read_file 确认。'
        : '你可以用工具查看当前工作目录里的文件（list_dir 列目录、read_file 读文件、search 搜内容），需要了解现状时先看再答。你不能修改任何文件。',
      canRun
        ? `你可以用 run_command 执行命令。${c.runCommandNote ?? ''}`
        : canWrite ? '你不能执行命令：测试等检查由后续的步骤负责，不要假装跑过。' : '',
    ].filter(Boolean).join('\n');
    const system = [c.system, about].filter(Boolean).join('\n\n');
    if (system) messages.push({ role: 'system', content: system });
  }
  // 不是每家都支持按 schema 输出，所以同时在提示词里把格式说清楚，拿到后自己解析
  const format = c.schema ? `\n\n最终回答只输出一个 JSON 对象，不要任何其他文字。它必须符合这个 JSON Schema：\n${JSON.stringify(c.schema)}` : '';
  messages.push({ role: 'user', content: c.prompt + format });

  let text = '';
  let structured: unknown;
  let costUsd = 0;
  // 出错时把已经花掉的钱带出去，调用方要入账；报错和日志里不能出现密钥（有的接口会把请求头回显出来）
  const fail = (message: string) => Object.assign(new Error(message.replaceAll(key, '***')), { costUsd });
  const url = `${m.baseUrl.replace(/\/$/, '')}/chat/completions`;
  // 有的接口不认 response_format，会直接报 400：那就去掉再试，反正提示词里已经把格式说清楚了
  let jsonMode = !!c.schema;

  const post = async () => {
    const timeout = AbortSignal.timeout(10 * 60 * 1000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: m.model, messages,
        ...(useTools ? { tools } : {}),
        // 带着工具时不要求 JSON 模式：有的接口两样不能同时用，而且中间几轮本来就不是 JSON
        ...(jsonMode && !useTools ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }).catch((e) => { throw fail(`连不上模型 ${m.name} 的接口（${url}）：${e?.message ?? e}`); });
    const body = await res.text();
    if (c.logFile) await appendFile(c.logFile, JSON.stringify({ at: new Date().toISOString(), status: res.status, body: body.slice(0, 20000).replaceAll(key, '***') }) + '\n');
    return { res, body };
  };

  // 问一次，拿到模型这一轮的回复（可能是最终回答，也可能是要用工具）
  const ask = async () => {
    let { res, body } = await post();
    if (!res.ok && useTools && [400, 404, 422, 501].includes(res.status)) {
      // 这个接口或这个模型不支持工具调用：退回到只看提示词，并让人知道
      useTools = false;
      // 要动手的步骤没有工具就什么都做不了，不能悄悄退回
      if (canWrite || canRun) throw fail(`模型 ${m.name} 的接口不支持工具调用（返回 ${res.status}），无法修改文件，请为该步骤更换模型：${body.slice(0, 200)}`);
      c.onEvent?.('text', `模型 ${m.name} 的接口不支持工具调用，这一步它读不了文件，只能根据给它的内容回答`);
      ({ res, body } = await post());
    }
    if (res.status === 400 && jsonMode && !useTools) { jsonMode = false; ({ res, body } = await post()); }
    if (!res.ok) throw fail(`模型 ${m.name} 的接口返回 ${res.status}：${body.slice(0, 300)}`);
    let data: any;
    try { data = JSON.parse(body); } catch { throw fail(`模型 ${m.name} 的接口返回的不是 JSON（可能是网关的报错页）：${body.slice(0, 200)}`); }
    const u = data.usage ?? {};
    costUsd += ((u.prompt_tokens ?? 0) * (m.priceIn ?? 0) + (u.completion_tokens ?? 0) * (m.priceOut ?? 0)) / 1e6;
    const msg = data.choices?.[0]?.message;
    if (data.error || !msg) throw fail(`模型 ${m.name} 的接口没有返回内容：${JSON.stringify(data.error ?? data).slice(0, 300)}`);
    return msg as { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };
  };

  let rounds = 0;
  // 输出不合格时再要一次，最多三次
  for (let attempt = 1; ; attempt++) {
    // 工具循环：模型要用工具就替它做，把结果接在对话后面，再问
    for (;;) {
      const msg = await ask();
      const calls = useTools ? (msg.tool_calls ?? []) : [];
      if (!calls.length) {
        if (typeof msg.content !== 'string') throw fail(`模型 ${m.name} 的接口没有返回内容`);
        text = msg.content;
        break;
      }
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls.map((t) => ({ id: t.id, type: 'function', function: t.function })) });
      for (const t of calls) {
        let result: string;
        if (t.function.name === 'run_command') {
          let a: any = {};
          try { a = JSON.parse(t.function.arguments || '{}'); } catch { /* 下面按缺参数处理 */ }
          c.onEvent?.('cmd', describeTool('run_command', t.function.arguments));
          result = !canRun ? '出错：这一步不能执行命令'
            : typeof a.command !== 'string' || !a.command.trim() ? '出错：要给出 command'
            : await c.runCommand!(a.command, a.timeout_sec).catch((e) => `出错：${e?.message ?? e}`);
          messages.push({ role: 'tool', tool_call_id: t.id, content: result });
          continue;
        }
        result = await runTool(c.cwd, t.function.name, t.function.arguments, canWrite);
        const wrote = /^(write|edit)_file$/.test(t.function.name) && !result.startsWith('出错');
        c.onEvent?.(wrote ? 'file' : 'tool', describeTool(t.function.name, t.function.arguments));
        messages.push({ role: 'tool', tool_call_id: t.id, content: result });
      }
      if (++rounds >= (canWrite || canRun ? MAX_WRITE_ROUNDS : MAX_TOOL_ROUNDS)) {
        useTools = false;
        messages.push({ role: 'user', content: canWrite || canRun ? '工具用得太多，不能再用了。请直接汇报已经完成了什么、还剩什么没做。' : '你已经查看了很多内容，不能再用工具了。请根据已经看到的直接给出最终回答。' });
      }
    }
    if (!c.schema) break;
    let problem: string | undefined;
    try {
      structured = parseJson(text);
      // 至少把必填字段查一遍：缺了字段的结果往下传，会在别处炸成看不懂的错
      const missing = ((c.schema as any).required ?? []).filter((k: string) => (structured as any)?.[k] === undefined);
      if (missing.length) problem = `缺少字段 ${missing.join('、')}`;
    } catch (e: any) { problem = e.message; }
    if (!problem) break;
    if (attempt >= 3) throw fail(`模型 ${m.name} 连续 ${attempt} 次没有按格式输出：${problem}`);
    messages.push({ role: 'assistant', content: text }, { role: 'user', content: `上面的输出不合格（${problem}）。请只输出一个符合要求的 JSON 对象。` });
  }
  messages.push({ role: 'assistant', content: text });
  await mkdir(join(HOME, 'sessions'), { recursive: true });
  await writeFile(sessionFile(sessionId), JSON.stringify(messages));
  c.onEvent?.('text', text.slice(0, 100));
  return { text, structured, sessionId, costUsd };
}
