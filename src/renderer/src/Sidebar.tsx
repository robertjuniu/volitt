import { ArrowDownToLine, Loader2, Archive, ArchiveRestore, FolderMinus, FolderPlus, Moon, PanelLeftClose, Pencil, Pin, PinOff, Plus, Search, Settings, Sun, Trash2, X } from 'lucide-react'
import { t } from '../../shared/i18n'
import { forwardRef, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, type AppState, type Conversation, type Profile } from './state'
import { Avatar, FolderIcon, Logo, Popover, fmtAgo } from './ui'
import { useUpdate } from './update'

interface Props {
  state: AppState
  open: boolean
  running: Set<string>
  resolvedTheme: 'light' | 'dark'
  onSelect: (id: string) => void
  onNew: (profile?: Profile) => void
  onNewProject: () => void
  onRename: (id: string, title: string) => void
  onArchive: (id: string, archived: boolean) => void
  onPin: (id: string, pinned: boolean) => void
  onDelete: (id: string) => void
  onMove: (id: string, profileId: string | undefined) => void
  onEditProject: (p: Profile) => void
  onDeleteProject: (id: string) => void
  onSettings: () => void
  onToggle: () => void
  onTheme: () => void
  width: number
  onResizeStart: (e: React.MouseEvent) => void
}

