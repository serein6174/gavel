import { useEffect, useState } from 'react';
import type { RunView } from '../../src/view.ts';
import { api } from './api.ts';
import { NewRun } from './components/NewRun.tsx';
import { RunPage } from './components/RunPage.tsx';
import { SettingsPage } from './components/SettingsPage.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TemplatesPage } from './components/TemplatesPage.tsx';
import { TodosPage } from './components/TodosPage.tsx';
import { Welcome } from './components/Welcome.tsx';

export type Page = { kind: 'run'; id: string } | { kind: 'new' } | { kind: 'todos' } | { kind: 'templates' } | { kind: 'settings' } | { kind: 'welcome' };

export function App() {
  const [runs, setRuns] = useState<Record<string, RunView>>({});
  const [page, setPage] = useState<Page>({ kind: 'new' });

  useEffect(() => {
    Promise.all([api.listRuns(), api.getSettings(), api.listProviders().catch(() => [])]).then(([list, s, providers]) => {
      setRuns(Object.fromEntries(list.map((v) => [v.id, v])));
      // 第一次打开：什么都还没接，先走引导。已经在用的（跑过、接过服务商）不打扰
      if (!s.onboarded && !list.length && !providers.length && !s.apiModels?.length) return setPage({ kind: 'welcome' });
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
          {page.kind === 'settings' && <SettingsPage onWelcome={() => setPage({ kind: 'welcome' })} />}
          {page.kind === 'welcome' && <Welcome onDone={() => setPage({ kind: 'new' })} />}
          {current && <RunPage key={current.id} run={current} />}
        </div>
      </main>
    </div>
  );
}
