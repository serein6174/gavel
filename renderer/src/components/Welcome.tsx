// 首次打开的引导：至少接入一种模型才能开始。订阅命令行检测本机装没装、登没登；API 服务商直接在这里添加。
import { useEffect, useState } from 'react';
import type { EnvCheck, ProviderView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Providers } from './Providers.tsx';
import { CodexLogin } from './CodexLogin.tsx';

const CLIS: Record<string, { who: string; install: string; login: string }> = {
  claude: { who: 'Claude Pro / Max 订阅', install: 'npm install -g @anthropic-ai/claude-code', login: 'claude' },
  codex: { who: 'ChatGPT Plus / Pro 订阅', install: 'npm install -g @openai/codex', login: 'codex login' },
  gemini: { who: 'Google 账号', install: 'npm install -g @google/gemini-cli', login: 'gemini' },
};

export function Welcome({ onDone }: { onDone: () => void }) {
  const [checks, setChecks] = useState<EnvCheck[] | null>(null);
  const [busy, setBusy] = useState<'' | 'check' | 'ping'>('check');
  const [providers, setProviders] = useState<ProviderView[]>([]);

  const check = async (ping: boolean) => {
    setBusy(ping ? 'ping' : 'check');
    try { setChecks(await api.checkEnv(ping)); } finally { setBusy(''); }
  };
  useEffect(() => { check(false); }, []);

  const clis = (checks ?? []).filter((c) => !c.error).map((c) => c.agent);
  const apiModels = providers.filter((p) => p.key !== 'none').flatMap((p) => p.models.map((m) => m.alias));
  const ready = [...clis, ...apiModels];
  const finish = async () => { await api.finishOnboarding().catch(() => {}); onDone(); };

  const code = 'rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs text-ink';
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-8 px-8 pb-16 pt-[7vh]">
        <div>
          <h1 className="text-[22px] font-semibold">欢迎使用 Gavel</h1>
          <p className="mt-2 text-sm text-mute">Gavel 让几个模型分工完成一件事：出方案、互相评审、动手、换人复核，关键处由你拍板。开始之前，至少接入一种模型，两种方式可以混用。</p>
        </div>

        <section>
          <div className="mb-1 flex items-center gap-2.5">
            <b className="font-semibold">1　订阅命令行</b>
            <span className="text-xs text-mute">已有订阅就用它，不按调用另外付费</span>
            <span className="flex-1" />
            <button className="text-[13px] text-mute hover:text-ink disabled:opacity-40" disabled={!!busy} onClick={() => check(false)}>{busy === 'check' ? '检测中…' : '重新检测'}</button>
            <button className="text-[13px] text-mute hover:text-ink disabled:opacity-40" disabled={!!busy || !clis.length} title="让已安装的命令行各回复一句，确认已经登录" onClick={() => check(true)}>{busy === 'ping' ? '调用中…' : '测试登录'}</button>
          </div>
          <div className="mt-2 space-y-2">
            {(checks ?? Object.keys(CLIS).map((agent) => ({ agent } as EnvCheck))).map((c) => {
              const info = CLIS[c.agent];
              const missing = !!c.error && /未找到命令/.test(c.error);
              return (
                <div key={c.agent} data-cli={c.agent} className="rounded-xl border border-line px-3.5 py-2.5 text-[13px]">
                  <div className="flex items-center gap-2">
                    <span className={!checks ? 'text-mute' : c.error ? 'text-faint' : 'text-accent'}>{!checks ? '…' : c.error ? '○' : '✓'}</span>
                    <b className="font-medium">{c.agent}</b>
                    <span className="text-xs text-mute">{info.who}</span>
                    <span className="flex-1" />
                    {c.version && <span className="font-mono text-xs text-mute">{c.version.split('\n')[0].slice(0, 40)}</span>}
                  </div>
                  {c.ping && <div className="mt-1 text-xs text-accent">已登录，回复：{c.ping}</div>}
                  {missing && (
                    <div className="mt-1.5 space-y-1 text-xs text-mute">
                      <div>未安装。在终端运行 <code className={code}>{info.install}</code>（需要先装 Node.js）</div>
                      <div>装好后运行 <code className={code}>{info.login}</code> 按提示登录，再回来点「重新检测」。</div>
                    </div>
                  )}
                  {c.error && !missing && <div className="mt-1 break-words font-mono text-xs text-bad">{c.error}</div>}
                  {c.loginStatus && <div className="mt-1 text-xs text-mute">{c.loginStatus}</div>}
                  {c.agent === 'codex' && c.version && <CodexLogin disabled={!!busy} refresh={() => check(false)} />}
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-mute">命令装在非默认位置时，可以在「设置」里填写命令路径。</p>
        </section>

        <section>
          <Providers autoPull onChange={setProviders} title={<><b className="font-semibold">2　API 服务商</b><span className="text-xs text-mute">按调用量付费。一个服务商填一次地址和密钥，可添加多个模型</span></>} />
        </section>

        <div className="flex items-center gap-3 border-t border-line pt-5">
          <span className="min-w-0 flex-1 text-[13px] text-mute">
            {ready.length ? <>已可用：<span className="text-ink">{ready.join('、')}</span></> : '还没有可用的模型。也可以先跳过，之后在「设置」里接入。'}
          </span>
          {ready.length
            ? <button className="shrink-0 rounded-lg bg-accent px-4 py-1.5 text-[13px] text-bg hover:opacity-85" onClick={finish}>开始使用</button>
            : <button className="shrink-0 rounded-lg border border-line px-4 py-1.5 text-[13px] hover:border-accent-dim" onClick={finish}>先跳过</button>}
        </div>
      </div>
    </div>
  );
}
