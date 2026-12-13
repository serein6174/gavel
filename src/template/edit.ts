// 在流程图上改流程：插入、删除、修改一步，左右移动，包成循环或拆掉循环，增改角色。
// 每个操作都是读进模板文本、改结构、再写回文本：手写的注释和排版尽量保留，改完照常走模板检查。
import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from 'yaml';
import type { Kind } from './types.ts';

type Doc = Document.Parsed;
// 写回时不自动折行：原来写在一行里的 { … } 保持一行
const OUT = { lineWidth: 0, minContentWidth: 0 };

// 每种步骤插进来时的默认样子。写代码和写文档的提示词名字不同
const NAMES: Record<Kind, string> = { chat: '对话', parallel: '各出一份', judge: '评审', split: '拆分', execute: '主笔', verify: '复核', run: '运行测试', deliver: '合并' };
const IDS: Record<Kind, string> = { chat: 'brief', parallel: 'plan', judge: 'review', split: 'tasks', execute: 'exec', verify: 'verify', run: 'tests', deliver: 'merge' };
// 角色编号 → 默认模型和显示名
const ROLES: Record<string, { default: string; label: string }> = {
  ideator: { default: 'claude', label: '创意' }, planner_a: { default: 'claude', label: '规划 A' }, planner_b: { default: 'codex', label: '规划 B' },
  judge: { default: 'claude', label: '评审' }, splitter: { default: 'claude', label: '拆分' }, author: { default: 'claude', label: '主笔' }, reviewer: { default: 'codex', label: '复核' },
};

interface Where { seq: YAMLSeq; index: number; node: YAMLMap; loop: boolean }

function open(text: string): Doc {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`模板文本有语法错误，先修好再用图上编辑：${doc.errors[0].message.split('\n')[0]}`);
  if (!isSeq(doc.get('stages'))) throw new Error('模板里没有 stages 列表');
  return doc;
}

const idOf = (n: unknown) => (isMap(n) ? String(n.get('id') ?? n.get('loop') ?? '') : '');
const isLoopNode = (n: unknown): n is YAMLMap => isMap(n) && n.has('loop');

// 按执行顺序走一遍所有步骤和循环
function walk(seq: YAMLSeq, fn: (w: Where) => void) {
  seq.items.forEach((node, index) => {
    if (!isMap(node)) return;
    fn({ seq, index, node, loop: isLoopNode(node) });
    const inner = node.get('stages');
    if (isLoopNode(node) && isSeq(inner)) walk(inner, fn);
  });
}

function find(doc: Doc, id: string): Where {
  let hit: Where | undefined;
  walk(doc.get('stages') as YAMLSeq, (w) => { if (idOf(w.node) === id) hit = w; });
  if (!hit) throw new Error(`模板里没有 ${id}`);
  return hit;
}

function allIds(doc: Doc): string[] {
  const out: string[] = [];
  walk(doc.get('stages') as YAMLSeq, (w) => out.push(idOf(w.node)));
  return out;
}

// 步骤按执行顺序（不含循环本身）
function stagesInOrder(doc: Doc): YAMLMap[] {
  const out: YAMLMap[] = [];
  walk(doc.get('stages') as YAMLSeq, (w) => { if (!w.loop) out.push(w.node); });
  return out;
}

const unique = (taken: string[], base: string) => {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
};

const list = (n: unknown): string[] => (isSeq(n) ? n.items.map((x) => String(isScalar(x) ? x.value : x)) : []);

function ensureRole(doc: Doc, id: string) {
  if (!isMap(doc.get('roles'))) doc.set('roles', doc.createNode({}));
  const roles = doc.get('roles') as YAMLMap;
  if (!roles.has(id)) roles.set(id, doc.createNode(ROLES[id] ?? { default: 'claude', label: id }, { flow: true }));
}

