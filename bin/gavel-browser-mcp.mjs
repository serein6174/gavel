#!/usr/bin/env node
// 给订阅命令行（claude、codex）用的本地工具服务：把它们的浏览器工具调用转给正在运行的 Gavel 桌面版。
// 走标准输入输出，一行一条 JSON-RPC。要连的地址、口令、会话和工作目录从环境变量来，由 Gavel 在启动命令行时给好。
import { createInterface } from 'node:readline';

const { GAVEL_BRIDGE_URL: url, GAVEL_BRIDGE_TOKEN: token, GAVEL_BRIDGE_SESSION: session, GAVEL_BRIDGE_CWD: cwd } = process.env;
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const call = async (path, body) => {
  const res = await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Gavel 没有接受这次调用（${res.status}）`);
  return res.json();
};

createInterface({ input: process.stdin }).on('line', async (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  // 通知（没有 id）不用回
  if (m.id === undefined || m.id === null) return;
  try {
    if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'gavel', version: '1' } } });
    if (m.method === 'ping') return send({ jsonrpc: '2.0', id: m.id, result: {} });
    if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: (await call('/tools', {})).tools } });
    if (m.method === 'tools/call') {
      const r = await call('/call', { session, cwd, name: m.params?.name, args: m.params?.arguments ?? {} });
      return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: r.text }], isError: String(r.text).startsWith('出错：') } });
    }
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `不支持 ${m.method}` } });
  } catch (e) {
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: String(e?.message ?? e) } });
  }
});
