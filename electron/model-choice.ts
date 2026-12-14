import { apiCredential } from '../src/api-credentials.ts';
// 选模型用到的：能选哪些模型、哪些在这台机器上用得了，以及流程默认的模型用不了时换成谁。
import { CLI_CATALOG, CLI_NAMES, modelInfo, modelNames } from '../src/models.ts';
import type { Template } from '../src/template/types.ts';
import { checkBindings } from '../src/template/validate.ts';
import { codexModels } from './codex-models.ts';
import { checkEnv } from './env.ts';

export interface ModelChoice { name: string; label?: string; tools: boolean; unpriced?: boolean; available: boolean }

// 命令行装没装、登没登：检测要一两秒，记一分钟
let cliState: { at: number; ok: Promise<Set<string>> } | undefined;
function readyClis(refresh = false): Promise<Set<string>> {
  if (process.env.GAVEL_FAKE_AGENTS) return Promise.resolve(new Set(CLI_NAMES));
  if (refresh || !cliState || Date.now() - cliState.at > 60_000) {
    cliState = { at: Date.now(), ok: checkEnv(false).then((list) => new Set(list.filter((c) => !c.error).map((c) => c.agent)), () => new Set()) };
  }
  return cliState.ok;
}

export async function listModelChoices(refresh = false): Promise<ModelChoice[]> {
  const [ready, catalog] = await Promise.all([readyClis(refresh), process.env.GAVEL_FAKE_AGENTS ? [] : codexModels(refresh)]);
  const codex = new Map(catalog.map((entry) => [`codex/${entry.model}`, entry]));
  // 文档里写明的 claude、gemini 模型，只在装好的命令行下面列出来
  const listed = new Map<string, string | undefined>();
  for (const cli of CLI_NAMES) if (ready.has(cli)) for (const m of CLI_CATALOG[cli] ?? []) listed.set(`${cli}/${m.id}`, m.note);
  return [...new Set([...modelNames(), ...codex.keys(), ...listed.keys()])].map((name) => {
    const m = modelInfo(name);
    const note = codex.get(name)?.isDefault ? 'Codex 推荐' : listed.get(name);
    const label = m?.cli && !m.model ? `${name}（跟随 CLI 默认）` : note ? `${name}（${note}）` : name;
    const available = m?.cli ? ready.has(m.cli) : !!(m?.api && apiCredential(m.api));
    return { name, label, tools: !!m?.tools, available, ...(m?.api && m.api.priceIn === undefined ? { unpriced: true } : {}) };
  });
}

// 流程默认的模型在这台机器上用不了（没装 claude、没填密钥……）：换成能用的。
// 你自己选过的不动。一个个角色试，挑让流程约束（比如主笔和复核要不同厂商）冲突最少的那个
export async function fillRoles(t: Template, roles: Record<string, string>, keep: string[], choices?: ModelChoice[]): Promise<{ roles: Record<string, string>; replaced: { role: string; from: string; to: string }[] }> {
  choices ??= await listModelChoices();
  const usable = choices.filter((c) => c.available);
  const ok = new Set(usable.map((c) => c.name));
  const next = { ...roles };
  const replaced: { role: string; from: string; to: string }[] = [];
  if (!usable.length) return { roles: next, replaced };
  // 命令行代理自己会读写文件、跑命令，优先；同类里按列表顺序
  const candidates = [...usable].sort((a, b) => Number(b.tools) - Number(a.tools));
  const score = (r: Record<string, string>) => { const { errors, warnings } = checkBindings(t, r); return errors.length * 100 + warnings.length; };
  for (const role of Object.keys(t.roles)) {
    const cur = next[role];
    if (keep.includes(role) || !cur || ok.has(cur)) continue;
    let best = candidates[0].name;
    let bestScore = Infinity;
    for (const c of candidates) {
      const s = score({ ...next, [role]: c.name });
      if (s < bestScore) { best = c.name; bestScore = s; }
    }
    next[role] = best;
    replaced.push({ role, from: cur, to: best });
  }
  return { roles: next, replaced };
}
