// 订阅额度：各个命令行订阅在当前时间窗口里用了多少。
// codex 可以随时向它自己的 app-server 查（不调用模型，不花额度）；claude 没有可查的命令，只能在每次调用时从它的输出里顺带记下来。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codexRequest } from './codex-server.ts';
import type { CliName } from './models.ts';
import { HOME } from './store.ts';

export interface QuotaWindow {
  // 窗口有多长（分钟）：300 是五小时，10080 是一周
  minutes: number;
  // 已经用掉的百分比，0–100
  usedPercent: number;
  // 什么时候重置（毫秒时间戳）
  resetsAt?: number;
}

export interface Quota {
  cli: CliName;
  plan?: string;
  windows: QuotaWindow[];
  // 已经被限流，要等重置
  limited?: boolean;
  // 这份数据是什么时候拿到的
  at: number;
}

const file = join(HOME, 'quota.json');
const known = new Map<CliName, Quota>();
let loaded = false;

async function load() {
  if (loaded) return;
  loaded = true;
  try { for (const q of JSON.parse(await readFile(file, 'utf8')) as Quota[]) if (!known.has(q.cli)) known.set(q.cli, q); } catch { /* 还没有记过 */ }
}

let saving: Promise<void> = Promise.resolve();
function remember(q: Quota) {
  known.set(q.cli, q);
  saving = saving.then(async () => {
    await mkdir(HOME, { recursive: true });
    await writeFile(file, JSON.stringify([...known.values()], null, 2));
  }).catch(() => {});
}

const seconds = (t: unknown) => (typeof t === 'number' && t > 0 ? t * 1000 : undefined);

// claude 每次调用都会在输出里带一条 rate_limit_event
export function noteClaudeRateLimit(info: any) {
  const w = info?.unifiedWindows;
  if (!w) return;
  const windows: QuotaWindow[] = [];
  if (w.five_hour) windows.push({ minutes: 300, usedPercent: Math.round((w.five_hour.utilization ?? 0) * 100), resetsAt: seconds(w.five_hour.resetsAt) });
  if (w.seven_day) windows.push({ minutes: 10080, usedPercent: Math.round((w.seven_day.utilization ?? 0) * 100), resetsAt: seconds(w.seven_day.resetsAt) });
  if (windows.length) remember({ cli: 'claude', windows, limited: info.status === 'rejected' || undefined, at: Date.now() });
}

// 向 codex 的 app-server 问一次额度
export async function readCodexQuota(timeoutMs = 15000): Promise<Quota> {
  type Window = { windowDurationMins?: number; usedPercent: number; resetsAt?: number };
  const result = await codexRequest<{ rateLimits?: { primary?: Window; secondary?: Window; planType?: string; rateLimitReachedType?: string } }>('account/rateLimits/read', undefined, timeoutMs);
  const r = result?.rateLimits ?? {};
  const windows = [r.primary, r.secondary].filter((x): x is Window => typeof x?.usedPercent === 'number')
    .map((x) => ({ minutes: x.windowDurationMins ?? 0, usedPercent: Math.round(x.usedPercent), resetsAt: seconds(x.resetsAt) }));
  return { cli: 'codex', plan: r.planType ?? undefined, windows, limited: !!r.rateLimitReachedType || undefined, at: Date.now() };
}
let refreshing: Promise<void> | undefined;
// 现在知道的额度。codex 的超过一分钟就重新查一次；查不到（没装、没登录、用的是接口密钥）就沿用上次的
export async function quotas(): Promise<Quota[]> {
  await load();
  if (!process.env.GAVEL_FAKE_AGENTS && Date.now() - (known.get('codex')?.at ?? 0) > 60_000) {
    refreshing ??= readCodexQuota().then(remember, () => {}).finally(() => { refreshing = undefined; });
    await refreshing;
  }
  const now = Date.now();
  // 窗口已经过了重置时间：那份用量不作数了
  return [...known.values()].map((q) => ({ ...q, windows: q.windows.map((w) => (w.resetsAt && w.resetsAt < now ? { ...w, usedPercent: 0, resetsAt: undefined } : w)) }));
}
