// 流程图下面的编辑面板：插入哪种步骤、改选中的那一步、把几步包成循环、管理角色。
// 每次修改都直接改模板文本（注释和排版尽量保留），改完照常走上面的检查。
import { useState } from 'react';
import type { Kind } from '../../../src/template/types.ts';
import { insertStage, inspect, moveStage, removeRole, removeStage, setRole, unwrapLoop, updateStage, wrapLoop } from '../../../src/template/edit.ts';

const KINDS: { kind: Kind; label: string; desc: string }[] = [
  { kind: 'chat', label: '对话', desc: '先和你聊清楚，整理成简报' },
  { kind: 'parallel', label: '各出一份', desc: '两个模型各写一份方案' },
  { kind: 'judge', label: '评审', desc: '匿名比较几份方案，合并成定稿' },
  { kind: 'split', label: '拆分', desc: '把需求拆成几条任务' },
  { kind: 'execute', label: '主笔', desc: '在工作区里动手改' },
  { kind: 'verify', label: '复核', desc: '换一个模型逐项检查改动' },
  { kind: 'run', label: '运行测试', desc: '执行一条命令，看过没过' },
  { kind: 'deliver', label: '合并', desc: '合并进仓库（写文档时放回文件夹）' },
];
const GATES = [{ v: 'always', l: '每次都等我确认' }, { v: 'on-issue', l: '出状况才叫我' }, { v: 'auto', l: '不叫我' }];
const ACCESS: Partial<Record<Kind, { v: string; l: string }[]>> = {
  chat: [{ v: 'read', l: '能读仓库' }, { v: 'none', l: '不碰仓库' }],
  parallel: [{ v: 'read', l: '能读仓库' }, { v: 'none', l: '不碰仓库' }],
  judge: [{ v: 'read', l: '能读仓库' }, { v: 'none', l: '不碰仓库' }],
  split: [{ v: 'read', l: '能读仓库' }, { v: 'none', l: '不碰仓库' }],
  verify: [{ v: 'read+run', l: '能读、能跑测试' }, { v: 'read', l: '只能读' }],
};

const field = 'w-full rounded-md border border-line bg-bg px-2 py-1 text-[13px] outline-none focus:border-accent-dim';
const btn = 'rounded-md px-2.5 py-1 text-[13px] transition disabled:opacity-40';

