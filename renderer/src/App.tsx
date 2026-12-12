import { useEffect, useState } from 'react';
import type { RunView } from '../../src/view.ts';
import { api } from './api.ts';
import { NewRun } from './components/NewRun.tsx';
import { RunPage } from './components/RunPage.tsx';
import { SettingsPage } from './components/SettingsPage.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TemplatesPage } from './components/TemplatesPage.tsx';
import { TodosPage } from './components/TodosPage.tsx';

export type Page = { kind: 'run'; id: string } | { kind: 'new' } | { kind: 'todos' } | { kind: 'templates' } | { kind: 'settings' };

export function App() {
  const [runs, setRuns] = useState<Record<string, RunView>>({});
  const [page, setPage] = useState<Page>({ kind: 'new' });

  useEffect(() => {
    api.listRuns().then((list) => {
      setRuns(Object.fromEntries(list.map((v) => [v.id, v])));
      const first = list.find((v) => v.status !== 'done') ?? list[0];
      if (first) setPage({ kind: 'run', id: first.id });
    });
    return api.onRun((v) => setRuns((r) => ({ ...r, [v.id]: v })));
  }, []);

  const current = page.kind === 'run' ? runs[page.id] : undefined;

  return (
    <div className="flex h-full">
      <Sidebar runs={Object.values(runs)} page={page} onPage={setPage} />
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-hidden">
          {page.kind === 'new' && <NewRun onCreated={(id) => setPage({ kind: 'run', id })} onManage={() => setPage({ kind: 'templates' })} />}
          {page.kind === 'todos' && <TodosPage runs={runs} onOpenRun={(id) => setPage({ kind: 'run', id })} />}
          {page.kind === 'templates' && <TemplatesPage />}
          {page.kind === 'settings' && <SettingsPage />}
          {current && <RunPage key={current.id} run={current} />}
        </div>
      </main>
    </div>
  );
}
