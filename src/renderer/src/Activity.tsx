import { ExternalLink, Image as ImageIcon, Maximize2, Minimize2, Plus, RotateCw, X } from 'lucide-react'
import { t } from '../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentDef } from '../../shared/types'
import type { Conversation, Msg } from './state'
import { sideColor } from './ui'

interface Item { id: string; ts: number; side?: 0 | 1; label: string; detail?: string; ok?: boolean; images?: string[] }

const textOf = (m: Msg) => m.parts.map((x) => (x.k === 'text' ? x.text : '')).join(' ').trim()
const hhmm = (ts: number) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
/** Caminho local salvo pelo app → endereço que a página consegue carregar. */
export const fileUrl = (p: string) => (/^(https?|file|data):/i.test(p) ? p : 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, ''))

/** Bastidores da conversa (repasses entre agentes, ferramentas, resultado da equipe, avisos do app), fora do chat. */
export function activityItems(conv: Conversation, agents: AgentDef[]): Item[] {
  const name = (i: 0 | 1) => agents.find((a) => a.id === conv.panes[i].agentId)?.name ?? t('Agente {side}', { side: 'AB'[i] })
  const items: Item[] = []
  conv.panes.forEach((pane, idx) => {
    const i = idx as 0 | 1
    for (const m of pane.messages) {
      if (m.from === 'peer') items.push({ id: m.id, ts: m.ts, side: i, label: `${m.peer ?? name((1 - i) as 0 | 1)} → ${name(i)}`, detail: textOf(m) })
      else if (m.from === 'agent') {
        for (const [n, p] of m.parts.entries()) {
          if (p.k === 'tool') items.push({ id: `${m.id}-${n}`, ts: m.ts, side: i, ok: p.status === 'error' ? false : undefined, images: p.images,
            label: `${name(i)} · ${p.id === '__log' ? t('avisos da CLI') : p.title}`, detail: [p.detail, p.output].filter(Boolean).join('\n\n') || undefined })
          if (p.k === 'thinking' && p.text.trim()) items.push({ id: `${m.id}-${n}`, ts: m.ts, side: i, label: `${name(i)} · ${t('raciocínio')}`, detail: p.text.trim() })
        }
      }
      else if (m.from === 'app' && m.status !== 'error') {
        for (const [n, p] of m.parts.entries()) {
          if (p.k === 'text') items.push({ id: `${m.id}-${n}`, ts: m.ts, label: p.text })
          if (p.k === 'summary') items.push({ id: `${m.id}-${n}`, ts: m.ts, ok: true, label: p.decision,
            detail: p.items.map((it) => `${it.label}\n${it.values.map((v) => `• ${v}`).join('\n')}`).join('\n\n') })
          if (p.k === 'check') items.push({ id: `${m.id}-${n}`, ts: m.ts, side: i, ok: p.ok, label: p.title, detail: p.output })
        }
      }
    }
  })
  // O mesmo aviso vai para os dois lados: mostra uma vez só.
  return items.sort((a, b) => a.ts - b.ts).filter((it, k, arr) => !arr.slice(0, k).some((o) => o.label === it.label && Math.abs(o.ts - it.ts) < 3000))
}

/** Uma conversa só tem chat visível: o resto (bastidores) fica neste painel. */
export const isBackstage = (m: Msg) => m.from === 'peer' || (m.from === 'app' && m.status !== 'error')

export type RightTab = 'activity' | 'preview'

/** Endereço digitado ou citado → URL carregável: caminho do Windows vira file:///, sem protocolo ganha http://. */
export function normUrl(raw: string) {
  const u = raw.trim()
  if (!u) return ''
  if (/^[a-z]:[\\/]/i.test(u) || u.startsWith('\\\\')) return fileUrl(u)
  return /^(https?|file):/i.test(u) ? u : 'http://' + u
}
const tabLabel = (u: string) => (u ? u.replace(/^https?:\/\//, '').replace(/^file:\/\/\/.*[\\/]/, '').replace(/\/$/, '') : t('Nova aba'))

/** Painel da direita: atividade dos agentes e prévia (com abas) do que eles estão fazendo. */
export function Activity({ conv, agents, open, width, full, tab, onTab, onResizeStart, tabs, active, onTabs, onFull, reloadSignal }: {
  conv: Conversation; agents: AgentDef[]; open: boolean; width: number; full: boolean; tab: RightTab; onTab: (t: RightTab) => void
  onResizeStart: (e: React.MouseEvent) => void; tabs: string[]; active: number; onTabs: (tabs: string[], active: number) => void
  onFull: (on: boolean) => void; reloadSignal: number
}) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [zoom, setZoom] = useState<string | null>(null)
  const items = activityItems(conv, agents)
  const list = useRef<HTMLDivElement>(null)
  const hasPreview = tabs.length > 0
  const showPreview = hasPreview && (tab === 'preview' || full)
  // Novas linhas: acompanha o fim da lista, a menos que o usuário esteja lendo mais acima.
  useEffect(() => { const el = list.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight }, [items.length])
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
            {!items.length && <div className="activity-empty">{t('Sem atividade.')}</div>}
            {items.map((it) => (
              <div key={it.id} className={`act-row ${expanded === it.id ? 'open' : ''} ${it.detail || it.images ? '' : 'flat'}`}
                role="button" tabIndex={it.detail || it.images ? 0 : -1} onClick={() => (it.detail || it.images) && setExpanded(expanded === it.id ? null : it.id)}>
                <span className="act-line">
                  <i className="act-dot" style={{ background: it.ok === true ? 'var(--ok)' : it.ok === false ? 'var(--err)' : it.side !== undefined ? sideColor(it.side) : 'var(--faint)' }} />
                  <span className="act-label">{it.label}</span>
                  {it.images && <ImageIcon size={12} className="act-img-ico" />}
                  <span className="act-time">{hhmm(it.ts)}</span>
                </span>
                {(it.detail || it.images) && (
                  <span className="act-detail"><span><span className="act-scroll">
                    {it.images && <span className="act-images">{it.images.map((src) => (
                      <img key={src} src={fileUrl(src)} alt="" onClick={(e) => { e.stopPropagation(); setZoom(src) }} />
                    ))}</span>}
                    {it.detail}
                  </span></span></span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {zoom && createPortal(<div className="lightbox" onClick={() => setZoom(null)}><img src={fileUrl(zoom)} alt="" /></div>, document.body)}
    </aside>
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
        {url && <button className="icon-btn sm" title={t('Abrir no navegador')} aria-label={t('Abrir no navegador')} onClick={() => window.open(url, '_blank')}><ExternalLink size={13} /></button>}
      </div>
      <div className="preview-body">
        {/* Todas as abas ficam carregadas; só a ativa aparece (trocar de aba não recarrega o site). */}
        {visible && tabs.map((tab, i) => normUrl(tab) && (
          <webview key={i + normUrl(tab)} ref={bind(i)} src={normUrl(tab)} partition="persist:volitt-preview" style={{ display: i === cur ? 'flex' : 'none' }} />
        ))}
        {!url && <div className="activity-empty">{t('Digite um endereço acima.')}</div>}
        {failed[cur] && <div className="preview-msg">Não carregou: {failed[cur]}</div>}
      </div>
    </div>
  )
}
