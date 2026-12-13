import { useEffect, useState } from 'react';
import type { Settings } from '../../../src/settings.ts';
import type { EnvCheck } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Providers } from './Providers.tsx';
import { CodexLogin } from './CodexLogin.tsx';

const CLIS = [
  { cli: 'claude', path: 'claudePath', example: 'opus, sonnet' },
  { cli: 'codex', path: 'codexPath', example: 'gpt-5.2-codex' },
  { cli: 'gemini', path: 'geminiPath', example: 'gemini-2.5-pro, gemini-2.5-flash' },
] as const;

export function SettingsPage({ onWelcome }: { onWelcome?: () => void } = {}) {
  const [s, setS] = useState<Settings>({});
  const [envDir, setEnvDir] = useState<string | undefined>();
  const [checks, setChecks] = useState<EnvCheck[] | null>(null);
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState(false);
  // 可选模型输入框里正在打的字（存的是拆开后的列表，原样留着才不会吃掉刚打的逗号）
  const [modelText, setModelText] = useState<Record<string, string>>({});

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
    try {
      await api.saveSettings(s);
      setChecks(await api.checkEnv(ping));
    } finally {
      setBusy('');
    }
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
        <div className="flex items-center">
          <h1 className="flex-1 text-xl font-semibold">设置</h1>
          {onWelcome && <button className="text-[13px] text-mute hover:text-ink" onClick={onWelcome}>打开新手引导</button>}
        </div>
        <div>
          <b className="font-semibold">订阅（命令行）</b>
          <p className="mt-1 text-sm text-mute">使用本机已登录的 Claude、Codex 和 Gemini CLI。Codex 模型会从 CLI 自动读取。也可以手动添加模型 ID，例如 claude 的 opus。命令路径留空时自动查找。</p>
        </div>
        {CLIS.map((c) => (
          <div key={c.cli} className="grid grid-cols-2 gap-3">
            {row(`${c.cli} 命令路径`, c.path, c.cli)}
            <div>
              <label className="mb-1.5 block text-sm text-mute">可选模型（逗号分隔）</label>
              <input aria-label={`${c.cli} 可选模型`} className={field} placeholder={c.example} value={modelText[c.cli] ?? (s.cliModels?.[c.cli] ?? []).join(', ')}
                onChange={(e) => {
                  setModelText({ ...modelText, [c.cli]: e.target.value });
                  setS({ ...s, cliModels: { ...s.cliModels, [c.cli]: e.target.value.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean) } });
                }} />
            </div>
          </div>
        ))}
        <CodexLogin disabled={!!busy} beforeLogin={() => api.saveSettings(s)} refresh={async () => setChecks(await api.checkEnv(false))} />
        <p className="text-xs text-mute">需要安装 Codex CLI。安装后可以在这里用 ChatGPT 账号登录，并通过「检测命令」查看认证状态。</p>
        {/* 输入框里不放系统环境里的值当提示，免得看起来像是预先填好的 */}
        {row('claude 的登录信息目录（CLAUDE_CONFIG_DIR）', 'claudeConfigDir', '通常无需填写',
          s.claudeConfigDir ? '当前使用此处填写的目录。' : envDir ? `未填写，当前使用系统环境变量中的：${envDir}` : '未填写，当前使用 claude 默认的 ~/.claude。')}
        <div className="flex gap-2">
          <button className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-bg" onClick={save}>{saved ? '已保存' : '保存'}</button>
          <button className="rounded-md border border-line px-3 py-1.5 text-sm hover:border-accent-dim disabled:opacity-40" disabled={!!busy} onClick={() => check(false)}>
            {busy === 'check' ? '检测中…' : '检测命令'}
          </button>
          <button className="rounded-md border border-line px-3 py-1.5 text-sm hover:border-accent-dim disabled:opacity-40" disabled={!!busy} onClick={() => check(true)}>
            {busy === 'ping' ? '调用中…' : '测试调用'}
          </button>
        </div>
        {checks && (
          <div className="space-y-2">
            {checks.map((c) => (
              <div key={c.agent} className={`rounded-md border p-3 text-sm ${c.error ? 'border-bad/40 bg-bad/10' : 'border-line bg-panel'}`}>
                <div className="font-medium">{c.error ? '✗' : '✓'} {c.agent} <span className="font-mono text-xs text-mute">{c.path}</span></div>
                {c.version && <div className="text-xs text-mute">版本：{c.version}</div>}
                {c.loginStatus && <div className="text-xs text-mute">{c.loginStatus}</div>}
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
