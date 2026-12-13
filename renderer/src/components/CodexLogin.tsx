import { useState } from 'react';
import { api } from '../api.ts';

export function CodexLogin({ disabled, beforeLogin, refresh }: {
  disabled?: boolean;
  beforeLogin?: () => Promise<void>;
  refresh: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  const login = async () => {
    setPending(true);
    setMessage('');
    try {
      await beforeLogin?.();
      const error = await api.loginCodex();
      setMessage(error ?? 'Codex 登录完成。');
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="mt-2 space-y-1">
      <button className="rounded-md border border-line px-3 py-1.5 text-sm hover:border-accent-dim disabled:opacity-40"
        disabled={disabled || pending} onClick={login}>使用 ChatGPT 登录 Codex</button>
      <p role="status" className="break-words text-xs text-mute">
        {pending ? '请在系统浏览器中完成登录…' : message}
      </p>
    </div>
  );
}
