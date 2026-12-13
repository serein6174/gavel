import { codexRequest } from '../src/codex-server.ts';
import { commands } from '../src/agents.ts';
import { isCliModelId } from '../src/models.ts';

type Entry = { model: string; displayName?: string; isDefault?: boolean };
type Page = { data: Entry[]; nextCursor?: string | null };
let cached: { command: string; expires: number; request: Promise<Entry[]> } | undefined;

async function fetchModels(): Promise<Entry[]> {
  const entries = new Map<string, Entry>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await codexRequest<Page>('model/list', { limit: 100, cursor }, 5000);
    for (const entry of page.data) {
      if (isCliModelId(entry.model)) entries.set(entry.model, entry);
    }
    cursor = page.nextCursor ?? undefined;
    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
  } while (true);
  return [...entries.values()];
}

export function codexModels(refresh = false) {
  const command = commands.codex;
  if (refresh || !cached || cached.command !== command || cached.expires <= Date.now()) {
    cached = { command, expires: Date.now() + 60_000, request: fetchModels().catch(() => []) };
  }
  return cached.request;
}
