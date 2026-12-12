import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { killAll } from '../src/agents.ts';
import type { Answer } from '../src/desk.ts';
import { applySettings, loadSettings, saveSettings, type AgentAssign, type Settings } from '../src/settings.ts';
import { HOME, type StageId } from '../src/store.ts';
import type { RunView } from '../src/view.ts';
import { checkEnv, loadLoginEnv } from './env.ts';
import { RunManager } from './run-manager.ts';

let win: BrowserWindow | undefined;
// 自动化测试用：不显示窗口、不占 Dock，避免抢焦点
const hidden = !!process.env.GAVEL_HIDDEN;
const manager = new RunManager((v: RunView) => win?.webContents.send('run', v));
manager.onWaitingChange = (waiting) => app.dock?.setBadge(waiting.length ? String(waiting.length) : '');

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 600,
    show: !hidden,
    backgroundColor: '#0a0d0d',
    titleBarStyle: 'hiddenInset',
    title: 'Gavel',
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
ipcMain.handle('runs:new', (_e, repo: string, request: string, agents: AgentAssign) => manager.create(repo, request, agents));
ipcMain.handle('runs:resume', (_e, id: string) => manager.resume(id));
ipcMain.handle('runs:answer', (_e, id: string, a: Answer) => manager.answer(id, a));
ipcMain.handle('runs:artifacts', (_e, id: string, stage: StageId) => manager.stageArtifacts(id, stage));
ipcMain.handle('runs:chat', (_e, id: string, text: string | null) => manager.chat(id, text));
ipcMain.handle('repo:pick', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], title: '选择 git 仓库' });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('file:read', (_e, p: string) => readFile(guardPath(p), 'utf8'));
ipcMain.handle('file:write', (_e, p: string, content: string) => writeFile(guardPath(p), content));
ipcMain.handle('shell:open', (_e, p: string) => shell.openPath(guardPath(p)));
ipcMain.handle('settings:get', async () => ({ ...(await loadSettings()), env: { claudeConfigDir: process.env.CLAUDE_CONFIG_DIR } }));
ipcMain.handle('settings:save', (_e, s: Settings) => saveSettings(s));
ipcMain.handle('env:check', (_e, ping: boolean) => checkEnv(ping));

app.whenReady().then(async () => {
  if (hidden) app.dock?.hide();
  await loadLoginEnv();
  applySettings(await loadSettings());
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
    message: `有 ${n} 个运行的模型正在干活`,
    detail: '退出会中断它们，之后可以在应用里继续。',
    buttons: ['退出', '取消'],
    defaultId: 1,
    cancelId: 1,
  });
  if (r === 1) { e.preventDefault(); return; }
  quitting = true;
  killAll();
});
