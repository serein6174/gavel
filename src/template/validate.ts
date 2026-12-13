// 模板校验：结构、引用、类型匹配、角色约束。所有问题一次报全，不在第一个错误处停下。
import { modelInfo, modelNames } from '../models.ts';
import type { Pack } from '../packs/types.ts';
import { KINDS, isLoop, type Kind, type LoopSpec, type NodeSpec, type StageSpec, type Template } from './types.ts';

export type At = (string | number)[];
export interface RawIssue { at: At; message: string }


const TOP_KEYS = ['gavel', 'domain', 'name', 'description', 'params', 'roles', 'constraints', 'limits', 'stages'];
const STAGE_KEYS = ['id', 'name', 'kind', 'role', 'roles', 'access', 'inputs', 'candidates', 'system', 'prompt', 'finalize', 'fix', 'output', 'mode', 'anonymize', 'blind', 'command', 'timeout_sec', 'action', 'requires', 'split', 'task_review', 'parallel', 'gate'];
const LOOP_KEYS = ['loop', 'name', 'max', 'until', 'feedback', 'on_max', 'stages'];
// 设计稿里有、但还没实现的字段：明确拒绝，不静默忽略
const LATER_KEYS = ['when', 'checklist', 'rubric', 'tally', 'exclude_own'];

const ACCESS: Record<Kind, string[]> = {
  chat: ['none', 'read'],
  parallel: ['none', 'read'],
  judge: ['none', 'read'],
  split: ['none', 'read'],
  execute: ['write'],
  verify: ['read', 'read+run'],
  run: [],
  deliver: [],
};

const isObj = (x: unknown): x is Record<string, any> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
// 有「通过 / 不通过」结论的积木
const hasPassed = (kind: unknown) => kind === 'verify' || kind === 'run';

// 按执行顺序展开所有积木（循环体原地展开）
export function order(t: { stages: NodeSpec[] }): StageSpec[] {
  const out: StageSpec[] = [];
  const walk = (nodes: NodeSpec[]) => { for (const n of nodes) isLoop(n) ? walk(n.stages) : out.push(n); };
  walk(t.stages);
  return out;
}

// 包住某块积木的循环，由外到内
export function loopsOf(t: { stages: NodeSpec[] }, stageId: string): LoopSpec[] {
  const find = (nodes: NodeSpec[], path: LoopSpec[]): LoopSpec[] | null => {
    for (const n of nodes) {
      if (isLoop(n)) {
        const r = find(n.stages, [...path, n]);
        if (r) return r;
      } else if (n.id === stageId) return path;
    }
    return null;
  };
  return find(t.stages, []) ?? [];
}

export function allLoops(t: { stages: NodeSpec[] }): LoopSpec[] {
  const out: LoopSpec[] = [];
  const walk = (nodes: NodeSpec[]) => { for (const n of nodes) if (isLoop(n)) { out.push(n); walk(n.stages); } };
  walk(t.stages);
  return out;
}

// until 表达式里引用的积木编号；写法不合法返回 null
export function untilRefs(expr: string): string[] | null {
  const parts = expr.split(/\s+and\s+/);
  const ids: string[] = [];
  for (const p of parts) {
    const m = /^([a-z0-9-]+)\.passed$/.exec(p.trim());
    if (!m) return null;
    ids.push(m[1]);
  }
  return ids;
}

