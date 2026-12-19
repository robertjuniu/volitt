import { app, autoUpdater, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, screen, session, shell, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import type { AgentDef, Connection, ImportConv, RunRequest, RunResult } from '../shared/types'
import { setLang, systemLang, t, type Lang } from '../shared/i18n'
import { knownFolder, resolveConnection, resolveRun, resolveTarget, routesOf, routeWhy, type RouteRefusal, type Routes } from '../shared/routes'
import { parseAgyUsage } from './adapters'
import { detect } from './detect'
import { importMessages, scanImports } from './importer'
import { closeSsh, learnedFingerprints, makeSummary, makeTitle, suggestFolder, suggestSetup, openLoginTerminal, openTerminal, resumeArgs, runCli, runShell, setHostTrust, sshClient, sshDest } from './exec'
import { HostKeyStore } from './hostkeys'
import { collectDiff, gitRunFor } from './gitdiff'
import { addWorktree } from './worktree'
import { RunJournal } from './run-journal'
import { TaskHost } from './task-host'
import { CheckRuns, type CheckTaskRef } from './check-runs'
import { createHash } from 'node:crypto'
import { folderKey, WriterLocks } from './writers'
import { writesWorkspace, type ReviewAccess } from '../shared/review-access'
import { effectiveReadAccess, loadProofs, readCliConfig, readOnlyRefusal } from './read-access'
import { answerPermission, runAgent, stopAll, stopRun } from './runner'
import { inspectSkill, installSkill, listSkills, skillPath, type SkillPreview } from './skills'
import { CheckAuthStore, runAuthorizedCheck, suggestCheck, type AuthorizeRequest, type RunCheckRequest } from './checks'
import { CANDIDATE_LIMITS, captureCandidate, captureSnapshot } from './candidate'
import { authenticode, identityOf, pendingApp, previousApp, quarantineApp, signatureWithRetry, updateTrust, type Signature, type TrustDecision } from './release-verify'
import { loadStore, recentConversations, Store, type LoadResult } from './store'
import { cleanMedia, mediaSince, scanMedia } from './media'
import type { Snapshot } from '../shared/candidate'
import { codexContext } from './context'
import { guard, PAYLOADS, type SenderInfo } from './ipc-guard'
import { appOrigin, isAppUrl, linkPolicy, previewPolicy, PREVIEW_PARTITION } from '../shared/url-policy'

let win: BrowserWindow | null = null
// Posse das execuções no main (E5 · T23): cada execução tem o diário dela; a tela que recarregar retoma sem reenviar.
// VOLITT_TASK_HOST=0 desliga a retomada (volta ao comportamento anterior: execução em andamento vira "interrompida").
const TASK_HOST = process.env.VOLITT_TASK_HOST !== '0'
const journal = new RunJournal()
const taskHost = new TaskHost()
// REV-006: testes do projeto controlados aqui, por tarefa, revisão, candidato e tentativa (sobrevivem à recarga da tela).
const checkRuns = new CheckRuns()
let tray: Tray | null = null
let quitting = false
let closeToTray = true
const dataFile = () => join(app.getPath('userData'), 'volitt.json')
/** Histórico em memória (E7 · T29): ícone, idioma e bandeja leem daqui, sem reabrir o arquivo a cada gravação. */
let current: any = null
let loaded: LoadResult | null = null
let store: Store | null = null
const mediaDir = () => join(app.getPath('userData'), 'anexos')

const OVERLAY = { dark: { color: '#00000000', symbolColor: '#c9bfb8' }, light: { color: '#00000000', symbolColor: '#3d3531' } }

// ---------- Fronteira (E3 · T11) ----------
/** Página do próprio app: o servidor de desenvolvimento exato ou o index.html empacotado. */
const APP = appOrigin(process.env.ELECTRON_RENDERER_URL, pathToFileURL(join(__dirname, '../renderer/index.html')).href)

/** Quem mandou: a janela principal, o frame principal e o endereço dele agora. */
function senderInfo(e: IpcMainInvokeEvent | IpcMainEvent): SenderInfo {
  let frame: Electron.WebFrameMain | null = null
  try { frame = e.senderFrame } catch { frame = null }
  let url: string | null = null
  try { url = frame?.url ?? null } catch { url = null }
  return { mainWindow: !!win && !win.isDestroyed() && e.sender === win.webContents, mainFrame: !!frame && frame.parent === null, url }
}

/**
 * Registra um canal do IPC com a regra dele em ipc-guard: remetente e forma são conferidos antes de qualquer efeito.
 * Recusa: devolve `refused()` quando o canal tem uma resposta própria para isso; senão a chamada falha.
 */
function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown, refused?: () => unknown) {
  if (!PAYLOADS[channel]) throw new Error(`canal IPC sem regra: ${channel}`)
  ipcMain.handle(channel, (e, ...args) => {
    const g = guard(channel, senderInfo(e), args, APP)
    if (g.ok) return fn(e, ...args)
    console.warn(`[volitt] IPC recusado: ${channel} (${g.reason})`)
    if (refused) return refused()
    throw new Error(`ipc_refused:${g.reason}`)
  })
}

/** Link pedido pela página do app ou pela prévia. A prévia só consegue mandar endereço web para o navegador. */
function openLink(raw: string, from: 'app' | 'preview') {
  const d = linkPolicy(raw)
  if (d.action === 'open' && (from === 'app' || /^https?:/i.test(d.url))) void shell.openExternal(d.url).catch(() => {})
  else if (d.action === 'reveal' && from === 'app') shell.showItemInFolder(normalize(d.path))
  else console.warn(`[volitt] link recusado (${from}):`, d.action === 'deny' ? d.reason : d.action)
}

/** Sessão da prévia: sem permissões do navegador e sem downloads. */
function lockPreviewSession() {
  const pv = session.fromPartition(PREVIEW_PARTITION)
  pv.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  pv.setPermissionCheckHandler(() => false)
  pv.on('will-download', (e) => e.preventDefault())
}

