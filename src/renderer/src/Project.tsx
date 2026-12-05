import { FolderOpen, Loader2, Sparkles, Trash2, X } from 'lucide-react'
import { getLang, t } from '../../shared/i18n'
import { useState } from 'react'
import { EFFORT_LABEL, capabilitiesFor, modelLabel } from '../../main/adapters'
import type { Option } from '../../shared/types'
import { connOptions } from './Settings'
import { api, paneCfg, uid, type AppState, type PaneCfg, type Profile } from './state'
import { AutoText, Select } from './ui'

export function emptyProfile(s: AppState): Profile {
  return { id: uid(), name: '', connectionId: 'local', path: '', instructions: '', criteria: '', testCommand: '', testTimeoutSec: 600, maxRounds: 3,
    team: [paneCfg(s.agents[0]?.id ?? 'claude'), paneCfg(s.agents[1]?.id ?? 'gemini')], coordinator: 1, tasks: [] }
}

/** Modelos do agente com nome e versão, sem repetidos (ex.: claude-opus-5-5 e o alias opus). */
export function modelOptions(s: AppState, agentId: string, current = ''): Option[] {
  const agent = s.agents.find((a) => a.id === agentId)
  const known = s.learnedModels[agentId] ?? []
  const acp = s.modelEfforts[agentId] ? undefined : s.acpCaps[agentId]?.models
  const raw = [...known, ...capabilitiesFor(agent?.kind ?? 'plain').models.filter((m) => m.id), ...(acp ?? [])]
  if (current) raw.push({ id: current, label: '' })
  const out: Option[] = [{ id: '', label: t('Modelo padrão') }]
  for (const m of raw) {
    const label = m.label && m.label !== m.id ? m.label : modelLabel(m.id)
    if (!out.some((o) => o.id === m.id || o.label === label)) out.push({ id: m.id, label })
  }
  return out
}

/** Esforços do modelo escolhido; undefined = indisponível. */
export function effortOptions(s: AppState, agentId: string, model: string): Option[] | undefined {
  const caps = capabilitiesFor(s.agents.find((a) => a.id === agentId)?.kind ?? 'plain')
  const v = s.modelEfforts[agentId]?.map[model]
  if (v?.length) return [{ id: '', label: t('Esforço padrão') }, ...v.map((e) => ({ id: e, label: EFFORT_LABEL[e] ?? e }))]
  if (s.modelEfforts[agentId]?.slug || caps.effortUnavailable) return undefined
  return caps.efforts.map((o) => (o.id ? { id: o.id, label: o.label } : { id: '', label: t('Esforço padrão') }))
}

type Suggestion = { a?: { model?: string; effort?: string }; b?: { model?: string; effort?: string }; porque?: string }
/** JSON da sugestão, mesmo se vier dentro de ``` ou com texto em volta. */
export function pickSuggestion(out: string | null): Suggestion | null {
  const m = out?.match(/\{[\s\S]*\}/)
  if (!m) return null
  try { const j = JSON.parse(m[0]); return j && (j.a || j.b) ? j : null } catch { return null }
}