export function validate(doc: unknown, pack: Pack): RawIssue[] {
  const issues: RawIssue[] = [];
  const err = (at: At, message: string) => { issues.push({ at, message }); };
  if (!isObj(doc)) return [{ at: [], message: '模板应该是一个对象' }];

  const checkKeys = (obj: Record<string, any>, allowed: string[], at: At) => {
    for (const k of Object.keys(obj)) {
      if (allowed.includes(k)) continue;
      err([...at, k], LATER_KEYS.includes(k) ? `字段 ${k} 还不支持` : `未知字段 ${k}`);
    }
  };

  checkKeys(doc, TOP_KEYS, []);
  if (doc.gavel !== 1) err(['gavel'], '格式版本 gavel 必须是 1');
  if (!isStr(doc.name)) err(['name'], '缺少模板名字 name');

  const params: Record<string, any> = isObj(doc.params) ? doc.params : {};
  if (doc.params !== undefined && !isObj(doc.params)) err(['params'], 'params 应该是一个对象');
  for (const [k, v] of Object.entries(params)) {
    if (!isObj(v) || v.type !== 'text') err(['params', k], `参数 ${k} 的 type 目前只支持 text`);
    if (isObj(v) && v.default !== undefined && typeof v.default !== 'string') err(['params', k], `参数 ${k} 的默认值要写成文字（加引号）`);
  }

  if (doc.limits !== undefined) {
    if (!isObj(doc.limits)) err(['limits'], 'limits 应该是一个对象');
    else {
      checkKeys(doc.limits, ['budget_usd'], ['limits']);
      if (doc.limits.budget_usd !== undefined && !(typeof doc.limits.budget_usd === 'number' && doc.limits.budget_usd > 0)) err(['limits', 'budget_usd'], 'budget_usd 应该是大于 0 的数字（美元）');
    }
  }

  const roles: Record<string, any> = isObj(doc.roles) ? doc.roles : {};
  if (!isObj(doc.roles)) err(['roles'], '缺少角色定义 roles');
  for (const [k, v] of Object.entries(roles)) {
    if (isObj(v) && v.optional === true && v.default === '') continue;
    if (!isObj(v) || !isStr(v.default)) err(['roles', k], `角色 ${k} 缺少默认模型 default`);
  }

  if (doc.constraints !== undefined && !Array.isArray(doc.constraints)) err(['constraints'], 'constraints 应该是一个列表');
  (Array.isArray(doc.constraints) ? doc.constraints : []).forEach((c: any, i: number) => {
    const at: At = ['constraints', i];
    if (!isObj(c) || !Array.isArray(c.differ) || c.differ.length < 2) return err(at, '约束要写 differ: [角色, 角色, …]，至少两个角色');
    c.differ.forEach((r: any, k: number) => { if (!(r in roles)) err([...at, 'differ', k], `角色 ${r} 没有定义`); });
    if (c.by !== 'model' && c.by !== 'vendor') err([...at, 'by'], 'by 只能是 model 或 vendor');
    if (c.level !== 'require' && c.level !== 'prefer') err([...at, 'level'], 'level 只能是 require 或 prefer');
  });

  if (!Array.isArray(doc.stages) || doc.stages.length === 0) {
    err(['stages'], '缺少积木列表 stages');
    return issues;
  }

  // 第一遍：结构、编号唯一，按执行顺序收集积木
  const seen = new Map<string, { spec: Record<string, any>; at: At; index: number; loops: string[] }>();
  const loopIds = new Set<string>();
  const loops: { spec: Record<string, any>; at: At; body: string[] }[] = [];
  let index = 0;
  const walk = (nodes: unknown[], at: At, inLoops: string[], bodies: string[][]) => {
    nodes.forEach((n, i) => {
      const here: At = [...at, i];
      if (!isObj(n)) return err(here, '积木应该是一个对象');
      if ('loop' in n) {
        checkKeys(n, LOOP_KEYS, here);
        if (!isStr(n.loop) || !/^[a-z0-9-]+$/.test(n.loop)) err([...here, 'loop'], '循环编号只能用小写字母、数字和 -');
        else if (loopIds.has(n.loop) || seen.has(n.loop)) err([...here, 'loop'], `编号 ${n.loop} 重复了`);
        else loopIds.add(n.loop);
        if (!isStr(n.name)) err([...here, 'name'], '循环缺少名字 name');
        if (!Number.isInteger(n.max) || n.max < 1) err([...here, 'max'], 'max 应该是不小于 1 的整数');
        if (n.on_max !== undefined && n.on_max !== 'gate') err([...here, 'on_max'], 'on_max 目前只支持 gate');
        if ('gate' in n) err([...here, 'gate'], '循环上的 gate 还不支持');
        const body: string[] = [];
        loops.push({ spec: n, at: here, body });
        if (!Array.isArray(n.stages) || n.stages.length === 0) err([...here, 'stages'], '循环体 stages 不能为空');
        else walk(n.stages, [...here, 'stages'], [...inLoops, String(n.loop)], [...bodies, body]);
        return;
      }
      checkKeys(n, STAGE_KEYS, here);
      if (!isStr(n.id) || !/^[a-z0-9-]+$/.test(n.id)) return err([...here, 'id'], '积木编号 id 只能用小写字母、数字和 -');
      if (seen.has(n.id) || loopIds.has(n.id)) return err([...here, 'id'], `编号 ${n.id} 重复了`);
      seen.set(n.id, { spec: n, at: here, index: index++, loops: inLoops });
      for (const b of bodies) b.push(n.id);
    });
  };
  walk(doc.stages, ['stages'], [], []);

  const typeOf = (id: string): string | undefined => seen.get(id)?.spec.output?.type;

  // 引用检查：参数，或排在自己前面的积木
  const checkRef = (ref: unknown, self: { index: number }, at: At): string | null => {
    if (!isStr(ref)) { err(at, '这里应该写一个引用'); return null; }
    if (ref.startsWith('params.')) {
      if (!(ref.slice(7) in params)) err(at, `引用了不存在的参数 ${ref.slice(7)}`);
      return null;
    }
    const target = seen.get(ref);
    if (!target) { err(at, `引用了不存在的积木 ${ref}`); return null; }
    if (target.index >= self.index) { err(at, `只能引用排在它前面的积木，${ref} 排在后面`); return null; }
    return ref;
  };

  // 第二遍：逐块积木检查
  for (const [id, s] of seen) {
    const n = s.spec;
    const at = s.at;
    if (!isStr(n.name)) err([...at, 'name'], `积木 ${id} 缺少名字 name`);
    if (!KINDS.includes(n.kind)) {
      err([...at, 'kind'], n.kind === 'run' ? '积木类型 run 还不支持' : `未知的积木类型 ${n.kind}`);
      continue;
    }
    const kind: Kind = n.kind;

    if (!['always', 'on-issue', 'auto'].includes(n.gate)) err([...at, 'gate'], 'gate 只能写 always、on-issue 或 auto');
    else if (kind === 'deliver' && n.gate !== 'always') err([...at, 'gate'], '交付步骤始终需要你确认，gate 只能写 always');

    // 角色
    const multi = kind === 'parallel' || kind === 'judge';
    if (kind === 'deliver' || kind === 'run') {
      if (n.role !== undefined || n.roles !== undefined) err([...at, 'role'], `${kind} 不需要角色`);
    } else if (multi) {
      if (n.role !== undefined) err([...at, 'role'], `${kind} 用 roles（列表），不用 role`);
      if (!Array.isArray(n.roles) || n.roles.length === 0) err([...at, 'roles'], `${kind} 缺少 roles`);
      else {
        n.roles.forEach((r: any, k: number) => { if (!(r in roles)) err([...at, 'roles', k], `角色 ${r} 没有定义`); });
        if (kind === 'parallel' && n.roles.length < 2) err([...at, 'roles'], 'parallel 至少要两个角色');
        if (new Set(n.roles).size !== n.roles.length) err([...at, 'roles'], '同一个角色不能写两次；想让同一个模型出两份，就定义两个角色、绑同一个模型');
        if (kind === 'judge' && n.roles.length !== 1) err([...at, 'roles'], '多个评委还不支持，目前 judge 只能有一个角色');
      }
    } else {
      if (n.roles !== undefined) err([...at, 'roles'], `${kind} 用 role（单个），不用 roles`);
      if (!isStr(n.role)) err([...at, 'role'], `${kind} 缺少 role`);
      else if (!(n.role in roles)) err([...at, 'role'], `角色 ${n.role} 没有定义`);
    }

    // 权限
    if (kind === 'deliver' || kind === 'run') {
      if (n.access !== undefined) err([...at, 'access'], `${kind} 不需要 access`);
    } else if (!ACCESS[kind].includes(n.access)) {
      err([...at, 'access'], `${kind} 的 access 只能是 ${ACCESS[kind].join(' 或 ')}`);
    }

    // 输入
    const inputs: string[] = [];
    if (!Array.isArray(n.inputs) || n.inputs.length === 0) err([...at, 'inputs'], `积木 ${id} 缺少 inputs`);
    else n.inputs.forEach((r: unknown, k: number) => { const ok = checkRef(r, s, [...at, 'inputs', k]); if (ok) inputs.push(ok); });

    // 提示词
    const checkPrompt = (key: string, required: boolean) => {
      const v = n[key];
      if (v === undefined) { if (required) err([...at, key], `${kind} 缺少提示词 ${key}`); return; }
      if (!isStr(v)) return err([...at, key], `${key} 应该是 builtin:<名字> 或模板目录下的文件路径`);
      if (v.startsWith('builtin:')) {
        if (!(v.slice(8) in pack.prompts)) err([...at, key], `没有内置提示词 ${v.slice(8)}`);
      } else if (v.startsWith('/') || v.split(/[\\/]/).includes('..') || /^[a-z]+:\/\//i.test(v)) {
        err([...at, key], '提示词文件必须在模板目录里，不能用绝对路径、.. 或网址');
      }
    };
    if (kind === 'run') {
      for (const k of ['system', 'prompt']) if (n[k] !== undefined) err([...at, k], 'run 直接执行命令，不需要提示词');
      if (!isStr(n.command)) err([...at, 'command'], 'run 缺少要执行的命令 command');
      else if (!n.command.trim()) err([...at, 'command'], 'run 的命令不能是空的');
      else {
        for (const m of n.command.matchAll(/\$\{params\.([\w-]+)\}/g)) if (!(m[1] in params)) err([...at, 'command'], `命令里用了不存在的参数 ${m[1]}`);
        // 写错的占位符（少个 s、多了空格）会原样交给 sh，到运行时才报错
        for (const m of n.command.matchAll(/\$\{\s*params?\b[^}]*\}/g)) if (!/^\$\{params\.[\w-]+\}$/.test(m[0])) err([...at, 'command'], `参数的写法是 \${params.名字}，这里写成了 ${m[0]}`);
      }
      if (n.timeout_sec !== undefined && !(Number.isInteger(n.timeout_sec) && n.timeout_sec > 0 && n.timeout_sec <= 86400)) err([...at, 'timeout_sec'], 'timeout_sec 应该是 1 到 86400 之间的整数（秒）');
    } else if (kind !== 'deliver') {
      checkPrompt('system', kind === 'chat');
      checkPrompt('prompt', kind !== 'chat');
      if (kind === 'chat') checkPrompt('finalize', true);
      if (kind === 'execute') checkPrompt('fix', true);
    }
    const only = (key: string, kinds: Kind[]) => { if (n[key] !== undefined && !kinds.includes(kind)) err([...at, key], `${key} 只能用在 ${kinds.join('、')} 上`); };
    only('finalize', ['chat']);
    only('fix', ['execute']);
    only('candidates', ['judge']);
    only('mode', ['judge']);
    only('anonymize', ['judge']);
    only('blind', ['parallel']);
    if (n.blind !== undefined && typeof n.blind !== 'boolean') err([...at, 'blind'], 'blind 只能写 true 或 false');
    only('command', ['run']);
    only('timeout_sec', ['run']);
    only('split', ['execute']);
    only('task_review', ['execute']);
    only('parallel', ['execute']);
    if (n.split !== undefined) {
      const sp = checkRef(n.split, s, [...at, 'split']);
      if (sp && seen.get(sp)!.spec.kind !== 'split') err([...at, 'split'], `split 要指向一块 split 积木，${sp} 不是`);
      if (pack.workspace !== 'git') err([...at, 'split'], `${pack.label}的流程还不支持拆分并行`);
      if (!isStr(n.task_review)) err([...at, 'task_review'], '拆分并行要写 task_review：每条任务由哪个角色复核');
    }
    if (n.task_review !== undefined && n.split === undefined) err([...at, 'task_review'], 'task_review 只在写了 split 时有用');
    if (n.task_review !== undefined && !(isStr(n.task_review) && n.task_review in roles)) err([...at, 'task_review'], `角色 ${n.task_review} 没有定义`);
    if (n.parallel !== undefined && !(Number.isInteger(n.parallel) && n.parallel >= 1 && n.parallel <= 8)) err([...at, 'parallel'], 'parallel 应该是 1 到 8 之间的整数');
    if (n.parallel !== undefined && n.split === undefined) err([...at, 'parallel'], 'parallel 只在写了 split 时有用');
    only('action', ['deliver']);
    only('requires', ['deliver']);

    // 输出类型
    const out = n.output?.type;
    if (kind === 'deliver') {
      if (n.output !== undefined) err([...at, 'output'], 'deliver 没有产出');
    } else if (!isStr(out)) err([...at, 'output'], `积木 ${id} 缺少 output.type`);
    else if (!(out in pack.types)) err([...at, 'output', 'type'], `没有产物类型 ${out}`);
    else if (kind === 'execute' && out !== 'changeset') err([...at, 'output', 'type'], 'execute 的输出类型必须是 changeset');
    else if (kind !== 'execute' && out === 'changeset') err([...at, 'output', 'type'], '只有 execute 能产出 changeset');
    else if (kind === 'run' && out !== 'check') err([...at, 'output', 'type'], 'run 的输出类型必须是 check');
    else if (kind !== 'run' && out === 'check') err([...at, 'output', 'type'], '只有 run 能产出 check');
    else if (kind === 'verify' && out !== 'findings') err([...at, 'output', 'type'], 'verify 的输出类型必须是 findings');
    else if (kind === 'split' && out !== 'tasks') err([...at, 'output', 'type'], 'split 的输出类型必须是 tasks');
    else if (kind !== 'split' && out === 'tasks') err([...at, 'output', 'type'], '只有 split 能产出 tasks');

    if (kind === 'judge') {
      const c = checkRef(n.candidates, s, [...at, 'candidates']);
      if (c) {
        if (seen.get(c)!.spec.kind !== 'parallel') err([...at, 'candidates'], `candidates 要指向一块 parallel 积木，${c} 不是`);
        else if (isStr(out) && typeOf(c) !== out) err([...at, 'output', 'type'], `judge 的输出类型（${out}）要和候选的类型（${typeOf(c)}）一致`);
      }
      if (n.mode !== 'merge') err([...at, 'mode'], n.mode === 'pick' ? 'mode: pick 还不支持，目前只能写 merge' : 'judge 的 mode 目前只能写 merge');
      if (n.anonymize === false) err([...at, 'anonymize'], '关闭匿名还不支持');
    }
    if ((kind === 'verify' || kind === 'run') && !inputs.some((r) => typeOf(r) === 'changeset')) err([...at, 'inputs'], `${kind} 的输入里要有一份改动集（execute 的产出）`);
    if (kind === 'deliver') {
      const want = pack.workspace === 'folder' ? 'export' : 'merge';
      if (n.action !== want) err([...at, 'action'], `${pack.label}的流程里，deliver 的 action 要写 ${want}`);
      if (inputs.length !== 1 || typeOf(inputs[0]) !== 'changeset') err([...at, 'inputs'], 'deliver 的输入必须是恰好一份改动集（execute 的产出）');
      if (n.requires !== undefined && !Array.isArray(n.requires)) err([...at, 'requires'], 'requires 应该是一个列表');
      (Array.isArray(n.requires) ? n.requires : []).forEach((r: unknown, k: number) => {
        const ids = isStr(r) ? untilRefs(r) : null;
        if (!ids || ids.length !== 1) return err([...at, 'requires', k], 'requires 里每一项写成 <积木编号>.passed');
        const ok = checkRef(ids[0], s, [...at, 'requires', k]);
        if (ok && !hasPassed(seen.get(ok)!.spec.kind)) err([...at, 'requires', k], `${ok} 不是 verify 或 run 积木，没有 passed`);
      });
      if (s.index !== seen.size - 1) err([...at, 'kind'], 'deliver 只能放在最后');
      if (s.loops.length) err([...at, 'kind'], 'deliver 不能放在循环里');
    }
  }
  if ([...seen.values()].filter((s) => s.spec.kind === 'deliver').length > 1) err(['stages'], 'deliver 最多只能有一个');
  // 多块 execute 共用一个工作区时谁接着谁的改动还没定义，先不允许
  const execs = [...seen.values()].filter((s) => s.spec.kind === 'execute');
  if (execs.length > 1) err([...execs[1].at, 'kind'], '一份模板里目前只能有一块 execute，多块还不支持');

  // 循环：退出条件和打回去向都必须在循环体内
  for (const l of loops) {
    const n = l.spec;
    const ids = isStr(n.until) ? untilRefs(n.until) : null;
    if (!ids) err([...l.at, 'until'], 'until 写成 <积木编号>.passed，多个用 and 连接');
    else for (const id of ids) {
      if (!l.body.includes(id)) err([...l.at, 'until'], seen.has(id) ? `until 里的 ${id} 不在这个循环里` : `引用了不存在的积木 ${id}`);
      else if (!hasPassed(seen.get(id)!.spec.kind)) err([...l.at, 'until'], `${id} 不是 verify 或 run 积木，没有 passed`);
    }
    const fb = n.feedback;
    if (!isObj(fb) || !Array.isArray(fb.from) || fb.from.length === 0 || !isStr(fb.to)) {
      err([...l.at, 'feedback'], '循环要写 feedback: { from: [复核或跑命令的积木…], to: 执行积木 }');
      continue;
    }
    fb.from.forEach((id: any, k: number) => {
      if (!l.body.includes(id)) err([...l.at, 'feedback', 'from', k], seen.has(id) ? `${id} 不在这个循环里` : `引用了不存在的积木 ${id}`);
      else if (!hasPassed(seen.get(id)!.spec.kind)) err([...l.at, 'feedback', 'from', k], `${id} 不是 verify 或 run 积木，没有问题清单`);
    });
    if (!l.body.includes(fb.to)) err([...l.at, 'feedback', 'to'], seen.has(fb.to) ? `${fb.to} 不在这个循环里` : `引用了不存在的积木 ${fb.to}`);
    else if (seen.get(fb.to)!.spec.kind !== 'execute') err([...l.at, 'feedback', 'to'], `${fb.to} 不是 execute 积木，不能接收待修复问题`);
    if (fb.escalate !== undefined && !(isStr(fb.escalate) && fb.escalate in roles)) err([...l.at, 'feedback', 'escalate'], `escalate 要写一个已定义的角色`);
  }

  return issues;
}

// 把用户选的模型和模板默认值合成完整的角色绑定
export function resolveRoles(t: Template, overrides: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(t.roles)) out[k] = overrides[k] ?? v.default;
  return out;
}

// 检查角色绑定是否满足模板的约束。errors 不允许开始运行，warnings 只提示
export function checkBindings(t: Template, roles: Record<string, string>): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const [k, v] of Object.entries(roles)) {
    if (!(k in t.roles)) errors.push(`模板里没有角色 ${k}`);
    else if (v === '' && t.roles[k].optional) continue;
    else if (!modelInfo(v)) errors.push(`角色 ${k} 绑定了未知的模型 ${v}（可用：${modelNames().join('、')}）`);
  }
  for (const c of t.constraints) {
    const values = c.differ.map((r) => (c.by === 'vendor' ? (modelInfo(roles[r])?.vendor ?? roles[r]) : roles[r]));
    if (new Set(values).size === values.length) continue;
    const msg = c.message ?? `角色 ${c.differ.join('、')} 应该使用不同的${c.by === 'vendor' ? '厂商' : '模型'}`;
    (c.level === 'require' ? errors : warnings).push(msg);
  }
  return { errors, warnings };
}
