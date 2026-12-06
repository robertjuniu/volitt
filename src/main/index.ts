import { app, autoUpdater, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, screen, shell, Tray } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { spawn } from 'node:child_process'
import type { AgentDef, Connection, ImportConv, RunRequest } from '../shared/types'
import { setLang, systemLang, t, type Lang } from '../shared/i18n'
import { parseAgyUsage } from './adapters'
import { detect } from './detect'
import { importMessages, scanImports } from './importer'
import { closeSsh, learnedFingerprints, makeSummary, makeTitle, suggestSetup, openLoginTerminal, openTerminal, resumeArgs, runCli, runShell, sshClient } from './exec'
import { answerPermission, runAgent, stopAll, stopRun } from './runner'
import { addSkill, listSkills, skillPath } from './skills'
import { codexContext } from './context'

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let closeToTray = true
const dataFile = () => join(app.getPath('userData'), 'volitt.json')

const OVERLAY = { dark: { color: '#00000000', symbolColor: '#c9bfb8' }, light: { color: '#00000000', symbolColor: '#3d3531' } }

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
  if (skin === undefined) try { skin = JSON.parse(readFileSync(dataFile(), 'utf8')).settings?.skin } catch { /* sem dados ainda */ }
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
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true, nodeIntegration: false, webviewTag: true }
  })
  // Iniciado com o Windows (--hidden): fica só na bandeja.
  win.once('ready-to-show', () => { if (b.maximized) win?.maximize(); if (!process.argv.includes('--hidden')) win?.show() })
  // X: esconde na bandeja (se a opção estiver ligada); "Sair" no menu da bandeja fecha de verdade.
  for (const ev of ['resized', 'moved', 'maximize', 'unmaximize'] as const) win.on(ev as any, () => { boundsTouched = true })
  win.on('close', (e) => { saveBounds(); if (closeToTray && !quitting) { e.preventDefault(); win?.hide() } })
  // Links externos abrem no navegador padrão, nunca dentro do app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|file):/i.test(url)) shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('http://localhost') && !url.startsWith('file:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url) } })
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

