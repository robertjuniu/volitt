import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { UpdateStatus } from '../main/index'
import type { AgentDef, AgentEvent, CmdResult, Connection, Detection, ImportResult, ImportScan, ImportSource, RunRequest, RunResult, UsageWindow } from '../shared/types'
import type { CheckReason, CheckRunResult } from '../shared/acceptance'
import type { Candidate, Snapshot } from '../shared/candidate'
import type { ReviewAccess } from '../shared/review-access'
import type { SuggestRequest, SuggestResult } from '../shared/suggest'
import type { SkillPreview as SkillPreviewView } from '../main/skills'
import type { CheckRunInfo, CheckTaskRef } from '../main/check-runs'

const listeners = new Map<string, (ev: AgentEvent, seq: number) => void>()
// Fim de uma execução retomada depois da recarga (E5 · T23): a resposta do pedido original foi para a página anterior.
const ends = new Map<string, (r: RunResult) => void>()
ipcRenderer.on('agent:event', (_e, runId: string, ev: AgentEvent, seq: number) => listeners.get(runId)?.(ev, seq ?? 0))
ipcRenderer.on('agent:end', (_e, runId: string, r: RunResult) => ends.get(runId)?.(r))

/** Execução que o main ainda guarda (E5 · T23). */
export interface ActiveRun {
  runId: string; paneKey: string; msgId?: string; seq: number; first: number; done?: RunResult; endedAt?: number
  task?: { id: string; role: 'plan' | 'writer' | 'review'; revision: number }
  call?: { agentKind: string; transport: 'local' | 'ssh'; model: string | null; effort: string | null; promptHash: string | null; promptBytes: number; startedAt: number }
}

