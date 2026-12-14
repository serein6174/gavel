import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, shell } from 'electron';
import { existsSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { callAgent, killAll } from '../src/agents.ts';
import type { Answer } from '../src/desk.ts';
import { docxToHtml, isDocx } from '../src/doc-text.ts';
import { convertLegacy } from '../src/legacy.ts';
import { setPageChecker } from '../src/page-check.ts';
import { fetchPrices } from '../src/pricing.ts';
import { checkPageInWindow } from './page-check.ts';
import { startBrowserHost } from './browser-host.ts';
import { quotas } from '../src/quota.ts';
import { CLI_NAMES, cleanApiModel, cleanCliModels, cleanProvider, modelInfo, modelNames, providerAliases, type ApiModel, type ApiProvider } from '../src/models.ts';
import { codePack } from '../src/packs/code/index.ts';
import { applySettings, loadSettings, rememberRoles, rolesFor, saveSettings, type Settings } from '../src/settings.ts';
import { setLegacyConverter } from '../src/state.ts';
import { HOME } from '../src/store.ts';
import { listTemplates, loadTemplate, templateDir } from '../src/template/load.ts';
import { checkTemplateText, copyTemplate, deleteTemplate, readTemplateText, saveTemplate } from '../src/template/manage.ts';
import { generateTemplate } from '../src/template/generate.ts';
import { BUNDLE_EXT, exportBundle, importBundle, previewBundle } from '../src/template/bundle.ts';
import { checkBindings, resolveRoles } from '../src/template/validate.ts';
import { repoRoot } from '../src/git.ts';
import { addTodo, listTodos, removeTodo, updateTodo } from '../src/todos.ts';
import type { ApiModelView, ProviderView, RunView, TemplateView, TodoView } from '../src/view.ts';
import { initWorkspace, inspectWorkspace } from '../src/workspace.ts';
import { checkEnv, loadLoginEnv, loginCodex } from './env.ts';
import { RunManager } from './run-manager.ts';
import { fillRoles, listModelChoices } from './model-choice.ts';

let win: BrowserWindow | undefined;
// 自动化测试用：不显示窗口、不占 Dock，避免抢焦点
const hidden = !!process.env.GAVEL_HIDDEN;
const manager = new RunManager((v: RunView) => win?.webContents.send('run', v));
manager.onWaitingChange = (waiting) => app.dock?.setBadge(waiting.length ? String(waiting.length) : '');

const ICON = join(import.meta.dirname, '../../build/icon.png');

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 600,
    show: !hidden,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#171717' : '#ffffff',
    titleBarStyle: 'hiddenInset',
    title: 'Gavel',
    // Windows / Linux 的窗口和任务栏图标；macOS 用应用包自己的图标
    icon: ICON,
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: false },
  });
  win.on('closed', () => { win = undefined; });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
}

function guardPath(p: string): string {
  const abs = resolve(p);
  if (!manager.allowedPath(abs, HOME)) throw new Error(`不允许访问：${abs}`);
  return abs;
}

ipcMain.handle('runs:list', () => manager.list());
ipcMain.handle('quota:get', () => quotas());
ipcMain.handle('models:list', (_e, refresh?: boolean) => listModelChoices(refresh));
// 新建时每一步用什么模型：流程默认（或你存过的）加上这次选的；默认的用不了就换成能用的
ipcMain.handle('templates:fillRoles', async (_e, templateId: string, picked: Record<string, string> = {}) => {
  const dir = templateDir(templateId);
  if (!dir) throw new Error(`没有名为 ${templateId} 的模板`);
  const t = await loadTemplate(dir, codePack);
  const roles = resolveRoles(t, { ...rolesFor(await loadSettings(), templateId), ...picked });
  return fillRoles(t, roles, Object.keys(picked));
});
// 把这次的选择存成这个流程的默认；reset 回到流程自带的
ipcMain.handle('templates:saveRoles', (_e, templateId: string, roles: Record<string, string>) => rememberRoles(templateId, roles));
ipcMain.handle('templates:resetRoles', async (_e, templateId: string) => {
  const s = await loadSettings();
  const { [templateId]: _gone, ...rest } = s.defaultRoles ?? {};
  // 旧版设置里的默认模型也只管默认流程，一起清掉
  await saveSettings({ ...s, defaultRoles: rest, ...(templateId === 'default' ? { defaultAgents: undefined } : {}) });
});
ipcMain.handle('runs:new', (_e, repo: string, request: string, templateId: string, roles: Record<string, string>, opts?: { params?: Record<string, string>; budgetUsd?: number; pageCheck?: boolean; decisionsByStage?: Record<string, string> }) =>
  manager.create(repo, request, templateId, roles, opts));