// Tamanho, posição e maximizado da janela: volta como o usuário deixou.
const winFile = () => join(app.getPath('userData'), 'window.json')
function loadBounds(): { x?: number; y?: number; width: number; height: number; maximized?: boolean } {
  try {
    const b = JSON.parse(readFileSync(winFile(), 'utf8'))
    const area = screen.getDisplayMatching(b).workArea // ignora posição salva fora das telas atuais
    const inside = b.x + 80 > area.x && b.y + 40 > area.y && b.x < area.x + area.width - 80 && b.y < area.y + area.height - 40
    return inside ? b : { width: b.width, height: b.height, maximized: b.maximized }
  } catch { return { width: 1360, height: 860 } }
}
// Só grava depois que o usuário mexe na janela: recriar com os mesmos números pode crescer alguns px (arredondamento do Windows).
let boundsTouched = false
function saveBounds() {
  if (!win || win.isDestroyed() || !boundsTouched) return
  try { writeFileSync(winFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })) } catch { /* não crítico */ }
}

/** Ícone do estilo salvo: a janela já nasce com ele (a barra de tarefas guarda o primeiro ícone). */
function skinIcon(skin?: string) {
  if (skin === undefined) skin = current?.settings?.skin
  // O Windows (barra de tarefas, atalhos) não lê arquivos dentro do app.asar: os ícones vão desempacotados (asarUnpack).
  return join(__dirname, '../../build', skin === 'legado' ? 'icon-legado.ico' : 'icon.ico').replace('app.asar' + sep, 'app.asar.unpacked' + sep)
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors
  const b = loadBounds()
  win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, minWidth: 720, minHeight: 520, show: false,
    backgroundColor: dark ? '#16100f' : '#f6f3f1',
    title: 'Volitt',
    icon: skinIcon(),
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...OVERLAY[dark ? 'dark' : 'light'], height: 40 },
    // A ponte (preload) só usa o módulo electron: roda com sandbox. A prévia (webview) é fechada em will-attach-webview.
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true }
  })
  // Iniciado com o Windows (--hidden): fica só na bandeja.
  win.once('ready-to-show', () => { if (b.maximized) win?.maximize(); if (!process.argv.includes('--hidden')) win?.show() })
  // X: esconde na bandeja (se a opção estiver ligada); "Sair" no menu da bandeja fecha de verdade.
  for (const ev of ['resized', 'moved', 'maximize', 'unmaximize'] as const) win.on(ev as any, () => { boundsTouched = true })
  win.on('close', (e) => { saveBounds(); if (closeToTray && !quitting) { e.preventDefault(); win?.hide() } })
  // Links nunca abrem dentro do app: a política decide se abrem no programa padrão, se só aparecem na pasta ou nada.
  win.webContents.setWindowOpenHandler(({ url }) => { openLink(url, 'app'); return { action: 'deny' } })
  // A janela principal só mostra a página do próprio app (origem exata); arrastar um arquivo não a troca de página.
  const stay = (e: Electron.Event, url: string) => { if (!isAppUrl(url, APP)) { e.preventDefault(); if (/^https?:/i.test(url)) openLink(url, 'app') } }
  win.webContents.on('will-navigate', stay)
  // A página atual vai embora (recarga, travamento): as execuções dela seguem no main e esperam a página nova.
  win.webContents.on('did-start-navigation', (ev: any, _url: string, inPlace?: boolean, mainFrame?: boolean) => {
    if ((ev?.isMainFrame ?? mainFrame) && !(ev?.isSameDocument ?? inPlace)) journal.orphanAll()
  })
  win.webContents.on('render-process-gone', () => { journal.orphanAll() })
  win.webContents.on('will-redirect', (e, url, _inPlace, isMainFrame) => { if (isMainFrame && !isAppUrl(url, APP)) e.preventDefault() })
  // Prévia: nunca recebe a ponte do app; só abre endereço deste computador ou .html local, na partição própria.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete (prefs as Record<string, unknown>).preload
    delete (prefs as Record<string, unknown>).preloadURL
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false })
    if (params.partition !== PREVIEW_PARTITION || !previewPolicy(params.src).ok) { e.preventDefault(); console.warn('[volitt] prévia recusada:', params.partition !== PREVIEW_PARTITION ? 'partition' : 'url') }
  })
  win.webContents.on('did-attach-webview', (_e, guest) => {
    guest.setWindowOpenHandler(({ url }) => { openLink(url, 'preview'); return { action: 'deny' } })
    guest.on('will-navigate', (e, url) => { if (!previewPolicy(url).ok) e.preventDefault() })
    guest.on('will-redirect', (e, url, _inPlace, isMainFrame) => { if (isMainFrame && !previewPolicy(url).ok) e.preventDefault() })
  })
  // Permissões do navegador: a página do app só precisa copiar texto (e tela cheia).
  win.webContents.session.setPermissionRequestHandler((wc, perm, cb) => cb(!!win && wc === win.webContents && (perm === 'clipboard-sanitized-write' || perm === 'fullscreen')))
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

// Pasta de dados alternativa (testes com perfil limpo).
if (process.env.VOLITT_DATA_DIR) app.setPath('userData', process.env.VOLITT_DATA_DIR)

// Instalador de um clique (Squirrel): na instalação, atualização e remoção o app só cria ou apaga os atalhos e sai.
const squirrel = process.platform === 'win32' && app.isPackaged ? process.argv[1] ?? '' : ''
if (squirrel.startsWith('--squirrel-')) {
  const update = join(dirname(process.execPath), '..', 'Update.exe'), exe = basename(process.execPath)
  const shortcuts = (flag: string) => spawn(update, [flag, exe], { detached: true }).on('close', () => app.quit()).on('error', () => app.quit())
  if (squirrel === '--squirrel-install' || squirrel === '--squirrel-updated') shortcuts('--createShortcut')
  else if (squirrel === '--squirrel-uninstall') shortcuts('--removeShortcut')
  else app.quit()
}
/** ID do app no Windows: o mesmo dos atalhos do instalador, para a barra de tarefas juntar janela e atalho. */
const APP_ID = app.isPackaged ? 'com.squirrel.Volitt.Volitt' : 'app.volitt.desktop'

// Uma instância só: abrir o atalho com o app escondido traz a janela de volta.
// `--quit`: pede para a instância aberta sair (como o Sair da bandeja), gravando tudo antes.
if (squirrel.startsWith('--squirrel-')) { /* só cuida dos atalhos (acima) */ }
else if (!app.requestSingleInstanceLock() || process.argv.includes('--quit')) app.quit()
app.on('second-instance', (_e, argv) => { if (argv.includes('--quit')) { quitting = true; app.quit() } else showWindow() })