// 插入一步。parent：插在哪个循环里（null 是最外层）；index：插在第几个位置
export function insertStage(text: string, at: { parent: string | null; index: number }, kind: Kind): { text: string; id: string } {
  const doc = open(text);
  const docs = doc.get('domain') === 'docs';
  const seq = at.parent ? find(doc, at.parent).node.get('stages') as YAMLSeq : doc.get('stages') as YAMLSeq;
  if (!isSeq(seq)) throw new Error(`${at.parent} 不是循环`);
  const index = Math.max(0, Math.min(at.index, seq.items.length));
  // 插入位置之前的步骤（按执行顺序）：先放一个占位，看它前面有谁
  const marker = doc.createNode({ id: '__insert__' }) as YAMLMap;
  seq.items.splice(index, 0, marker);
  const order = stagesInOrder(doc);
  const before = order.slice(0, order.indexOf(marker));
  seq.items.splice(index, 1);
  const prev = before.filter((s) => s.get('kind') !== 'deliver').at(-1);
  const exec = before.findLast((s) => s.get('kind') === 'execute');
  const id = unique(allIds(doc), IDS[kind]);
  const prevId = prev ? String(prev.get('id')) : undefined;
  const fromRequest = !prev || (prev.get('kind') === 'execute' && list(prev.get('inputs')).every((x) => x.startsWith('params.')));
  const s: Record<string, unknown> = { id, name: NAMES[kind], kind };
  switch (kind) {
    case 'chat':
      ensureRole(doc, 'ideator');
      Object.assign(s, { role: 'ideator', access: 'read', inputs: ['params.request'], system: 'builtin:brief-system', finalize: 'builtin:brief-finalize', output: { type: 'brief' } });
      break;
    case 'parallel':
      ensureRole(doc, 'planner_a'); ensureRole(doc, 'planner_b');
      Object.assign(s, { roles: ['planner_a', 'planner_b'], access: 'read', inputs: [prevId ?? 'params.request'], system: docs ? 'builtin:outline-system' : 'builtin:plan-system', prompt: docs ? 'builtin:outline' : 'builtin:plan', output: { type: docs ? 'outline' : 'plan' } });
      break;
    case 'judge': {
      const cand = before.findLast((x) => x.get('kind') === 'parallel');
      if (!cand) throw new Error('评审要放在「各出一份」后面');
      ensureRole(doc, 'judge');
      Object.assign(s, { roles: ['judge'], access: 'read', candidates: String(cand.get('id')), inputs: list(cand.get('inputs')), mode: 'merge', anonymize: true, system: 'builtin:judge-system', prompt: 'builtin:judge-merge', output: { type: docs ? 'outline' : 'plan' } });
      break;
    }
    case 'split':
      if (docs) throw new Error('写文档的流程还不支持拆分');
      ensureRole(doc, 'splitter');
      Object.assign(s, { role: 'splitter', access: 'read', inputs: [prevId ?? 'params.request'], system: 'builtin:split-system', prompt: 'builtin:split', output: { type: 'tasks' } });
      break;
    case 'execute': {
      if (stagesInOrder(doc).some((x) => x.get('kind') === 'execute')) throw new Error('一份流程里只能有一个主笔（execute）');
      ensureRole(doc, 'author');
      const plain = !prevId;
      Object.assign(s, {
        role: 'author', access: 'write', inputs: plain ? ['params.request'] : [prevId],
        system: docs ? 'builtin:write-system' : 'builtin:execute-system',
        prompt: plain ? (docs ? 'builtin:write-from-request' : 'builtin:execute-from-request') : (docs ? 'builtin:write' : 'builtin:execute'),
        fix: 'builtin:fix', output: { type: 'changeset' },
      });
      break;
    }
    case 'verify':
    case 'run': {
      if (!exec) throw new Error(`${NAMES[kind]}要放在主笔后面`);
      const execId = String(exec.get('id'));
      const inputs = [...new Set([...list(exec.get('inputs')), execId])];
      if (kind === 'run') Object.assign(s, { command: 'npm test', timeout_sec: 600, inputs: [execId], output: { type: 'check' } });
      else {
        ensureRole(doc, 'reviewer');
        Object.assign(s, { role: 'reviewer', access: 'read+run', inputs, system: 'builtin:verify-system', prompt: fromRequest || inputs.every((x) => x.startsWith('params.') || x === execId) ? 'builtin:verify-from-request' : 'builtin:verify', output: { type: 'findings' } });
      }
      break;
    }
    case 'deliver':
      if (!exec) throw new Error('合并要放在主笔后面');
      Object.assign(s, { inputs: [String(exec.get('id'))], action: docs ? 'export' : 'merge' });
      break;
  }
  s.gate = kind === 'run' ? 'auto' : 'always';
  seq.items.splice(index, 0, doc.createNode(s));
  // 插进循环里的复核、运行测试：也算进循环的退出条件，没通过同样退回
  if (at.parent && (kind === 'verify' || kind === 'run')) {
    const loop = find(doc, at.parent).node;
    loop.set('until', [String(loop.get('until') ?? ''), `${id}.passed`].filter(Boolean).join(' and '));
    const fb = loop.get('feedback');
    if (isMap(fb) && isSeq(fb.get('from'))) (fb.get('from') as YAMLSeq).items.push(doc.createNode(id));
  }
  return { text: doc.toString(OUT), id };
}

