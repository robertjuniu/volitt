import { ArrowRight, Folder, FolderKanban, PanelLeftOpen, PanelRight, Server, Sparkles, Square, Users } from 'lucide-react'
import { setLang, systemLang, t, type Lang } from '../../shared/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentDef, Connection, Detection } from '../../shared/types'
import { Activity, fileUrl, normUrl } from './Activity'
import { Floating } from './Floating'
import { ChatPane } from './ChatPane'
import { Composer, type ComposerHandle } from './Composer'
import { checkRunning, shouldStopOnEscape, helpersFor, paneKey, sessionKey, sideText, useEngine } from './engine'
import { Home, type StartOpts } from './Home'
import { ProjectDialog } from './Project'
import { readCheckConfig, roundsAllowed, taskCheckAuth } from '../../shared/acceptance'
import type { ReviewAccess } from '../../shared/review-access'
import type { TaskActions } from './TaskCard'
import { SettingsModal, type SettingsTab } from './Settings'
import { Sidebar } from './Sidebar'
import {
  api, detectKey, mapConv, mapPane, newConversation, paneCfg, restartPane, uid, usageKey, useAppState, withDetection, withSideSummary,
  type AppState, type Detections, type Pane, type PaneCfg, type Profile
} from './state'
import { Logo, sideColor } from './ui'

const NARROW = 980

const previewTabsOf = (c: { previewTabs?: string[]; previewUrl?: string }) => c.previewTabs ?? (c.previewUrl ? [c.previewUrl] : [])