const api = {
  loadStore: (): Promise<any> => ipcRenderer.invoke('store:load'),
  saveStore: (data: unknown): Promise<void> => ipcRenderer.invoke('store:save', data),
  /** POST-020: cadastro de rotas para o main resolver as operações com agente (enviado a cada mudança dele). */
  syncRoutes: (routes: unknown): Promise<void> => ipcRenderer.invoke('store:routes', routes),
  saveStoreSync: (data: unknown): boolean => ipcRenderer.sendSync('store:saveSync', data),
  setCloseToTray: (on: boolean): Promise<void> => ipcRenderer.invoke('tray:closeToTray', on),
  setAutoStart: (on: boolean): Promise<void> => ipcRenderer.invoke('app:autoStart', on),
  onTray: (cb: (action: 'new' | 'open', id?: string) => void) => {
    const n = () => cb('new'), o = (_e: unknown, id: string) => cb('open', id)
    ipcRenderer.on('tray:new', n); ipcRenderer.on('tray:open', o)
    return () => { ipcRenderer.off('tray:new', n); ipcRenderer.off('tray:open', o) }
  },
  async run(req: RunRequest, onEvent: (ev: AgentEvent, seq?: number) => void): Promise<RunResult> {
    // A resposta do pedido e os eventos vêm por caminhos diferentes do IPC: a resposta pode chegar antes dos últimos
    // eventos. Com o número do último (lastSeq), a ponte espera por ele (no máximo 2 s) antes de parar de ouvir.
    let seen = 0, want = Infinity, wake: (() => void) | undefined
    listeners.set(req.runId, (ev, seq) => {
      if (seq) seen = Math.max(seen, seq)
      onEvent(ev, seq)
      if (wake && seen >= want) wake()
    })
    try {
      const r: RunResult = await ipcRenderer.invoke('agent:run', req)
      if (r?.lastSeq && seen < r.lastSeq) {
        want = r.lastSeq
        await new Promise<void>((res) => { wake = res; setTimeout(res, 2000) })
      }
      return r
    } finally { listeners.delete(req.runId) }
  },
  stop: (runId: string) => ipcRenderer.invoke('agent:stop', runId),
  /** Execuções que seguem no main depois de a tela recarregar (vazio com VOLITT_TASK_HOST=0). */
  agentActive: (): Promise<ActiveRun[]> => ipcRenderer.invoke('agent:active'),
  /**
   * Retoma uma execução: eventos depois de afterSeq (gap = parte já saiu do diário) e, se já acabou, o fim. Os eventos
   * novos chegam em onEvent e o fim em onEnd; release() para de ouvir.
   */
  agentAttach: (runId: string, afterSeq: number, onEvent: (ev: AgentEvent, seq: number) => void, onEnd: (r: RunResult) => void):
    Promise<{ events: { seq: number; ev: AgentEvent }[]; gap: boolean; done?: RunResult } | null> => {
    listeners.set(runId, onEvent)
    ends.set(runId, (r) => { listeners.delete(runId); ends.delete(runId); onEnd(r) })
    return ipcRenderer.invoke('agent:attach', runId, afterSeq)
  },
  agentRelease: (runId: string) => { listeners.delete(runId); ends.delete(runId) },
  /** A tela recebeu o fim da execução retomada: o main a tira do diário. */
  agentAck: (runId: string): Promise<void> => ipcRenderer.invoke('agent:ack', runId),
  /** Cópia da tarefa no main, depois de cada evento aplicado (E5 · T23). */
  taskPut: (convId: string, task: unknown): Promise<boolean> => ipcRenderer.invoke('task:put', convId, task),
  taskSnapshot: (): Promise<{ convId: string; task: any }[]> => ipcRenderer.invoke('task:snapshot'),
  answerPermission: (runId: string, requestId: string, allow: boolean) => ipcRenderer.invoke('agent:permission', runId, requestId, allow),
  detect: (c: Connection, a: AgentDef): Promise<Detection> => ipcRenderer.invoke('agent:detect', c, a),
  /** Leitura efetiva da coordenadora nesta combinação e pasta (POST-003): o main decide. */
  readAccess: (c: Connection, a: AgentDef, cwd: string): Promise<ReviewAccess> => ipcRenderer.invoke('agent:readAccess', c, a, cwd),
  /** helpers: CLIs que a conversa já usa nesta máquina (E4 · T18); lista vazia = nenhum auxiliar. */
  makeTitle: (text: string, helpers: string[]): Promise<string | null> => ipcRenderer.invoke('agent:title', text, helpers),
  makeSummary: (text: string, helpers: string[]): Promise<string | null> => ipcRenderer.invoke('agent:summary', text, helpers),
  /** Salva o manifesto (só metadados) onde a pessoa escolher (E4 · T17). */
  saveManifest: (json: string, taskId: string): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }> => ipcRenderer.invoke('task:saveManifest', json, taskId),
  // POST-012: o texto que a pessoa viu, para o destino que ela escolheu (o main confere de novo).
  suggestSetup: (req: SuggestRequest): Promise<SuggestResult> => ipcRenderer.invoke('agent:suggest', req),
  suggestFolder: (path: string, connectionId: string): Promise<{ text: string; names: number; readme: string | null }> => ipcRenderer.invoke('agent:suggestFolder', path, connectionId),
  gitWorktree: (c: Connection, path: string, branch: string): Promise<{ ok: boolean; path?: string; error?: string }> => ipcRenderer.invoke('git:worktree', c, path, branch),
  codexContext: (sessionId: string): Promise<{ context: number; contextWindow: number } | null> => ipcRenderer.invoke('agent:codexContext', sessionId),
  openTerminal: (c: Connection, a: AgentDef, cwd: string, sessionId?: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent:terminal', c, a, cwd, sessionId),
  extRun: (c: Connection, a: AgentDef, args: string[]): Promise<CmdResult> => ipcRenderer.invoke('ext:run', c, a, args),
  listSkills: (flavor: string): Promise<{ id: string; name: string; description?: string }[]> => ipcRenderer.invoke('skills:list', flavor),
  /** Escolhe a pasta da skill e devolve a prévia (origem, conteúdo, destinos). Nada é copiado. */
  pickSkill: (flavors: string[]): Promise<SkillPreviewView | null> => ipcRenderer.invoke('skills:pick', flavors),
  /** Instala a prévia confirmada, só nos destinos escolhidos. */
  installSkill: (token: string, flavors: string[]): Promise<{ ok: boolean; installed: string[]; errors: string[] }> => ipcRenderer.invoke('skills:install', token, flavors),
  cancelSkill: (token: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('skills:cancel', token),
  removeSkill: (flavor: string, id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('skills:remove', flavor, id),
  fetchUsage: (c: Connection, a: AgentDef): Promise<UsageWindow[] | null> => ipcRenderer.invoke('usage:fetch', c, a),
  scanImports: (): Promise<ImportScan> => ipcRenderer.invoke('import:scan'),
  importMessages: (source: ImportSource, id: string): Promise<ImportResult> => ipcRenderer.invoke('import:messages', source, id),
  login: (c: Connection, a: AgentDef): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent:login', c, a),
  /** Diff da pasta (sem foto da tarefa: SSH, pasta sem git), com comandos git fixos montados no processo principal. */
  gitDiff: (c: Connection, cwd: string): Promise<{ ok: boolean; text: string; stat: string; paths: string[] } | null> => ipcRenderer.invoke('git:diff', c, cwd),
  /** Interrompe o teste do projeto rodando com esse stopId (check:run). */
  stopShell: (stopId: string): Promise<void> => ipcRenderer.invoke('shell:stop', stopId),
  /** Autoriza o teste do projeto que o usuário confirmou (processo principal guarda comando, tempo, pasta e script). */
  checkAuthorize: (req: { profileId: string; connection: Connection; path: string; command: string; timeoutSec: number }): Promise<{ ok: true; authId: string } | { ok: false; reason: CheckReason | 'invalid'; error?: string }> =>
    ipcRenderer.invoke('check:authorize', req),
  /**
   * Roda o teste autorizado na pasta da implementadora; stopId permite interromper com stopShell.
   * Com base (foto da tarefa) e expect (digest do candidato), o teste só vale se a pasta for esse candidato antes e depois.
   */
  checkRun: (req: { authId: string; cwd: string; stopId?: string; base?: Snapshot; expect?: string; command?: string; deadlineMs?: number; deadlineAt?: number; timeoutSec?: number; task?: CheckTaskRef }): Promise<CheckRunResult & { joined?: boolean }> => ipcRenderer.invoke('check:run', req),
  /** REV-006: testes que o processo principal controla, rodando ou terminados (para a tela recarregada; nada roda). */
  checkActive: (): Promise<CheckRunInfo[]> => ipcRenderer.invoke('check:active'),
  /** REV-006: espera o teste de uma tarefa e revisão que segue no processo principal (null: ele não conhece). */
  checkAttach: (taskId: string, revision: number): Promise<CheckRunResult | null> => ipcRenderer.invoke('check:attach', taskId, revision),
  /** Foto da pasta antes do despacho (HEAD ou árvore nascente, índice, mudanças que já existiam). Só leitura. */
  gitSnapshot: (cwd: string): Promise<Snapshot | null> => ipcRenderer.invoke('git:snapshot', cwd),
  /** O que mudou desde a foto, identificado pelo conteúdo, com o diff para a revisora. Só leitura. */
  gitCandidate: (base: Snapshot): Promise<Candidate | null> => ipcRenderer.invoke('git:candidate', base),
  /** Comando de teste sugerido pelos arquivos da pasta (só leitura, nada roda). */
  checkSuggest: (c: Connection, path: string): Promise<{ command: string; source: string } | null> => ipcRenderer.invoke('check:suggest', c, path),
  /** hostKey: a identidade do servidor mudou (mismatch) ou não foi confirmada na primeira conexão (unconfirmed). */
  sshTest: (c: Connection): Promise<{ ok: boolean; info?: string; error?: string; fingerprint?: string; hostKey?: 'mismatch' | 'unconfirmed' }> => ipcRenderer.invoke('ssh:test', c),
  /** Esquece a identidade salva do servidor desta conexão (o main pede confirmação). */
  sshForget: (c: Connection): Promise<{ ok: boolean; removed: boolean }> => ipcRenderer.invoke('ssh:forget', c),
  sshDirExists: (c: Connection, path: string): Promise<{ ok: boolean; path?: string; error?: string }> => ipcRenderer.invoke('ssh:dirExists', c, path),
  encrypt: (plain: string): Promise<string | null> => ipcRenderer.invoke('secret:encrypt', plain),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:folder'),
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke('dialog:files'),
  pickKey: (): Promise<string | null> => ipcRenderer.invoke('dialog:key'),
  pickAvatar: (): Promise<string | null> => ipcRenderer.invoke('dialog:avatar'),
  /** Caminho de um arquivo colado ou arrastado ('' quando não existe em disco, como um print). */
  filePath: (f: File): string => { try { return webUtils.getPathForFile(f) } catch { return '' } },
  saveClip: (name: string, bytes: ArrayBuffer): Promise<string> => ipcRenderer.invoke('clip:save', name, bytes),
  /** Medição da gravação do histórico e como ele abriu (E7 · T29). */
  storeStats: (): Promise<{ count: number; bytes: number; p50: number; p95: number; max: number; serializeP95: number; writeP95: number; file: string; backups: { name: string; bytes: number }[];
    load: { source: 'main' | 'bak' | 'none'; corruptKept: string | null; backup: string | null; newerFormat: number | null } | null }> => ipcRenderer.invoke('store:stats'),
  /** Anexos guardados pelo Volitt e quais estão em uso. */
  mediaScan: (): Promise<{ dir: string; since: number; totals: Record<'em_uso' | 'recente' | 'sem_registro' | 'sem_uso', { n: number; bytes: number }> }> => ipcRenderer.invoke('media:scan'),
  /** Leva para a Lixeira os anexos sem uso, depois da confirmação nativa. */
  mediaClean: (): Promise<{ moved: number; kept: number; failed: number; canceled: boolean }> => ipcRenderer.invoke('media:clean'),
  revealData: (which: 'dados' | 'anexos'): Promise<string> => ipcRenderer.invoke('data:reveal', which),
  setTheme: (mode: string, resolved: string, skin?: string) => ipcRenderer.invoke('theme:set', mode, resolved, skin),
  setZoom: (f: number) => ipcRenderer.invoke('zoom:set', f),
  setLang: (l: string) => ipcRenderer.invoke('lang:set', l),
  appVersion: (): Promise<string> => ipcRenderer.invoke('app:version'),
  /** Assinatura do executável em uso (E7 · T28). */
  appSignature: (): Promise<{ packaged: boolean; status: 'valid' | 'unsigned' | 'invalid' | 'unknown'; identity: string | null }> => ipcRenderer.invoke('app:signature'),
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