// 删掉一步（或一个循环连同里面的步骤），并把别处对它的引用一起清掉
export function removeStage(text: string, id: string): string {
  const doc = open(text);
  const w = find(doc, id);
  const gone = new Set<string>([id]);
  if (w.loop) walk(w.node.get('stages') as YAMLSeq, (x) => gone.add(idOf(x.node)));
  w.seq.items.splice(w.index, 1);
  cleanRefs(doc, gone);
  return doc.toString(OUT);
}

function cleanRefs(doc: Doc, gone: Set<string>) {
  const keep = (seq: unknown) => { if (isSeq(seq)) seq.items = seq.items.filter((x) => !gone.has(String(isScalar(x) ? x.value : x))); };
  const loops: Where[] = [];
  walk(doc.get('stages') as YAMLSeq, (w) => {
    if (w.loop) { loops.push(w); return; }
    keep(w.node.get('inputs'));
    for (const k of ['candidates', 'split']) if (gone.has(String(w.node.get(k)))) w.node.delete(k);
    if (!w.node.has('split')) { w.node.delete('task_review'); w.node.delete('parallel'); }
    const req = w.node.get('requires');
    if (isSeq(req)) req.items = req.items.filter((x) => !gone.has(String(isScalar(x) ? x.value : x).replace(/\.passed$/, '')));
  });
  for (const l of loops) {
    const until = String(l.node.get('until') ?? '').split(/\s+and\s+/).filter((p) => p && !gone.has(p.trim().replace(/\.passed$/, '')));
    const fb = l.node.get('feedback');
    if (isMap(fb)) keep(fb.get('from'));
    const inner = l.node.get('stages');
    const at = l.seq.items.indexOf(l.node);
    // 没有了退出条件或退回的去处，循环就没意义了：拆掉，里面的步骤留着
    if (!until.length || (isMap(fb) && (!list(fb.get('from')).length || gone.has(String(fb.get('to')))))) l.seq.items.splice(at, 1, ...(isSeq(inner) ? inner.items : []));
    else l.node.set('until', until.join(' and '));
  }
}

// 改一步的几个字段。值为 undefined 表示删掉这个字段
export function updateStage(text: string, id: string, patch: Record<string, unknown>): string {
  const doc = open(text);
  const w = find(doc, id);
  const newId = patch.id ?? patch.loop;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === '') w.node.delete(k);
    else w.node.set(k, Array.isArray(v) || (typeof v === 'object' && v) ? doc.createNode(v, { flow: true }) : v);
  }
  // 改了编号：别处的引用跟着改
  if (typeof newId === 'string' && newId !== id) renameRefs(doc, id, newId);
  return doc.toString(OUT);
}

function renameRefs(doc: Doc, from: string, to: string) {
  const swap = (seq: unknown) => { if (isSeq(seq)) seq.items = seq.items.map((x) => (String(isScalar(x) ? x.value : x) === from ? doc.createNode(to) : x)); };
  walk(doc.get('stages') as YAMLSeq, (w) => {
    if (w.loop) {
      w.node.set('until', String(w.node.get('until') ?? '').split(/\s+and\s+/).map((p) => (p.trim() === `${from}.passed` ? `${to}.passed` : p.trim())).join(' and '));
      const fb = w.node.get('feedback');
      if (isMap(fb)) { swap(fb.get('from')); if (fb.get('to') === from) fb.set('to', to); }
      return;
    }
    swap(w.node.get('inputs'));
    for (const k of ['candidates', 'split']) if (w.node.get(k) === from) w.node.set(k, to);
    const req = w.node.get('requires');
    if (isSeq(req)) req.items = req.items.map((x) => (String(isScalar(x) ? x.value : x) === `${from}.passed` ? doc.createNode(`${to}.passed`) : x));
  });
}

// 和左右相邻的一步（或循环）换位置
export function moveStage(text: string, id: string, dir: -1 | 1): string {
  const doc = open(text);
  const w = find(doc, id);
  const to = w.index + dir;
  if (to < 0 || to >= w.seq.items.length) return text;
  const [x] = w.seq.items.splice(w.index, 1);
  w.seq.items.splice(to, 0, x);
  return doc.toString(OUT);
}