export const Sidebar = forwardRef<HTMLInputElement, Props>(function Sidebar(p, searchRef) {
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [archOpen, setArchOpen] = useState(false)
  const update = useUpdate()
  const archBtn = useRef<HTMLButtonElement>(null)
  const [openP, setOpenP] = useState<Record<string, boolean>>({})
  const [menu, setMenu] = useState<{ id: string; proj?: boolean; x: number; y: number } | null>(null)
  const { state } = p
  const active = state.conversations.find((c) => c.id === state.activeId)

  const list = useMemo(() => {
    const ql = q.trim().toLowerCase()
    return state.conversations
      .filter((c) => !c.archived)
      .filter((c) => !ql || c.title.toLowerCase().includes(ql) || c.path.toLowerCase().includes(ql) ||
        c.panes.some((pn) => pn.messages.some((m) => m.parts.some((x) => x.k === 'text' && x.text.toLowerCase().includes(ql)))))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt)
  }, [state.conversations, q])

  const flat = !!q.trim()
  const projects = state.profiles
  const inProject = (c: Conversation) => !!c.profileId && projects.some((x) => x.id === c.profileId)
  const loose = list.filter((c) => !inProject(c))
  // Arrastar uma conversa para um projeto (ou para fora dele, soltando na lista).
  const DRAG = 'application/x-volitt-conv'
  const [dropOn, setDropOn] = useState<string | null>(null)
  const dragOver = (target: string) => (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(DRAG)) return
    e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
    if (dropOn !== target) setDropOn(target)
  }
  const drop = (profileId: string | undefined) => (e: React.DragEvent) => {
    const id = e.dataTransfer.getData(DRAG)
    setDropOn(null)
    if (!id) return
    e.preventDefault(); e.stopPropagation()
    if (state.conversations.find((c) => c.id === id)?.profileId === profileId) return
    p.onMove(id, profileId)
    if (profileId) setOpenP((o) => ({ ...o, [profileId]: true }))
  }

  const item = (c: Conversation) => (
    <div key={c.id} className={`conv-item ${state.activeId === c.id ? 'active' : ''}`} role="button" tabIndex={0}
      draggable={editing !== c.id} onDragStart={(e) => { e.dataTransfer.setData(DRAG, c.id); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => setDropOn(null)}
      aria-current={state.activeId === c.id} onClick={() => p.onSelect(c.id)} onKeyDown={(e) => { if (e.key === 'Enter') p.onSelect(c.id); if (e.key === 'F2') setEditing(c.id) }}
      onDoubleClick={() => setEditing(c.id)} title={c.path} onContextMenu={(e) => { e.preventDefault(); setMenu({ id: c.id, x: e.clientX, y: e.clientY }) }}>
      {p.running.has(c.id) ? <span className="run-dot" title={t('Em execução')} /> : c.pinned && <Pin size={12} className="pin" />}
      {editing === c.id
        ? <input autoFocus defaultValue={c.title} onClick={(e) => e.stopPropagation()} onBlur={(e) => { p.onRename(c.id, e.target.value.trim() || c.title); setEditing(null) }}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null) }} />
        : <span className="name">{c.title === 'Nova conversa' ? t('Nova conversa') : c.title}</span>}
      <span className="acts">
        <button className="icon-btn sm" title={t('Renomear (F2)')} aria-label={t('Renomear')} onClick={(e) => { e.stopPropagation(); setEditing(c.id) }}><Pencil size={13} /></button>
        <button className="icon-btn sm" title={c.archived ? t('Desarquivar') : t('Arquivar')} aria-label={c.archived ? t('Desarquivar') : t('Arquivar')} onClick={(e) => { e.stopPropagation(); p.onArchive(c.id, !c.archived) }}>
          {c.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}</button>
      </span>
    </div>
  )

  const closeSearch = () => { setQ(''); setSearching(false) }

  return (
    <aside className={`sidebar ${p.open ? '' : 'closed'}`} style={{ width: p.open ? p.width : 0, ['--sbw' as any]: `${p.width}px` }} aria-hidden={!p.open} inert={!p.open ? true : undefined}>
      <div className="edge" onMouseDown={p.onResizeStart} />
      <div className="brand">
        <Logo /><b>Volitt</b>
        <button className="icon-btn" onClick={p.onToggle} title={t('Recolher barra (Ctrl+B)')} aria-label={t('Recolher barra lateral')}><PanelLeftClose size={17} /></button>
      </div>
      <div className="side-nav">
        <button className="nav-btn" onClick={() => p.onNew()} title={t('Nova conversa (Ctrl+N)')}><Plus size={16} />{t('Nova')}</button>
        <button className={`nav-btn ${searching ? 'on' : ''}`} onClick={() => (searching ? closeSearch() : (searchRef as React.RefObject<HTMLInputElement>)?.current?.focus())} title={t('Buscar (Ctrl+K)')}><Search size={15} />{t('Buscar')}</button>
        <button className="nav-btn" onClick={p.onNewProject} title={t('Novo projeto')}><FolderPlus size={15} />{t('Projeto')}</button>
      </div>
      <div className={`search-row ${searching ? 'open' : ''}`}>
        <div>
          <div className="search">
            <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Buscar…')} aria-label={t('Buscar conversas')} tabIndex={searching ? 0 : -1}
              onFocus={() => setSearching(true)} onBlur={() => { if (!q) setSearching(false) }} onKeyDown={(e) => { if (e.key === 'Escape') { closeSearch(); e.currentTarget.blur() } }} />
            {q && <button className="icon-btn sm" aria-label={t('Limpar busca')} onMouseDown={(e) => e.preventDefault()} onClick={closeSearch}><X size={13} /></button>}
          </div>
        </div>
      </div>

      <nav className={`conv-list ${dropOn === '' ? 'drop-out' : ''}`} aria-label={t('Histórico')} onDragOver={dragOver('')} onDrop={drop(undefined)}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropOn(null) }}>
        {flat ? (
          list.length ? list.map(item) : <div className="empty-side">{t('Nada encontrado.')}</div>
        ) : (
          <>
            {projects.map((pr) => {
              const convs = list.filter((c) => c.profileId === pr.id)
              const isOpen = openP[pr.id] ?? active?.profileId === pr.id
              return (
                <div key={pr.id} className={`proj ${isOpen ? 'open' : ''} ${dropOn === pr.id ? 'drop-target' : ''}`} onDragOver={dragOver(pr.id)} onDrop={drop(pr.id)}>
                  <div className="conv-item proj-row" role="button" tabIndex={0} aria-expanded={isOpen} title={pr.path}
                    onContextMenu={(e) => { e.preventDefault(); setMenu({ id: pr.id, proj: true, x: e.clientX, y: e.clientY }) }}
                    onClick={() => setOpenP((o) => ({ ...o, [pr.id]: !isOpen }))} onKeyDown={(e) => { if (e.key === 'Enter') setOpenP((o) => ({ ...o, [pr.id]: !isOpen })) }}>
                    <FolderIcon open={isOpen} />
                    <span className="name">{pr.name}</span>
                    <span className="acts">
                      <button className="icon-btn sm" title={t('Nova conversa neste projeto')} aria-label={t('Nova conversa neste projeto')} onClick={(e) => { e.stopPropagation(); p.onNew(pr) }}><Plus size={14} /></button>
                    </span>
                  </div>
                  <div className="proj-body"><div>{convs.map(item)}</div></div>
                </div>
              )
            })}
            {projects.length > 0 && loose.length > 0 && <hr className="side-rule" />}
            {loose.map(item)}
          </>
        )}
      </nav>

      <div className="side-footer">
        <button className="nav-btn me-btn" onClick={p.onSettings} title={t('Ajustes (Ctrl+,)')}>{state.settings.userName || state.settings.userAvatar ? <><Avatar src={state.settings.userAvatar} name={state.settings.userName} size={22} /><span className="me-name">{state.settings.userName || t('Ajustes')}</span></> : <><Settings size={15} />{t('Ajustes')}</>}</button>
        <span className="grow" />
        {(update.state === 'ready' || update.state === 'downloading') && (
          <button className="icon-btn update-btn" onClick={() => api.installUpdate()} disabled={update.state !== 'ready'}
            title={update.state !== 'ready' ? t('Baixando a atualização…') : update.version ? t('Atualizar para {v} (reinicia o Volitt)', { v: update.version }) : t('Atualizar (reinicia o Volitt)')}
            aria-label={t('Atualizar (reinicia o Volitt)')}>
            {update.state !== 'ready' ? <Loader2 size={16} className="spin" /> : <ArrowDownToLine size={16} />}</button>
        )}
        <button ref={archBtn} className={`icon-btn ${archOpen ? 'on' : ''}`} onClick={() => setArchOpen(!archOpen)} title={t('Arquivadas')} aria-label={t('Arquivadas')} aria-expanded={archOpen}><Archive size={16} /></button>
        <Popover anchor={archBtn.current} open={archOpen} onClose={() => setArchOpen(false)} placement="top" className="arch-pop" width={300}>
          <ArchivedList convs={state.conversations.filter((c) => c.archived).sort((a, b) => b.updatedAt - a.updatedAt)}
            onOpen={(id) => { p.onSelect(id); setArchOpen(false) }} onRestore={(id) => p.onArchive(id, false)} onDelete={p.onDelete} />
        </Popover>
        <button className="icon-btn" onClick={p.onTheme} title={t('Alternar tema')} aria-label={t('Alternar tema')}>{p.resolvedTheme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>
      </div>
      {menu && (() => {
        const close = () => setMenu(null)
        if (menu.proj) {
          const pr = projects.find((x) => x.id === menu.id)
          return pr && <CtxMenu x={menu.x} y={menu.y} onClose={close} items={[
            { icon: <Plus size={14} />, label: t('Nova conversa'), onClick: () => p.onNew(pr) },
            { icon: <Pencil size={14} />, label: t('Editar'), onClick: () => p.onEditProject(pr) },
            'sep',
            { icon: <Trash2 size={14} />, label: t('Excluir projeto'), danger: true, confirm: true, onClick: () => p.onDeleteProject(pr.id) }]} />
        }
        const c = state.conversations.find((x) => x.id === menu.id)
        const moves: MenuItem[] = projects.filter((x) => x.id !== c?.profileId).map((x) => ({ icon: <FolderIcon />, label: t('Mover para {name}', { name: x.name }), onClick: () => p.onMove(c!.id, x.id) }))
        if (c?.profileId) moves.push({ icon: <FolderMinus size={14} />, label: t('Tirar do projeto'), onClick: () => p.onMove(c.id, undefined) })
        return c && <CtxMenu x={menu.x} y={menu.y} onClose={close} items={[
          { icon: <Pencil size={14} />, label: t('Renomear'), onClick: () => setEditing(c.id) },
          { icon: c.pinned ? <PinOff size={14} /> : <Pin size={14} />, label: c.pinned ? t('Desafixar') : t('Fixar'), onClick: () => p.onPin(c.id, !c.pinned) },
          { icon: c.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />, label: c.archived ? t('Desarquivar') : t('Arquivar'), onClick: () => p.onArchive(c.id, !c.archived) },
          ...(moves.length ? ['sep' as const, ...moves] : []),
          'sep',
          { icon: <Trash2 size={14} />, label: t('Excluir'), danger: true, confirm: true, onClick: () => p.onDelete(c.id) }]} />
      })()}
    </aside>
  )
})

