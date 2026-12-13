import { contextBridge, ipcRenderer } from 'electron';
import type { GavelApi, RunView } from '../src/view.ts';

const api: GavelApi = {
  listRuns: () => ipcRenderer.invoke('runs:list'),
  listTemplates: () => ipcRenderer.invoke('templates:list'),
  readTemplate: (id) => ipcRenderer.invoke('templates:read', id),
  checkTemplate: (id, text) => ipcRenderer.invoke('templates:checkText', id, text),
  saveTemplate: (id, text) => ipcRenderer.invoke('templates:save', id, text),
  copyTemplate: (fromId, newId) => ipcRenderer.invoke('templates:copy', fromId, newId),
  generateTemplate: (request, model, baseId) => ipcRenderer.invoke('templates:generate', request, model, baseId),
  deleteTemplate: (id) => ipcRenderer.invoke('templates:delete', id),
  checkRoles: (templateId, roles) => ipcRenderer.invoke('templates:check', templateId, roles),
  newRun: (repo, request, templateId, roles, opts) => ipcRenderer.invoke('runs:new', repo, request, templateId, roles, opts),
  listModels: (refresh) => ipcRenderer.invoke('models:list', refresh),
  fillRoles: (templateId, picked) => ipcRenderer.invoke('templates:fillRoles', templateId, picked),
  saveRoles: (templateId, roles) => ipcRenderer.invoke('templates:saveRoles', templateId, roles),
  resetRoles: (templateId) => ipcRenderer.invoke('templates:resetRoles', templateId),
  quotas: () => ipcRenderer.invoke('quota:get'),
  listProviders: () => ipcRenderer.invoke('providers:list'),
  syncPrices: (name) => ipcRenderer.invoke('providers:prices', name),
  saveProvider: (p, key, original) => ipcRenderer.invoke('providers:save', p, key, original),
  removeProvider: (name) => ipcRenderer.invoke('providers:remove', name),
  fetchProviderModels: (name) => ipcRenderer.invoke('providers:models', name),
  listApiModels: () => ipcRenderer.invoke('apiModels:list'),
  saveApiModel: (m, key) => ipcRenderer.invoke('apiModels:save', m, key),
  removeApiModel: (name) => ipcRenderer.invoke('apiModels:remove', name),
  testApiModel: (name) => ipcRenderer.invoke('apiModels:test', name),
  resume: (id) => ipcRenderer.invoke('runs:resume', id),
  changeRunModels: (id, roles) => ipcRenderer.invoke('runs:changeModels', id, roles),
  btw: (id, question) => ipcRenderer.invoke('runs:btw', id, question),
  listTodos: () => ipcRenderer.invoke('todos:list'),
  addTodo: (t) => ipcRenderer.invoke('todos:add', t),
  removeTodo: (id) => ipcRenderer.invoke('todos:remove', id),
  runTodo: (id, templateId, opts) => ipcRenderer.invoke('todos:run', id, templateId, opts),
  answer: (id, a) => ipcRenderer.invoke('runs:answer', id, a),
  chat: (id, text) => ipcRenderer.invoke('runs:chat', id, text),
  pickRepo: () => ipcRenderer.invoke('repo:pick'),
  inspectWorkspace: (path, templateId) => ipcRenderer.invoke('workspace:inspect', path, templateId),
  initWorkspace: (path, templateId) => ipcRenderer.invoke('workspace:init', path, templateId),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  previewFile: (p) => ipcRenderer.invoke('file:preview', p),
  writeFile: (p, content) => ipcRenderer.invoke('file:write', p, content),
  openPath: (p) => ipcRenderer.invoke('shell:open', p),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  checkEnv: (ping) => ipcRenderer.invoke('env:check', ping),
  loginCodex: () => ipcRenderer.invoke('env:loginCodex'),
  finishOnboarding: () => ipcRenderer.invoke('onboarding:done'),
  stageArtifacts: (id, stage) => ipcRenderer.invoke('runs:artifacts', id, stage),
  onRun: (cb) => {
    const h = (_e: unknown, v: RunView) => cb(v);
    ipcRenderer.on('run', h);
    return () => { ipcRenderer.removeListener('run', h); };
  },
};

contextBridge.exposeInMainWorld('gavel', api);