ipcMain.handle('templates:list', async (): Promise<TemplateView[]> => {
  const settings = await loadSettings();
  return (await listTemplates(codePack)).map((t) => {
    const mine = rolesFor(settings, t.id);
    return { id: t.id, name: t.name, description: t.description, builtin: t.builtin, error: t.error, domainLabel: t.domainLabel, workspace: t.workspace, outline: t.outline, params: t.params, budgetUsd: t.budgetUsd, roles: t.roles.map((r) => ({ ...r, default: mine[r.name] ?? r.default })), rolesSaved: Object.keys(mine).length > 0 };
  });
});
ipcMain.handle('templates:read', (_e, id: string) => readTemplateText(id));
ipcMain.handle('templates:checkText', (_e, id: string | null, text: string) => checkTemplateText(id, text, codePack));
ipcMain.handle('templates:save', (_e, id: string, text: string) => saveTemplate(id, text, codePack));
ipcMain.handle('templates:copy', (_e, fromId: string, newId: string) => copyTemplate(fromId, newId));
// 导出：存成一个 .gavel-flow 文件；返回存到了哪（取消返回 null）
ipcMain.handle('templates:export', async (_e, id: string) => {
  const name = (await listTemplates(codePack)).find((t) => t.id === id)?.name ?? id;
  const r = await dialog.showSaveDialog(win!, { title: '导出流程', defaultPath: `${name}${BUNDLE_EXT}`, filters: [{ name: 'Gavel 流程', extensions: [BUNDLE_EXT.slice(1)] }] });
  if (r.canceled || !r.filePath) return null;
  await writeFile(r.filePath, await exportBundle(id, `gavel ${app.getVersion()}`));
  return r.filePath;
});
// 导入第一步：选文件、读出来给人看；第二步确认后才写进自己的模板
ipcMain.handle('templates:importPick', async () => {
  const r = await dialog.showOpenDialog(win!, { title: '导入流程', properties: ['openFile'], filters: [{ name: 'Gavel 流程', extensions: [BUNDLE_EXT.slice(1)] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const text = await readFile(r.filePaths[0], 'utf8');
  return { text, preview: await previewBundle(text, codePack) };
});
ipcMain.handle('templates:import', (_e, text: string, id: string, overwrite?: boolean) => importBundle(text, id, codePack, overwrite));
// 一句话生成流程：baseId 给了就在那份模板的基础上改
ipcMain.handle('templates:generate', async (_e, request: string, model: string, baseId?: string) =>
  generateTemplate({ request, model, base: baseId ? await readTemplateText(baseId) : undefined }, codePack));
ipcMain.handle('templates:delete', (_e, id: string) => deleteTemplate(id));
ipcMain.handle('templates:check', async (_e, templateId: string, roles: Record<string, string>) => {
  const dir = templateDir(templateId);
  if (!dir) return { errors: [`没有名为 ${templateId} 的模板`], warnings: [] };
  const t = await loadTemplate(dir, codePack);
  return checkBindings(t, resolveRoles(t, roles));
});
ipcMain.handle('runs:resume', (_e, id: string) => manager.resume(id));
ipcMain.handle('runs:changeModels', (_e, id: string, roles: Record<string, string>) => manager.changeModels(id, roles));
ipcMain.handle('runs:btw', (_e, id: string, question: string) => manager.btw(id, question));
ipcMain.handle('runs:answer', (_e, id: string, a: Answer) => manager.answer(id, a));
ipcMain.handle('runs:artifacts', (_e, id: string, stage: string) => manager.stageArtifacts(id, stage));
ipcMain.handle('runs:chat', (_e, id: string, text: string | null) => manager.chat(id, text));
// 同一个仓库同时跑太多，合并时容易冲突，花费也叠在一起
const MAX_ACTIVE_PER_REPO = 2;

ipcMain.handle('todos:list', async (): Promise<TodoView[]> => {
  const runs = new Map(manager.list().map((v) => [v.id, v]));
  return (await listTodos()).map((t): TodoView => {
    const run = t.runId ? runs.get(t.runId) : undefined;
    return {
      ...t, repoName: basename(t.repo),
      status: !t.runId ? 'new' : run ? run.status : 'gone',
      stageName: run?.stages.find((s) => s.id === run.stage)?.name,
    };
  }).reverse();
});
ipcMain.handle('todos:add', async (_e, t: { text: string; repo: string; templateId?: string }) => {
  // 写代码的待办在仓库里做，写文档的在文件夹里做，这里只要求是个存在的文件夹；仓库就取它的根目录
  const dir = resolve(t.repo);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`不是一个文件夹：${t.repo}`);
  await addTodo({ ...t, repo: await repoRoot(dir).catch(() => dir) });
});
ipcMain.handle('todos:remove', (_e, id: string) => removeTodo(id));
ipcMain.handle('todos:run', async (_e, id: string, templateId: string, opts?: { roles?: Record<string, string>; params?: Record<string, string>; budgetUsd?: number }) => {
  const todo = (await listTodos()).find((x) => x.id === id);
  if (!todo) throw new Error('该待办已不存在');
  if (todo.runId) throw new Error('该待办已运行过');
  if (manager.activeIn(todo.repo) >= MAX_ACTIVE_PER_REPO) throw new Error(`该仓库已有 ${MAX_ACTIVE_PER_REPO} 个运行在进行，请先处理完其中一个`);
  const dir = templateDir(templateId);
  if (!dir) throw new Error(`没有名为 ${templateId} 的模板`);
  // 没特意选的角色沿用这个模板上次选的模型，模板里已经没有的角色不带
  const t = await loadTemplate(dir, codePack);
  const known = Object.keys(t.roles);
  const chosen = Object.fromEntries(Object.entries({ ...rolesFor(await loadSettings(), templateId), ...opts?.roles }).filter(([k]) => known.includes(k)));
  // 默认的模型在这台机器上用不了的，换成能用的；特意选的不动
  const { roles } = await fillRoles(t, resolveRoles(t, chosen), Object.keys(opts?.roles ?? {}));
  const runId = await manager.create(todo.repo, todo.text, templateId, roles, { params: opts?.params, budgetUsd: opts?.budgetUsd });
  await updateTodo(id, { runId });
  return runId;
});
ipcMain.handle('repo:pick', async () => {
  // createDirectory：在选择框里可以直接新建文件夹
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], title: '选择或新建一个文件夹', buttonLabel: '使用此文件夹' });
  return r.canceled ? null : r.filePaths[0];
});
// 模板决定要的是仓库还是普通文件夹
const workspaceKind = async (templateId: string) => {
  const dir = templateDir(templateId);
  if (!dir) throw new Error(`没有名为 ${templateId} 的模板`);
  return (await loadTemplate(dir, codePack)).pack.workspace;
};
ipcMain.handle('workspace:inspect', async (_e, path: string, templateId: string) => inspectWorkspace(path, await workspaceKind(templateId)));
ipcMain.handle('workspace:init', async (_e, path: string, templateId: string) => initWorkspace(path, await workspaceKind(templateId)));
ipcMain.handle('file:read', (_e, p: string) => readFile(guardPath(p), 'utf8'));
ipcMain.handle('file:preview', async (_e, p: string) => {
  const file = guardPath(p);
  return isDocx(file) ? { kind: 'html', content: await docxToHtml(file) } : { kind: 'text', content: await readFile(file, 'utf8') };
});
ipcMain.handle('file:write', (_e, p: string, content: string) => writeFile(guardPath(p), content));
ipcMain.handle('shell:open', (_e, p: string) => shell.openPath(guardPath(p)));
ipcMain.handle('settings:get', async () => {
  const { apiModels: _apiModels, ...rest } = await loadSettings();
  return { ...rest, env: { claudeConfigDir: process.env.CLAUDE_CONFIG_DIR } };
});
// 设置页只管这几项。其余的（记住的模型选择、允许过的命令、接口模型）各有各的入口，这里不碰，免得用页面上的旧值盖掉
ipcMain.handle('settings:save', async (_e, s: Settings) => {
  const now = await loadSettings();
  await saveSettings({ ...now, claudePath: s.claudePath, codexPath: s.codexPath, geminiPath: s.geminiPath, claudeConfigDir: s.claudeConfigDir, cliModels: cleanCliModels(s.cliModels) });
  unlockKeys(await loadSettings());
});