/** Criar ou editar um projeto. Janela própria, fora das configurações. */
export function ProjectDialog({ state, initial, onSave, onDelete, onClose }: {
  state: AppState; initial?: Profile; onSave: (p: Profile) => void; onDelete?: (id: string) => void; onClose: () => void
}) {
  const [p, setP] = useState<Profile>(initial ?? emptyProfile(state))
  const [confirm, setConfirm] = useState(false)
  const [err, setErr] = useState('')
  const set = (patch: Partial<Profile>) => { setP((x) => ({ ...x, ...patch })); setErr('') }
  const setSlot = (i: 0 | 1, c: PaneCfg) => { const t = [...p.team] as [PaneCfg, PaneCfg]; t[i] = c; set({ team: t }) }
  const conn = state.connections.find((c) => c.id === p.connectionId)
  const ssh = conn?.kind === 'ssh'
  const name = (i: 0 | 1) => state.agents.find((a) => a.id === p.team[i].agentId)?.name ?? 'AB'[i]

  // A IA escolhe modelo e esforço de cada lado pelo projeto (descrição, instruções e a pasta).
  const [suggesting, setSuggesting] = useState(false)
  const [why, setWhy] = useState('')
  const suggest = async () => {
    setSuggesting(true); setWhy('')
    const sides = ([0, 1] as const).map((i) => {
      const cfg = p.team[i]
      const models = modelOptions(state, cfg.agentId).filter((m) => m.id)
      return `Agente ${'ab'[i]} (${name(i)}${p.coordinator === i ? ', coordena' : ''}): ` +
        models.map((m) => `${m.id} = ${m.label} [esforços: ${(effortOptions(state, cfg.agentId, m.id) ?? []).filter((e) => e.id).map((e) => e.id).join(', ') || 'nenhum'}]`).join('; ')
    })
    const text = `Projeto: ${p.name || '(sem nome)'}\nPasta: ${p.path}\nInstruções: ${p.instructions || '—'}\nPronto quando: ${p.criteria || '—'}\nEscreva o "porque" em: ${getLang() === 'en' ? 'English' : 'português'}\n\n${sides.join('\n')}`
    const out = await api.suggestSetup(text, ssh ? undefined : p.path.trim() || undefined).catch(() => null)
    setSuggesting(false)
    const r = pickSuggestion(out)
    if (!r) return setErr(t('A IA não conseguiu sugerir agora.'))
    const team = [...p.team] as [PaneCfg, PaneCfg]
    ;(['a', 'b'] as const).forEach((k, i) => {
      const cfg = team[i], s = r[k]
      if (!s?.model || !modelOptions(state, cfg.agentId).some((m) => m.id === s.model)) return
      const eff = effortOptions(state, cfg.agentId, s.model)
      team[i] = { ...cfg, model: s.model, effort: eff?.some((e) => e.id === s.effort) ? s.effort! : '' }
    })
    set({ team }); setWhy(r.porque ?? '')
  }

  const save = async () => {
    if (!p.path.trim()) return setErr(t('Escolha a pasta.'))
    if (ssh && conn) {
      const r = await api.sshDirExists(conn, p.path.trim()).catch((e) => ({ ok: false, error: String(e?.message ?? e) }))
      if (!r.ok) return setErr(t('Pasta não encontrada na VPS: {error}', { error: r.error ?? '' }))
    }
    onSave({ ...p, path: p.path.trim(), name: p.name.trim() || p.path.split(/[\\/]/).filter(Boolean).pop() || t('Projeto') })
  }

  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal small proj-dlg" role="dialog" aria-modal aria-label={initial ? t('Editar projeto') : t('Novo projeto')}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
        <div className="modal-head"><h3>{initial ? t('Editar projeto') : t('Novo projeto')}</h3><button className="icon-btn" onClick={onClose} aria-label={t('Fechar')}><X size={17} /></button></div>
        <div className="modal-content">
          <input className="input title-input" autoFocus value={p.name} placeholder={t('Nome do projeto')} onChange={(e) => set({ name: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') save() }} />
          <div className="inline">
            {state.connections.length > 1 && <div style={{ flex: '0 0 34%' }}><Select value={p.connectionId} onChange={(v) => set({ connectionId: v })} options={connOptions(state)} label="Conexão" /></div>}
            <input className="input mono" value={p.path} placeholder={ssh ? '~/projeto' : t('Pasta')} onChange={(e) => set({ path: e.target.value })} />
            {!ssh && <button className="btn" onClick={async () => { const f = await api.pickFolder(); if (f) set({ path: f }) }}><FolderOpen size={14} />{t('Escolher')}</button>}
          </div>

          <div className="team-grid">
            {([0, 1] as const).map((i) => {
              const cfg = p.team[i]
              const efforts = effortOptions(state, cfg.agentId, cfg.model)
              return (
                <div key={i} className="slot">
                  <div className="slot-head"><span className="dot" style={{ background: i ? 'var(--b)' : 'var(--a)' }} />{'AB'[i]}</div>
                  <Select value={cfg.agentId} onChange={(v) => setSlot(i, paneCfg(v))} options={state.agents.map((a) => ({ id: a.id, label: a.name }))} label={t('Agente {side}', { side: 'AB'[i] })} />
                  <Select value={cfg.model} onChange={(v) => setSlot(i, { ...cfg, model: v, effort: '' })} options={modelOptions(state, cfg.agentId, cfg.model)} label="Modelo" />
                  <Select value={efforts ? cfg.effort : ''} disabled={!efforts} onChange={(v) => setSlot(i, { ...cfg, effort: v })}
                    options={efforts ?? [{ id: '', label: t('Sem esforço') }]} label="Esforço" />
                </div>
              )
            })}
          </div>
          <div className="seg coord-seg" role="radiogroup" aria-label={t('Quem coordena')}>
            <span className="lbl">{t('Coordena')}</span>
            {([0, 1] as const).map((i) => (
              <button key={i} role="radio" aria-checked={p.coordinator === i} className={p.coordinator === i ? 'on' : ''} onClick={() => set({ coordinator: i })}>{name(i)}</button>
            ))}
          </div>
          <div className="suggest-row">
            <button className="btn sm-btn" onClick={suggest} disabled={suggesting} title={t('A IA escolhe modelo e esforço de cada lado para este projeto')}>
              {suggesting ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}{t('Sugerir modelos com IA')}</button>
            {why && <span className="muted">{why}</span>}
          </div>

          <AutoText className="textarea" value={p.instructions} placeholder={t('Instruções para os agentes (opcional)')} onChange={(v) => set({ instructions: v })} />
          <AutoText className="textarea" value={p.criteria} placeholder={t('Quando está pronto? (opcional)')} onChange={(v) => set({ criteria: v })} />
          {err && <div className="home-msg" role="alert" style={{ margin: 0 }}>{err}</div>}
        </div>
        <div className="modal-foot">
          {initial && onDelete && (confirm
            ? <button className="btn danger" onClick={() => onDelete(initial.id)}><Trash2 size={14} />{t('Confirmar')}</button>
            : <button className="btn ghost danger" onClick={() => setConfirm(true)}><Trash2 size={14} />{t('Excluir')}</button>)}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>{t('Cancelar')}</button>
          <button className="btn primary" onClick={save}>{initial ? t('Salvar') : t('Criar')}</button>
        </div>
      </div>
    </div>
  )
}
