import { AlertCircle, Bot, Download, Puzzle, Cog, KeyRound, CheckCircle2, FolderOpen, History, Keyboard, Loader2, Monitor, Palette, Plug, Plus, RefreshCw, Server, Settings as Gear, Trash2, X, XCircle } from 'lucide-react'
import { getLang, t } from '../../shared/i18n'
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import type { AdapterKind, AgentDef, Connection } from '../../shared/types'
import {
  api, detectKey, uid, type AppState, type Detections, type Settings as S
} from './state'
import { Extensions } from './Extensions'
import { ImportTab } from './Import'
import { Avatar, Glyph, Select, fmtAgo } from './ui'
import { useUpdate } from './update'

export type SettingsTab = 'geral' | 'aparencia' | 'conexoes' | 'agentes' | 'extensoes' | 'importar' | 'historico' | 'atalhos'

interface Props {
  state: AppState
  update: (fn: (s: AppState) => AppState) => void
  tab: SettingsTab
  setTab: (t: SettingsTab) => void
  detections: Detections
  runDetect: (connectionId: string, agentIds?: string[]) => void
  onLogin: (c: Connection, a: AgentDef) => void
  onClose: () => void
}

const TABS: { id: SettingsTab; label: string; icon: ReactNode }[] = [
  { id: 'geral', label: 'Geral', icon: <Cog size={15} /> },
  { id: 'aparencia', label: 'Aparência', icon: <Palette size={15} /> },
  { id: 'conexoes', label: 'Conexões', icon: <Plug size={15} /> },
  { id: 'agentes', label: 'Agentes (CLIs)', icon: <Bot size={15} /> },
  { id: 'extensoes', label: 'Extensões', icon: <Puzzle size={15} /> },
  { id: 'importar', label: 'Importar', icon: <Download size={15} /> },
  { id: 'historico', label: 'Histórico', icon: <History size={15} /> },
  { id: 'atalhos', label: 'Atalhos', icon: <Keyboard size={15} /> }
]

export function SettingsModal(p: Props) {
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) p.onClose() }}>
      <div className="modal" role="dialog" aria-modal aria-label={t('Configurações')} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); p.onClose() } }}>
        <nav className="modal-nav">
          <h2>{t('Configurações')}</h2>
          {TABS.map((tab) => <button key={tab.id} className={`nav-item ${p.tab === tab.id ? 'on' : ''}`} onClick={() => p.setTab(tab.id)}>{tab.icon}{t(tab.label)}</button>)}
        </nav>
        <div className="modal-body">
          <div className="modal-head">
            <h3>{t(TABS.find((tab) => tab.id === p.tab)?.label ?? '')}</h3>
            <button className="icon-btn" onClick={p.onClose} aria-label={t('Fechar')} autoFocus><X size={17} /></button>
          </div>
          <div className="modal-content" key={p.tab}>
            {p.tab === 'geral' && <><ProfileTab {...p} /><Updates /></>}
            {p.tab === 'aparencia' && <Appearance {...p} />}
            {p.tab === 'extensoes' && <Extensions state={p.state} detections={p.detections} />}
            {p.tab === 'importar' && <ImportTab state={p.state} update={p.update} />}
            {p.tab === 'conexoes' && <Connections {...p} />}
            {p.tab === 'agentes' && <Agents {...p} />}
            {p.tab === 'historico' && <HistoryTab {...p} />}
            {p.tab === 'atalhos' && <Shortcuts />}
          </div>
        </div>
      </div>
    </div>
  )
}

const setSettings = (p: Props, patch: Partial<S>) => p.update((s) => ({ ...s, settings: { ...s.settings, ...patch } }))