function showWindow(send?: [string, ...unknown[]]) {
  if (!win) createWindow()
  if (win!.isMinimized()) win!.restore()
  win!.show(); win!.focus()
  if (send) win!.webContents.send(...send)
}

/** Troca o ícone dos atalhos do Volitt (área de trabalho, barra de tarefas, menu Iniciar) que abrem este app. */
function syncShortcuts(icon: string) {
  if (process.platform !== 'win32') return
  const ad = app.getPath('appData')
  const files = [join(app.getPath('desktop'), 'Volitt.lnk'), join(ad, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', 'Volitt.lnk'), join(ad, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Volitt.lnk')]
  for (const f of files) {
    try {
      const l = shell.readShortcutLink(f)
      // Atalho direto para o app ou o do instalador (Update.exe --processStart Volitt.exe).
      const ours = l.target.toLowerCase() === process.execPath.toLowerCase() || (/update.exe$/i.test(l.target) && /--processStart/i.test(l.args ?? ''))
      if (!ours || l.icon === icon) continue
      shell.writeShortcutLink(f, 'update', { ...l, icon, iconIndex: 0 })
    } catch { /* atalho inexistente: nada a fazer */ }
  }
}

/** O histórico abriu de um jeito diferente do normal: avisa uma vez, com onde ficou cada arquivo. Nada foi apagado. */
function warnRecovered() {
  const l = loaded
  if (!l || !win || (!l.corruptKept && !l.bakKept && l.source !== 'bak' && !l.newerFormat)) return
  // POST-016: o motivo aparece (ilegível ou estrutura que esta versão não abre) e cada original guardado tem o caminho.
  const shape = l.problem === 'shape'
  const lines = [
    l.corruptKept && l.source === 'bak' && (shape ? t('O histórico não tinha a estrutura que esta versão do Volitt abre. Abri a cópia de segurança da gravação anterior.')
      : t('O histórico estava ilegível. Abri a cópia de segurança da gravação anterior.')),
    l.source === 'none' && (l.corruptKept || l.bakKept) && (l.bakKept
      ? t('Nem o histórico nem a cópia de segurança puderam ser abertos. O Volitt começou vazio; os dois arquivos ficaram guardados.')
      : shape ? t('O histórico não tinha a estrutura que esta versão do Volitt abre e não havia cópia de segurança. O Volitt começou vazio.')
        : t('O histórico estava ilegível e não havia cópia de segurança. O Volitt começou vazio.')),
    !l.corruptKept && l.source === 'bak' && t('O arquivo principal do histórico não estava lá. Abri a cópia de segurança da gravação anterior.'),
    l.corruptKept && (shape ? t('O arquivo original ficou guardado em: {file}', { file: l.corruptKept }) : t('O arquivo ilegível ficou guardado em: {file}', { file: l.corruptKept })),
    l.bakKept && t('A cópia de segurança que não abriu ficou guardada em: {file}', { file: l.bakKept }),
    l.newerFormat && t('Este histórico foi gravado por uma versão mais nova do Volitt (formato {n}).', { n: l.newerFormat }),
    l.newerFormat && l.backup && t('Uma cópia ficou guardada antes de qualquer mudança: {file}', { file: l.backup })
  ].filter(Boolean) as string[]
  const w = win
  w.webContents.once('did-finish-load', () => void dialog.showMessageBox(w, { type: 'warning', buttons: ['OK'], noLink: true, title: 'Volitt', message: t('Histórico recuperado'), detail: lines.join('\n\n') }))
}

/** Menu da bandeja: mostrar, nova conversa, conversas recentes e sair. Refeito a cada gravação, com os dados em memória. */
function refreshTray() {
  if (!tray) return
  const recent = recentConversations(current)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('Mostrar Volitt'), click: () => showWindow() },
    { label: t('Nova conversa'), click: () => showWindow(['tray:new']) },
    { label: t('Conversas recentes'), enabled: recent.length > 0,
      submenu: recent.map((c) => ({ label: c.title.length > 48 ? c.title.slice(0, 47) + '…' : c.title, click: () => showWindow(['tray:open', c.id]) })) },
    { type: 'separator' },
    { label: t('Sair'), click: () => { quitting = true; app.quit() } }
  ]))
}

