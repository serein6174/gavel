import { commands } from './agents.ts';
import { killTree, spawnTool } from './platform.ts';

export function codexRequest<T>(method: string, params?: object, timeoutMs = 15_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawnTool(commands.codex, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const send = (message: object) => child.stdin!.write(JSON.stringify(message) + '\n');
    let settled = false;
    const finish = (error?: Error, result?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killTree(child);
      if (error) reject(error);
      else resolve(result as T);
    };
    const timer = setTimeout(() => finish(new Error(`Codex 未在时限内回复 ${method}`)), timeoutMs);
    child.on('error', finish);
    child.stdin!.on('error', finish);
    child.on('close', () => finish(new Error(`Codex App Server 在回复 ${method} 前退出`)));
    let buffer = '';
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message?.id !== 1 && message?.id !== 2) continue;
        if (message.error) return finish(new Error(String(message.error.message ?? `${method} 失败`)));
        if (message.id === 2) return finish(undefined, message.result);
        if (settled) return;
        send({ method: 'initialized' });
        send({ id: 2, method, params });
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'gavel', title: 'Gavel', version: '1' } } });
  });
}