/** Menu da bandeja: mostrar, nova conversa, conversas recentes e sair. Refeito a cada gravação do histórico. */
function refreshTray() {
  if (!tray) return
  let convs: { id: string; title: string; updatedAt: number; archived?: boolean }[] = []
  try { convs = JSON.parse(readFileSync(dataFile(), 'utf8')).conversations ?? [] } catch { /* sem histórico ainda */ }
  const recent = convs.filter((c) => !c.archived).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8)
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

  ipcMain.handle('store:load', () => {
    try { return existsSync(dataFile()) ? JSON.parse(readFileSync(dataFile(), 'utf8')) : null } catch { return null }
  })
  const save = (data: unknown) => {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const tmp = dataFile() + '.tmp'
    writeFileSync(tmp, JSON.stringify(data))
    renameSync(tmp, dataFile()) // gravação atômica: nunca deixa o histórico pela metade
  }
  ipcMain.handle('store:save', (_e, data: unknown) => { save(data); refreshTray() })
  ipcMain.handle('tray:closeToTray', (_e, on: boolean) => { closeToTray = !!on })
  initUpdates()
  // Iniciar com o Windows: abre escondido na bandeja.
  ipcMain.handle('app:autoStart', (_e, on: boolean) => {
    if (process.env.VOLITT_DATA_DIR) return // perfis de teste não mexem na inicialização do Windows
    app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args: app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'] })
  })
  // Ao fechar a janela: gravação síncrona, para não perder o que ainda estava no intervalo de 0,7 s.
  ipcMain.on('store:saveSync', (e, data: unknown) => { try { save(data) } finally { e.returnValue = true } })

  ipcMain.handle('agent:run', (e, req: RunRequest) =>
    runAgent(req, (ev) => { if (!e.sender.isDestroyed()) e.sender.send('agent:event', req.runId, ev) }))
  ipcMain.handle('agent:stop', (_e, runId: string) => stopRun(runId))
  ipcMain.handle('agent:permission', (_e, runId: string, requestId: string, allow: boolean) => answerPermission(runId, requestId, allow))
  ipcMain.handle('agent:detect', (_e, c: Connection, a: AgentDef) => detect(c, a))
  ipcMain.handle('agent:title', (_e, text: string) => makeTitle(String(text ?? '')))
  ipcMain.handle('agent:summary', (_e, text: string) => makeSummary(String(text ?? '')))
  ipcMain.handle('agent:suggest', (_e, text: string, path?: string) => suggestSetup(String(text ?? ''), typeof path === 'string' ? path : undefined))
  // Branch separada para um lado: git worktree ao lado do repositório (<repo>-volitt/<branch>).
  ipcMain.handle('git:worktree', async (_e, c: Connection, path: string, branch: string) => {
    if (!/^[\w./-]+$/.test(String(branch)) || String(branch).includes('..')) return { ok: false, error: t('Nome de branch inválido.') }
    const top = await runShell(c, path, 'git rev-parse --show-toplevel', 20000)
    const root = top.stdout.trim().split('\n').pop()?.trim()
    if (top.code !== 0 || !root) return { ok: false, error: t('Esta pasta não é um repositório git.') }
    const parent = root.replace(/[\\/][^\\/]+$/, ''), name = root.split(/[\\/]/).pop()
    const wt = `${parent}/${name}-volitt/${branch.replace(/\//g, '-')}`
    const r = await runShell(c, root, `git worktree add "${wt}" -b ${branch}`, 60000)
    if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout).trim().split('\n').pop() || 'git worktree falhou.' }
    return { ok: true, path: wt }
  })
  ipcMain.handle('agent:codexContext', (_e, id: string) => { try { return codexContext(String(id)) } catch { return null } })
  ipcMain.handle('agent:terminal', (_e, c: Connection, a: AgentDef, cwd: string, sessionId?: string) =>
    openTerminal(c, a, resumeArgs(a.kind, a.command, sessionId), cwd, 'sessão').then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e?.message ?? e) })))
  // Extensões: só subcomandos de gerenciamento (mcp, plugin) da CLI do agente.
  ipcMain.handle('ext:run', (_e, c: Connection, a: AgentDef, args: string[]) => {
    if (!Array.isArray(args) || !args.every((x) => typeof x === 'string') || !['mcp', 'plugin'].includes(args[0])) return { code: -1, stdout: '', stderr: t('Comando não permitido.'), timedOut: false, durationMs: 0 }
    return runCli(c, a, args, 90000)
  })
  // Skills locais (pasta de skills da CLI): listar, adicionar uma pasta com SKILL.md, mandar para a Lixeira.
  ipcMain.handle('skills:list', (_e, flavor: string) => listSkills(flavor))
  ipcMain.handle('skills:add', async (_e, flavors: string[]) => {
    const r = await dialog.showOpenDialog(win!, { title: t('Pasta da skill (com SKILL.md)'), properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return { ok: false }
    // Uma pasta, várias CLIs: copia para cada uma e junta os erros.
    const res = [...new Set(flavors)].map((f) => addSkill(f, r.filePaths[0]))
    const errors = [...new Set(res.filter((x) => x.error).map((x) => x.error))]
    return { ok: res.some((x) => x.ok), error: errors.length ? errors.join(' ') : undefined }
  })
  ipcMain.handle('skills:remove', async (_e, flavor: string, id: string) => {
    const p = skillPath(flavor, String(id))
    if (!p) return { ok: false, error: t('Skill não encontrada.') }
    await shell.trashItem(p)
    return { ok: true }
  })
  // Cota da conta (hoje só o Antigravity informa por comando).
  ipcMain.handle('usage:fetch', async (_e, c: Connection, a: AgentDef) => {
    if (!/(^|[\/])agy(.exe)?$/i.test(a.command)) return null
    const r = await runCli(c, a, ['usage', '--json'], 30000)
    const w = parseAgyUsage(r.stdout)
    return w.length ? w : null
  })
  ipcMain.handle('import:scan', () => scanImports())
  ipcMain.handle('import:messages', (_e, source: ImportConv['source'], id: string) => importMessages(source, String(id)))
  ipcMain.handle('agent:login', (_e, c: Connection, a: AgentDef) => openLoginTerminal(c, a).then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e?.message ?? e) })))

  const shellKills = new Map<string, () => void>()
  ipcMain.handle('shell:run', async (e, c: Connection, cwd: string, command: string, timeoutSec: number, streamId?: string, stopId?: string) => {
    try {
      return await runShell(c, cwd, command, Math.max(5, timeoutSec || 600) * 1000, streamId ? (t) => { if (!e.sender.isDestroyed()) e.sender.send('shell:output', streamId, t) } : undefined,
        false, stopId ? (kill) => shellKills.set(stopId, kill) : undefined)
    } finally { if (stopId) shellKills.delete(stopId) }
  })
  ipcMain.handle('shell:stop', (_e, stopId: string) => { shellKills.get(stopId)?.() })

  ipcMain.handle('ssh:test', async (_e, c: Connection) => {
    closeSsh(c.id)
    try {
      await sshClient(c)
      const r = await runShell(c, '~', 'echo "$(whoami)@$(hostname) · $(uname -sr)"', 15000)
      return { ok: true, info: r.stdout.trim(), fingerprint: learnedFingerprints.get(c.id) }
    } catch (err: any) {
      return { ok: false, error: friendlySsh(err), fingerprint: learnedFingerprints.get(c.id) }
    }
  })
  ipcMain.handle('ssh:dirExists', async (_e, c: Connection, path: string) => {
    const r = await runShell(c, path, 'pwd', 15000)
    return r.code === 0 ? { ok: true, path: r.stdout.trim() } : { ok: false, error: r.stderr.trim() }
  })

  ipcMain.handle('secret:encrypt', (_e, plain: string) =>
    safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain).toString('base64') : null)

  ipcMain.handle('dialog:folder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], defaultPath: homedir() })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:files', async () => {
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
  ipcMain.handle('dialog:avatar', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] })
    return r.canceled ? null : avatarFrom(r.filePaths[0])
  })
  // Print colado no chat (sem arquivo): vira arquivo em <dados>/anexos para seguir como anexo.
  ipcMain.handle('clip:save', (_e, name: string, bytes: ArrayBuffer) => {
    const dir = join(app.getPath('userData'), 'anexos')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${Date.now()}-${String(name || 'print.png').replace(/[^\w.-]/g, '_').slice(-60)}`)
    writeFileSync(file, Buffer.from(bytes))
    return file
  })
  ipcMain.handle('avatar:fromPath', (_e, file: string) => avatarFrom(String(file)))
  ipcMain.handle('dialog:key', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'showHiddenFiles'], defaultPath: join(homedir(), '.ssh') })
    return r.canceled ? null : r.filePaths[0]
  })

  // Tamanho do texto = zoom da janela inteira; a barra de título acompanha.
  ipcMain.handle('zoom:set', (_e, f: number) => {
    const z = Math.min(1.5, Math.max(0.75, Number(f) || 1))
    win?.webContents.setZoomFactor(z)
    win?.setTitleBarOverlay?.({ height: Math.round(40 * z) })
  })

  ipcMain.handle('theme:set', (_e, mode: 'system' | 'light' | 'dark', resolved: 'light' | 'dark', skin?: string) => {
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
  try { savedLang = JSON.parse(readFileSync(dataFile(), 'utf8')).settings?.lang } catch { /* sem dados ainda */ }
  setLang(savedLang ?? systemLang(app.getLocale()))
  ipcMain.handle('lang:set', (_e, l: Lang) => { setLang(l === 'en' ? 'en' : 'pt'); refreshTray() })
  ipcMain.handle('lang:system', () => systemLang(app.getLocale()))

  createWindow()
  tray = new Tray(nativeImage.createFromPath(skinIcon()))
  tray.setToolTip('Volitt')
  tray.on('click', () => showWindow())
  refreshTray()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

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

app.on('before-quit', () => { quitting = true; saveBounds(); stopAll() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

// ---------- Atualizações ----------
// O instalador é Squirrel: o autoUpdater do Electron lê o RELEASES da última release publicada no GitHub,
// baixa o .nupkg em segundo plano e troca a versão ao reiniciar. Releases em rascunho não contam.
export type UpdateStatus = { state: 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error' | 'unsupported'; version?: string; error?: string }
const FEED = 'https://github.com/robertjuniu/volitt/releases/latest/download'
let upd: UpdateStatus = { state: app.isPackaged && process.platform === 'win32' ? 'idle' : 'unsupported' }
const setUpd = (s: UpdateStatus) => { upd = s; win?.webContents.send('update:status', upd) }
const checkUpdates = () => {
  if (upd.state === 'unsupported' || upd.state === 'checking' || upd.state === 'downloading' || upd.state === 'ready') return
  try { autoUpdater.checkForUpdates() } catch (e: any) { setUpd({ state: 'error', error: String(e?.message ?? e) }) }
}
function initUpdates() {
  ipcMain.handle('update:status', () => upd)
  ipcMain.handle('app:version', () => app.getVersion())
  ipcMain.handle('update:check', () => { checkUpdates(); return upd })
  // Só reinicia com a confirmação da pessoa: pode haver agentes trabalhando.
  ipcMain.handle('update:install', async () => {
    if (upd.state !== 'ready' || !win) return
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
    .on('update-downloaded', (_e, _notes, name) => setUpd({ state: 'ready', version: name || undefined }))
    .on('error', (e) => setUpd({ state: 'error', error: e.message }))
  // Na primeira abertura depois de instalar o Update.exe ainda está ocupado: espera um pouco. Depois, a cada hora.
  setTimeout(checkUpdates, 15000)
  setInterval(checkUpdates, 3600 * 1000)
}