type MenuItem = { icon: ReactNode; label: string; onClick: () => void; danger?: boolean; confirm?: boolean } | 'sep'

/** Menu do botão direito. Itens com confirm pedem um segundo clique. */
function CtxMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [armed, setArmed] = useState<string | null>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos({ left: Math.min(x, window.innerWidth - r.width - 8), top: Math.min(y, window.innerHeight - r.height - 8) })
    ref.current?.querySelector<HTMLButtonElement>('.item')?.focus()
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('mousedown', down); window.addEventListener('keydown', key); window.addEventListener('resize', onClose)
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); window.removeEventListener('resize', onClose) }
  }, [x, y]) // eslint-disable-line react-hooks/exhaustive-deps -- onClose é sempre o mesmo fechamento
  return createPortal(
    <div ref={ref} className="pop ctx" role="menu" style={{ ...pos, ['--origin' as any]: 'top left' }}>
      {items.map((it, i) => it === 'sep' ? <hr key={i} /> : (
        <button key={i} className={`item ${it.danger ? 'danger' : ''}`} role="menuitem"
          onClick={() => { if (it.confirm && armed !== it.label) return setArmed(it.label); it.onClick(); onClose() }}>
          {it.icon}{it.confirm && armed === it.label ? t('Confirmar') : it.label}
        </button>
      ))}
    </div>, document.body)
}