app.whenReady().then(() => {
  if (squirrel.startsWith('--squirrel-')) return // só atalhos do instalador; nada de janela
  // Rodando direto da pasta (atalho para o electron.exe) o Windows agrupa pelo executável; ID próprio só no app instalado.
  if (app.isPackaged) app.setAppUserModelId(APP_ID)
  lockPreviewSession()

  // Abre uma vez: arquivo ilegível fica guardado (nunca sobrescrito) e a cópia de segurança assume; dados de versão
  // mais nova ou de antes desta versão do app ganham uma cópia validada antes da primeira gravação.
  store = new Store(dataFile(), app.getVersion())
  loaded = loadStore(dataFile(), app.getVersion())
  current = loaded.data
  // A tela recarregada recebe o que está em memória, que é o que foi gravado por último.
  handle('store:load', () => current)
  // POST-020: cadastro de rotas. Começa pelo que está salvo; a tela reenvia a cada mudança de agentes, conexões ou
  // destino de uma conversa. As operações com agente resolvem por ele, não pelo objeto que vem no pedido.
  let routes: Routes = routesOf(current)
  handle('store:routes', (_e, r: Routes) => { routes = r })
  const refuseRoute = (why: RouteRefusal) => t('O pedido não corresponde ao cadastro de agentes e conexões ({why}). Nada foi executado: confira nas configurações e tente de novo.', { why: t(routeWhy(why)) })
  const routeError = (why: RouteRefusal) => { console.warn(`[volitt] pedido fora do cadastro: ${why}`); return refuseRoute(why) }
  const save = (data: unknown) => { store!.save(data); current = data } // gravação atômica, com a anterior como cópia
  handle('store:stats', () => ({ ...store!.stats(), load: loaded && { source: loaded.source, corruptKept: loaded.corruptKept, backup: loaded.backup, newerFormat: loaded.newerFormat } }))
  // Anexos (prints colados): só saem por pedido, depois de conferir o uso, e vão para a Lixeira.
  const since = mediaSince(join(app.getPath('userData'), 'anexos.registro.json'))
  handle('media:scan', () => scanMedia(mediaDir(), current, { since }))
  handle('media:clean', async () => {
    const scan = scanMedia(mediaDir(), current, { since })
    const list = scan.files.filter((f) => f.state === 'sem_uso')
    if (!list.length || !win) return { moved: 0, kept: 0, failed: 0, canceled: list.length > 0 }
    const mb = (scan.totals.sem_uso.bytes / 1048576).toFixed(1)
    const r = await dialog.showMessageBox(win, {
      type: 'question', buttons: [t('Mover para a Lixeira'), t('Cancelar')], defaultId: 1, cancelId: 1, noLink: true, title: 'Volitt',
      message: t('Mover {n} anexo(s) sem uso para a Lixeira?', { n: list.length }),
      detail: t('{mb} MB. Nenhuma conversa cita esses arquivos e eles têm mais de um dia. Dá para recuperá-los na Lixeira.', { mb })
    })
    if (r.response !== 0) return { moved: 0, kept: 0, failed: 0, canceled: true }
    // Confere de novo com os dados mais recentes: o que passou a ser usado depois da confirmação fica.
    const done = await cleanMedia(mediaDir(), current, list.map((f) => f.path), { since }, (p) => shell.trashItem(p))
    return { moved: done.moved.length, kept: done.kept.length, failed: done.failed.length, canceled: false }
  })
  handle('data:reveal', (_e, which: string) => shell.openPath(which === 'anexos' ? (mkdirSync(mediaDir(), { recursive: true }), mediaDir()) : app.getPath('userData')))
  handle('store:save', (_e, data: unknown) => { save(data); refreshTray() })
  handle('tray:closeToTray', (_e, on: boolean) => { closeToTray = !!on })
  initUpdates()
  // Iniciar com o Windows: abre escondido na bandeja.
  handle('app:autoStart', (_e, on: boolean) => {
    if (process.env.VOLITT_DATA_DIR) return // perfis de teste não mexem na inicialização do Windows
    app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args: app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'] })
  })
  // Ao fechar a janela: gravação síncrona, para não perder o que ainda estava no intervalo de 0,7 s.
  // Mesma regra dos outros canais: remetente e forma antes de gravar; recusa responde false e não toca no arquivo.
  ipcMain.on('store:saveSync', (e, data: unknown) => {
    const g = guard('store:saveSync', senderInfo(e), [data], APP)
    if (!g.ok) { console.warn(`[volitt] IPC recusado: store:saveSync (${g.reason})`); e.returnValue = false; return }
    try { save(data); e.returnValue = true } catch (err) { e.returnValue = false; console.error('[volitt] falha ao gravar:', err) }
  })

  // Uma escritora por pasta (E3 · T13): execução que pode escrever reserva a pasta; outra que também escreve ali é
  // recusada antes de começar. Modo só leitura da matriz não reserva.
  const writers = new WriterLocks()
  // Leitura efetiva (POST-003): matriz, argumentos, configuração lida na pasta (só local) e prova registrada no main.
  const proofsFile = join(app.getPath('userData'), 'read-proofs.json')
  const readAccess = (agent: AgentDef, connection: Connection, cwd: string): ReviewAccess => effectiveReadAccess({ agent, connection, cwd },
    { platform: process.platform, config: (a, dir) => (connection.kind === 'local' ? readCliConfig(a, dir) : null), proofs: () => loadProofs(proofsFile) })
  handle('agent:readAccess', (_e, c: Connection, a: AgentDef, cwd: string) => {
    const r = resolveTarget(routes, c, a)
    return r.ok && knownFolder(routes, r.connection.id, cwd) ? readAccess(r.agent, r.connection, cwd) : { ok: false, reason: 'unknown_agent' }
  }, () => ({ ok: false, reason: 'read_unproven' }))
  handle('agent:run', async (e, asked: RunRequest) => {
    // POST-020: agente, conexão e pasta pelo cadastro; pedido que não bate é recusado antes de reservar ou executar.
    const routed = resolveRun(routes, asked)
    if (!routed.ok) return { ok: false, text: '', error: routeError(routed.reason) }
    const req = routed.req
    // Planejamento e revisão da Equipe só com leitura efetiva; modo de leitura sem prova não dispensa a reserva de escritora.
    const access = readAccess(req.agent, req.connection, req.cwd)
    const refused = readOnlyRefusal(req, access)
    if (refused) return { ok: false, text: '', error: t('A coordenadora não planeja nem revisa sozinha nesta combinação: a leitura exclusiva não foi comprovada ({why}). Confira você a alteração.', { why: refused }) }
    const lock = writesWorkspace(req.agent.kind, req.mode) || !access.ok ? writers.acquire(folderKey(req.connection, req.cwd), req.paneKey) : null
    if (lock && !lock.ok) {
      const who = lock.owner.split(':')[0] === req.paneKey.split(':')[0] ? t('o outro lado desta conversa') : t('outra conversa')
      return { ok: false, text: '', error: t('Outro agente já está escrevendo nesta pasta ({who}). Para não haver duas escritoras, espere ele terminar, use um modo só leitura neste lado ou separe uma branch para ele.', { who }) }
    }
    journal.start({ runId: req.runId, paneKey: req.paneKey, msgId: req.msgId, task: req.task, call: {
      agentKind: req.agent.kind, transport: req.connection.kind === 'ssh' ? 'ssh' : 'local', model: req.model ?? null, effort: req.effort ?? null,
      promptHash: createHash('sha256').update(req.prompt, 'utf8').digest('hex'), promptBytes: Buffer.byteLength(req.prompt, 'utf8'), startedAt: Date.now() } })
    let result: RunResult = { ok: false, text: '', error: 'run_failed' }
    let lastSeq = 0
    try {
      result = await runAgent(req, (ev) => {
        const seq = journal.push(req.runId, ev)
        if (seq) lastSeq = seq
        if (!e.sender.isDestroyed()) e.sender.send('agent:event', req.runId, ev, seq)
      })
      return { ...result, ...(lastSeq ? { lastSeq } : {}) }
    } finally {
      if (lock?.ok) lock.release()
      // Página que pediu a execução sumiu: o fim fica no diário e a página atual é avisada.
      if (journal.finish(req.runId, result) && !e.sender.isDestroyed()) e.sender.send('agent:end', req.runId, result)
    }
  })
  handle('agent:active', () => (TASK_HOST ? journal.active() : []))
  handle('agent:attach', (_e, runId: string, afterSeq: number) => (TASK_HOST ? journal.attach(runId, afterSeq) : null))
  handle('agent:ack', (_e, runId: string) => { journal.ack(runId) })
  handle('task:put', (_e, convId: string, task: any) => (TASK_HOST ? taskHost.put(convId, task) : false))
  handle('task:snapshot', () => (TASK_HOST ? taskHost.snapshot() : []))
  handle('agent:stop', (_e, runId: string) => stopRun(runId))
  handle('agent:permission', (_e, runId: string, requestId: string, allow: boolean) => answerPermission(runId, requestId, allow))
  handle('agent:detect', (_e, c: Connection, a: AgentDef) => {
    const r = resolveTarget(routes, c, a)
    return r.ok ? detect(r.connection, r.agent) : { agentId: a.id, found: false, error: routeError(r.reason) }
  })
  // Título e resumo (E4 · T18): só com as CLIs que a conversa já usa (lista vinda da interface, conferida na regra).
  handle('agent:title', (_e, text: string, helpers?: string[]) => makeTitle(String(text ?? ''), helpers ?? []))
  handle('agent:summary', (_e, text: string, helpers?: string[]) => makeSummary(String(text ?? ''), helpers ?? []))
  // Manifesto da tarefa (E4 · T17): a pessoa escolhe onde salvar; só metadados (a regra confere a forma antes).
  handle('task:saveManifest', async (_e, json: string, taskId: string) => {
    const r = await dialog.showSaveDialog(win!, { title: t('Exportar metadados da tarefa'), defaultPath: join(app.getPath('downloads'), `volitt-tarefa-${taskId}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    try { writeFileSync(r.filePath, json, 'utf8'); return { ok: true, path: r.filePath } }
    catch (e: any) { return { ok: false, error: String(e?.message ?? e) } }
  })
  // POST-012: só o destino escolhido, conferido no cadastro salvo (agentes do projeto, conexão local); a pasta só é lida
  // para a prévia que a pessoa vê antes de enviar.
  handle('agent:suggest', (_e, req: unknown) => suggestSetup(req, current))
  handle('agent:suggestFolder', (_e, path: unknown, connectionId: unknown) => suggestFolder(path, connectionId, current))
  // Branch separada para um lado: git worktree ao lado do repositório (<repo>-volitt/<branch>), com argumentos
  // fixos (src/main/worktree.ts), sem shell local.
  handle('git:worktree', (_e, c: Connection, path: string, branch: string) => {
    const r = resolveConnection(routes, c)
    if (!r.ok || !knownFolder(routes, r.connection.id, path)) return { ok: false, error: routeError(r.ok ? 'destination_changed' : r.reason) }
    return addWorktree(gitRunFor(r.connection, path, 60000), branch).catch((e) => ({ ok: false, error: String(e?.message ?? e) }))
  },
  () => ({ ok: false, error: t('Não deu para criar a branch.') }))
  handle('agent:codexContext', (_e, id: string) => { try { return codexContext(String(id)) } catch { return null } })
  handle('agent:terminal', (_e, c: Connection, a: AgentDef, cwd: string, sessionId?: string) => {
    const r = resolveTarget(routes, c, a)
    if (!r.ok || !knownFolder(routes, r.connection.id, cwd)) return { ok: false, error: routeError(r.ok ? 'destination_changed' : r.reason) }
    return openTerminal(r.connection, r.agent, resumeArgs(r.agent.kind, r.agent.command, sessionId), cwd, 'sessão').then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e?.message ?? e) }))
  })
  // Extensões: só subcomandos de gerenciamento (mcp, plugin) da CLI do agente.
  handle('ext:run', (_e, c: Connection, a: AgentDef, args: string[]) => {
    if (!Array.isArray(args) || !args.every((x) => typeof x === 'string') || !['mcp', 'plugin'].includes(args[0])) return { code: -1, stdout: '', stderr: t('Comando não permitido.'), timedOut: false, durationMs: 0 }
    const r = resolveTarget(routes, c, a)
    if (!r.ok) return { code: -1, stdout: '', stderr: routeError(r.reason), timedOut: false, durationMs: 0 }
    return runCli(r.connection, r.agent, args, 90000)
  })
  // Skills locais (pasta de skills da CLI): listar, adicionar uma pasta com SKILL.md, mandar para a Lixeira.
  handle('skills:list', (_e, flavor: string) => listSkills(flavor))
  // Skill em dois passos (E7 · T30): escolher a pasta só mostra a prévia; nada é copiado até a confirmação.
  const skillPreviews = new Map<string, SkillPreview>()
  handle('skills:pick', async (_e, flavors: string[]) => {
    const r = await dialog.showOpenDialog(win!, { title: t('Pasta da skill (com SKILL.md)'), properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    const p = inspectSkill(r.filePaths[0], flavors)
    skillPreviews.clear() // uma prévia por vez
    skillPreviews.set(p.token, p)
    return p
  })
  handle('skills:install', (_e, token: string, flavors: string[]) => {
    const p = skillPreviews.get(token)
    if (!p) return { ok: false, installed: [], errors: [t('A prévia expirou. Escolha a pasta de novo.')] }
    skillPreviews.delete(token)
    // Só destinos que estavam na prévia.
    return installSkill(p, flavors.filter((f) => p.destinations.some((d) => d.flavor === f)))
  })
  handle('skills:cancel', (_e, token: string) => { skillPreviews.delete(token); return { ok: true } })
  handle('skills:remove', async (_e, flavor: string, id: string) => {
    const p = skillPath(flavor, String(id))
    if (!p) return { ok: false, error: t('Skill não encontrada.') }
    await shell.trashItem(p)
    return { ok: true }
  })
  // Cota da conta (hoje só o Antigravity informa por comando).
  handle('usage:fetch', async (_e, c: Connection, a: AgentDef) => {
    const to = resolveTarget(routes, c, a)
    if (!to.ok) { routeError(to.reason); return null }
    if (!/(^|[\/])agy(.exe)?$/i.test(to.agent.command)) return null
    const r = await runCli(to.connection, to.agent, ['usage', '--json'], 30000)
    const w = parseAgyUsage(r.stdout)
    return w.length ? w : null
  })
  handle('import:scan', () => scanImports())
  handle('import:messages', (_e, source: ImportConv['source'], id: string) => importMessages(source, String(id)))
  handle('agent:login', (_e, c: Connection, a: AgentDef) => {
    const r = resolveTarget(routes, c, a)
    if (!r.ok) return { ok: false, error: routeError(r.reason) }
    return openLoginTerminal(r.connection, r.agent).then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e?.message ?? e) }))
  })

  const shellKills = new Map<string, () => void>()
  // Sem canal genérico de shell (E3 · T14): o diff usa comandos git fixos (git:diff) e o teste do projeto, o comando autorizado (check:run).
  handle('git:diff', (_e, c: Connection, cwd: string) => {
    const r = resolveConnection(routes, c)
    if (!r.ok || !knownFolder(routes, r.connection.id, cwd)) return { ok: false, text: '', stat: '', paths: [], error: routeError(r.ok ? 'destination_changed' : r.reason) }
    return collectDiff(r.connection, cwd)
  }, () => ({ ok: false, text: '', stat: '', paths: [] }))
  handle('shell:stop', (_e, stopId: string) => { shellKills.get(stopId)?.() })

  // Teste do projeto (caminho novo): só a janela principal pede; comando, tempo e projeto vêm da autorização
  // que o usuário deu ao salvar o projeto, e o processo principal confere destino e script antes de rodar.
  // Remetente (janela principal, frame principal, página do app) e forma já conferidos por handle(); recusa tem resposta própria.
  const checkAuths = new CheckAuthStore(join(app.getPath('userData'), 'checks.json'))
  handle('check:authorize', (_e, req: AuthorizeRequest) => checkAuths.authorize(req), () => ({ ok: false, reason: 'not_authorized' }))
  handle('check:suggest', (_e, c: Connection, path: string) => (c.kind === 'local' && path.trim() ? suggestCheck(path) : null), () => null)
  // Candidato da tarefa (E2): foto da pasta antes do despacho e o que mudou depois. Só leitura no git local.
  const isSnapshot = (s: unknown): s is Snapshot => !!s && typeof s === 'object' && (s as Snapshot).v === 1 && typeof (s as Snapshot).root === 'string'
  handle('git:snapshot', (_e, cwd: string) => captureSnapshot(cwd), () => null)
  handle('git:candidate', (_e, base: Snapshot) => (isSnapshot(base) ? captureCandidate(base) : null), () => null)
  handle('check:run', async (_e, req: RunCheckRequest & { stopId?: string; base?: Snapshot; task?: CheckTaskRef }) => {
    const stopId = typeof req?.stopId === 'string' ? req.stopId : undefined
    // Com a foto da tarefa, o teste só vale para o candidato entregue (digest igual antes e depois de rodar).
    const snap = isSnapshot(req?.base) ? req.base : undefined
    const bind = snap ? async () => { const c = await captureCandidate(snap, CANDIDATE_LIMITS, { diff: false }); return c.ok ? c.digest : null } : undefined
    const expect = typeof req?.expect === 'string' && req.expect ? req.expect : undefined
    // REV-006: um teste da mesma tarefa e revisão já rodando (por exemplo, pedido de novo depois de a tela recarregar)
    // devolve o resultado dele, sem outro processo; o Parar continua valendo para o processo que está rodando.
    return checkRuns.run(req?.task, expect, async () => {
      try { return await runAuthorizedCheck(checkAuths, req, { bind, onKill: (kill) => { if (stopId) shellKills.set(stopId, kill) } }) }
      catch (err: any) { return { status: 'unknown', reason: 'error', detail: String(err?.message ?? err) } }
      finally { if (stopId) shellKills.delete(stopId) }
    }, stopId)
  }, () => ({ status: 'not_run', reason: 'not_authorized' }))
  // REV-006: a tela recarregada pergunta que testes rodam ou terminaram e espera o de uma tarefa (sem rodar nada).
  handle('check:active', () => checkRuns.active(), () => [])
  handle('check:attach', (_e, taskId: string, revision: number) => checkRuns.attach(taskId, revision), () => null)

  // Identidade dos servidores (E3 · T12): o main guarda o pin de cada destino e, na primeira conexão, pergunta à pessoa
  // antes de autenticar. Testar e Executar passam pelo mesmo caminho (sshClient).
  const hostKeys = new HostKeyStore(join(app.getPath('userData'), 'known_hosts.json'))
  setHostTrust({ pins: hostKeys, confirm: confirmHost })
  handle('ssh:test', async (_e, c: Connection) => {
    closeSsh(c.id)
    try {
      await sshClient(c)
      const r = await runShell(c, '~', 'echo "$(whoami)@$(hostname) · $(uname -sr)"', 15000)
      return { ok: true, info: r.stdout.trim(), fingerprint: learnedFingerprints.get(c.id) }
    } catch (err: any) {
      const hostKey = err?.code === 'host_mismatch' ? 'mismatch' : err?.code === 'host_unconfirmed' ? 'unconfirmed' : undefined
      return { ok: false, error: friendlySsh(err), fingerprint: learnedFingerprints.get(c.id), hostKey }
    }
  })
  // Troca de chave do servidor: só com a confirmação da pessoa, no main; a próxima conexão volta a pedir conferência.
  handle('ssh:forget', async (_e, c: Connection) => {
    const dest = sshDest(c)
    if (!hostKeys.get(dest)) return { ok: true, removed: false }
    const opts = {
      type: 'warning' as const, buttons: [t('Esquecer'), t('Cancelar')], defaultId: 1, cancelId: 1, noLink: true, title: 'Volitt',
      message: t('Esquecer a identidade salva de {dest}?', { dest }),
      detail: t('Faça isso só se o administrador do servidor confirmou que a chave mudou. Na próxima conexão o Volitt vai pedir que você confira a nova impressão digital.')
    }
    const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    if (r.response !== 0) return { ok: false, removed: false }
    closeSsh(c.id)
    return { ok: true, removed: hostKeys.forget(dest) }
  })
  handle('ssh:dirExists', async (_e, c: Connection, path: string) => {
    const to = resolveConnection(routes, c)
    if (!to.ok) return { ok: false, error: routeError(to.reason) }
    const r = await runShell(to.connection, path, 'pwd', 15000)
    return r.code === 0 ? { ok: true, path: r.stdout.trim() } : { ok: false, error: r.stderr.trim() }
  })

  handle('secret:encrypt', (_e, plain: string) =>
    safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain).toString('base64') : null)

  handle('dialog:folder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], defaultPath: homedir() })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('dialog:files', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] })
    return r.canceled ? [] : r.filePaths
  })
  // Foto do perfil: recorte quadrado central, 160 px, guardada como data URL nas configurações.
  const avatarFrom = (file: string) => {
    const img = nativeImage.createFromPath(file)
    // WebP/GIF: o nativeImage não lê; vai a imagem inteira (o navegador do app mostra normalmente).
    if (img.isEmpty()) { const m = /\.(webp|gif)$/i.exec(file); return m ? `data:image/${m[1].toLowerCase()};base64,${readFileSync(file).toString('base64')}` : null }
    const { width: w, height: h } = img.getSize(), s = Math.min(w, h)
    return img.crop({ x: Math.floor((w - s) / 2), y: Math.floor((h - s) / 2), width: s, height: s }).resize({ width: 160, height: 160, quality: 'best' }).toDataURL()
  }
  handle('dialog:avatar', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] })
    return r.canceled ? null : avatarFrom(r.filePaths[0])
  })
  // Print colado no chat (sem arquivo): vira arquivo em <dados>/anexos para seguir como anexo.
  handle('clip:save', (_e, name: string, bytes: ArrayBuffer) => {
    const dir = join(app.getPath('userData'), 'anexos')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${Date.now()}-${String(name || 'print.png').replace(/[^\w.-]/g, '_').slice(-60)}`)
    writeFileSync(file, Buffer.from(bytes))
    return file
  })
  handle('dialog:key', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'showHiddenFiles'], defaultPath: join(homedir(), '.ssh') })
    return r.canceled ? null : r.filePaths[0]
  })

  // Tamanho do texto = zoom da janela inteira; a barra de título acompanha.
  handle('zoom:set', (_e, f: number) => {
    const z = Math.min(1.5, Math.max(0.75, Number(f) || 1))
    win?.webContents.setZoomFactor(z)
    win?.setTitleBarOverlay?.({ height: Math.round(40 * z) })
  })

  handle('theme:set', (_e, mode: 'system' | 'light' | 'dark', resolved: 'light' | 'dark', skin?: string) => {
    nativeTheme.themeSource = mode
    win?.setTitleBarOverlay?.({ ...OVERLAY[resolved], ...(skin === 'legado' ? { symbolColor: '#ffffff' } : {}), height: Math.round(40 * (win?.webContents.getZoomFactor() ?? 1)) })
    win?.setBackgroundColor(resolved === 'dark' ? '#111015' : '#f7f6f3')
    // Ícone acompanha o estilo: janela e bandeja na hora; atalhos para quando o app estiver fechado.
    const ico = skinIcon(skin ?? 'moderno')
    const img = nativeImage.createFromPath(ico)
    if (!img.isEmpty()) { win?.setIcon(img); tray?.setImage(img) }
    // A barra de tarefas usa o ícone das propriedades da janela (não só o da janela): define o dela também.
    if (process.platform === 'win32') win?.setAppDetails({ appId: APP_ID, appIconPath: ico, appIconIndex: 0, relaunchDisplayName: 'Volitt',
      relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"` })
    syncShortcuts(ico)
  })

  // Idioma: o salvo nas preferências ou, na primeira vez, o do Windows. A interface avisa quando muda.
  let savedLang: Lang | undefined
  savedLang = current?.settings?.lang
  setLang(savedLang ?? systemLang(app.getLocale()))
  handle('lang:set', (_e, l: Lang) => { setLang(l === 'en' ? 'en' : 'pt'); refreshTray() })

  createWindow()
  warnRecovered()
  tray = new Tray(nativeImage.createFromPath(skinIcon()))
  tray.setToolTip('Volitt')
  tray.on('click', () => showWindow())
  refreshTray()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

/** Primeira conexão com um destino: a pessoa confere a impressão digital antes de qualquer autenticação. Padrão: cancelar. */
async function confirmHost(dest: string, fp: string): Promise<boolean> {
  const opts = {
    type: 'question' as const, buttons: [t('Confiar e conectar'), t('Cancelar')], defaultId: 1, cancelId: 1, noLink: true, title: 'Volitt',
    message: t('Primeira conexão com {dest}', { dest }),
    detail: t('Impressão digital da chave do servidor: {fp}. Confira com quem administra o servidor antes de conectar. Se não for a mesma, cancele.', { fp })
  }
  const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return r.response === 0
}

function friendlySsh(err: any): string {
  const m = String(err?.message ?? err)
  if (/All configured authentication methods failed/i.test(m)) return t('Autenticação recusada: confira usuário, chave ou senha.')
  if (/ECONNREFUSED/.test(m)) return t('Conexão recusada: a porta SSH está fechada ou o servidor está desligado.')
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return t('Endereço não encontrado: confira o host.')
  if (/Timed out|ETIMEDOUT/i.test(m)) return t('Tempo esgotado: o servidor não respondeu (firewall ou IP errado?).')
  if (/ENOENT/.test(m)) return t('Arquivo da chave não encontrado.')
  if (/passphrase/i.test(m)) return t('A chave está protegida por senha: use o agente SSH do Windows (ssh-add).')
  return m
}

app.on('before-quit', () => { quitting = true; saveBounds(); stopAll(); store?.flushMeta() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

// ---------- Atualizações ----------
// O instalador é Squirrel: o autoUpdater do Electron lê o RELEASES da última release publicada no GitHub,
// baixa o .nupkg em segundo plano e troca a versão ao reiniciar. Releases em rascunho não contam.
export type UpdateStatus = {
  state: 'idle' | 'checking' | 'none' | 'downloading' | 'verifying' | 'ready' | 'blocked' | 'error' | 'unsupported'
  version?: string; error?: string
  /** Quem assinou a versão pronta (ou o aviso de que ela não tem assinatura, no canal de ensaio). */
  signature?: string
  /** A versão recusada saiu do caminho do Squirrel (pasta renomeada, nada apagado). */
  quarantined?: boolean
}
const FEED = 'https://github.com/robertjuniu/volitt/releases/latest/download'
let upd: UpdateStatus = { state: app.isPackaged && process.platform === 'win32' ? 'idle' : 'unsupported' }
const setUpd = (s: UpdateStatus) => { upd = s; win?.webContents.send('update:status', upd) }
const checkUpdates = () => {
  if (upd.state === 'unsupported' || upd.state === 'checking' || upd.state === 'downloading' || upd.state === 'verifying' || upd.state === 'ready' || upd.state === 'blocked') return
  try { autoUpdater.checkForUpdates() } catch (e: any) { setUpd({ state: 'error', error: String(e?.message ?? e) }) }
}
/**
 * Assinatura de um executável: uma leitura que falhou por algo que pode passar (máquina ocupada, PowerShell lento) é
 * repetida uma vez antes de virar "não deu para conferir", que recusa a atualização.
 */
const signatureOf = (file: string) => signatureWithRetry(() => authenticode(file))
/**
 * Assinatura do executável em uso (E7 · T28): conferida uma vez; se nem a segunda leitura deu resposta, a próxima
 * conferência lê de novo. Em desenvolvimento não há o que conferir.
 */
let ownSig: Promise<Signature> | null = null
const ownSignature = () => (ownSig ??= app.isPackaged
  ? signatureOf(process.execPath).then((s) => { if (s.status === 'unknown') ownSig = null; return s })
  : Promise.resolve<Signature>({ status: 'unsigned', subject: null, thumbprint: null, detail: 'desenvolvimento' }))
const trustMessage = (d: Exclude<TrustDecision, { ok: true }>, next: Signature, cur: Signature) => ({
  invalid: t('A assinatura da versão nova não confere.'),
  unsigned: t('A versão instalada é assinada e a nova não.'),
  identity: t('A versão nova foi assinada por "{a}", e a instalada por "{b}".', { a: identityOf(next.subject) ?? '?', b: identityOf(cur.subject) ?? '?' }),
  unknown: t('Não deu para conferir a assinatura da versão nova, nem tentando de novo.')
}[d.reason])
/**
 * Depois do download o Squirrel já deixou a versão nova numa pasta app-<versão> ao lado. Antes de oferecer o reinício,
 * a assinatura do executável novo é comparada com a do atual; recusada, a pasta sai do caminho e nada é apagado.
 */
async function trustDownloaded(version?: string) {
  setUpd({ state: 'verifying', version })
  const p = pendingApp(process.execPath)
  if (!p.exe || !p.next || !existsSync(p.exe)) return setUpd({ state: 'blocked', version, error: t('Não achei a versão baixada para conferir a assinatura.') })
  const [cur, next] = await Promise.all([ownSignature(), signatureOf(p.exe)])
  const d = updateTrust(cur, next)
  if (d.ok) return setUpd({ state: 'ready', version, signature: next.status === 'valid' ? identityOf(next.subject) ?? undefined : t('sem assinatura (canal de ensaio)') })
  console.warn('[volitt] atualização recusada:', d.reason, d.detail)
  setUpd({ state: 'blocked', version, error: trustMessage(d, next, cur), quarantined: !!quarantineApp(p.next) })
}
/**
 * Conferência depois de instalar (E7 · T28): a versão em uso precisa ter a mesma identidade da anterior que o Squirrel
 * guardou. Se não tiver (o app fechou antes de conferir a atualização baixada, ou alguém trocou o executável), avisa,
 * deixa de procurar atualizações por esta versão e mantém a anterior intacta na pasta de instalação.
 */
async function checkInstalled() {
  const prev = previousApp(process.execPath)
  if (!prev) return
  const [cur, before] = await Promise.all([ownSignature(), signatureOf(prev.exe)])
  const d = updateTrust(before, cur)
  if (d.ok) return
  console.warn('[volitt] versão em uso recusada:', d.reason, d.detail)
  const reason = trustMessage(d, cur, before)
  setUpd({ state: 'blocked', version: app.getVersion(), error: `${t('A versão em uso não passou na conferência de assinatura.')} ${reason}` })
  if (win) void dialog.showMessageBox(win, {
    type: 'warning', buttons: ['OK'], noLink: true, title: 'Volitt', message: t('A versão em uso não passou na conferência de assinatura.'),
    detail: `${reason}

${t('A versão anterior ({v}) continua guardada na pasta de instalação. Instale pelo instalador oficial para continuar recebendo atualizações.', { v: prev.version })}`
  })
}
function initUpdates() {
  handle('update:status', () => upd)
  handle('app:version', () => app.getVersion())
  handle('app:signature', async () => {
    const s = await ownSignature()
    return { packaged: app.isPackaged, status: s.status, identity: identityOf(s.subject) }
  })
  handle('update:check', () => { checkUpdates(); return upd })
  // Só reinicia com a confirmação da pessoa: pode haver agentes trabalhando.
  handle('update:install', async () => {
    if (upd.state !== 'ready' || !win) return // recusada ou ainda em conferência: não reinicia
    const r = await dialog.showMessageBox(win, {
      type: 'question', buttons: [t('Atualizar agora'), t('Depois')], defaultId: 0, cancelId: 1, noLink: true,
      title: 'Volitt', message: t('Atualizar o Volitt agora?'),
      detail: t('O Volitt vai reiniciar na versão nova. O que os agentes estiverem fazendo agora será interrompido.')
    })
    if (r.response === 0) { quitting = true; autoUpdater.quitAndInstall() }
  })
  if (upd.state === 'unsupported') return
  autoUpdater.setFeedURL({ url: FEED })
  autoUpdater
    .on('checking-for-update', () => setUpd({ state: 'checking' }))
    .on('update-available', () => setUpd({ state: 'downloading' }))
    .on('update-not-available', () => setUpd({ state: 'none' }))
    .on('update-downloaded', (_e, _notes, name) => { void trustDownloaded(name || undefined) })
    .on('error', (e) => setUpd({ state: 'error', error: e.message }))
  void checkInstalled()
  // Na primeira abertura depois de instalar o Update.exe ainda está ocupado: espera um pouco. Depois, a cada hora.
  setTimeout(checkUpdates, 15000)
  setInterval(checkUpdates, 3600 * 1000)
}
