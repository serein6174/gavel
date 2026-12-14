// 桌面主进程按需解密已保存的密钥，CLI 仍可从显式配置的环境变量读取。
type KeyRef = { keyEnv: string; keyEnc?: string };
let decryptSavedKey: ((ciphertext: string) => string) | undefined;
let keyNames = new Set<string>();

export function setSavedKeyDecryptor(decrypt: (ciphertext: string) => string): void {
  decryptSavedKey = decrypt;
}

export function registerApiKeyNames(names: Iterable<string>): void {
  keyNames = new Set(Array.from(names, (name) => process.platform === 'win32' ? name.toUpperCase() : name));
}

export function apiCredential(ref: KeyRef): { key: string; source: 'saved' | 'env' } | undefined {
  if (ref.keyEnc && decryptSavedKey) {
    try {
      const key = decryptSavedKey(ref.keyEnc);
      if (key) return { key, source: 'saved' };
    } catch { /* 钥匙串不可用时仍可使用明确配置的环境变量。 */ }
  }
  const key = process.env[ref.keyEnv];
  return key ? { key, source: 'env' } : undefined;
}

export function withoutApiKeys(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !keyNames.has(process.platform === 'win32' ? name.toUpperCase() : name)));
}

export function assertApiUrl(raw: string): void {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('接口地址要以 https:// 或 http:// 开头，并包含有效域名'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password) throw new Error('接口地址不能包含用户名或密码');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('远程 API 接口必须使用 HTTPS；只有本机环回地址可以使用 HTTP');
  }
}

export function apiFetch(url: string, init: RequestInit): Promise<Response> {
  assertApiUrl(url);
  // 凭据和请求内容只发送到用户配置的地址。
  return fetch(url, { ...init, redirect: 'error' });
}