// 把同一层里连续的几步包成循环：复核（或跑命令）没通过就退回主笔
export function wrapLoop(text: string, ids: string[]): { text: string; id: string } {
  const doc = open(text);
  const ws = ids.map((id) => find(doc, id));
  if (!ws.length) throw new Error('先选中要包进循环的步骤');
  if (ws.some((w) => w.seq !== ws[0].seq)) throw new Error('只能把同一层里的步骤包成循环');
  const idx = ws.map((w) => w.index).sort((a, b) => a - b);
  if (idx.some((v, i) => i > 0 && v !== idx[i - 1] + 1)) throw new Error('只能把连在一起的几步包成循环');
  const inner: YAMLMap[] = [];
  for (const w of ws) w.loop ? walk(w.node.get('stages') as YAMLSeq, (x) => { if (!x.loop) inner.push(x.node); }) : inner.push(w.node);
  const exec = inner.find((s) => s.get('kind') === 'execute');
  const checks = inner.filter((s) => s.get('kind') === 'verify' || s.get('kind') === 'run').map((s) => String(s.get('id')));
  if (!exec || !checks.length) throw new Error('循环里要有主笔，以及复核或运行测试：没通过时才有地方退回');
  if (inner.some((s) => s.get('kind') === 'deliver')) throw new Error('合并不能放进循环');
  const id = unique(allIds(doc), 'fix');
  const seq = ws[0].seq;
  const picked = seq.items.slice(idx[0], idx.at(-1)! + 1);
  const loop = doc.createNode({ loop: id, name: '修改与复核', max: 3, until: checks.map((c) => `${c}.passed`).join(' and '), feedback: { from: checks, to: String(exec.get('id')) }, on_max: 'gate', stages: [] }) as YAMLMap;
  (loop.get('feedback') as YAMLMap).flow = true;
  (loop.get('stages') as YAMLSeq).items = picked;
  seq.items.splice(idx[0], picked.length, loop);
  return { text: doc.toString(OUT), id };
}

// 拆掉循环：里面的步骤原样放回循环所在的位置
export function unwrapLoop(text: string, id: string): string {
  const doc = open(text);
  const w = find(doc, id);
  if (!w.loop) throw new Error(`${id} 不是循环`);
  const inner = w.node.get('stages');
  w.seq.items.splice(w.index, 1, ...(isSeq(inner) ? inner.items : []));
  return doc.toString(OUT);
}

// 新增或修改一个角色；model 为空字符串且 optional 时表示可以不启用
export function setRole(text: string, id: string, role: { label?: string; default: string; optional?: boolean }): string {
  if (!/^[a-z][a-z0-9_]{0,29}$/.test(id)) throw new Error('角色编号只能用小写字母、数字和 _，以字母开头');
  const doc = open(text);
  if (!isMap(doc.get('roles'))) doc.set('roles', doc.createNode({}));
  const value: Record<string, unknown> = { default: role.default, ...(role.label ? { label: role.label } : {}), ...(role.optional ? { optional: true } : {}) };
  (doc.get('roles') as YAMLMap).set(id, doc.createNode(value, { flow: true }));
  return doc.toString(OUT);
}

// 删掉一个角色；还有步骤在用它时不让删
export function removeRole(text: string, id: string): string {
  const doc = open(text);
  const users = stagesInOrder(doc).filter((s) => s.get('role') === id || list(s.get('roles')).includes(id) || s.get('task_review') === id).map((s) => String(s.get('name') ?? s.get('id')));
  const escal: string[] = [];
  walk(doc.get('stages') as YAMLSeq, (w) => { const fb = w.node.get('feedback'); if (w.loop && isMap(fb) && fb.get('escalate') === id) escal.push(String(w.node.get('name'))); });
  if (users.length || escal.length) throw new Error(`还有步骤在用角色 ${id}：${[...users, ...escal].join('、')}`);
  (doc.get('roles') as YAMLMap)?.delete(id);
  const cons = doc.get('constraints');
  if (isSeq(cons)) cons.items = cons.items.filter((c) => !(isMap(c) && list(c.get('differ')).includes(id)));
  return doc.toString(OUT);
}

// 给编辑面板用：读出角色、参数和每一步（按执行顺序，含循环）。文本有语法错误时返回 null
export interface Inspected {
  domain: string;
  params: string[];
  roles: Record<string, { default: string; label?: string; optional?: boolean }>;
  nodes: { id: string; loop: boolean; spec: Record<string, any>; parent: string | null }[];
}

export function inspect(text: string): Inspected | null {
  const doc = parseDocument(text);
  if (doc.errors.length || !isSeq(doc.get('stages'))) return null;
  const js = doc.toJS() as Record<string, any>;
  const nodes: Inspected['nodes'] = [];
  const visit = (items: any[], parent: string | null) => {
    for (const n of items ?? []) {
      if (!n || typeof n !== 'object') continue;
      const loop = 'loop' in n;
      nodes.push({ id: String(loop ? n.loop : n.id), loop, spec: n, parent });
      if (loop) visit(n.stages, String(n.loop));
    }
  };
  visit(js.stages, null);
  return { domain: js.domain ?? 'code', params: Object.keys(js.params ?? { request: {} }), roles: js.roles ?? {}, nodes };
}
