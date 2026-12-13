import { useEffect, useState } from 'react';
import type { Settings } from '../../../src/settings.ts';
import type { EnvCheck } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Providers } from './Providers.tsx';

export function SettingsPage() {
  const [s, setS] = useState<Settings>({});
  const [envDir, setEnvDir] = useState<string | undefined>();
  const [checks, setChecks] = useState<EnvCheck[] | null>(null);
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.getSettings().then(({ env, ...rest }) => { setS(rest); setEnvDir(env.claudeConfigDir); });
  }, []);

  const save = async () => {
    await api.saveSettings(s);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };
  const check = async (ping: boolean) => {
    setBusy(ping ? 'ping' : 'check');
    await api.saveSettings(s);
    setChecks(await api.checkEnv(ping));
    setBusy('');
  };

  const field = 'w-full rounded-md border border-line bg-bg px-3 py-2 font-mono text-sm outline-none focus:border-accent-dim';
  const row = (label: string, key: keyof Settings, placeholder: string, hint?: string) => (
    <div>
      <label className="mb-1.5 block text-sm text-mute">{label}</label>
      <input className={field} placeholder={placeholder} value={(s[key] as string) ?? ''} onChange={(e) => setS({ ...s, [key]: e.target.value || undefined })} />
      {hint && <p className="mt-1 text-xs text-mute">{hint}</p>}
    </div>
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 p-8">
        <h1 className="text-xl font-semibold">设置</h1>
        {row('claude 命令路径', 'claudePath', 'claude', '留空则从 PATH 里找')}
        {row('codex 命令路径', 'codexPath', 'codex', '留空则从 PATH 里找')}
        {/* 输入框里不放系统环境里的值当提示，免得看起来像是预先填好的 */}
        {row('claude 的登录信息目录（CLAUDE_CONFIG_DIR）', 'claudeConfigDir', '一般不用填',
          s.claudeConfigDir ? '用的是你在这里填的目录。' : envDir ? `没有填。现在用的是你系统环境变量里的：${envDir}` : '没有填。现在用的是 claude 默认的 ~/.claude。')}
        <div className="flex gap-2">
          <button className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-bg" onClick={save}>{saved ? '已保存' : '保存'}</button>
          <button className="rounded-md border border-line px-3 py-1.5 text-sm hover:border-accent-dim disabled:opacity-40" disabled={!!busy} onClick={() => check(false)}>
            {busy === 'check' ? '检测中…' : '检测命令'}
          </button>
          <button className="rounded-md border border-line px-3 py-1.5 text-sm hover:border-accent-dim disabled:opacity-40" disabled={!!busy} onClick={() => check(true)}>
            {busy === 'ping' ? '调用中…' : '实际调用一次'}
          </button>
        </div>
        {checks && (
          <div className="space-y-2">
            {checks.map((c) => (
              <div key={c.agent} className={`rounded-md border p-3 text-sm ${c.error ? 'border-bad/40 bg-bad/10' : 'border-line bg-panel'}`}>
                <div className="font-medium">{c.error ? '✗' : '✓'} {c.agent} <span className="font-mono text-xs text-mute">{c.path}</span></div>
                {c.version && <div className="text-xs text-mute">版本：{c.version}</div>}
                {c.ping && <div className="text-xs text-accent">回复：{c.ping}</div>}
                {c.error && <div className="mt-1 break-words font-mono text-xs text-bad">{c.error}</div>}
              </div>
            ))}
          </div>
        )}
        <div className="border-t border-line pt-6"><Providers /></div>
      </div>
    </div>
  );
}
