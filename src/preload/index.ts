import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { UpdateStatus } from '../main/index'
import type { AgentDef, AgentEvent, CmdResult, Connection, Detection, ImportMsg, ImportScan, ImportSource, RunRequest, RunResult, UsageWindow } from '../shared/types'

const listeners = new Map<string, (ev: AgentEvent) => void>()
ipcRenderer.on('agent:event', (_e, runId: string, ev: AgentEvent) => listeners.get(runId)?.(ev))
const shellListeners = new Map<string, (t: string) => void>()
ipcRenderer.on('shell:output', (_e, id: string, t: string) => shellListeners.get(id)?.(t))

const api = {
  loadStore: (): Promise<any> => ipcRenderer.invoke('store:load'),
  saveStore: (data: unknown): Promise<void> => ipcRenderer.invoke('store:save', data),
  saveStoreSync: (data: unknown): boolean => ipcRenderer.sendSync('store:saveSync', data),
  setCloseToTray: (on: boolean): Promise<void> => ipcRenderer.invoke('tray:closeToTray', on),
  setAutoStart: (on: boolean): Promise<void> => ipcRenderer.invoke('app:autoStart', on),
  onTray: (cb: (action: 'new' | 'open', id?: string) => void) => {
    const n = () => cb('new'), o = (_e: unknown, id: string) => cb('open', id)
    ipcRenderer.on('tray:new', n); ipcRenderer.on('tray:open', o)
    return () => { ipcRenderer.off('tray:new', n); ipcRenderer.off('tray:open', o) }
  },
  async run(req: RunRequest, onEvent: (ev: AgentEvent) => void): Promise<RunResult> {
    listeners.set(req.runId, onEvent)
    try { return await ipcRenderer.invoke('agent:run', req) } finally { listeners.delete(req.runId) }
  },
  stop: (runId: string) => ipcRenderer.invoke('agent:stop', runId),
  answerPermission: (runId: string, requestId: string, allow: boolean) => ipcRenderer.invoke('agent:permission', runId, requestId, allow),
  detect: (c: Connection, a: AgentDef): Promise<Detection> => ipcRenderer.invoke('agent:detect', c, a),
  makeTitle: (text: string): Promise<string | null> => ipcRenderer.invoke('agent:title', text),
  makeSummary: (text: string): Promise<string | null> => ipcRenderer.invoke('agent:summary', text),
  suggestSetup: (text: string, path?: string): Promise<string | null> => ipcRenderer.invoke('agent:suggest', text, path),
  gitWorktree: (c: Connection, path: string, branch: string): Promise<{ ok: boolean; path?: string; error?: string }> => ipcRenderer.invoke('git:worktree', c, path, branch),
  codexContext: (sessionId: string): Promise<{ context: number; contextWindow: number } | null> => ipcRenderer.invoke('agent:codexContext', sessionId),
  openTerminal: (c: Connection, a: AgentDef, cwd: string, sessionId?: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent:terminal', c, a, cwd, sessionId),
  extRun: (c: Connection, a: AgentDef, args: string[]): Promise<CmdResult> => ipcRenderer.invoke('ext:run', c, a, args),
  listSkills: (flavor: string): Promise<{ id: string; name: string; description?: string }[]> => ipcRenderer.invoke('skills:list', flavor),
  addSkill: (flavors: string[]): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('skills:add', flavors),
  removeSkill: (flavor: string, id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('skills:remove', flavor, id),
  fetchUsage: (c: Connection, a: AgentDef): Promise<UsageWindow[] | null> => ipcRenderer.invoke('usage:fetch', c, a),
  scanImports: (): Promise<ImportScan> => ipcRenderer.invoke('import:scan'),
  importMessages: (source: ImportSource, id: string): Promise<ImportMsg[]> => ipcRenderer.invoke('import:messages', source, id),
  login: (c: Connection, a: AgentDef): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent:login', c, a),
  /** stopId: permite interromper o comando depois com stopShell(stopId). */
  async shell(c: Connection, cwd: string, command: string, timeoutSec: number, onOutput?: (t: string) => void, stopId?: string): Promise<CmdResult> {
    const id = Math.random().toString(36).slice(2)
    if (onOutput) shellListeners.set(id, onOutput)
    try { return await ipcRenderer.invoke('shell:run', c, cwd, command, timeoutSec, onOutput ? id : undefined, stopId) } finally { shellListeners.delete(id) }
  },
  stopShell: (stopId: string): Promise<void> => ipcRenderer.invoke('shell:stop', stopId),
  sshTest: (c: Connection): Promise<{ ok: boolean; info?: string; error?: string; fingerprint?: string }> => ipcRenderer.invoke('ssh:test', c),
  sshDirExists: (c: Connection, path: string): Promise<{ ok: boolean; path?: string; error?: string }> => ipcRenderer.invoke('ssh:dirExists', c, path),
  encrypt: (plain: string): Promise<string | null> => ipcRenderer.invoke('secret:encrypt', plain),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:folder'),
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke('dialog:files'),
  pickKey: (): Promise<string | null> => ipcRenderer.invoke('dialog:key'),
  pickAvatar: (): Promise<string | null> => ipcRenderer.invoke('dialog:avatar'),
  /** Caminho de um arquivo colado ou arrastado ('' quando não existe em disco, como um print). */
  filePath: (f: File): string => { try { return webUtils.getPathForFile(f) } catch { return '' } },
  saveClip: (name: string, bytes: ArrayBuffer): Promise<string> => ipcRenderer.invoke('clip:save', name, bytes),
  avatarFromPath: (file: string): Promise<string | null> => ipcRenderer.invoke('avatar:fromPath', file),
  setTheme: (mode: string, resolved: string, skin?: string) => ipcRenderer.invoke('theme:set', mode, resolved, skin),
  setZoom: (f: number) => ipcRenderer.invoke('zoom:set', f),
  setLang: (l: string) => ipcRenderer.invoke('lang:set', l),
  systemLang: (): Promise<'pt' | 'en'> => ipcRenderer.invoke('lang:system'),
  appVersion: (): Promise<string> => ipcRenderer.invoke('app:version'),
  updateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:status'),
  checkUpdates: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:check'),
  installUpdate: (): Promise<void> => ipcRenderer.invoke('update:install'),
  onUpdate: (cb: (s: UpdateStatus) => void) => {
    const f = (_e: unknown, s: UpdateStatus) => cb(s)
    ipcRenderer.on('update:status', f)
    return () => { ipcRenderer.off('update:status', f) }
  },
  platform: process.platform
}

contextBridge.exposeInMainWorld('api', api)
export type Api = typeof api
