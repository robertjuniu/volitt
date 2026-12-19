import { Brain, Check, ChevronRight, ExternalLink, FileText, Image as ImageIcon, Loader2, Maximize2, Minimize2, Plus, RotateCw, Search, SquareTerminal, Wrench, X } from 'lucide-react'
import { t } from '../../shared/i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentDef } from '../../shared/types'
import type { Conversation, Msg } from './state'
import { sideColor } from './ui'
import { activityFeed, type Group, type Highlight, type Kind, type Row } from './activity-feed'
import { linkPolicy, previewPolicy, PREVIEW_PARTITION, type UrlRefusal } from '../../shared/url-policy'

const KIND_ICON: Record<Kind, ReactNode> = {
  cmd: <SquareTerminal size={12} />, file: <FileText size={12} />, search: <Search size={12} />, think: <Brain size={12} />, other: <Wrench size={12} />
}
const hhmm = (ts: number) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
/** Caminho local salvo pelo app → endereço que a página consegue carregar. */
export const fileUrl = (p: string) => (/^(https?|file|data):/i.test(p) ? p : 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, ''))

/** Uma conversa só tem chat visível: o resto (bastidores) fica neste painel. */
/** Exceção: o cartão da tarefa em equipe é a decisão do usuário e fica no chat. */
export const isBackstage = (m: Msg) => m.from === 'peer' || (m.from === 'app' && m.status !== 'error' && !m.parts.some((x) => x.k === 'task'))

export type RightTab = 'activity' | 'preview'