function ProfileTab(p: Props) {
  const st = p.state.settings
  return (
    <div className="section profile-tab">
      <button className="avatar-pick" onClick={async () => { const a = await api.pickAvatar(); if (a) setSettings(p, { userAvatar: a }) }} title={t('Trocar foto')}>
        <Avatar src={st.userAvatar} name={st.userName} size={72} />
      </button>
      <div className="profile-fields">
        <input className="input title-input" value={st.userName} placeholder={t('Seu nome')} onChange={(e) => setSettings(p, { userName: e.target.value })} />
        <div className="inline">
          <button className="btn" onClick={async () => { const a = await api.pickAvatar(); if (a) setSettings(p, { userAvatar: a }) }}>{t('Trocar foto')}</button>
          {st.userAvatar && <button className="btn ghost" onClick={() => setSettings(p, { userAvatar: '' })}>{t('Remover')}</button>}
        </div>
      </div>
    </div>
  )
}

function Appearance(p: Props) {
  const st = p.state.settings
  const themes = [
    { id: 'system', label: t('Sistema'), colors: ['#f6f3f1', '#16100f'] },
    { id: 'light', label: t('Claro'), colors: ['#f6f3f1', '#ffffff'] },
    { id: 'dark', label: t('Escuro'), colors: ['#16100f', '#231a18'] }
  ] as const
  const skin = st.skin ?? 'moderno'
  return (
    <>
      <div className="section">
        <h4>{t('Estilo')}</h4>
        <div className="theme-cards">
          <button className={`theme-card ${skin === 'moderno' ? 'on' : ''}`} onClick={() => setSettings(p, { skin: 'moderno' })}>
            <div className="pv"><i style={{ background: '#16100f' }} /><i style={{ background: '#231a18' }} /><i style={{ flex: '0 0 10px', background: 'linear-gradient(#E60000 50%, #800000 50%)' }} /></div>
            {t('Moderno')}
          </button>
          <button className={`theme-card ${skin === 'legado' ? 'on' : ''}`} onClick={() => setSettings(p, { skin: 'legado' })}>
            <div className="pv" style={{ flexDirection: 'column', background: '#333' }}>
              <i style={{ flex: '0 0 12px', background: 'linear-gradient(90deg, #0a246a, #3a6ea5)' }} />
              <i style={{ margin: 6, background: '#141414', boxShadow: 'inset 1px 1px #000, inset -1px -1px #6e6e6e' }} />
            </div>
            {t('Legado')}
          </button>
        </div>
      </div>
      <div className="section">
        <h4>{t('Tema')}</h4>
        <div className="theme-cards">
          {themes.map((th) => (
            <button key={th.id} className={`theme-card ${st.theme === th.id ? 'on' : ''}`} onClick={() => setSettings(p, { theme: th.id })}>
              <div className="pv">{th.colors.map((c, i) => <i key={i} style={{ background: c }} />)}<i style={{ flex: '0 0 10px', background: 'linear-gradient(#E60000 50%, #800000 50%)' }} /></div>
              {th.label}
            </button>
          ))}
        </div>
      </div>
      <div className="section">
        <h4>{t('Idioma')}</h4>
        <div className="seg size-seg" role="radiogroup" aria-label={t('Idioma')}>
          {([['pt', 'Português'], ['en', 'English']] as const).map(([id, l]) => (
            <button key={id} role="radio" aria-checked={getLang() === id} className={getLang() === id ? 'on' : ''} onClick={() => setSettings(p, { lang: id })}>{l}</button>
          ))}
        </div>
      </div>
      <div className="section">
        <h4>{t('Tamanho do texto')}</h4>
        <div className="seg size-seg" role="radiogroup" aria-label={t('Tamanho do texto')}>
          {([[13, t('Pequeno')], [14, t('Normal')], [15, t('Grande')], [16, t('Maior')]] as const).map(([n, l]) => (
            <button key={n} role="radio" aria-checked={st.fontSize === n} className={st.fontSize === n ? 'on' : ''} onClick={() => setSettings(p, { fontSize: n })}>{l}</button>
          ))}
        </div>
      </div>
      <div className="section">
        <h4>{t('Janela')}</h4>
        <label className="inline" style={{ cursor: 'pointer', fontSize: 13 }}>
          <button className={`toggle ${st.closeToTray ? 'on' : ''}`} role="switch" aria-checked={st.closeToTray} onClick={() => setSettings(p, { closeToTray: !st.closeToTray })} />
          {t('Ao fechar, manter na bandeja')}
        </label>
        <label className="inline" style={{ cursor: 'pointer', fontSize: 13, marginTop: 10 }}>
          <button className={`toggle ${st.autoStart ? 'on' : ''}`} role="switch" aria-checked={st.autoStart} onClick={() => setSettings(p, { autoStart: !st.autoStart })} />
          {t('Iniciar com o Windows')}
        </label>
      </div>
    </>
  )
}
/** Procurar e instalar atualizações (só no app instalado). */
function Updates() {
  const u = useUpdate()
  const [version, setVersion] = useState('')
  const [sig, setSig] = useState<Awaited<ReturnType<typeof api.appSignature>> | null>(null)
  useEffect(() => { api.appVersion().then(setVersion); api.appSignature().then(setSig).catch(() => setSig(null)) }, [])
  const busy = u.state === 'checking' || u.state === 'downloading' || u.state === 'verifying'
  const msg = {
    idle: '', unsupported: t('Disponível só no app instalado.'), checking: t('Procurando…'),
    none: t('Você está na versão mais recente.'), downloading: t('Baixando a atualização…'),
    verifying: t('Conferindo a assinatura da versão nova…'),
    ready: (u.version ? t('Versão {v} pronta para instalar.', { v: u.version }) : t('Atualização pronta para instalar.')) + (u.signature ? ` ${t('Assinada por: {who}.', { who: u.signature })}` : ''),
    blocked: `${t('Atualização recusada: {motivo}', { motivo: u.error ?? '' })} ${u.quarantined ? t('A versão baixada foi posta de lado; nada foi apagado.') : t('Instale pelo instalador oficial para continuar recebendo atualizações.')}`,
    error: t('Não deu para procurar: {error}', { error: u.error ?? '' })
  }[u.state]
  // Assinatura do executável em uso: mostra o que o Windows conferiu, sem cor como único sinal.
  const sigText = !sig ? '' : !sig.packaged ? t('versão de desenvolvimento (sem assinatura)')
    : sig.status === 'valid' ? t('válida, de {who}', { who: sig.identity ?? '?' })
    : sig.status === 'unsigned' ? t('sem assinatura') : sig.status === 'invalid' ? t('inválida') : t('não conferida')
  return (
    <div className="section">
      <h4>{t('Atualizações')}</h4>
      <p className="desc">{t('Versão instalada: {v}', { v: version })}{sigText && <> · {t('Assinatura: {estado}', { estado: sigText })}</>}</p>
      <div className="inline" style={{ marginTop: 8 }}>
        {u.state === 'ready' || u.state === 'downloading'
          ? <button className="btn primary" onClick={() => api.installUpdate()} disabled={u.state !== 'ready'}>
              {u.state !== 'ready' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}{t('Atualizar e reiniciar')}</button>
          : <button className="btn" onClick={() => api.checkUpdates()} disabled={busy || u.state === 'unsupported'}>
              {busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}{t('Procurar atualizações')}</button>}
        {msg && <span role={u.state === 'blocked' || u.state === 'error' ? 'alert' : undefined} style={{ fontSize: 12.5, color: u.state === 'error' || u.state === 'blocked' ? 'var(--err)' : 'var(--muted)' }}>{msg}</span>}
      </div>
    </div>
  )
}

