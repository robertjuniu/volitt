import { ArrowLeftRight, ChevronDown, FolderPlus, Paperclip, X, Loader2, Monitor, Server, Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t } from '../../shared/i18n'
import { connName, connOptions } from './Settings'
import { fileUrl } from './Activity'
import { api, filesFrom, paneCfg, type AppState, type PaneCfg, type Profile } from './state'
import { FolderIcon, Glyph, Logo, OptionList, Popover, SendArrow, sideColor } from './ui'

export interface StartOpts { connectionId: string; path: string; a: PaneCfg; b: PaneCfg; profile?: Profile }
type Menu = 'a' | 'b' | 'folder' | 'conn' | null

/** Tela inicial: a caixa de mensagem já pronta. Enviar cria a conversa com a pasta e os agentes escolhidos. */
export function Home({ state, preset, onStart, onNewProject }: { state: AppState; preset?: string; onNewProject: () => void; onStart: (o: StartOpts, text: string, target: 0 | 1 | 'team', coordinator: 0 | 1, files: string[]) => void }) {
  const last = [...state.conversations].sort((x, y) => y.updatedAt - x.updatedAt)[0]
  const [profileId, setProfileId] = useState(preset ?? '')
  const prof = state.profiles.find((x) => x.id === profileId)
  const [connectionId, setConn] = useState(prof?.connectionId ?? last?.connectionId ?? 'local')
  const [path, setPath] = useState(prof?.path ?? '') // sem projeto: a conversa ganha pasta própria
  const [agents, setAgents] = useState<[string, string]>([prof?.team[0].agentId ?? last?.panes[0].agentId ?? 'claude', prof?.team[1].agentId ?? last?.panes[1].agentId ?? 'gemini'])
  const [target, setTarget] = useState<0 | 1 | 'team'>(0)
  const [coord, setCoord] = useState<0 | 1>(prof?.coordinator ?? 1)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const takeFiles = async (list: FileList) => { const f = await filesFrom(list); if (f.length) setFiles((x) => [...new Set([...x, ...f])]) }
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<Menu>(null)
  const anchors = useRef<Record<string, HTMLElement | null>>({})
  const ta = useRef<HTMLTextAreaElement>(null)
  const conn = state.connections.find((c) => c.id === connectionId) ?? state.connections[0]
  const ssh = conn.kind === 'ssh'

  const applyProfile = (p: Profile) => { setProfileId(p.id); setConn(p.connectionId); setPath(p.path); setAgents([p.team[0].agentId, p.team[1].agentId]); setCoord(p.coordinator) }
  useEffect(() => { const p = state.profiles.find((x) => x.id === preset); if (p) applyProfile(p); ta.current?.focus() }, [preset]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const el = ta.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.4) + 'px' } }, [text])

  const name = (i: 0 | 1) => state.agents.find((a) => a.id === agents[i])
  const projectOpts = [{ id: '', label: t('Sem projeto') }, ...state.profiles.map((p) => ({ id: p.id, label: p.name }))]
  const pickProject = (id: string) => {
    setMenu(null); setMsg('')
    const p = state.profiles.find((x) => x.id === id)
    if (p) applyProfile(p); else { setProfileId(''); setPath('') }
    ta.current?.focus()
  }

  const send = async () => {
    const body = text.trim()
    if (!body || busy) return
    const dir = path.trim()
    if (ssh && dir) {
      setBusy(true)
      const r = await api.sshDirExists(conn, dir).catch((e) => ({ ok: false, error: String(e?.message ?? e) }))
      setBusy(false)
      if (!r.ok) return setMsg(t('Pasta não encontrada na VPS: {error}', { error: r.error || t('verifique a conexão.') }))
    }
    const cfg = (i: 0 | 1) => (prof && prof.team[i].agentId === agents[i] ? prof.team[i] : paneCfg(agents[i], state))
    onStart({ connectionId: conn.id, path: dir, a: cfg(0), b: cfg(1), profile: prof }, body, target, coord, files)
  }

  const open = (m: Exclude<Menu, null>) => ({ ref: (el: HTMLElement | null) => { anchors.current[m] = el }, 'aria-expanded': menu === m, onClick: () => setMenu(menu === m ? null : m) })

  return (
    <div className="home">
      <div className="home-inner">
        <h1 className="home-greet"><Logo size={30} /><span>{prof ? t('Qual o próximo passo de {name}?', { name: prof.name }) : state.settings.userName ? t('Fala {name}! O que manda hoje?', { name: state.settings.userName }) : t('Fala! O que manda hoje?')}</span></h1>
        <div className={`home-box t-${target}`}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); takeFiles(e.clipboardData.files) } }}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
          onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); takeFiles(e.dataTransfer.files) } }}>
          {files.length > 0 && (
            <div className="attachments">
              {files.map((f) => (
                <span className="attach" key={f} title={f}>{/\.(png|jpe?g|gif|webp|bmp)$/i.test(f) ? <img src={fileUrl(f)} alt="" /> : <Paperclip size={12} />}{f.split(/[\\/]/).pop()}
                  <button className="icon-btn sm" aria-label={t('Remover anexo')} onClick={() => setFiles(files.filter((x) => x !== f))}><X size={12} /></button></span>
              ))}
            </div>
          )}
          <textarea ref={ta} rows={2} value={text} placeholder={target === 'team' ? t('Objetivo para a equipe') : t('O que vamos construir hoje?')} aria-label={t('Mensagem')}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
          <div className="bar">
            <div className="seg duo" role="radiogroup" aria-label={t('Destino')}>
              {([0, 1] as const).map((i) => (
                <span key={i} className={`duo-slot ${target === i || target === 'team' ? 'on' : ''}`}>
                  <button role="radio" aria-checked={target === i} onClick={() => setTarget(i)} title={t('Falar com {name}', { name: name(i)?.name })}>
                    <span className="dot" style={{ background: sideColor(i) }} /><Glyph kind={name(i)?.kind} name={name(i)?.name ?? '?'} size={16} />{name(i)?.name ?? agents[i]}
                  </button>
                  <button className="drop" aria-label={t('Trocar agente {side}', { side: 'AB'[i] })} {...open(i === 0 ? 'a' : 'b')}><ChevronDown size={13} /></button>
                </span>
              ))}
              <button role="radio" aria-checked={target === 'team'} className={target === 'team' ? 'on team' : ''} onClick={() => setTarget('team')} title={t('Uma coordena, a outra implementa')}><Users size={13} />{t('Equipe')}</button>
            </div>
            <span className="grow" />
            <button className="send" onClick={send} disabled={!text.trim() || busy} aria-label={t('Enviar (Enter)')} title={t('Enviar (Enter)')}>{busy ? <Loader2 size={15} className="spin" /> : <SendArrow target={target} />}</button>
          </div>
        </div>

        <div className="home-under">
          <button className="ctl" {...open('folder')} title={prof?.path}><FolderIcon /><span className="val">{prof?.name ?? t('Sem projeto')}</span><ChevronDown size={13} /></button>
          {target === 'team' && (
            <button className="ctl" onClick={() => setCoord(coord === 0 ? 1 : 0)} title={t('Trocar papéis')}><ArrowLeftRight size={14} /><span className="val">{t('{name} coordena', { name: name(coord)?.name })}</span></button>
          )}
          {state.connections.length > 1 && (
            <button className="ctl" {...open('conn')}>{ssh ? <Server size={14} /> : <Monitor size={14} />}<span className="val">{connName(conn)}</span><ChevronDown size={13} /></button>
          )}
        </div>
        {msg && <div className="home-msg" role="alert">{msg}</div>}
      </div>

      {(['a', 'b'] as const).map((m, i) => (
        <Popover key={m} anchor={anchors.current[m]} open={menu === m} onClose={() => setMenu(null)} placement="bottom">
          <OptionList options={state.agents.map((a) => ({ id: a.id, label: a.name }))} value={agents[i]}
            onPick={(id) => { setAgents((x) => (i === 0 ? [id, x[1]] : [x[0], id])); setMenu(null); ta.current?.focus() }} />
        </Popover>
      ))}
      <Popover anchor={anchors.current.folder} open={menu === 'folder'} onClose={() => setMenu(null)} placement="bottom">
        <OptionList options={projectOpts} value={prof?.id ?? ''} onPick={pickProject} />
        <hr />
        <button className="item" onClick={() => { setMenu(null); onNewProject() }}><FolderPlus size={14} />{t('Novo projeto')}</button>
      </Popover>
      <Popover anchor={anchors.current.conn} open={menu === 'conn'} onClose={() => setMenu(null)} placement="bottom">
        <OptionList options={connOptions(state)} value={conn.id} onPick={(id) => { setConn(id); setProfileId(''); setPath(''); setMsg(''); setMenu(null) }} />
      </Popover>
    </div>
  )
}