// 在桌面版里填的密钥用系统钥匙串加密后存进设置文件；用的时候解开，放进这个进程的环境变量里
function unlockKeys(s: Settings) {
  for (const m of [...(s.apiModels ?? []), ...(s.apiProviders ?? [])]) {
    if (!m.keyEnc) continue;
    try { process.env[m.keyEnv] = safeStorage.decryptString(Buffer.from(m.keyEnc, 'base64')); } catch { /* 换了机器或钥匙串变了：解不开，界面会显示没有密钥 */ }
  }
}

const apiView = (m: ApiModel): ApiModelView => {
  const { keyEnc, ...rest } = m;
  return { ...rest, key: process.env[m.keyEnv] ? (keyEnc ? 'saved' : 'env') : 'none' };
};

// 把新填的密钥加密存起来
function encryptKey(key: string): string {
  // Linux 上没有密钥环时会退化成等同明文的存法，那不如不存
  const weak = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
  if (!safeStorage.isEncryptionAvailable() || weak) throw new Error('本机无法安全保存密钥。请改用环境变量：在「环境变量名」中填写变量名，并在系统中设置该变量');
  return safeStorage.encryptString(key.trim()).toString('base64');
}

const providerView = (p: ApiProvider, aliases: string[]): ProviderView => {
  const { keyEnc, models: list, ...rest } = p;
  return { ...rest, models: list.map((m, i) => ({ ...m, alias: aliases[i] })), key: process.env[p.keyEnv] ? (keyEnc ? 'saved' : 'env') : 'none' };
};