// ---------- Conexões ----------

function Connections(p: Props) {
  const ssh = p.state.connections.filter((c) => c.kind === 'ssh')
  const add = () => p.update((s) => ({ ...s, connections: [...s.connections, { id: uid(), name: t('Minha VPS'), kind: 'ssh', host: '', port: 22, user: '', auth: 'key', keyPath: '' }] }))
  return (
    <>
      <div className="section">
        <h4>{t('Onde os CLIs rodam')}</h4>
        <div className="card"><div className="card-head"><Monitor size={18} className="muted" /><div className="t"><b>{t('Este computador')}</b><span>{t('Local')}</span></div></div></div>
        {ssh.map((c) => <SshCard key={c.id} c={c} {...p} />)}
        <button className="btn" onClick={add}><Plus size={15} />{t('Adicionar conexão SSH')}</button>
      </div>
    </>
  )
}

function SshCard(p: Props & { c: Connection }) {
  const { c } = p
  const [test, setTest] = useState<{ busy?: boolean; ok?: boolean; msg?: string; mismatch?: boolean } | null>(null)
  const [pw, setPw] = useState('')
  const set = (patch: Partial<Connection>) => p.update((s) => ({ ...s, connections: s.connections.map((x) => (x.id === c.id ? { ...x, ...patch } : x)) }))
  const inUse = p.state.conversations.filter((x) => x.connectionId === c.id).length
  const run = async () => {
    setTest({ busy: true })
    let conn = c
    if (c.auth === 'password' && pw) {
      const enc = await api.encrypt(pw)
      if (!enc) return setTest({ ok: false, msg: t('Não deu para guardar a senha. Use uma chave SSH.') })
      conn = { ...c, passwordEnc: enc }; set({ passwordEnc: enc }); setPw('')
    }
    // A identidade do servidor é conferida no processo principal (primeira conexão pede confirmação lá).
    const r = await api.sshTest(conn).catch((e) => ({ ok: false as const, error: String(e?.message ?? e), info: undefined, fingerprint: undefined, hostKey: undefined }))
    if (r.ok && r.fingerprint && c.hostFingerprint !== r.fingerprint) set({ hostFingerprint: r.fingerprint })
    setTest({ ok: r.ok, msg: r.ok ? t('Conectado: {info}', { info: r.info ?? '' }) : r.error, mismatch: r.hostKey === 'mismatch' })
    if (r.ok) p.runDetect(c.id)
  }
  /** Troca de chave do servidor: o main confirma com a pessoa e esquece só este destino. */
  const forget = async () => {
    const r = await api.sshForget(c).catch(() => ({ ok: false, removed: false }))
    if (!r.ok) return
    set({ hostFingerprint: undefined })
    setTest({ ok: true, msg: t('Identidade esquecida. Teste a conexão para conferir a nova impressão digital.') })
  }
  return (
    <div className="card">
      <div className="card-head">
        <Server size={18} className="muted" />
        <div className="t"><b>{c.name || t('Conexão SSH')}</b><span>{c.user && c.host ? `${c.user}@${c.host}:${c.port || 22}` : t('Preencha o endereço')}{inUse ? ` · ${inUse} conversa(s)` : ''}</span></div>
        <button className="icon-btn" title={inUse ? t('Em uso por conversas') : t('Remover')} disabled={!!inUse} aria-label={t('Remover conexão')}
          onClick={() => p.update((s) => ({ ...s, connections: s.connections.filter((x) => x.id !== c.id) }))}><Trash2 size={15} /></button>
      </div>
      <div style={{ marginTop: 12 }}>
        <div className="row3">
          <label className="field"><span>{t('Nome')}</span><input className="input" value={c.name} onChange={(e) => set({ name: e.target.value })} /></label>
          <label className="field"><span>{t('Usuário')}</span><input className="input" value={c.user ?? ''} placeholder={t('do ~/.ssh/config')} onChange={(e) => set({ user: e.target.value.trim() })} /></label>
          <label className="field"><span>{t('Porta')}</span><input className="input" type="number" value={c.port ?? 22} onChange={(e) => set({ port: Number(e.target.value) || 22 })} /></label>
        </div>
        <label className="field"><span>{t('Host ou IP')}</span><input className="input" value={c.host ?? ''} placeholder={t('IP, endereço ou apelido do ~/.ssh/config')} onChange={(e) => set({ host: e.target.value.trim(), hostFingerprint: undefined })} /></label>
        <div className="row2">
          <label className="field"><span>{t('Autenticação')}</span>
            <Select value={c.auth ?? 'key'} onChange={(v) => set({ auth: v as Connection['auth'] })}
              options={[{ id: 'key', label: t('Chave privada') }, { id: 'agent', label: t('Agente SSH do Windows') }, { id: 'password', label: t('Senha') }]} /></label>
          {c.auth === 'key' && (
            <label className="field"><span>{t('Arquivo da chave')}</span>
              <div className="inline"><input className="input" value={c.keyPath ?? ''} placeholder="~/.ssh/id_ed25519" onChange={(e) => set({ keyPath: e.target.value })} />
                <button className="btn" onClick={async () => { const k = await api.pickKey(); if (k) set({ keyPath: k }) }}><FolderOpen size={14} /></button></div></label>
          )}
          {c.auth === 'password' && (
            <label className="field"><span>Senha {c.passwordEnc && <span className="muted">(guardada, cifrada)</span>}</span>
              <input className="input" type="password" value={pw} placeholder={c.passwordEnc ? t('••••••• (mantida)') : t('Senha do usuário')} onChange={(e) => setPw(e.target.value)} /></label>
          )}
          {c.auth === 'agent' && <div className="field"><span>&nbsp;</span><small>{t('Chaves do')} <span className="mono">ssh-add</span>.</small></div>}
        </div>
        {c.hostFingerprint && (
          <div className="field"><span>{t('Chave do servidor (confirmada na primeira conexão)')}</span>
            <div className="inline"><span className="mono muted" style={{ fontSize: 12, wordBreak: 'break-all', flex: 1 }}>{c.hostFingerprint}</span>
              <button className="btn ghost" onClick={forget} title={t('Use só se você reinstalou o servidor')}>{t('Esquecer')}</button></div></div>
        )}
        <div className="inline" style={{ marginTop: 4 }}>
          <button className="btn primary" onClick={run} disabled={test?.busy || !c.host}>{test?.busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}{t('Testar conexão')}</button>
          {test && !test.busy && <span style={{ fontSize: 12.5, color: test.ok ? 'var(--ok)' : 'var(--err)', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            {test.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}{test.msg}</span>}
          {test?.mismatch && <button className="btn ghost" onClick={forget}>{t('Esquecer a identidade salva')}</button>}
        </div>
      </div>
    </div>
  )
}

// ---------- Agentes ----------

const KIND_LABEL: Record<AdapterKind, string> = { claude: 'Claude CLI', codex: 'Codex', gemini: 'Gemini CLI', acp: 'Protocolo ACP', plain: 'Texto simples' }

function Agents(p: Props) {
  const [connId, setConnId] = useState('local')
  const conn = p.state.connections.find((c) => c.id === connId) ?? p.state.connections[0]
  useEffect(() => {
    const missing = p.state.agents.filter((a) => !p.detections[detectKey(conn.id, a.id)]).map((a) => a.id)
    if (missing.length) p.runDetect(conn.id, missing)
  }, [conn.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const add = () => p.update((s) => ({ ...s, agents: [...s.agents, { id: uid(), name: t('Novo agente'), kind: 'acp', command: '', args: [] }] }))
  return (
    <>
      <div className="section">
        <h4>{t('Diagnóstico')}</h4>
        <div className="inline" style={{ maxWidth: 460 }}>
          <Select value={conn.id} onChange={setConnId} options={connOptions(p.state)} label="Conexão" />
          <button className="btn" onClick={() => p.runDetect(conn.id)}><RefreshCw size={14} />{t('Verificar de novo')}</button>
        </div>
      </div>
      {p.state.agents.map((a) => <AgentCard key={a.id} a={a} conn={conn} {...p} />)}
      <div className="section">
        <button className="btn" onClick={add}><Plus size={15} />{t('Adicionar outro CLI')}</button>
        <p className="desc" style={{ marginTop: 10 }}>{t('Use')} <b>{t('Protocolo ACP')}</b> ({t('ex.:')} <span className="mono">agy acp</span>) {t('ou')} <b>{t('Texto simples')}</b>.</p>
      </div>
    </>
  )
}

function AgentCard(p: Props & { a: AgentDef; conn: Connection }) {
  const { a, conn } = p
  const d = p.detections[detectKey(conn.id, a.id)]
  const [edit, setEdit] = useState(!a.command) // agente recém-adicionado já abre para preencher
  const set = (patch: Partial<AgentDef>) => p.update((s) => ({ ...s, agents: s.agents.map((x) => (x.id === a.id ? { ...x, ...patch } : x)) }))
  const inUse = p.state.conversations.some((c) => c.panes.some((pn) => pn.agentId === a.id))
  return (
    <div className="card">
      <div className="card-head">
        <Glyph kind={a.kind} name={a.name} />
        <div className="t"><b>{a.name}</b><span className="mono">{[a.command, ...a.args].join(' ') || t('sem comando')}</span></div>
        {d === 'loading' ? <Loader2 size={14} className="spin muted" />
          : d ? <span className={`state-dot ${d.found ? 'ok' : 'bad'}`} title={d.found ? t('Encontrado') : t('Não encontrado')} /> : null}
        {d && d !== 'loading' && d.found && d.login?.ok !== true && <button className="btn sm-btn" onClick={() => p.onLogin(conn, a)}><KeyRound size={13} />{t('Entrar')}</button>}
        <button className={`icon-btn sm ${edit ? 'on' : ''}`} title={t('Configurar')} aria-label={t('Configurar agente')} aria-expanded={edit} onClick={() => setEdit(!edit)}><Gear size={14} /></button>
        {!a.builtin && <button className="icon-btn" disabled={inUse} title={inUse ? t('Em uso por conversas') : t('Remover')} aria-label={t('Remover agente')}
          onClick={() => p.update((s) => ({ ...s, agents: s.agents.filter((x) => x.id !== a.id) }))}><Trash2 size={15} /></button>}
      </div>
      {d && d !== 'loading' && (
        <div className="diag">
          <div className="ln">{d.found ? <span>{d.version || t('Encontrado')}</span> : <span className="bad-text">{d.error ?? t('Não encontrado')}</span>}</div>
          {!d.found && d.hint && <div className="fix">{d.hint}</div>}
          {d.login && <div className="ln"><span className={d.login.ok === false ? 'bad-text' : ''}>{d.login.label}</span></div>}
        </div>
      )}
      <div className={`agent-edit-wrap ${edit ? 'open' : ''}`} inert={edit ? undefined : true}>
        <div className="agent-edit">
          <div className="row2">
            <label className="field"><span>{t('Nome')}</span><input className="input" value={a.name} onChange={(e) => set({ name: e.target.value })} /></label>
            <label className="field"><span>{t('Integração')}</span>
              <Select value={a.kind} disabled={a.builtin} onChange={(v) => set({ kind: v as AdapterKind })}
                options={Object.entries(KIND_LABEL).map(([id, label]) => ({ id, label: t(label) }))} /></label>
          </div>
          <div className="row2">
            <label className="field"><span>{t('Comando')}</span><input className="input mono" value={a.command} placeholder={t('nome no PATH ou caminho completo')} onChange={(e) => set({ command: e.target.value.trim() })} />
              </label>
            <label className="field"><span>{t('Argumentos fixos')}</span><input className="input mono" value={a.args.join(' ')} placeholder={t('ex.: acp')} onChange={(e) => set({ args: e.target.value.split(' ').filter(Boolean) })} /></label>
          </div>
          <button className="btn" onClick={() => p.runDetect(conn.id, [a.id])}><RefreshCw size={14} />{t('Verificar')}</button>
          {d && d !== 'loading' && d.found && <button className="btn ghost" onClick={() => p.onLogin(conn, a)}><KeyRound size={14} />{t('Entrar com outra conta')}</button>}
        </div>
      </div>
    </div>
  )
}

// ---------- Histórico ----------

/** Número com uma casa no formato do idioma (7,3 em português; 7.3 em inglês). */
const num = (x: number) => x.toLocaleString(getLang() === 'en' ? 'en-US' : 'pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })
const size = (b: number) => (b >= 1048576 ? `${num(b / 1048576)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

/**
 * Arquivo do histórico e anexos (E7 · T29): quanto ocupa, quanto tempo cada gravação segura o app (p50/p95), as cópias
 * guardadas e como ele abriu. Anexos aparecem por estado, em texto; só os sem uso podem ir para a Lixeira, com confirmação.
 */
function DataPanel() {
  const [st, setSt] = useState<Awaited<ReturnType<typeof api.storeStats>> | null>(null)
  const [media, setMedia] = useState<Awaited<ReturnType<typeof api.mediaScan>> | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = () => { api.storeStats().then(setSt).catch(() => setSt(null)); api.mediaScan().then(setMedia).catch(() => setMedia(null)) }
  useEffect(refresh, [])
  const clean = async () => {
    setBusy(true)
    try {
      const r = await api.mediaClean()
      setNote(r.canceled ? t('Nada foi movido.') : [
        t('{n} anexo(s) na Lixeira.', { n: r.moved }),
        r.kept ? t('{n} passou a ser usado e ficou.', { n: r.kept }) : '',
        r.failed ? t('{n} não deu para mover.', { n: r.failed }) : ''
      ].filter(Boolean).join(' '))
    } finally { setBusy(false); refresh() }
  }
  const load = st?.load
  const loadNote = !load ? '' : [
    load.corruptKept && t('O histórico estava ilegível nesta abertura e ficou guardado em {file}.', { file: load.corruptKept }),
    load.source === 'bak' && t('Esta sessão abriu a cópia de segurança da gravação anterior.'),
    load.newerFormat && t('Os dados vieram de uma versão mais nova do Volitt (formato {n}).', { n: load.newerFormat })
  ].filter(Boolean).join(' ')
  const tot = media?.totals
  const rows: [string, { n: number; bytes: number } | undefined, string][] = [
    [t('Em uso'), tot?.em_uso, t('alguma conversa cita o arquivo')],
    [t('Recentes'), tot?.recente, t('menos de um dia; podem estar num rascunho')],
    [t('Sem registro'), tot?.sem_registro, t('de antes deste controle; o Volitt não remove sozinho')],
    [t('Sem uso'), tot?.sem_uso, t('nenhuma conversa cita e têm mais de um dia')]
  ]
  return (
    <>
      <div className="section">
        <h4>{t('Arquivo do histórico')}</h4>
        <p className="desc">
          {st ? (st.count
            ? t('{tamanho} · cada gravação segura o app por {p50} ms (mediana) e {p95} ms (p95), nas últimas {n}.', { tamanho: size(st.bytes), p50: num(st.p50), p95: num(st.p95), n: st.count })
            : t('Ainda sem gravações medidas nesta instalação.')) : ''}
        </p>
        {st && st.backups.length > 0 && <p className="desc">{t('Cópias guardadas: {lista}', { lista: st.backups.map((b) => `${b.name} (${size(b.bytes)})`).join(', ') })}</p>}
        {loadNote && <p className="desc" role="status"><AlertCircle size={14} style={{ verticalAlign: -2 }} /> {loadNote}</p>}
        <button className="btn" onClick={() => api.revealData('dados')}><FolderOpen size={14} />{t('Abrir pasta de dados')}</button>
      </div>
      <div className="section">
        <h4>{t('Anexos')}</h4>
        <p className="desc">{t('Prints colados no chat ficam numa pasta do Volitt. Só saem por pedido seu, vão para a Lixeira e nunca se alguma conversa os usa.')}</p>
        {tot && <ul className="desc" style={{ margin: '4px 0 8px', paddingLeft: 18 }}>
          {rows.map(([label, v, hint]) => <li key={label}><b>{label}</b>: {t('{n} arquivo(s), {tamanho}', { n: v?.n ?? 0, tamanho: size(v?.bytes ?? 0) })} · {hint}</li>)}
        </ul>}
        <div className="inline">
          <button className="btn" disabled={busy || !tot?.sem_uso.n} onClick={clean}><Trash2 size={14} />{t('Mover {n} sem uso para a Lixeira', { n: tot?.sem_uso.n ?? 0 })}</button>
          <button className="btn ghost" onClick={() => api.revealData('anexos')}><FolderOpen size={14} />{t('Abrir pasta de anexos')}</button>
        </div>
        {note && <p className="desc" role="status">{note}</p>}
      </div>
    </>
  )
}

function HistoryTab(p: Props) {
  const all = p.state.conversations
  const archived = all.filter((c) => c.archived)
  const [confirm, setConfirm] = useState(false)
  return (
    <>
      <div className="section">
        <h4>{t('Armazenamento local')}</h4>
        <div className="card"><div className="card-head"><History size={18} className="muted" />
          <div className="t"><b>{t('{n} conversa(s)', { n: all.length })}</b><span>{t('{n} arquivada(s)', { n: archived.length })}{all[0] ? ` · ${t('última atividade {ago}', { ago: fmtAgo(Math.max(...all.map((c) => c.updatedAt))) })}` : ''}</span></div></div></div>
      </div>
      <DataPanel />
      <div className="section">
        <h4>{t('Limpeza')}</h4>
        {!confirm
          ? <button className="btn danger" disabled={!archived.length} onClick={() => setConfirm(true)}><Trash2 size={14} />{t('Excluir {n} arquivada(s)', { n: archived.length })}</button>
          : <div className="inline"><span style={{ fontSize: 13 }}><AlertCircle size={14} style={{ verticalAlign: -2, color: 'var(--err)' }} /> {t('Não dá para desfazer. Confirmar?')}</span>
              <button className="btn danger" onClick={() => { p.update((s) => ({ ...s, conversations: s.conversations.filter((c) => !c.archived) })); setConfirm(false) }}>{t('Excluir')}</button>
              <button className="btn" onClick={() => setConfirm(false)}>{t('Cancelar')}</button></div>}
      </div>
    </>
  )
}

function Shortcuts() {
  const rows: [string, string][] = [
    ['Enviar', 'Enter'], ['Nova linha', 'Shift + Enter'], ['Parar a execução', 'Esc'], ['Comandos', '/'],
    ['Nova conversa', 'Ctrl + N'], ['Recolher barra lateral', 'Ctrl + B'], ['Buscar conversas', 'Ctrl + K'],
    ['Falar com o agente A / B', 'Ctrl + 1 / Ctrl + 2'], ['Modo Equipe', 'Ctrl + 3'], ['Configurações', 'Ctrl + ,'],
    ['Renomear conversa (na lista)', 'F2'], ['Navegar nos menus', '↑ ↓ Enter Esc']
  ]
  return <div className="shortcuts">{rows.map(([a, k]) => <Fragment key={a}><span>{t(a)}</span><span>{k.split(' ').map((x, i) => x === '+' || x === '/' ? <span key={i} className="muted"> {x} </span> : <kbd key={i}>{x}</kbd>)}</span></Fragment>)}</div>
}

export const connName = (c: { id: string; name: string }) => (c.id === 'local' ? t('Este computador') : c.name)
export const connOptions = (s: AppState) => s.connections.map((c) => ({ id: c.id, label: c.kind === 'ssh' ? `SSH · ${c.name}` : connName(c), hint: c.kind === 'ssh' ? c.host : undefined }))
