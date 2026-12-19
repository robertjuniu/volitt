import { FolderOpen, Loader2, Sparkles, Terminal, Trash2, X } from 'lucide-react'
import { getLang, t } from '../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import { CHECK_DEFAULTS, CHECK_LIMITS, profileDraft, profileToSave, readCheckConfig } from '../../shared/acceptance'
import { EFFORT_LABEL, capabilitiesFor, modelLabel } from '../../main/adapters'
import type { Option } from '../../shared/types'
import { CHEAP_MODEL, SUGGEST_MAX, suggestDestinations, type SuggestHelper } from '../../shared/suggest'
import { connOptions } from './Settings'
import { api, paneCfg, uid, type AppState, type PaneCfg, type Profile } from './state'
import { AutoText, Select } from './ui'

export function emptyProfile(s: AppState): Profile {
  return { id: uid(), name: '', connectionId: 'local', path: '', instructions: '', criteria: '', testCommand: '', testTimeoutSec: CHECK_DEFAULTS.timeoutSec, maxRounds: CHECK_DEFAULTS.maxRounds,
    team: [paneCfg(s.agents[0]?.id ?? 'claude'), paneCfg(s.agents[1]?.id ?? 'gemini')], coordinator: 1 }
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
  // Perfil antigo sem os campos novos: abre com os padrões (600 s, 3 rodadas); valor salvo fora da faixa fica como está.
  // O resto do perfil (inclusive tarefas salvas de versões antigas) volta igual ao salvar.
  const [p, setP] = useState<Profile>(() => profileDraft(initial ?? emptyProfile(state)))
  const [confirm, setConfirm] = useState(false)
  const [err, setErr] = useState('')
  const set = (patch: Partial<Profile>) => { setP((x) => ({ ...x, ...patch })); setErr('') }
  // Campos numéricos como texto enquanto o usuário digita; só os que ele mexeu precisam estar na faixa nova.
  const [timeoutText, setTimeoutText] = useState(String(p.testTimeoutSec))
  const [roundsText, setRoundsText] = useState(String(p.maxRounds))
  const [minutesText, setMinutesText] = useState(String(p.teamMinutes ?? CHECK_DEFAULTS.teamMinutes))
  const [touched, setTouched] = useState<{ timeout?: boolean; rounds?: boolean; minutes?: boolean }>({})
  const setSlot = (i: 0 | 1, c: PaneCfg) => { const t = [...p.team] as [PaneCfg, PaneCfg]; t[i] = c; set({ team: t }) }
  const conn = state.connections.find((c) => c.id === p.connectionId)
  const ssh = conn?.kind === 'ssh'
  const autoCheck = !ssh && api.platform === 'win32'

  // Comando encontrado na pasta (package.json, Cargo.toml…): só uma sugestão que o usuário vê e escolhe usar.
  // Ler a sugestão não roda nada; o comando só roda depois de salvo, na execução da Equipe.
  const [found, setFound] = useState<{ command: string; source: string } | null>(null)
  useEffect(() => {
    setFound(null)
    if (ssh || !conn || !p.path.trim()) return
    const timer = setTimeout(() => { api.checkSuggest(conn, p.path.trim()).then(setFound).catch(() => {}) }, 400)
    return () => clearTimeout(timer)
  }, [p.path, p.connectionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const legacy = readCheckConfig(initial).problems
  const oldTimeout = !touched.timeout && legacy.some((x) => x.field === 'timeoutSec')
  const oldRounds = !touched.rounds && legacy.some((x) => x.field === 'maxRounds')
  const oldMinutes = !touched.minutes && legacy.some((x) => x.field === 'teamMinutes')
  const name = (i: 0 | 1) => state.agents.find((a) => a.id === p.team[i].agentId)?.name ?? 'AB'[i]

  // A IA escolhe modelo e esforço de cada lado pelo projeto (descrição, instruções e a pasta).
  // POST-012: antes de enviar, a pessoa vê o destino (uma CLI desta máquina que o projeto usa) e o texto exato; só esse
  // destino recebe o pedido. Projeto por SSH ou sem agente que sirva: sem envio, escolha à mão.
  const [suggesting, setSuggesting] = useState(false)
  const [why, setWhy] = useState('')
  const [ask, setAsk] = useState<{ to: SuggestHelper; text: string; names: number; readme: string | null } | null>(null)
  const suggestBtn = useRef<HTMLButtonElement>(null)
  // Ao fechar a prévia (cancelar ou enviar), o foco volta ao botão quando ele estiver habilitado de novo.
  const refocus = useRef(false)
  useEffect(() => { if (refocus.current && !ask && !suggesting) { refocus.current = false; suggestBtn.current?.focus() } }, [ask, suggesting])
  const agentIds = (p.coordinator === 1 ? [1, 0] : [0, 1]).map((i) => p.team[i as 0 | 1].agentId)
  const dests = suggestDestinations(state, { agentIds, connectionId: p.connectionId })
  const destName = (to: SuggestHelper) => (dests !== 'remote' && dests.find((d) => d.to === to)?.name) || to
  const noSuggest = dests === 'remote' ? t('A sugestão usa uma CLI desta máquina; num projeto por SSH, escolha os modelos à mão.')
    : !dests.length ? t('Nenhum agente deste projeto serve para a sugestão nesta máquina; escolha os modelos à mão.') : ''
  const closeAsk = () => { refocus.current = true; setAsk(null) }
  const openAsk = async () => {
    if (dests === 'remote' || !dests.length) return
    setWhy('')
    const sides = ([0, 1] as const).map((i) => {
      const cfg = p.team[i]
      const models = modelOptions(state, cfg.agentId).filter((m) => m.id)
      return `Agente ${'ab'[i]} (${name(i)}${p.coordinator === i ? ', coordena' : ''}): ` +
        models.map((m) => `${m.id} = ${m.label} [esforços: ${(effortOptions(state, cfg.agentId, m.id) ?? []).filter((e) => e.id).map((e) => e.id).join(', ') || 'nenhum'}]`).join('; ')
    })
    const text = `Projeto: ${p.name || '(sem nome)'}\nPasta: ${p.path}\nInstruções: ${p.instructions || '—'}\nPronto quando: ${p.criteria || '—'}\nEscreva o "porque" em: ${getLang() === 'en' ? 'English' : 'português'}\n\n${sides.join('\n')}`
    // Só lê a pasta (nada sai daqui): nomes da raiz e o começo do README entram no texto que a pessoa vê.
    const folder = p.path.trim() ? await api.suggestFolder(p.path.trim(), p.connectionId).catch(() => null) : null
    const all = text + (folder?.text ?? '')
    setAsk({ to: dests[0].to, text: all.length > SUGGEST_MAX ? all.slice(-SUGGEST_MAX) : all, names: folder?.names ?? 0, readme: folder?.readme ?? null })
  }
  const suggest = async () => {
    if (!ask) return
    const sent = ask
    closeAsk(); setSuggesting(true)
    const res = await api.suggestSetup({ text: sent.text, to: sent.to, agentIds, connectionId: p.connectionId }).catch(() => null)
    setSuggesting(false)
    if (res && !res.ok) {
      return setErr(res.reason === 'unavailable' ? t('{name} não respondeu. Nada foi enviado a outro provedor; escolha os modelos à mão.', { name: destName(sent.to) })
        : t('A sugestão não foi enviada: o destino não é um dos agentes deste projeto nesta máquina.'))
    }
    const r = pickSuggestion(res?.ok ? res.text : null)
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
    // Valores novos precisam estar na faixa; um valor antigo que o usuário não mexeu fica salvo como estava.
    const timeout = touched.timeout ? Number(timeoutText) : p.testTimeoutSec
    const rounds = touched.rounds ? Number(roundsText) : p.maxRounds
    const minutes = touched.minutes ? Number(minutesText) : p.teamMinutes
    const intIn = (v: number, a: number, b: number) => Number.isInteger(v) && v >= a && v <= b
    if (touched.timeout && !intIn(timeout, CHECK_LIMITS.timeoutMin, CHECK_LIMITS.timeoutMax)) return setErr(t('Tempo máximo do teste: um número inteiro de 1 a 3.600 segundos.'))
    if (touched.rounds && !intIn(rounds, CHECK_LIMITS.roundsMin, CHECK_LIMITS.roundsMax)) return setErr(t('Máximo de rodadas: um número inteiro de 1 a 5.'))
    if (touched.minutes && !intIn(minutes ?? 0, CHECK_LIMITS.minutesMin, CHECK_LIMITS.minutesMax)) return setErr(t('Tempo total da tarefa: um número inteiro de 1 a 240 minutos.'))
    const command = p.testCommand.trim()
    if (/[\r\n]/.test(command) || command.length > 1000) return setErr(t('Comando de teste: uma linha, com até 1.000 caracteres.'))
    if (ssh && conn) {
      const r = await api.sshDirExists(conn, p.path.trim()).catch((e) => ({ ok: false, error: String(e?.message ?? e) }))
      if (!r.ok) return setErr(t('Pasta não encontrada na VPS: {error}', { error: r.error ?? '' }))
    }
    const next: Profile = profileToSave(p, { command, timeoutSec: timeout, maxRounds: rounds, teamMinutes: minutes,
      path: p.path.trim(), name: p.name.trim() || p.path.split(/[\\/]/).filter(Boolean).pop() || t('Projeto') })
    // Salvar com um comando é a confirmação do usuário: o processo principal guarda comando, tempo, pasta e script.
    if (command && autoCheck && conn && !readCheckConfig(next).problems.length) {
      const r = await api.checkAuthorize({ profileId: next.id, connection: conn, path: next.path, command, timeoutSec: timeout }).catch(() => null)
      if (r?.ok) next.checkAuthId = r.authId
      else if (r?.reason === 'destination') return setErr(t('Pasta não encontrada: {path}', { path: next.path }))
      else if (r?.reason !== 'unsupported') return setErr(t('Não deu para autorizar o comando de teste.'))
    }
    onSave(next)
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
            <button ref={suggestBtn} className="btn sm-btn" onClick={openAsk} disabled={suggesting || !!ask || !!noSuggest} aria-expanded={!!ask}
              title={noSuggest || t('A IA escolhe modelo e esforço de cada lado para este projeto')}>
              {suggesting ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}{t('Sugerir modelos com IA')}</button>
            {noSuggest ? <span className="muted">{noSuggest}</span> : why && <span className="muted">{why}</span>}
          </div>
          {ask && (
            <div className="suggest-ask" role="group" aria-label={t('Enviar para a sugestão')}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeAsk() } }}>
              {dests !== 'remote' && dests.length > 1 && (
                <div className="seg" role="radiogroup" aria-label={t('Destino da sugestão')}>
                  {dests.map((d) => <button key={d.to} role="radio" aria-checked={ask.to === d.to} className={ask.to === d.to ? 'on' : ''} onClick={() => setAsk({ ...ask, to: d.to })}>{d.name}</button>)}
                </div>
              )}
              <p>{t('Destino: {name}, modelo {model}, nesta máquina. Nenhum outro provedor recebe este texto.', { name: destName(ask.to), model: CHEAP_MODEL[ask.to] })}</p>
              <p className="muted">{t('Vai: nome, pasta, instruções e critério do projeto, e os modelos de cada lado.')}
                {ask.names > 0 && ' ' + (ask.readme ? t('Da pasta: nomes de {n} arquivo(s) da raiz e o começo do {readme}.', { n: ask.names, readme: ask.readme }) : t('Da pasta: nomes de {n} arquivo(s) da raiz.', { n: ask.names }))}</p>
              <details><summary>{t('Ver o texto exato')}</summary><pre className="suggest-text">{ask.text}</pre></details>
              <div className="suggest-row">
                <button className="btn primary sm-btn" autoFocus onClick={suggest}>{t('Enviar para {name}', { name: destName(ask.to) })}</button>
                <button className="btn sm-btn" onClick={closeAsk}>{t('Cancelar')}</button>
              </div>
            </div>
          )}

          <AutoText className="textarea" value={p.instructions} placeholder={t('Instruções para os agentes (opcional)')} onChange={(v) => set({ instructions: v })} />
          <AutoText className="textarea" value={p.criteria} placeholder={t('Quando está pronto? (opcional)')} onChange={(v) => set({ criteria: v })} />

          <fieldset className="check-cfg">
            <legend><Terminal size={13} />{t('Teste do projeto')}</legend>
            <label className="field">
              <span>{t('Comando de teste (opcional)')}</span>
              <input className="input mono" value={p.testCommand} placeholder={t('ex.: npm test')} spellCheck={false} onChange={(e) => set({ testCommand: e.target.value })} />
            </label>
            {found && found.command !== p.testCommand.trim() && (
              <div className="suggest-row">
                <span className="muted">{t('Sugestão encontrada em {file}:', { file: found.source })} <code>{found.command}</code></span>
                <button className="btn sm-btn" onClick={() => set({ testCommand: found.command })}>{t('Usar')}</button>
              </div>
            )}
            <div className="row2">
              <label className="field">
                <span>{t('Tempo máximo do teste (segundos)')}</span>
                <input className="input" type="number" inputMode="numeric" min={CHECK_LIMITS.timeoutMin} max={CHECK_LIMITS.timeoutMax} value={timeoutText}
                  aria-invalid={oldTimeout || undefined} onChange={(e) => { setTimeoutText(e.target.value); setTouched((x) => ({ ...x, timeout: true })); setErr('') }} />
                {oldTimeout && <small className="warn-text">{t('Valor salvo fora da faixa. Ajuste para 1 a 3.600 antes de rodar a Equipe.')}</small>}
              </label>
              <label className="field">
                <span>{t('Máximo de rodadas da Equipe')}</span>
                <input className="input" type="number" inputMode="numeric" min={CHECK_LIMITS.roundsMin} max={CHECK_LIMITS.roundsMax} value={roundsText}
                  aria-invalid={oldRounds || undefined} onChange={(e) => { setRoundsText(e.target.value); setTouched((x) => ({ ...x, rounds: true })); setErr('') }} />
                {oldRounds && <small className="warn-text">{t('Valor salvo fora da faixa. Ajuste para 1 a 5 antes de rodar a Equipe.')}</small>}
              </label>
              <label className="field">
                <span>{t('Tempo total da tarefa (minutos)')}</span>
                <input className="input" type="number" inputMode="numeric" min={CHECK_LIMITS.minutesMin} max={CHECK_LIMITS.minutesMax} value={minutesText}
                  title={t('Conta desde o início, com o teste. Para enquanto a tarefa espera você responder a um pedido de permissão. No fim, a chamada em curso para, nenhuma nova é feita e a tarefa fica pendente.')}
                  aria-invalid={oldMinutes || undefined} onChange={(e) => { setMinutesText(e.target.value); setTouched((x) => ({ ...x, minutes: true })); setErr('') }} />
                {oldMinutes && <small className="warn-text">{t('Valor salvo fora da faixa. Ajuste para 1 a 240 antes de rodar a Equipe.')}</small>}
              </label>
            </div>
            <small className="muted check-dest">
              {p.path.trim() ? t('O comando roda em {path}, ou na branch separada da implementadora quando houver.', { path: p.path.trim() }) : t('O comando roda na pasta do projeto, ou na branch separada da implementadora quando houver.')}
              {' '}{ssh ? t('Por SSH o teste ainda não roda sozinho: a Equipe entrega a alteração para você conferir.')
                : !autoCheck ? t('Por enquanto o teste só roda sozinho no Windows: a Equipe entrega a alteração para você conferir.')
                : p.testCommand.trim() ? t('Ao salvar, você confirma este comando, o tempo e a pasta. Se o script do teste mudar, ele só roda depois de uma nova confirmação.')
                : t('Sem teste, a Equipe entrega a alteração para você conferir e confirmar.')}
            </small>
          </fieldset>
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