ipcMain.handle('providers:list', async () => {
  const s = await loadSettings();
  const list = s.apiProviders ?? [];
  const aliases = providerAliases(list, [...CLI_NAMES, ...(s.apiModels ?? []).map((m) => m.name)]);
  return list.map((p) => providerView(p, aliases.get(p)!));
});
ipcMain.handle('providers:save', async (_e, input: Partial<ApiProvider>, key?: string, original?: string) => {
  const s = await loadSettings();
  const list = s.apiProviders ?? [];
  const old = list.find((x) => x.name === (original ?? input.name));
  const p = cleanProvider({ ...input, keyEnc: old?.keyEnc });
  if (list.some((x) => x.name === p.name && x !== old)) throw new Error(`已存在名为 ${p.name} 的 API 服务商`);
  if (key?.trim()) p.keyEnc = encryptKey(key);
  await saveSettings({ ...s, apiProviders: old ? list.map((x) => (x === old ? p : x)) : [...list, p] });
  unlockKeys(await loadSettings());
  // 有模型还没有价格：顺手向服务商查一次，查不到就算了
  if (p.models.some((m) => m.priceIn === undefined && !m.priceManual)) await syncPrices(p.name).catch(() => null);
});
// 向服务商查价格，查到的写进它下面的模型。返回查到了几个、从哪查的；查不到返回 null（价格留给用户自己填）
async function syncPrices(name: string): Promise<{ count: number; source: string; currency: 'CNY' | 'USD' } | null> {
  const s = await loadSettings();
  const p = (s.apiProviders ?? []).find((x) => x.name === name);
  if (!p) throw new Error(`没有名为 ${name} 的 API 服务商`);
  const got = await fetchPrices(p.baseUrl, process.env[p.keyEnv]);
  if (!got) return null;
  let count = 0;
  // 自己填过价格的模型不覆盖
  const models = p.models.map((m) => { const price = got.prices[m.id]; if (!price || m.priceManual) return m; count += 1; const { priceCached: _c, ...rest } = m; return { ...rest, ...price }; });
  if (!count) return null;
  const { currency: _old, ...rest } = p;
  const next = { ...rest, ...(got.currency ? { currency: got.currency } : {}), models };
  await saveSettings({ ...s, apiProviders: (s.apiProviders ?? []).map((x) => (x === p ? next : x)) });
  return { count, source: got.source, currency: got.currency ?? 'USD' };
}
ipcMain.handle('providers:prices', (_e, name: string) => syncPrices(name));
ipcMain.handle('providers:remove', async (_e, name: string) => {
  const s = await loadSettings();
  await saveSettings({ ...s, apiProviders: (s.apiProviders ?? []).filter((x) => x.name !== name) });
});
ipcMain.handle('providers:models', async (_e, name: string) => {
  const p = ((await loadSettings()).apiProviders ?? []).find((x) => x.name === name);
  if (!p) throw new Error(`没有名为 ${name} 的 API 服务商`);
  const key = process.env[p.keyEnv];
  if (!key) throw new Error('该 API 服务商未设置密钥');
  const res = await fetch(`${p.baseUrl}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) }).catch((e) => { throw new Error(`无法连接 ${p.baseUrl}：${e?.message ?? e}`); });
  const body = await res.text();
  if (!res.ok) throw new Error(`接口返回 ${res.status}：${body.slice(0, 200).replaceAll(key, '***')}`);
  let data: any;
  try { data = JSON.parse(body); } catch { throw new Error('接口返回的不是 JSON，该 API 服务商可能不支持列出模型，请手动添加'); }
  const ids = (Array.isArray(data) ? data : data.data ?? data.models ?? []).map((m: any) => (typeof m === 'string' ? m : m?.id)).filter((x: unknown): x is string => typeof x === 'string');
  if (!ids.length) throw new Error('接口没有返回模型列表，请手动添加');
  return [...new Set<string>(ids)].sort();
});
ipcMain.handle('apiModels:list', async () => ((await loadSettings()).apiModels ?? []).map(apiView));
ipcMain.handle('apiModels:save', async (_e, input: Omit<ApiModelView, 'key'>, key?: string) => {
  const s = await loadSettings();
  const list = s.apiModels ?? [];
  const old = list.find((x) => x.name === input.name);
  const m = cleanApiModel({ ...input, keyEnc: old?.keyEnc });
  if (key?.trim()) m.keyEnc = encryptKey(key);
  await saveSettings({ ...s, apiModels: old ? list.map((x) => (x.name === m.name ? m : x)) : [...list, m] });
  unlockKeys(await loadSettings());
});
ipcMain.handle('apiModels:remove', async (_e, name: string) => {
  const s = await loadSettings();
  await saveSettings({ ...s, apiModels: (s.apiModels ?? []).filter((x) => x.name !== name) });
});
ipcMain.handle('apiModels:test', async (_e, name: string) => {
  const r = await callAgent({ agent: name, cwd: HOME, access: 'none', prompt: '只回复两个字：在线' });
  return r.text.trim().slice(0, 80);
});
ipcMain.handle('env:check', async (_e, ping: boolean) => {
  // 引导里装好命令行再检测：重读一次登录 shell 的 PATH，不用重启应用
  if (!ping) await loadLoginEnv();
  return checkEnv(ping);
});
ipcMain.handle('env:loginCodex', () => loginCodex());
// 首次打开的引导：走完或跳过后不再自动出现
ipcMain.handle('onboarding:done', async () => {
  const s = await loadSettings();
  await saveSettings({ ...s, onboarded: true });
});

app.whenReady().then(async () => {
  setPageChecker(checkPageInWindow);
  await startBrowserHost().catch(() => { /* 起不来就没有浏览器工具，不影响别的 */ });
  if (hidden) app.dock?.hide();
  // 开发模式下没有应用包，Dock 图标要自己设
  else if (!app.isPackaged) app.dock?.setIcon(ICON);
  await loadLoginEnv();
  applySettings(await loadSettings());
  unlockKeys(await loadSettings());
  setLegacyConverter(convertLegacy);
  await manager.load();
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});

// macOS 习惯：关窗口不退出，运行在后台继续
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let quitting = false;
app.on('before-quit', (e) => {
  // 只有模型正在干活时才提示；停在等你拍板的运行，退出后可以原样继续
  const n = manager.runningCount();
  if (quitting || n === 0 || hidden) { killAll(); return; }
  const r = dialog.showMessageBoxSync({
    type: 'warning',
    message: `有 ${n} 个运行正在进行`,
    detail: '退出会中断这些运行，之后可在应用中继续。',
    buttons: ['退出', '取消'],
    defaultId: 1,
    cancelId: 1,
  });
  if (r === 1) { e.preventDefault(); return; }
  quitting = true;
  killAll();
});