/** Endereço digitado ou citado → URL carregável: caminho do Windows vira file:///, sem protocolo ganha http://. */
export function normUrl(raw: string) {
  const u = raw.trim()
  if (!u) return ''
  if (/^[a-z]:[\\/]/i.test(u) || u.startsWith('\\\\')) return fileUrl(u)
  return /^(https?|file):/i.test(u) ? u : 'http://' + u
}
/** Por que a prévia não abre um endereço (a mesma política que o processo principal aplica). */
export function previewRefusalText(r: UrlRefusal): string {
  if (r === 'remote') return t('A prévia mostra só endereços deste computador (localhost) e arquivos .html. Este endereço abre no navegador.')
  if (r === 'file_type') return t('A prévia mostra só arquivos .html deste computador.')
  if (r === 'remote_file') return t('Arquivos de outra máquina da rede não abrem na prévia.')
  if (r === 'credentials') return t('Endereço com usuário ou senha não abre na prévia.')
  return t('Endereço não aceito na prévia.')
}
const tabLabel = (u: string) => (u ? u.replace(/^https?:\/\//, '').replace(/^file:\/\/\/.*[\\/]/, '').replace(/\/$/, '') : t('Nova aba'))

/** Painel da direita: atividade dos agentes e prévia (com abas) do que eles estão fazendo. */
export function Activity({ conv, agents, open, width, full, tab, onTab, onResizeStart, tabs, active, onTabs, onFull, reloadSignal }: {
  conv: Conversation; agents: AgentDef[]; open: boolean; width: number; full: boolean; tab: RightTab; onTab: (t: RightTab) => void
  onResizeStart: (e: React.MouseEvent) => void; tabs: string[]; active: number; onTabs: (tabs: string[], active: number) => void
  onFull: (on: boolean) => void; reloadSignal: number
}) {
  const [expanded, setExpanded] = useState<string | null>(null)
  // Grupo aberto/fechado pela pessoa; sem escolha, fica aberto só o mais recente (ou o que está rodando).
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const [zoom, setZoom] = useState<string | null>(null)
  const feed = activityFeed(conv, agents)
  const lastGroup = [...feed].reverse().find((e) => e.type === 'group')?.id
  const rowCount = feed.reduce((n, e) => n + (e.type === 'group' ? e.rows.length : 1), 0)
  const toggle = (id: string) => setExpanded(expanded === id ? null : id)
  const list = useRef<HTMLDivElement>(null)
  const hasPreview = tabs.length > 0
  const showPreview = hasPreview && (tab === 'preview' || full)
  // Novas linhas: acompanha o fim da lista, a menos que o usuário esteja lendo mais acima.
  useEffect(() => { const el = list.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight }, [rowCount])
  const closePreview = () => { onTabs([], 0); onTab('activity'); onFull(false) }
  return (
    <aside className={`activity ${open || full ? '' : 'closed'} ${full ? 'full' : ''}`} style={full ? undefined : { width: open ? width : 0, ['--aw' as any]: `${width}px` }}
      aria-hidden={!open && !full} inert={!open && !full ? true : undefined}>
      {!full && <div className="edge" onMouseDown={onResizeStart} />}
      <div className="activity-in">
        {!full && (
          <div className="activity-head" role="tablist">
            <button role="tab" aria-selected={!showPreview} className={!showPreview ? 'on' : ''} onClick={() => onTab('activity')}>{t('Atividade')}</button>
            {hasPreview && (
              <span className={`tab-x ${showPreview ? 'on' : ''}`}>
                <button role="tab" aria-selected={showPreview} onClick={() => onTab('preview')}>{t('Prévia')}</button>
                <button className="x" title={t('Fechar prévia')} aria-label={t('Fechar prévia')} onClick={closePreview}><X size={11} /></button>
              </span>
            )}
          </div>
        )}
        {showPreview ? (
          <Preview tabs={tabs} active={active} onTabs={onTabs} reloadSignal={reloadSignal} visible={open || full} full={full} onFull={onFull} onCloseAll={closePreview} />
        ) : (
          <div className="activity-list" ref={list}>
            {!feed.length && <div className="activity-empty">{t('Sem atividade.')}</div>}
            {feed.map((e) => e.type === 'event'
              ? <EventCard key={e.id} e={e} open={expanded === e.id} onToggle={() => toggle(e.id)} />
              : <GroupBlock key={e.id} g={e} open={openGroups[e.id] ?? (e.id === lastGroup || e.running)}
                  onOpen={(v) => setOpenGroups({ ...openGroups, [e.id]: v })} expanded={expanded} onToggle={toggle} onZoom={setZoom} />)}
          </div>
        )}
      </div>
      {zoom && createPortal(<div className="lightbox" onClick={() => setZoom(null)}><img src={fileUrl(zoom)} alt="" /></div>, document.body)}
    </aside>
  )
}

/** Uma resposta de um agente: cabeçalho com o resumo e, aberto, as ações uma por linha. */
function GroupBlock({ g, open, onOpen, expanded, onToggle, onZoom }: {
  g: Group; open: boolean; onOpen: (v: boolean) => void; expanded: string | null; onToggle: (id: string) => void; onZoom: (src: string) => void
}) {
  return (
    <div className={`act-group ${open ? 'open' : ''}`}>
      <button className="act-ghead" onClick={() => onOpen(!open)} aria-expanded={open}>
        <ChevronRight size={12} className="act-chev" />
        <i className="act-dot" style={{ background: sideColor(g.side) }} />
        <b className="act-who">{g.name}</b>
        <span className="act-sum">{g.summary}{g.failed > 0 && <span className="act-fail"> · {g.failed === 1 ? t('1 falhou') : t('{n} falharam', { n: g.failed })}</span>}</span>
        {g.running ? <Loader2 size={11} className="spin act-time" /> : <span className="act-time">{hhmm(g.ts)}</span>}
      </button>
      {open && (
        <div className="act-gbody" style={{ borderColor: sideColor(g.side) }}>
          {g.rows.map((r) => <RowItem key={r.id} r={r} open={expanded === r.id} onToggle={() => onToggle(r.id)} onZoom={onZoom} />)}
        </div>
      )}
    </div>
  )
}

/** Uma ação dentro do grupo: ícone do tipo, rótulo curto e, clicando, o detalhe (entrada, saída, imagens). */
function RowItem({ r, open, onToggle, onZoom }: { r: Row; open: boolean; onToggle: () => void; onZoom: (src: string) => void }) {
  const more = !!(r.detail || r.images)
  return (
    <div className={`act-row ${open ? 'open' : ''} ${more ? '' : 'flat'}`} role="button" tabIndex={more ? 0 : -1} onClick={() => more && onToggle()}>
      <span className="act-line">
        <span className={`act-kind ${r.ok === false ? 'err' : ''}`}>{r.running ? <Loader2 size={12} className="spin" /> : r.ok === false ? <X size={12} /> : KIND_ICON[r.kind]}</span>
        <span className={`act-label ${r.kind === 'cmd' ? 'mono' : ''}`}>{r.label}</span>
        {r.images && <ImageIcon size={12} className="act-img-ico" />}
      </span>
      {more && (
        <span className="act-detail"><span><span className="act-scroll">
          {r.images && <span className="act-images">{r.images.map((src) => (
            <img key={src} src={fileUrl(src)} alt="" onClick={(ev) => { ev.stopPropagation(); onZoom(src) }} />
          ))}</span>}
          {r.detail}
        </span></span></span>
      )}
    </div>
  )
}

/** Repasse entre agentes, teste do projeto, resultado da Equipe ou aviso do app: cartão em destaque. */
function EventCard({ e, open, onToggle }: { e: Highlight; open: boolean; onToggle: () => void }) {
  return (
    <div className={`act-event ${open ? 'open' : ''} ${e.detail ? '' : 'flat'}`} role="button" tabIndex={e.detail ? 0 : -1} onClick={() => e.detail && onToggle()}>
      <span className="act-line">
        {e.ok === true ? <Check size={12} className="act-ok" /> : e.ok === false ? <X size={12} className="act-err" />
          : <i className="act-dot" style={{ background: e.side !== undefined ? sideColor(e.side) : 'var(--faint)' }} />}
        <b className="act-label">{e.title}</b>
        <span className="act-time">{hhmm(e.ts)}</span>
      </span>
      {e.detail && <span className={`act-evdetail ${open ? 'open' : ''}`}>{e.detail}</span>}
    </div>
  )
}

/** Prévia ao vivo com abas: endereços locais ou arquivos HTML; a aba ativa recarrega quando os agentes mexem nos arquivos. */
function Preview({ tabs, active, onTabs, reloadSignal, visible, full, onFull, onCloseAll }: {
  tabs: string[]; active: number; onTabs: (tabs: string[], active: number) => void; reloadSignal: number
  visible: boolean; full: boolean; onFull: (on: boolean) => void; onCloseAll: () => void
}) {
  const views = useRef<Record<number, any>>({})
  const cur = Math.min(active, tabs.length - 1)
  const url = normUrl(tabs[cur] ?? '')
  const policy = url ? previewPolicy(url) : null
  const canOpen = !!url && linkPolicy(url).action === 'open'
  const [draft, setDraft] = useState(url)
  const [failed, setFailed] = useState<Record<number, string>>({})
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { setDraft(url); if (!url) input.current?.focus() }, [url, cur])
  useEffect(() => { if (reloadSignal) { try { views.current[cur]?.reload() } catch { /* ainda carregando */ } } }, [reloadSignal]) // eslint-disable-line react-hooks/exhaustive-deps
  const setTab = (i: number, u: string) => { const next = [...tabs]; next[i] = u; onTabs(next, i) }
  const close = (i: number) => {
    const t = tabs.filter((_, k) => k !== i)
    if (!t.length) return onCloseAll()
    onTabs(t, Math.min(i <= cur ? Math.max(0, cur - 1) : cur, t.length - 1))
  }
  const bind = (i: number) => (el: any) => {
    if (!el || views.current[i] === el) return
    views.current[i] = el
    el.addEventListener('did-fail-load', (e: any) => { if (e.errorCode !== -3 && e.isMainFrame !== false) setFailed((f) => ({ ...f, [i]: e.errorDescription || t('não carregou') })) })
    el.addEventListener('did-finish-load', () => setFailed((f) => ({ ...f, [i]: '' })))
  }
  return (
    <div className="preview">
      <div className="pv-tabs">
        {tabs.map((tab, i) => (
          <span key={i} className={`pv-tab ${i === cur ? 'on' : ''}`} title={normUrl(tab)}>
            <button onClick={() => onTabs(tabs, i)}>{tabLabel(normUrl(tab))}</button>
            <button className="x" aria-label={t('Fechar aba')} onClick={() => close(i)}><X size={11} /></button>
          </span>
        ))}
        <button className="icon-btn sm" title={t('Nova aba')} aria-label={t('Nova aba')} onClick={() => onTabs([...tabs, ''], tabs.length)}><Plus size={13} /></button>
        <span className="grow" />
        <button className="icon-btn sm" title={full ? t('Sair da tela cheia') : t('Tela cheia')} aria-label={full ? t('Sair da tela cheia') : t('Tela cheia')} onClick={() => onFull(!full)}>
          {full ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button>
      </div>
      <div className="preview-bar">
        <input ref={input} className="mono" value={draft} placeholder={t('localhost:3000 ou caminho de um .html')} spellCheck={false}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') setTab(cur, normUrl(draft)) }} />
        {url && <button className="icon-btn sm" title={t('Recarregar')} aria-label={t('Recarregar')} onClick={() => { setFailed((f) => ({ ...f, [cur]: '' })); views.current[cur]?.reload() }}><RotateCw size={13} /></button>}
        {canOpen && <button className="icon-btn sm" title={t('Abrir no navegador')} aria-label={t('Abrir no navegador')} onClick={() => window.open(url, '_blank')}><ExternalLink size={13} /></button>}
      </div>
      <div className="preview-body">
        {/* Todas as abas ficam carregadas; só a ativa aparece (trocar de aba não recarrega o site). */}
        {/* Fora da política (site remoto, arquivo que não é .html): nenhuma webview é criada. */}
        {visible && tabs.map((tab, i) => normUrl(tab) && previewPolicy(normUrl(tab)).ok && (
          <webview key={i + normUrl(tab)} ref={bind(i)} src={normUrl(tab)} partition={PREVIEW_PARTITION} style={{ display: i === cur ? 'flex' : 'none' }} />
        ))}
        {!url && <div className="activity-empty">{t('Digite um endereço acima.')}</div>}
        {policy && !policy.ok && (
          <div className="activity-empty preview-refused" role="status">
            <span>{previewRefusalText(policy.reason)}</span>
            {canOpen && <button className="btn sm-btn" onClick={() => window.open(url, '_blank')}><ExternalLink size={13} /> {t('Abrir no navegador')}</button>}
          </div>
        )}
        {failed[cur] && <div className="preview-msg">{t('Não carregou: {reason}', { reason: failed[cur] })}</div>}
      </div>
    </div>
  )
}
