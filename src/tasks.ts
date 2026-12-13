// 拆分出来的任务清单：结构、给人看的 Markdown，以及从人改过的 Markdown 读回来。
export interface Task {
  id: string;
  title: string;
  // 要做什么
  goal: string;
  // 预计会改、会新建的文件
  files: string[];
  // 要等哪几条任务先做完
  depends: string[];
  acceptance: string[];
}

export interface TaskList { tasks: Task[]; notes: string }

// 按 OpenAI 严格模式写（全部必填、禁额外字段）
export const tasksSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['tasks', 'notes'],
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'title', 'goal', 'files', 'depends', 'acceptance'],
        properties: {
          id: { type: 'string', description: 'T1、T2…' },
          title: { type: 'string' },
          goal: { type: 'string', description: '这条任务要做什么，写到别人不看其他任务也能动手的程度' },
          files: { type: 'array', items: { type: 'string' }, description: '预计会修改或新建的文件，相对仓库根目录' },
          depends: { type: 'array', items: { type: 'string' }, description: '必须先完成的任务编号' },
          acceptance: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    notes: { type: 'string', description: '拆分思路、任务之间要约定好的接口；没有写「无」' },
  },
} as const;

const list = (xs: string[]) => (xs.length ? xs.join('、') : '无');

export function renderTasks(t: TaskList): string {
  const body = t.tasks.map((x) => `## ${x.id} ${x.title}

- 文件：${list(x.files)}
- 依赖：${list(x.depends)}

${x.goal.trim()}

### 验收
${x.acceptance.map((a) => `- ${a}`).join('\n') || '- （无）'}`);
  return `# 任务清单

${body.join('\n\n')}

## 说明

${t.notes.trim() || '无'}
`;
}

// 从 Markdown 读回清单（人改过之后）。格式不对时抛出说得清的错误
export function parseTasks(md: string): TaskList {
  const parts = md.split(/^## /m).slice(1);
  const tasks: Task[] = [];
  let notes = '无';
  for (const part of parts) {
    const [head, ...rest] = part.split('\n');
    const body = rest.join('\n');
    if (head.trim() === '说明') { notes = body.trim() || '无'; continue; }
    const m = /^(\S+)\s+(.+)$/.exec(head.trim());
    if (!m) throw new Error(`任务标题「## ${head.trim()}」要写成「## 编号 标题」`);
    const field = (name: string) => {
      const line = new RegExp(`^-\\s*${name}[：:]\\s*(.*)$`, 'm').exec(body)?.[1]?.trim() ?? '';
      return line && line !== '无' ? line.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean) : [];
    };
    const [main, acc = ''] = body.split(/^###\s*验收\s*$/m);
    const goal = main.split('\n').filter((l) => !/^-\s*(文件|依赖)[：:]/.test(l)).join('\n').trim();
    const acceptance = acc.split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()).filter((l) => l && l !== '（无）');
    tasks.push({ id: m[1], title: m[2].trim(), goal, files: field('文件'), depends: field('依赖'), acceptance });
  }
  checkTasks({ tasks, notes });
  return { tasks, notes };
}

// 清单本身说得通：至少一条、编号不重复、依赖指向存在的任务、没有循环依赖
export function checkTasks(t: TaskList): void {
  if (!t.tasks.length) throw new Error('任务清单是空的');
  const ids = new Set<string>();
  for (const x of t.tasks) {
    if (!/^[\w.-]{1,20}$/.test(x.id)) throw new Error(`任务编号「${x.id}」只能用字母、数字、点、- 和 _`);
    if (ids.has(x.id)) throw new Error(`任务编号 ${x.id} 重复了`);
    ids.add(x.id);
  }
  for (const x of t.tasks) for (const d of x.depends) {
    if (!ids.has(d)) throw new Error(`${x.id} 依赖的 ${d} 不存在`);
    if (d === x.id) throw new Error(`${x.id} 不能依赖自己`);
  }
  const state = new Map<string, 'visiting' | 'done'>();
  const byId = new Map(t.tasks.map((x) => [x.id, x]));
  const visit = (id: string, path: string[]) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') throw new Error(`任务之间有循环依赖：${[...path, id].join(' → ')}`);
    state.set(id, 'visiting');
    for (const d of byId.get(id)!.depends) visit(d, [...path, id]);
    state.set(id, 'done');
  };
  for (const x of t.tasks) visit(x.id, []);
}

// 两条互不依赖的任务要改同一个文件：并行做容易冲突
export function overlaps(t: TaskList): { file: string; tasks: string[] }[] {
  const before = new Map<string, Set<string>>();
  const byId = new Map(t.tasks.map((x) => [x.id, x]));
  const ancestors = (id: string): Set<string> => {
    const hit = before.get(id);
    if (hit) return hit;
    const out = new Set<string>();
    for (const d of byId.get(id)?.depends ?? []) { out.add(d); for (const x of ancestors(d)) out.add(x); }
    before.set(id, out);
    return out;
  };
  const owners = new Map<string, string[]>();
  for (const x of t.tasks) for (const f of new Set(x.files)) owners.set(f, [...(owners.get(f) ?? []), x.id]);
  const out: { file: string; tasks: string[] }[] = [];
  for (const [file, ids] of owners) {
    const clash = ids.filter((a) => ids.some((b) => a !== b && !ancestors(a).has(b) && !ancestors(b).has(a)));
    if (clash.length > 1) out.push({ file, tasks: clash });
  }
  return out;
}
