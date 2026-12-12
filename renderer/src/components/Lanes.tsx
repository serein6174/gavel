// 流程图：按模板的结构画出每一步，循环画成包住几步的框。只读，由模板算出来，不能拖。
import type { OutlineNode } from '../../../src/view.ts';

const KIND: Record<string, string> = { chat: '对话', parallel: '各出一份', judge: '匿名比较', execute: '执行', verify: '复核', run: '跑命令', deliver: '交付' };
const GATE: Record<string, { mark: string; text: string }> = {
  always: { mark: 'bg-accent', text: '每次拍板' },
  'on-issue': { mark: 'border border-accent', text: '出状况才叫' },
  auto: { mark: 'h-[5px] w-[5px] rounded-full bg-mute', text: '自动' },
};

function Stage({ n, index }: { n: Extract<OutlineNode, { type: 'stage' }>; index: number }) {
  const gate = GATE[n.gate] ?? GATE.always;
  return (
    <div data-stage={n.id} className={`w-40 shrink-0 rounded-lg border bg-panel p-3 ${n.kind === 'execute' ? 'border-warn/50' : 'border-line'}`}>
      <div className="flex items-baseline gap-1.5">
        <span className="text-xs text-accent">{String(index).padStart(2, '0')}</span>
        <span className="truncate text-sm font-semibold">{n.name}</span>
      </div>
      <div className="mt-0.5 text-xs text-mute">{KIND[n.kind] ?? n.kind}{n.kind === 'execute' ? '（能改文件）' : ''}</div>
      {/* 几个模型并排：各自隔离，用竖线隔开 */}
      <div className="mt-2 flex min-h-6 flex-wrap items-center gap-1">
        {n.human && <span className="rounded-full bg-accent px-1.5 text-xs font-bold text-bg">我</span>}
        {n.roles.map((r, i) => (
          <span key={i} className={`rounded border border-line px-1.5 py-0.5 text-xs ${i > 0 && n.kind === 'parallel' ? 'border-l-2 border-l-accent-dim' : ''}`}>{r}</span>
        ))}
        {n.kind === 'run' && <span className="rounded border border-accent-dim px-1.5 font-mono text-xs text-accent">&gt;_</span>}
      </div>
      {n.note && <div className="mt-1.5 truncate font-mono text-[11px] text-mute" title={n.note}>{n.note}</div>}
      <div className="mt-2 flex items-center gap-1.5 border-t border-line pt-2 text-xs text-mute">
        <span className={`inline-block shrink-0 ${n.gate === 'auto' ? gate.mark : `h-2.5 w-2.5 ${gate.mark}`}`} />
        {gate.text}
      </div>
    </div>
  );
}

export function Lanes({ outline }: { outline: OutlineNode[] }) {
  let count = 0;
  const names = new Map<string, string>();
  const collect = (ns: OutlineNode[]) => ns.forEach((n) => (n.type === 'stage' ? names.set(n.id, n.name) : collect(n.children)));
  collect(outline);
  const render = (nodes: OutlineNode[]): React.ReactNode =>
    nodes.map((n, i) => (
      <div key={n.id} className="flex items-stretch gap-2">
        {i > 0 && <span className="self-center text-mute">→</span>}
        {n.type === 'stage' ? <Stage n={n} index={++count} /> : (
          <div data-loop={n.id} className="rounded-xl border border-dashed border-accent-dim/70 p-2 pt-1">
            <div className="mb-1.5 flex items-center gap-2 px-1 text-xs text-accent">
              <span>↻ {n.name}</span>
              <span className="text-mute">不通过就回到「{names.get(n.backTo) ?? n.backTo}」，最多 {n.max} 轮</span>
            </div>
            <div className="flex items-stretch gap-2">{render(n.children)}</div>
          </div>
        )}
      </div>
    ));
  return <div className="flex items-stretch gap-2 overflow-x-auto p-4">{render(outline)}</div>;
}