export function FlowEditor({ text, onChange, selected, setSelected, inserting, setInserting }: {
  text: string;
  onChange: (text: string) => void;
  selected: string[];
  setSelected: (ids: string[]) => void;
  inserting: { parent: string | null; index: number } | null;
  setInserting: (at: { parent: string | null; index: number } | null) => void;
}) {
  const [error, setError] = useState('');
  const [showRoles, setShowRoles] = useState(false);
  const [newRole, setNewRole] = useState('');
  const info = inspect(text);
  // 每个修改都可能因为不合法而抛错：说明原因，不改文本
  const apply = (fn: () => string | void) => {
    setError('');
    try { const next = fn(); if (typeof next === 'string') onChange(next); } catch (e: any) { setError(e?.message ?? String(e)); }
  };
  if (!info) return <div className="border-b border-line px-5 py-2 text-xs text-warn">模板文本有语法错误，修好后才能在图上编辑。</div>;

  const node = selected.length === 1 ? info.nodes.find((n) => n.id === selected[0]) : undefined;
  const s = node?.spec ?? {};
  const kind = s.kind as Kind | undefined;
  const roleIds = Object.keys(info.roles);
  const roleName = (r: string) => `${info.roles[r]?.label ?? r}（${r}）`;
  const set = (patch: Record<string, unknown>) => apply(() => updateStage(text, node!.id, patch));
  // 可以作为输入的：参数，和排在它前面的步骤
  const index = node ? info.nodes.findIndex((n) => n.id === node.id) : -1;
  const earlier = info.nodes.slice(0, index).filter((n) => !n.loop && n.spec.kind !== 'deliver');
  const inputs: string[] = Array.isArray(s.inputs) ? s.inputs : [];
  const toggleInput = (ref: string) => set({ inputs: inputs.includes(ref) ? inputs.filter((x) => x !== ref) : [...inputs, ref] });
  const text1 = (label: string, key: string, opts: { mono?: boolean; placeholder?: string } = {}) => (
    <label key={`${node?.id}-${key}`} className="block text-xs text-mute">{label}
      <input className={`mt-0.5 ${field} ${opts.mono ? 'font-mono' : ''}`} defaultValue={s[key] ?? ''} placeholder={opts.placeholder}
        onBlur={(e) => { if (e.target.value !== (s[key] ?? '')) set({ [key]: e.target.value || undefined }); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
    </label>
  );
  const roleSelect = (label: string, key: string, optional = false) => (
    <label className="block text-xs text-mute">{label}
      <select className={`mt-0.5 ${field}`} value={s[key] ?? ''} onChange={(e) => set({ [key]: e.target.value || undefined })}>
        {optional && <option value="">不启用</option>}
        {roleIds.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}
      </select>
    </label>
  );

  return (
    <div data-flow-editor className="shrink-0 space-y-2 border-b border-line bg-panel px-5 py-2.5 text-[13px]">
      {inserting && (
        <div>
          <div className="mb-1.5 flex items-center text-xs text-mute"><span className="flex-1">插入哪种步骤？</span><button className="hover:text-ink" onClick={() => setInserting(null)}>取消</button></div>
          <div className="flex flex-wrap gap-1.5">
            {KINDS.map((k) => (
              <button key={k.kind} data-kind={k.kind} title={k.desc} className="rounded-md border border-line bg-bg px-2.5 py-1 hover:border-ink"
                onClick={() => apply(() => { const r = insertStage(text, inserting, k.kind); setInserting(null); setSelected([r.id]); return r.text; })}>
                {k.label}<span className="ml-1.5 text-xs text-mute">{k.desc}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {!inserting && !selected.length && <div className="text-xs text-mute">点流程图上的步骤来修改，按住 Shift 可以多选；点两步之间的「＋」插入新的一步。</div>}

      {!inserting && selected.length > 1 && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-mute">选中了 {selected.length} 步</span>
          <button className={`${btn} border border-line hover:border-ink`} title="复核或运行测试没通过时，带着问题退回主笔" onClick={() => apply(() => { const r = wrapLoop(text, selected); setSelected([r.id]); return r.text; })}>包成循环</button>
          <button className={`${btn} text-mute hover:text-ink`} onClick={() => setSelected([])}>取消选择</button>
        </div>
      )}

      {!inserting && node?.loop && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-40">{text1('循环的名字', 'name')}</div>
          <label className="block w-24 text-xs text-mute">最多几轮
            <input type="number" min={1} max={20} className={`mt-0.5 ${field}`} defaultValue={s.max} key={`${node.id}-max`}
              onBlur={(e) => { const v = Number(e.target.value); if (v >= 1 && v !== s.max) set({ max: v }); }} />
          </label>
          <label className="block text-xs text-mute">连续修不好时换谁
            <select className={`mt-0.5 ${field}`} value={s.feedback?.escalate ?? ''} onChange={(e) => set({ feedback: { ...s.feedback, escalate: e.target.value || undefined } })}>
              <option value="">不换人</option>
              {roleIds.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}
            </select>
          </label>
          <span className="flex-1" />
          <button className={`${btn} text-mute hover:text-ink`} onClick={() => apply(() => moveStage(text, node.id, -1))}>左移</button>
          <button className={`${btn} text-mute hover:text-ink`} onClick={() => apply(() => moveStage(text, node.id, 1))}>右移</button>
          <button className={`${btn} border border-line hover:border-ink`} onClick={() => apply(() => { setSelected([]); return unwrapLoop(text, node.id); })}>拆掉循环</button>
          <button className={`${btn} text-bad hover:bg-bad/10`} onClick={() => { if (confirm('连同循环里的步骤一起删掉？')) apply(() => { setSelected([]); return removeStage(text, node.id); }); }}>删除</button>
        </div>
      )}

      {!inserting && node && !node.loop && kind && (
        <div className="space-y-2">
          <div className="grid grid-cols-4 gap-2">
            {text1('名字', 'name')}
            {text1('编号', 'id', { mono: true })}
            {kind !== 'deliver' && (
              <label className="block text-xs text-mute">什么时候叫我
                <select className={`mt-0.5 ${field}`} value={s.gate} onChange={(e) => set({ gate: e.target.value })}>
                  {GATES.map((g) => <option key={g.v} value={g.v}>{g.l}</option>)}
                </select>
              </label>
            )}
            {ACCESS[kind] && (
              <label className="block text-xs text-mute">权限
                <select className={`mt-0.5 ${field}`} value={s.access} onChange={(e) => set({ access: e.target.value })}>
                  {ACCESS[kind]!.map((a) => <option key={a.v} value={a.v}>{a.l}</option>)}
                </select>
              </label>
            )}
            {(kind === 'chat' || kind === 'split' || kind === 'execute' || kind === 'verify') && roleSelect('谁来做', 'role')}
            {kind === 'judge' && (
              <label className="block text-xs text-mute">谁来评审
                <select className={`mt-0.5 ${field}`} value={s.roles?.[0] ?? ''} onChange={(e) => set({ roles: [e.target.value] })}>
                  {roleIds.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}
                </select>
              </label>
            )}
            {kind === 'execute' && s.split && roleSelect('每条任务由谁复核', 'task_review')}
            {kind === 'execute' && s.split && (
              <label className="block text-xs text-mute">同时做几条
                <input type="number" min={1} max={8} className={`mt-0.5 ${field}`} defaultValue={s.parallel ?? 3} key={`${node.id}-par`}
                  onBlur={(e) => { const v = Number(e.target.value); if (v >= 1 && v <= 8 && v !== (s.parallel ?? 3)) set({ parallel: v }); }} />
              </label>
            )}
            {kind === 'run' && <div className="col-span-2">{text1('执行的命令', 'command', { mono: true, placeholder: 'npm test' })}</div>}
          </div>

          {kind === 'parallel' && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-mute">谁来写（至少两个）
              {roleIds.map((r) => (
                <label key={r} className="flex items-center gap-1"><input type="checkbox" checked={(s.roles ?? []).includes(r)}
                  onChange={() => set({ roles: (s.roles ?? []).includes(r) ? s.roles.filter((x: string) => x !== r) : [...(s.roles ?? []), r] })} />{roleName(r)}</label>
              ))}
            </div>
          )}

          {kind !== 'deliver' && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-mute">输入
              {info.params.map((p) => (
                <label key={p} className="flex items-center gap-1"><input type="checkbox" checked={inputs.includes(`params.${p}`)} onChange={() => toggleInput(`params.${p}`)} />参数 {p}</label>
              ))}
              {earlier.map((n) => (
                <label key={n.id} className="flex items-center gap-1"><input type="checkbox" checked={inputs.includes(n.id)} onChange={() => toggleInput(n.id)} />{n.spec.name ?? n.id}</label>
              ))}
            </div>
          )}

          <details className="text-xs text-mute">
            <summary className="cursor-pointer select-none">提示词（builtin:名字 用自带的，或写模板目录里的文件名）</summary>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              {kind !== 'run' && kind !== 'deliver' && text1('系统提示词 system', 'system', { mono: true })}
              {kind !== 'run' && kind !== 'deliver' && kind !== 'chat' && text1('任务提示词 prompt', 'prompt', { mono: true })}
              {kind === 'chat' && text1('整理成简报 finalize', 'finalize', { mono: true })}
              {kind === 'execute' && text1('修复时 fix', 'fix', { mono: true })}
            </div>
          </details>

          <div className="flex items-center gap-2">
            <button className={`${btn} text-mute hover:text-ink`} onClick={() => apply(() => moveStage(text, node.id, -1))}>左移</button>
            <button className={`${btn} text-mute hover:text-ink`} onClick={() => apply(() => moveStage(text, node.id, 1))}>右移</button>
            <span className="flex-1" />
            <button className={`${btn} text-bad hover:bg-bad/10`} onClick={() => apply(() => { setSelected([]); return removeStage(text, node.id); })}>删除这一步</button>
          </div>
        </div>
      )}

      <div>
        <button className="text-xs text-mute hover:text-ink" onClick={() => setShowRoles(!showRoles)}>{showRoles ? '收起角色' : `角色（${roleIds.length}）`}</button>
        {showRoles && (
          <div className="mt-1.5 space-y-1">
            {roleIds.map((r) => {
              const role = info.roles[r];
              const put = (patch: Partial<typeof role>) => apply(() => setRole(text, r, { ...role, ...patch }));
              return (
                <div key={r} data-role={r} className="flex items-center gap-2 text-xs">
                  <span className="w-24 truncate font-mono text-mute">{r}</span>
                  <input aria-label={`${r} 的名字`} className={`w-28 ${field}`} defaultValue={role.label ?? ''} key={`${r}-l-${role.label}`} onBlur={(e) => { if (e.target.value !== (role.label ?? '')) put({ label: e.target.value || undefined }); }} />
                  <input aria-label={`${r} 的默认模型`} className={`w-36 font-mono ${field}`} defaultValue={role.default} key={`${r}-d-${role.default}`} placeholder={role.optional ? '不启用' : 'claude'} onBlur={(e) => { if (e.target.value !== role.default) put({ default: e.target.value }); }} />
                  <label className="flex items-center gap-1 text-mute"><input type="checkbox" checked={!!role.optional} onChange={(e) => put({ optional: e.target.checked || undefined, ...(e.target.checked ? {} : { default: role.default || 'claude' }) })} />可以不启用</label>
                  <button className="text-mute hover:text-bad" onClick={() => apply(() => removeRole(text, r))}>删除</button>
                </div>
              );
            })}
            <div className="flex items-center gap-2 text-xs">
              <input aria-label="新角色的编号" className={`w-36 font-mono ${field}`} placeholder="新角色编号，如 tester" value={newRole} onChange={(e) => setNewRole(e.target.value)} />
              <button className={`${btn} border border-line hover:border-ink`} disabled={!newRole.trim()} onClick={() => apply(() => { const t = setRole(text, newRole.trim(), { label: newRole.trim(), default: 'claude' }); setNewRole(''); return t; })}>添加角色</button>
              <span className="text-mute">默认模型写 claude、codex、gemini，或设置里登记的模型名；新建运行时还可以再选</span>
            </div>
          </div>
        )}
      </div>

      {error && <p className="text-xs text-bad">{error}</p>}
    </div>
  );
}
