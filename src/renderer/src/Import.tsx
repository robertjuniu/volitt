import { Loader2, Search } from 'lucide-react'
import { t } from '../../shared/i18n'
import { useEffect, useMemo, useState } from 'react'
import type { ImportConv, ImportResult, ImportScan, ImportSource } from '../../shared/types'
import { emptyProfile } from './Project'
import { api, newConversation, paneCfg, uid, type AppState, type Msg, type Profile } from './state'
import { FolderIcon, fmtAgo } from './ui'

const SOURCES: { id: ImportSource; label: string; agent: string }[] = [
  { id: 'claude', label: 'Claude Code', agent: 'claude' }, { id: 'codex', label: 'Codex', agent: 'codex' },
  { id: 'agy-app', label: 'Antigravity', agent: 'agy' }
]
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p

/** Aba Importar: conversas e projetos do Claude Code, Codex e Antigravity, para continuar no Volitt de onde parou. */
export function ImportTab({ state, update }: { state: AppState; update: (fn: (s: AppState) => AppState) => void }) {
  const [scan, setScan] = useState<ImportScan | null>(null)
  const [src, setSrc] = useState<ImportSource>('codex')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<Set<string>>(new Set())
  // O que a leitura encontrou em cada conversa: formato não reconhecido ou linhas que ficaram de fora (E7 · T30).
  const [notes, setNotes] = useState<Record<string, string>>({})
  useEffect(() => { api.scanImports().then((s) => { setScan(s); if (!s.conversations.some((c) => c.source === 'codex')) setSrc(s.conversations[0]?.source ?? 'claude') }) }, [])
  const imported = new Set(state.conversations.map((c) => c.importedFrom).filter(Boolean))
  // Sessões que nasceram dentro do Volitt já estão aqui: não aparecem para importar.
  const own = new Set(state.conversations.filter((c) => !c.importedFrom).flatMap((c) => c.panes.map((p) => p.sessionId)).filter(Boolean))
  const all = (scan?.conversations ?? []).filter((c) => !own.has(c.id))

  // Grupos: projeto do Codex quando houver; senão, a pasta da conversa.
  const groups = useMemo(() => {
    const ql = q.trim().toLowerCase()
    const list = all.filter((c) => c.source === src && (!ql || c.title.toLowerCase().includes(ql) || c.cwd.toLowerCase().includes(ql)))
    const map = new Map<string, { name: string; path: string; convs: ImportConv[] }>()
    for (const c of list) {
      const p = c.project ? scan!.projects.find((x) => x.id === c.project) : undefined
      const key = p ? `p:${p.id}` : `d:${c.cwd}`
      if (!map.has(key)) map.set(key, { name: p?.name ?? (c.cwd ? base(c.cwd) : t('Conversas')), path: p?.path ?? c.cwd, convs: [] })
      map.get(key)!.convs.push(c)
    }
    return [...map.values()]
  }, [scan, src, q, state.conversations]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Cria a conversa ligada à sessão original (a próxima mensagem continua dela) com o histórico para leitura. */
  const importOne = async (c: ImportConv, profile?: Profile) => {
    const key = `${c.source}:${c.id}`
    if (imported.has(key) || busy.has(key)) return
    setBusy((b) => new Set(b).add(key))
    const r: ImportResult = await api.importMessages(c.source, c.id).catch(() => ({ msgs: [], format: 'desconhecido' as const, skipped: 0, origin: c.origin ?? null }))
    const note = (text: string) => setNotes((n) => ({ ...n, [key]: text }))
    // Formato não reconhecido ou origem que sumiu: nada é criado no Volitt e a origem fica como estava.
    if (r.format === 'desconhecido' || r.format === 'ausente') {
      note(r.format === 'ausente' ? t('A origem não está mais lá: {origem}. Nada foi importado.', { origem: r.origin ?? c.origin ?? '?' })
        : t('Formato não reconhecido em {origem}. Nada foi importado e o arquivo de origem não foi alterado.', { origem: r.origin ?? c.origin ?? '?' }))
      setBusy((b) => { const n = new Set(b); n.delete(key); return n })
      return
    }
    if (r.format === 'parcial') note(t('{n} trecho(s) ilegível(is) ficaram de fora; o resto foi importado.', { n: r.skipped }))
    const msgs = r.msgs
    const agentId = SOURCES.find((s) => s.id === c.source)!.agent
    const lines = msgs.map((m) => `${m.from === 'user' ? t('Usuário') : SOURCES.find((x) => x.id === c.source)!.label}: ${m.text}`)
    const recent = lines.slice(-3).map((l) => (l.length > 2500 ? l.slice(0, 2500) + '…' : l)).join('\n\n')
    update((s) => {
      if (s.conversations.some((x) => x.importedFrom === key)) return s
      const other = agentId === 'claude' ? (s.agents.some((a) => a.id === 'codex') ? 'codex' : 'agy') : 'claude'
      const conv = newConversation({ connectionId: 'local', path: c.cwd, a: paneCfg(agentId, s), b: paneCfg(other, s), profile })
      // Item 4: a origem comprovada é o app de onde a conversa foi lida (o arquivo dele). Ela fica na fala, sem inferir
      // nada além disso: quem responde é aquele app; a pessoa falou com ele.
      const origin = c.source === 'agy-app' ? 'Antigravity (app)' : SOURCES.find((x) => x.id === c.source)!.label
      const messages: Msg[] = msgs.map((m) => ({ id: uid(), from: m.from, agent: origin, parts: [{ k: 'text', text: m.text }], ts: m.ts || c.updatedAt, status: 'done' }))
      // O CLI não abre as conversas do app: começa sessão nova levando resumo e últimas falas (como na troca de agente).
      conv.panes[0] = c.source === 'agy-app'
        ? { ...conv.panes[0], messages, handoff: recent ? { from: 'Antigravity (app)', recent, intro: t('Esta conversa veio do app Antigravity; continue de onde ela parou.') } : undefined }
        : { ...conv.panes[0], sessionId: c.id, sessionKey: `${conv.connectionId}|${agentId}|${conv.path}`, messages }
      Object.assign(conv, { title: c.title, importedFrom: key, createdAt: messages[0]?.ts || c.updatedAt, updatedAt: c.updatedAt || Date.now() })
      return { ...s, conversations: [conv, ...s.conversations] }
    })
    setBusy((b) => { const n = new Set(b); n.delete(key); return n })
    // Conversa do Antigravity: o resumo só pode sair do próprio Antigravity (mesmo provedor, E4 · T18).
    if (c.source === 'agy-app' && lines.length) api.makeSummary(lines.join('\n\n').slice(-6000), ['agy']).then((summary) => {
      if (summary) update((s) => ({ ...s, conversations: s.conversations.map((x) => (x.importedFrom === key && x.panes[0].handoff
        ? { ...x, panes: [{ ...x.panes[0], handoff: { ...x.panes[0].handoff, summary } }, x.panes[1]] } : x)) }))
    })
  }

  /** Projeto inteiro: cria (ou reaproveita) o projeto no Volitt com a mesma pasta e importa as conversas dele. */
  const importGroup = async (g: { name: string; path: string; convs: ImportConv[] }) => {
    const agentId = SOURCES.find((s) => s.id === src)!.agent
    let prof = state.profiles.find((p) => p.name === g.name && p.path === g.path)
    if (!prof) {
      prof = { ...emptyProfile(state), name: g.name, path: g.path, team: [paneCfg(agentId, state), paneCfg(agentId === 'claude' ? 'codex' : 'claude', state)] }
      const created = prof
      update((s) => ({ ...s, profiles: [...s.profiles, created] }))
    }
    for (const c of g.convs) await importOne(c, prof)
  }

  if (!scan) return <div className="section"><p className="desc"><Loader2 size={13} className="spin" /> {t('Procurando conversas…')}</p></div>
  return (
    <>
      <div className="section ext-top">
        <div className="seg" role="tablist">
          {SOURCES.map((s) => (
            <button key={s.id} role="tab" aria-selected={src === s.id} className={src === s.id ? 'on' : ''} onClick={() => setSrc(s.id)}>
              {s.label} <span className="muted">{all.filter((c) => c.source === s.id).length}</span>
            </button>
          ))}
        </div>
        <div className="imp-search"><Search size={13} /><input value={q} placeholder={t('Buscar')} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      {!groups.length && <p className="desc">{t('Nenhuma conversa encontrada.')}</p>}
      {groups.map((g) => {
        const pending = g.convs.filter((c) => !imported.has(`${c.source}:${c.id}`))
        return (
          <div key={g.name + g.path} className="section imp-group">
            <div className="imp-head">
              <FolderIcon />
              <span className="ext-name">{g.name}</span>
              <span className="ext-sub mono" title={g.path}>{g.path}</span>
              {g.path && pending.length > 0 && <button className="btn sm-btn" onClick={() => importGroup(g)}>{t('Importar projeto')}</button>}
            </div>
            <div className="ext-list">
              {g.convs.map((c) => {
                const key = `${c.source}:${c.id}`, done = imported.has(key)
                return (
                  <div key={key} className="ext-row">
                    <span className="ext-name imp-title" title={c.title}>{c.title}</span>
                    <span className="ext-sub">{fmtAgo(c.updatedAt)}</span>
                    {done ? <span className="imp-done">{t('Importada')}</span>
                      : busy.has(key) ? <Loader2 size={13} className="spin" />
                      : <button className="btn ghost sm-btn" onClick={() => importOne(c)}>{t('Importar')}</button>}
                    {/* Origem: o arquivo que vai ser lido (só leitura), visível antes de importar. */}
                    {c.origin && <span className="ext-sub mono imp-origin" title={c.origin}>{t('Origem: {origem}', { origem: c.origin })}</span>}
                    {notes[key] && <span className="ext-sub imp-note" role="status">{notes[key]}</span>}
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </>
  )
}