/** Lista das arquivadas: abrir, restaurar ou excluir de vez (pede confirmação). */
function ArchivedList({ convs, onOpen, onRestore, onDelete }: { convs: Conversation[]; onOpen: (id: string) => void; onRestore: (id: string) => void; onDelete: (id: string) => void }) {
  const [armed, setArmed] = useState<string | null>(null)
  return (
    <>
      <div className="ttl">{t('Arquivadas')}</div>
      {!convs.length && <div className="note">{t('Nenhuma conversa arquivada.')}</div>}
      <div className="arch-list">
        {convs.map((c) => (
          <div key={c.id} className="arch-row">
            <button className="arch-name" onClick={() => onOpen(c.id)} title={c.path}><span>{c.title}</span><small>{fmtAgo(c.updatedAt)}</small></button>
            {armed === c.id
              ? <button className="btn danger sm-btn" onClick={() => { onDelete(c.id); setArmed(null) }}>{t('Excluir de vez')}</button>
              : <>
                  <button className="icon-btn sm" title={t('Restaurar')} aria-label={t('Restaurar')} onClick={() => onRestore(c.id)}><ArchiveRestore size={14} /></button>
                  <button className="icon-btn sm danger-ico" title={t('Excluir permanentemente')} aria-label={t('Excluir permanentemente')} onClick={() => setArmed(c.id)}><Trash2 size={14} /></button>
                </>}
          </div>
        ))}
      </div>
    </>
  )
}