export default function App() {
  const [state, update] = useAppState()
  const stateRef = useRef<AppState | null>(null)
  stateRef.current = state
  const engine = useEngine(stateRef, update)
  // Recarga da tela (E5 · T23): uma vez, com o estado carregado, retoma o que seguiu no processo principal.
  const resumed = useRef(false)
  useEffect(() => { if (state && !resumed.current) { resumed.current = true; void engine.resume() } }, [state, engine])
  const [detections, setDetections] = useState<Detections>({})
  const [settings, setSettings] = useState<SettingsTab | null>(null)
  const [home, setHome] = useState<{ profileId?: string; n: number }>({ n: 0 })
  const [projDlg, setProjDlg] = useState<{ profile?: Profile } | null>(null)
  const pending = useRef<{ id: string; text: string; files: string[] } | null>(null)
  const [width, setWidth] = useState(window.innerWidth)
  const [tab, setTab] = useState<0 | 1>(0)
  const [focusSide, setFocusSide] = useState<0 | 1>(0)
  const [toasts, setToasts] = useState<{ id: string; text: string }[]>([])
  const [fly, setFly] = useState<{ id: string; from: 0 | 1; label: string } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [systemDark, setSystemDark] = useState(window.matchMedia('(prefers-color-scheme: dark)').matches)
  const composer = useRef<ComposerHandle>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const panesRef = useRef<HTMLDivElement>(null)

  const toast = useCallback((text: string) => {
    const id = uid()
    setToasts((list) => [...list, { id, text }])
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), 2000)
  }, [])

  // ---------- Tema ----------
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const on = () => setSystemDark(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  const themePref = state?.settings.theme ?? 'system'
  const resolved: 'light' | 'dark' = themePref === 'system' ? (systemDark ? 'dark' : 'light') : themePref
  const prefsLoaded = !!state
  const skin = state?.settings.skin ?? 'moderno'
  // Idioma: o escolhido ou, sem escolha, o do Windows. Definido antes de desenhar os filhos.
  const lang: Lang = state?.settings.lang ?? systemLang(navigator.language)
  setLang(lang)
  useEffect(() => { document.documentElement.lang = lang === 'en' ? 'en' : 'pt-BR'; if (prefsLoaded) api.setLang(lang) }, [lang, prefsLoaded])
  useEffect(() => {
    document.documentElement.dataset.theme = resolved
    document.documentElement.dataset.skin = skin
    // Só depois de ler as preferências: antes disso o ícone e os atalhos voltariam ao Moderno por um instante.
    if (prefsLoaded) api.setTheme(themePref, resolved, skin)
  }, [resolved, themePref, skin, prefsLoaded])
  useEffect(() => { api.setZoom(({ 13: 0.9, 14: 1, 15: 1.1, 16: 1.2 } as Record<number, number>)[state?.settings.fontSize ?? 14] ?? 1) }, [state?.settings.fontSize])
  useEffect(() => { const r = () => setWidth(window.innerWidth); window.addEventListener('resize', r); return () => window.removeEventListener('resize', r) }, [])

  // ---------- Diagnóstico dos CLIs ----------
  const runDetect = useCallback((connectionId: string, agentIds?: string[]) => {
    const s = stateRef.current
    if (!s) return
    const conn = s.connections.find((c) => c.id === connectionId)
    if (!conn) return
    for (const a of s.agents.filter((x) => !agentIds || agentIds.includes(x.id))) {
      const k = detectKey(conn.id, a.id)
      setDetections((d) => ({ ...d, [k]: 'loading' }))
      api.detect(conn, a).then((r: Detection) => {
        setDetections((d) => ({ ...d, [k]: r }))
        if (r.found) api.fetchUsage(conn, a).then((w) => { if (w) update((st) => ({ ...st, usage: { ...st.usage, [usageKey(conn.id, a.id)]: { ...st.usage[usageKey(conn.id, a.id)], windows: w, plan: 'subscription', updatedAt: Date.now() } } })) }).catch(() => {})
        // POST-013: o catálogo fica com a conexão e a versão do diagnóstico (withDetection).
        update((st) => withDetection(st, conn.id, a.id, r))
      })
        .catch((e) => setDetections((d) => ({ ...d, [k]: { agentId: a.id, found: false, error: String(e?.message ?? e) } })))
    }
  }, [])
  const loaded = !!state
  useEffect(() => { if (loaded) runDetect('local') }, [loaded, runDetect])

  const conv = state?.conversations.find((c) => c.id === state.activeId)
  // E2: ao abrir uma conversa, a última tarefa é conferida contra a pasta (só leitura no git).
  useEffect(() => { if (conv?.id) engine.recheckTask(conv.id) }, [conv?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Leitura efetiva da coordenadora desta conversa (POST-003): o main decide; o cartão só oferece a segunda opinião com ela.
  const coordPane = conv?.panes[conv.coordinator]
  const readKey = conv ? `${conv.id}|${coordPane!.agentId}|${conv.connectionId}|${coordPane!.cwd ?? conv.path}` : ''
  const [coordRead, setCoordRead] = useState<{ key: string; access: ReviewAccess } | null>(null)
  useEffect(() => {
    if (!conv) return
    let live = true
    engine.readAccessOf(conv.id).then((access) => { if (live) setCoordRead({ key: readKey, access }) })
    return () => { live = false }
  }, [readKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const connection = conv ? state!.connections.find((c) => c.id === conv.connectionId) : undefined
  const profile = conv?.profileId ? state!.profiles.find((p) => p.id === conv.profileId) : undefined
  useEffect(() => {
    if (conv && connection && connection.kind === 'ssh') {
      const missing = conv.panes.map((p) => p.agentId).filter((id) => !detections[detectKey(connection.id, id)])
      if (missing.length) runDetect(connection.id, missing)
    }
  }, [conv?.id, connection?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Prévia: o último endereço local citado pelos agentes (ou o .html que criaram) e quantas edições de arquivo já houve.
  const preview = useMemo(() => {
    let best = { url: '', ts: 0 }, html = { url: '', ts: 0 }, edits = 0
    for (const p of conv?.panes ?? []) for (const m of p.messages) for (const x of m.parts) {
      const t = x.k === 'text' ? x.text : x.k === 'tool' ? `${x.title}\n${x.output ?? ''}` : ''
      const found = t.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?[^\s"'<>)`\]]*/g)
      if (found && m.ts >= best.ts) best = { url: found[found.length - 1].replace(/[.,;:]+$/, '').replace('0.0.0.0', 'localhost'), ts: m.ts }
      if (x.k === 'tool' && x.status === 'done' && /^(write|edit|multiedit|create|str_replace|apply_patch|arquivos alterados|file)/i.test(x.title)) {
        edits++
        // No detalhe (JSON) as barras do Windows vêm dobradas: "C:\\pasta\\index.html".
        const h = `${x.title} ${x.detail ?? ''}`.match(/[A-Za-z]:[\\/][^\s"']+?\.html?\b/i)
        if (h && m.ts >= html.ts) html = { url: fileUrl(h[0].replace(/\\\\/g, '\\')), ts: m.ts }
      }
    }
    return { url: best.url || html.url, edits }
  }, [conv])
  const seenPreview = useRef<Record<string, string>>({})
  useEffect(() => {
    if (!conv) return
    const before = seenPreview.current[conv.id]
    seenPreview.current[conv.id] = preview.url
    // Ao abrir uma conversa antiga não troca nada; só um endereço novo durante a conversa abre a prévia.
    if (before === undefined || !preview.url || preview.url === before) return
    openPreview(conv.id, preview.url)
  }, [conv?.id, preview.url]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Abre um endereço na prévia: se já houver aba com ele, só ativa; senão cria uma aba nova. */
  const openPreview = (convId: string, raw: string) => {
    const u = normUrl(raw)
    if (!u) return
    update((s) => ({
      ...mapConv(s, convId, (c) => {
        const tabs = previewTabsOf(c), i = tabs.map(normUrl).indexOf(u)
        return i >= 0 ? { ...c, previewTabs: tabs, previewActive: i } : { ...c, previewTabs: [...tabs, u], previewActive: tabs.length }
      }),
      settings: { ...s.settings, activityOpen: true, rightTab: 'preview' }
    }))
  }

  const running = useMemo(() => {
    const set = new Set<string>()
    for (const [k, r] of Object.entries(engine.runtime)) if (r.runId) set.add(k.split(':')[0])
    for (const id of Object.keys(engine.team)) set.add(id)
    return set
  }, [engine.runtime, engine.team])
  const teamRun = conv ? engine.team[conv.id] : undefined
  const paneBusy = (i: 0 | 1) => !!(conv && engine.runtime[paneKey(conv.id, i)]?.runId)
  const busy = !!conv && (!!teamRun || (conv.target === 'team' ? paneBusy(0) || paneBusy(1) : paneBusy(conv.target)))
  // Teste do projeto pedido no cartão ou recuperado depois da recarga: o Parar e o Esc alcançam o processo dele.
  const stoppable = !!conv && checkRunning(conv, engine.laterChecks)
  // 4ª rodada: com o teste rodando, o Esc para mesmo com o foco fora do Composer (por exemplo, logo depois de clicar em
  // "Rodar teste" no cartão). Não age se outro elemento já tratou o Esc (Composer, diálogo, menu) nem com diálogo aberto.
  const stopConvId = stoppable && conv ? conv.id : null
  useEffect(() => {
    if (!stopConvId) return
    const onKey = (e: KeyboardEvent) => {
      if (shouldStopOnEscape(e, document)) { e.preventDefault(); engine.stop(stopConvId) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stopConvId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Animação de uma tarefa passando de um agente para o outro.
  const lastPhase = useRef('')
  useEffect(() => {
    if (!conv || !teamRun) { lastPhase.current = ''; return }
    const key = `${teamRun.phase}:${teamRun.round}`
    if (key === lastPhase.current) return
    lastPhase.current = key
    const ci = conv.coordinator
    if (teamRun.phase === 'Implementando') setFly({ id: uid(), from: ci, label: teamRun.round > 1 ? t('Correções') : t('Tarefa') })
    if (teamRun.phase === 'Revisando') setFly({ id: uid(), from: (1 - ci) as 0 | 1, label: t('Resultado') })
  }, [teamRun, conv])

  // ---------- Bandeja ----------
  useEffect(() => { if (state) api.setCloseToTray(state.settings.closeToTray) }, [state?.settings.closeToTray]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (state) api.setAutoStart(state.settings.autoStart) }, [state?.settings.autoStart]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => api.onTray((action, id) => {
    if (action === 'new') goHomeRef.current()
    else if (id) update((s) => ({ ...s, activeId: id }))
  }), [update])

  // ---------- Login das CLIs ----------
  // Abre o terminal com o login; ao voltar para o Volitt, confere de novo.
  const loginAgent = useCallback(async (c: Connection, a: AgentDef) => {
    const r = await api.login(c, a)
    if (!r.ok) return toast(r.error ?? t('Não deu para abrir o terminal.'))
    toast('Conclua o login na janela que abriu.')
    window.addEventListener('focus', () => runDetect(c.id, [a.id]), { once: true })
  }, [toast, runDetect])

  // Abre a CLI deste lado num terminal, continuando a mesma sessão (comandos nativos como /mcp, /plugin…).
  const openInTerminal = (i: 0 | 1) => {
    const c = stateRef.current?.conversations.find((x) => x.id === stateRef.current?.activeId)
    const s = stateRef.current
    if (!c || !s) return
    const pane = c.panes[i], a = s.agents.find((x) => x.id === pane.agentId), cn = s.connections.find((x) => x.id === c.connectionId)
    if (!a || !cn) return
    api.openTerminal(cn, a, pane.cwd ?? c.path, pane.sessionKey === sessionKey(c, pane) ? pane.sessionId : undefined)
      .then((r) => toast(r.ok ? t('Abrindo no terminal…') : r.error ?? t('Não deu para abrir o terminal.')))
  }

  // ---------- Ações ----------
  const goHomeRef = useRef<(p?: Profile) => void>(() => {})
  const goHome = (profile?: Profile) => {
    update((s) => ({ ...s, activeId: undefined }))
    setHome((h) => ({ profileId: profile?.id, n: h.n + 1 }))
    setSettings(null)
  }
  goHomeRef.current = goHome
  // A primeira mensagem, digitada na tela inicial, sai assim que a conversa existe no estado.
  const startConv = (o: StartOpts, text: string, target: 0 | 1 | 'team', coordinator: 0 | 1, files: string[] = []) => {
    const c = { ...newConversation(o), target, coordinator }
    pending.current = { id: c.id, text, files }
    update((s) => ({ ...s, conversations: [c, ...s.conversations], activeId: c.id }))
    if (target !== 'team') { setTab(target); setFocusSide(target) }
    runDetect(o.connectionId, [o.a.agentId, o.b.agentId])
  }
  useEffect(() => {
    const p = pending.current
    const c = p && state?.conversations.find((x) => x.id === p.id)
    if (!p || !c) return
    pending.current = null
    if (c.target === 'team') engine.runTeam(c.id, p.text, p.files)
    else engine.send(c.id, c.target, p.text, { share: true, attachments: p.files })
  }, [state?.conversations]) // eslint-disable-line react-hooks/exhaustive-deps
  const setTarget = (to: 0 | 1 | 'team') => { if (conv) { update((s) => mapConv(s, conv.id, (c) => ({ ...c, target: to }))); if (to !== 'team') { setTab(to); setFocusSide(to) } } }
  const patchPane = (idx: 0 | 1, patch: Partial<PaneCfg>) => conv && update((s) => {
    const next = mapPane(s, conv.id, idx, (p) => ({ ...p, ...patch }))
    const p = next.conversations.find((c) => c.id === conv.id)!.panes[idx]
    return { ...next, settings: { ...next.settings, lastCfg: { ...next.settings.lastCfg, [p.agentId]: { model: p.model, effort: p.effort, mode: p.mode } } } }
  })
  /** Recomeça a sessão de um lado (outro agente ou outra pasta) levando um resumo e as últimas falas na próxima mensagem. */
  const restartSide = (idx: 0 | 1, patch: Partial<Pane>, note: (carried: boolean, from: string) => string, intro?: string) => {
    if (!conv) return
    const side = sideText(state!, conv, idx)
    const handoff = side.all ? { from: side.name, recent: side.recent, intro } : undefined
    const hid = uid()
    update((s) => restartPane(s, conv.id, idx, patch, handoff, hid).state)
    engine.appMsg(conv.id, idx, [{ k: 'text', text: note(!!handoff, side.name) }])
    // Resumo só com as CLIs que a conversa já usava, nesta máquina (E4 · T18); sem nenhuma, vão as últimas falas.
    // POST-018: conta como chamada auxiliar da conversa, e uma resposta atrasada de uma troca anterior é descartada.
    const helpers = helpersFor(state!, conv)
    if (handoff && helpers.length) {
      engine.countHelper(conv.id)
      api.makeSummary(side.all.slice(-6000), helpers).then((summary) => {
        if (summary) update((s) => withSideSummary(s, conv.id, idx, hid, summary))
      })
    }
  }
  const changeAgent = (idx: 0 | 1, agentId: string) => {
    const name = state!.agents.find((a) => a.id === agentId)?.name
    restartSide(idx, paneCfg(agentId, state!), (carried, from) => (carried ? t('Agente: {name}. Ele recebe o resumo do que {from} fez aqui.', { name, from }) : t('Agente: {name}. Nova sessão.', { name })))
    if (connection) runDetect(connection.id, [agentId])
  }
  // Branch separada: cada lado pode trabalhar num git worktree próprio, sem desfazer o que o outro mexe.
  const useBranch = async (idx: 0 | 1) => {
    if (!conv || !connection) return
    const slug = conv.title.normalize('NFD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 30) || 'conversa'
    const branch = `volitt/${slug}-${'ab'[idx]}-${uid().slice(0, 4)}`
    toast('Criando a branch…')
    const r = await api.gitWorktree(connection, conv.path, branch)
    if (!r.ok || !r.path) return toast(r.error ?? t('Não deu para criar a branch.'))
    restartSide(idx, { cwd: r.path, branch }, () => t('Lado {side} agora trabalha na branch {branch}, em {path}.', { side: 'AB'[idx], branch, path: r.path }),
      t('Este lado passou a trabalhar no git worktree da branch {branch} ({path}); a sessão anterior ficou na pasta principal.', { branch, path: r.path }))
  }
  const leaveBranch = (idx: 0 | 1) => {
    const b = conv?.panes[idx].branch
    restartSide(idx, { cwd: undefined, branch: undefined }, () => t('Lado {side} voltou à pasta principal. A branch {branch} continua no git.', { side: 'AB'[idx], branch: b }),
      t('Este lado voltou à pasta principal do projeto; antes trabalhava na branch {branch}.', { branch: b }))
  }
  /** now = interromper o que está rodando e mandar já (Ctrl+Enter); sem isso, com o agente ocupado, a mensagem entra na fila. */
  const send = (text: string, files: string[], now = false) => {
    if (!conv) return
    if (conv.target === 'team') {
      // Equipe em andamento: a mensagem vai para a coordenadora e entra no próximo passo dela, sem parar ninguém.
      if (teamRun) engine.send(conv.id, conv.coordinator, text, { attachments: files, share: true })
      else engine.runTeam(conv.id, text, files)
    } else engine.send(conv.id, conv.target, text, { attachments: files, share: true })
    // Ctrl+Enter interrompe só fora da Equipe: na Equipe a mensagem sempre espera o passo atual.
    if (now && busy && conv.target !== 'team') engine.stop(conv.id)
  }
  const toggleTheme = () => update((s) => ({ ...s, settings: { ...s.settings, theme: resolved === 'dark' ? 'light' : 'dark' } }))
  const toggleSidebar = () => update((s) => ({ ...s, settings: { ...s.settings, sidebarOpen: !s.settings.sidebarOpen } }))

  const command = (cmd: string, arg?: string) => {
    if (!conv) return
    switch (cmd) {
      case 'equipe': return setTarget('team')
      case 'a': return setTarget(0)
      case 'b': return setTarget(1)
      case 'revisao':
        if (teamRun) return toast('Espere a equipe terminar.')
        update((s) => mapConv(s, conv.id, (c) => ({ ...c, autoReview: c.autoReview === false ? undefined : false })))
        return toast(conv.autoReview === false ? t('Revisão automática ligada.') : t('Revisão automática desligada: você confere.'))
      case 'trocar':
        if (teamRun) return toast('Espere a equipe terminar.')
        update((s) => mapConv(s, conv.id, (c) => ({ ...c, coordinator: (1 - c.coordinator) as 0 | 1 })))
        return toast('Papéis trocados.')
      case 'sessao': {
        const idx = conv.target === 'team' ? focusSide : conv.target
        update((s) => mapPane(s, conv.id, idx, (p) => ({ ...p, sessionId: undefined, sessionKey: undefined })))
        return engine.appMsg(conv.id, idx, [{ k: 'text', text: t('Sessão reiniciada.') }])
      }
      case 'nova': return goHome()
      case 'terminal': return openInTerminal(conv.target === 'team' ? focusSide : conv.target)
      case 'previa': {
        if (!arg?.trim()) return toast('Use /previa e o endereço.')
        return openPreview(conv.id, arg)
      }
      case 'config': return setSettings('aparencia')
      case 'tema': return toggleTheme()
      case 'atalhos': return setSettings('atalhos')
    }
  }

  // ---------- Atalhos globais ----------
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'n') { e.preventDefault(); goHome() }
      else if (k === 'b') { e.preventDefault(); toggleSidebar() }
      else if (k === ',') { e.preventDefault(); setSettings('aparencia') }
      else if (k === 'k') { e.preventDefault(); if (!stateRef.current?.settings.sidebarOpen) toggleSidebar(); setTimeout(() => searchRef.current?.focus(), 50) }
      else if (k === '1' || k === '2' || k === '3') { e.preventDefault(); setTarget(k === '3' ? 'team' : (Number(k) - 1) as 0 | 1); composer.current?.focus() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  // ---------- Largura das barras (arrastando a borda, sem marca visual) ----------
  const dragWidth = (e: React.MouseEvent, key: 'sidebarWidth' | 'activityWidth', dir: 1 | -1, min: number, max: number) => {
    e.preventDefault()
    const x0 = e.clientX, w0 = stateRef.current!.settings[key]
    document.body.classList.add('resizing')
    // Botão já solto (o mouseup pode ter ido para a página da prévia): encerra o arraste.
    const move = (ev: MouseEvent) => { if (ev.buttons === 0) return up(); const w = Math.round(Math.min(max, Math.max(min, w0 + dir * (ev.clientX - x0)))); update((s) => ({ ...s, settings: { ...s.settings, [key]: w } })) }
    const up = () => { document.body.classList.remove('resizing'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // ---------- Divisória ajustável ----------
  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    setDragging(true)
    const rect = panesRef.current!.getBoundingClientRect()
    const move = (ev: MouseEvent) => {
      const split = Math.min(0.75, Math.max(0.25, (ev.clientX - rect.left) / rect.width))
      update((s) => ({ ...s, settings: { ...s.settings, split } }))
    }
    const up = () => { setDragging(false); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  if (!state) return <div className="app" />

  const narrow = width < NARROW
  const agentOf = (i: 0 | 1) => conv && state.agents.find((a) => a.id === conv.panes[i].agentId)
  const peerName = (i: 0 | 1) => (from?: string) => from ?? agentOf((1 - i) as 0 | 1)?.name ?? t('outro agente')
  // Cartão da tarefa: confirmar, rodar ou configurar o teste do projeto desta conversa.
  const taskActions: TaskActions | undefined = conv && {
    hasCheck: !!profile?.checkAuthId && !!readCheckConfig(profile).config.command && !readCheckConfig(profile).problems.length,
    canAutoCheck: !!profile && connection?.kind === 'local' && api.platform === 'win32',
    running: engine.laterChecks, busy: !!teamRun,
    onConfirm: (taskId, revision) => engine.confirm(conv.id, taskId, revision),
    onRunCheck: (taskId, extend) => { engine.runTaskCheck(conv.id, taskId, extend) },
    // Revalidação de POST-001: o teste de cada tarefa é o comando que ela exige (autorização desse comando); o comando
    // que o projeto usa agora, se for outro, só entra por decisão registrada na tarefa.
    checkFor: (task) => { const c = taskCheckAuth(task, profile); return { hasCheck: !!c.command && !!c.authId, adopt: c.other?.command } },
    onAdopt: (taskId) => engine.adoptCheck(conv.id, taskId),
    onReconcile: (taskId) => engine.reconcileTask(conv.id, taskId),
    rechecking: engine.rechecking,
    onConfigure: () => { if (profile) setProjDlg({ profile }) },
    // Segunda opinião (E5 · T22): a coordenadora desta conversa, só com modo só leitura conferido pela matriz.
    reviewer: coordRead?.key === readKey ? coordRead.access : undefined,
    opinions: engine.opinions,
    onOpinion: (taskId, extend) => engine.askOpinion(conv.id, taskId, extend),
    // Mais uma rodada com os achados escolhidos (E5 · T21): o ciclo aparece no banner da Equipe, como uma tarefa.
    onExtend: (taskId, chosen) => { engine.continueTask(conv.id, taskId, chosen) }
  }
  const renderPane = (i: 0 | 1, style?: React.CSSProperties) => conv && (
    <ChatPane key={`${conv.id}-${i}`} idx={i} pane={conv.panes[i]} agent={agentOf(i)} agents={state.agents}
      detection={connection && detections[detectKey(connection.id, conv.panes[i].agentId)]}
      runtime={engine.runtime[paneKey(conv.id, i)]} focused={!narrow && conv.target === i}
      role={conv.target === 'team' || teamRun ? (conv.coordinator === i ? 'coord' : 'impl') : null}
      showThinking={state.settings.showThinking} peerName={peerName(i)}
      onFocus={() => { setFocusSide(i); if (conv.target !== 'team' && conv.target !== i) setTarget(i) }}
      onAgent={(id) => changeAgent(i, id)} onBranch={conv.scratch ? undefined : () => (conv.panes[i].cwd ? leaveBranch(i) : useBranch(i))} onCompact={() => engine.send(conv.id, i, '/compact', { userText: '/compact' })} onAnswer={(msgId, part, allow) => engine.answer(conv.id, i, msgId, part, allow)}
      onOpenSettings={() => setSettings('agentes')} onLogin={() => { const a = agentOf(i); if (connection && a) loginAgent(connection, a) }} onSwapRoles={() => command('trocar')} onTerminal={() => openInTerminal(i)}
      tasks={conv.tasks} taskActions={taskActions} style={style} />
  )
  const split = state.settings.split
  // Prévia em tela cheia (só com abas abertas) e painel nunca maior que o espaço que sobra para os chats.
  const full = !!conv && state.settings.previewFull && previewTabsOf(conv).length > 0
  const activityWidth = Math.min(state.settings.activityWidth, Math.max(240, width - (state.settings.sidebarOpen ? state.settings.sidebarWidth : 0) - 460))
  // Etapas da tarefa em andamento (E5): sem revisão automática não há coordenação nem revisão; na retomada depois da
  // recarga, só a reconexão. A rodada máxima conta as rodadas a mais que a pessoa pediu.
  const runTask = conv?.tasks ? [...conv.tasks].reverse().find((x) => x.state === 'running') : undefined
  const soloRun = runTask ? runTask.mode === 'solo' || !!runTask.noReviewer : conv?.autoReview === false
  const phases = teamRun?.phase === 'Reconectando' ? ['Reconectando'] : soloRun ? ['Implementando', 'Testando'] : ['Coordenando', 'Implementando', 'Testando', 'Revisando']
  const maxRounds = runTask ? roundsAllowed(runTask) : profile?.maxRounds ?? 3

  return (
    <div className="app" key={lang}>
      <Sidebar ref={searchRef} state={state} open={state.settings.sidebarOpen} running={running} resolvedTheme={resolved}
        onSelect={(id) => update((s) => ({ ...s, activeId: id }))} onNew={goHome}
        onNewProject={() => setProjDlg({})} onEditProject={(p) => setProjDlg({ profile: p })}
        onDeleteProject={(id) => { update((s) => ({ ...s, profiles: s.profiles.filter((x) => x.id !== id) })); toast('Projeto excluído.') }}
        onRename={(id, title) => update((s) => mapConv(s, id, (c) => ({ ...c, title })))}
        onPin={(id, pinned) => update((s) => mapConv(s, id, (c) => ({ ...c, pinned })))}
        onMove={(id, profileId) => update((s) => ({ ...mapConv(s, id, (c) => ({ ...c, profileId })), profiles: s.profiles.map((p) => ({ ...p, memory: p.memory?.filter((m) => m.convId !== id) })) }))}
        onDelete={(id) => { engine.stop(id); update((s) => ({ ...s, conversations: s.conversations.filter((c) => c.id !== id), activeId: s.activeId === id ? undefined : s.activeId, profiles: s.profiles.map((p) => ({ ...p, memory: p.memory?.filter((m) => m.convId !== id) })) })); toast('Conversa excluída.') }}
        onArchive={(id, archived) => { update((s) => ({ ...mapConv(s, id, (c) => ({ ...c, archived })), activeId: archived && s.activeId === id ? undefined : s.activeId })); toast(archived ? t('Conversa arquivada.') : t('Conversa restaurada.')) }}
        onSettings={() => setSettings('geral')} onToggle={toggleSidebar} onTheme={toggleTheme}
        width={state.settings.sidebarWidth} onResizeStart={(e) => dragWidth(e, 'sidebarWidth', 1, 220, 480)} />

      <main className="main">
        <header className={`topbar ${conv ? "" : "bare"}`}>
          {!state.settings.sidebarOpen && <>
            <button className="icon-btn" onClick={toggleSidebar} title={t('Mostrar barra (Ctrl+B)')} aria-label={t('Mostrar barra lateral')}><PanelLeftOpen size={17} /></button>
            <Logo size={18} />
          </>}
          {conv && <>
            <input className="conv-title" value={conv.title} aria-label={t('Título da conversa')}
              onChange={(e) => { const v = e.target.value; update((s) => mapConv(s, conv.id, (c) => ({ ...c, title: v }))) }}
              onBlur={(e) => { if (!e.target.value.trim()) update((s) => mapConv(s, conv.id, (c) => ({ ...c, title: t('Sem título') }))) }}
              onKeyDown={(e) => { if (e.key === 'Enter') composer.current?.focus() }} />
            <span className="chip" title={conv.path}>
              {connection?.kind === 'ssh' ? <Server size={13} /> : <Folder size={13} />}
              <span className="path">{conv.scratch ? t('Sem projeto') : conv.path}</span>
              {connection?.kind === 'ssh' && <span className="muted">· {connection.name}</span>}
            </span>
            {profile && <span className="chip"><FolderKanban size={13} />{profile.name}</span>}
          </>}
          <span className="spacer" />
          {conv && <button className={`icon-btn ${state.settings.activityOpen ? 'on' : ''}`} title={t('Atividade')} aria-label={t('Atividade')} aria-pressed={state.settings.activityOpen}
            onClick={() => update((s) => ({ ...s, settings: { ...s.settings, activityOpen: !s.settings.activityOpen } }))}><PanelRight size={17} /></button>}
        </header>

        <div className={`main-row ${full ? 'full' : ''}`}>
        <div className="main-col">
        {conv && teamRun && (
          <div className="team-banner" role="status">
            <Users size={14} />
            <span className="steps">{phases.filter((p) => p !== 'Testando' || profile?.testCommand).map((p, i) => <span key={p}>{i > 0 && <ArrowRight size={11} style={{ margin: '0 4px', verticalAlign: -1 }} />}<span className={teamRun.phase === p ? 'on' : ''}>{t(p)}</span></span>)}</span>
            {teamRun.round > 0 && <span className="muted">· {t('rodada {n} de {max}', { n: teamRun.round, max: maxRounds })}</span>}
            <span className="grow" />
            <button className="btn ghost" style={{ height: 26 }} onClick={() => engine.stop(conv.id)}><Square size={11} fill="currentColor" />{t('Cancelar equipe')}</button>
          </div>
        )}

        {!conv ? (
          <Home key={home.n} state={state} preset={home.profileId} onStart={startConv} onNewProject={() => setProjDlg({})} />
        ) : narrow ? (
          <>
            <div className="tabs" role="tablist">
              {([0, 1] as const).map((i) => (
                <button key={i} role="tab" aria-selected={tab === i} className={`tab ${tab === i ? 'on' : ''}`} style={{ ['--side' as any]: sideColor(i) }}
                  onClick={() => { setTab(i); if (conv.target !== 'team') setTarget(i) }}>
                  <span className="dot" style={{ width: 7, height: 7, borderRadius: '50%', background: paneBusy(i) ? sideColor(i) : 'var(--faint)' }} />
                  <b style={{ color: sideColor(i), fontWeight: 650 }}>{'AB'[i]}</b>{agentOf(i)?.name}
                </button>
              ))}
            </div>
            <div className="panes switch-in" key={tab}>{renderPane(tab, { flex: 1 })}</div>
          </>
        ) : (
          <div className="panes switch-in" key={conv.id} ref={panesRef} style={{ cursor: dragging ? 'col-resize' : undefined, userSelect: dragging ? 'none' : undefined }}>
            {renderPane(0, { flex: `${split} 1 0` })}
            <div className={`divider ${dragging ? 'drag' : ''}`} role="separator" aria-orientation="vertical" aria-label={t('Ajustar largura dos chats')} tabIndex={0}
              onMouseDown={startDrag} onDoubleClick={() => update((s) => ({ ...s, settings: { ...s.settings, split: 0.5 } }))}
              onKeyDown={(e) => { const d = e.key === 'ArrowLeft' ? -0.05 : e.key === 'ArrowRight' ? 0.05 : 0; if (d) update((s) => ({ ...s, settings: { ...s.settings, split: Math.min(0.75, Math.max(0.25, s.settings.split + d)) } })) }} />
            {renderPane(1, { flex: `${1 - split} 1 0` })}
            {fly && (
              <span key={fly.id} className="fly" onAnimationEnd={() => setFly(null)}
                style={{ left: `calc(${split * 100}% - 50px)`, ['--from' as any]: sideColor(fly.from), ['--to' as any]: sideColor((1 - fly.from) as 0 | 1),
                  ['--x0' as any]: fly.from === 0 ? '-160px' : '160px', ['--x1' as any]: fly.from === 0 ? '160px' : '-160px' }}>
                <Sparkles size={12} />{fly.label}
              </span>
            )}
          </div>
        )}

        {conv && (
          <Floating on={full} pos={state.settings.floatPos} title={conv.title} onPos={(p) => update((s) => ({ ...s, settings: { ...s.settings, floatPos: p } }))}>
            <Composer ref={composer} state={state} conv={conv} connection={connection} profile={profile} busy={busy} stoppable={stoppable}
              onSend={send} onStop={() => engine.stop(conv.id)} onTarget={setTarget} onPatch={patchPane} onCommand={command} onToast={toast} />
          </Floating>
        )}
        </div>
        {conv && <Activity conv={conv} agents={state.agents} open={state.settings.activityOpen} width={activityWidth} full={full}
          tab={state.settings.rightTab} onTab={(tab) => update((s) => ({ ...s, settings: { ...s.settings, rightTab: tab } }))}
          tabs={previewTabsOf(conv)} active={conv.previewActive ?? 0}
          onTabs={(t, a) => update((s) => mapConv(s, conv.id, (c) => ({ ...c, previewTabs: t, previewActive: a, previewUrl: undefined })))}
          onFull={(on) => update((s) => ({ ...s, settings: { ...s.settings, previewFull: on } }))}
          reloadSignal={preview.edits} onResizeStart={(e) => dragWidth(e, 'activityWidth', -1, 200, 900)} />}
        </div>
      </main>

      {settings && (
        <SettingsModal state={state} update={update} tab={settings} setTab={setSettings} detections={detections} runDetect={runDetect} onLogin={loginAgent}
          onClose={() => { setSettings(null); composer.current?.focus() }} />
      )}
      {projDlg && (
        <ProjectDialog state={state} initial={projDlg.profile} onClose={() => setProjDlg(null)}
          onDelete={(id) => { update((s) => ({ ...s, profiles: s.profiles.filter((x) => x.id !== id) })); setProjDlg(null); toast('Projeto excluído.') }}
          onSave={(p) => {
            const isNew = !state.profiles.some((x) => x.id === p.id)
            update((s) => ({ ...s, profiles: isNew ? [...s.profiles, p] : s.profiles.map((x) => (x.id === p.id ? p : x)) }))
            setProjDlg(null)
            if (isNew) goHome(p)
          }} />
      )}
      <div className="toast-zone" aria-live="polite">{toasts.map((x) => <div key={x.id} className="toast">{x.text}</div>)}</div>
    </div>
  )
}

