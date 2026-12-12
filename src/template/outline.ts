// 流程的结构：给界面画流程图用。
import { isLoop, type NodeSpec, type Template } from './types.ts';

// 给界面画流程图用的结构：步骤，或者包着几个步骤的循环
export type OutlineNode =
  | { type: 'stage'; id: string; name: string; kind: string; gate: string; models: number; human: boolean; roles: string[]; roleIds: string[]; note?: string }
  | { type: 'loop'; id: string; name: string; max: number; backTo: string; children: OutlineNode[] };

export function outlineOf(t: Template): OutlineNode[] {
  const roleLabel = (r: string) => t.roles[r]?.label ?? r;
  const walk = (nodes: NodeSpec[]): OutlineNode[] => nodes.map((n) => {
    if (isLoop(n)) return { type: 'loop', id: n.loop, name: n.name, max: n.max, backTo: n.feedback.to, children: walk(n.stages) };
    const roles = [n.role, ...(n.roles ?? [])].filter((r): r is string => !!r);
    return {
      type: 'stage', id: n.id, name: n.name, kind: n.kind, gate: n.gate,
      models: n.kind === 'run' || n.kind === 'deliver' ? 0 : roles.length,
      human: n.kind === 'chat' || n.kind === 'deliver',
      roles: roles.map(roleLabel),
      roleIds: roles,
      note: n.kind === 'run' ? n.command : n.kind === 'parallel' && n.blind !== false ? '对你匿名' : undefined,
    };
  });
  return walk(t.stages);
}

