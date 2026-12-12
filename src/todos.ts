// 待办：先记下来、以后再跑的需求。整个工作台共用一份，存在数据目录里，不往仓库里放东西。
// 待办自己不记进度：跑起来之后，状态看它对应的那次运行。
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOME } from './store.ts';

export interface Todo {
  id: string;
  // 需求原文，跑的时候直接当作这次运行的需求
  text: string;
  // 在哪个仓库里做
  repo: string;
  // 建议用哪个流程；不写就在跑的时候选
  templateId?: string;
  createdAt: string;
  // 从哪次运行的哪一步留下来的（比如复核发现、这次不修的问题）
  source?: { runId: string; stage: string };
  // 跑起来之后对应的运行
  runId?: string;
}

const file = join(HOME, 'todos.json');

export async function listTodos(): Promise<Todo[]> {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return []; }
}

// 读、改、写排队进行：几处同时加待办时不互相盖掉
let queue: Promise<unknown> = Promise.resolve();
function change<T>(fn: (todos: Todo[]) => T): Promise<T> {
  const next = queue.then(async () => {
    const todos = await listTodos();
    const result = fn(todos);
    await mkdir(HOME, { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(todos, null, 2));
    await rename(`${file}.tmp`, file);
    return result;
  });
  queue = next.catch(() => {});
  return next;
}

export function addTodo(t: { text: string; repo: string; templateId?: string; source?: Todo['source'] }): Promise<Todo> {
  if (!t.text.trim()) throw new Error('待办的内容是空的');
  if (!t.repo.trim()) throw new Error('待办要指明在哪个仓库里做');
  return change((todos) => {
    const todo: Todo = { id: `t${Date.now().toString(36)}${randomBytes(2).toString('hex')}`, text: t.text.trim(), repo: t.repo, templateId: t.templateId, source: t.source, createdAt: new Date().toISOString() };
    todos.push(todo);
    return todo;
  });
}

export function updateTodo(id: string, patch: Partial<Pick<Todo, 'text' | 'templateId' | 'runId'>>): Promise<Todo> {
  return change((todos) => {
    const todo = todos.find((x) => x.id === id);
    if (!todo) throw new Error(`没有编号为 ${id} 的待办`);
    if (patch.text !== undefined && !patch.text.trim()) throw new Error('待办的内容是空的');
    Object.assign(todo, patch);
    return todo;
  });
}

export function removeTodo(id: string): Promise<void> {
  return change((todos) => {
    const i = todos.findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`没有编号为 ${id} 的待办`);
    todos.splice(i, 1);
  });
}
