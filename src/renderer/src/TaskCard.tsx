import { AlertTriangle, CheckCircle2, ChevronRight, CircleDot, Download, Loader2, MessagesSquare, Play, RotateCcw, Settings2, UserCheck, XCircle } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { t } from '../../shared/i18n'
import type { TeamTask } from '../../shared/acceptance'
import type { ReviewAccess } from '../../shared/review-access'
import { buildManifest } from '../../shared/manifest'
import { api } from './state'
import { ORIGIN_LABEL, taskView, type Fact, type Tone } from './task-view'

export interface TaskActions {
  /** O projeto tem comando de teste confirmado: "Rodar teste" em vez de "Configurar teste". */
  hasCheck: boolean
  /** Este computador roda o teste sozinho (Windows local). */
  canAutoCheck: boolean
  /** Tarefas com teste rodando agora, depois da entrega. */
  running: Record<string, true>
  /** Equipe trabalhando nesta conversa: as ações esperam ela terminar. */
  busy: boolean
  /** changed: a pasta mudou depois da entrega (a tarefa ficou pendente com a versão atual); null: nada mudou. */
  onConfirm: (taskId: string, revision: number) => Promise<'confirmed' | 'changed' | null>
  onRunCheck: (taskId: string) => void
  onConfigure: () => void
  /** Acesso da coordenadora pela matriz: a segunda opinião só existe com modo só leitura conferido (E5 · T22). */
  reviewer?: ReviewAccess
  /** Tarefas com uma segunda opinião em andamento. */
  opinions?: Record<string, true>
  onOpinion?: (taskId: string) => Promise<'done' | 'changed' | 'failed' | null>
  /** Mais uma rodada com os achados escolhidos pela pessoa (E5 · T21). */
  onExtend?: (taskId: string, chosen: string[]) => void
}

const TONE_ICON: Record<Tone, React.ReactNode> = {
  ok: <CheckCircle2 size={16} />, info: <CircleDot size={16} />, warn: <AlertTriangle size={16} />, bad: <XCircle size={16} />
}

/** Cartão da tarefa em equipe: estado real (do contrato), fatos com a origem de cada um e a decisão de quem confere. */
export function TaskCard({ task, actions }: { task?: TeamTask; actions?: TaskActions }) {
  const head = useRef<HTMLHeadingElement>(null)
  const [said, setSaid] = useState('')
  const [checking, setChecking] = useState(false)
  const [exported, setExported] = useState<{ ok: boolean; text: string } | null>(null)
  // Achados desmarcados pela pessoa (o resto vai para a implementadora). Chave = texto do achado.
  const [skip, setSkip] = useState<Record<string, true>>({})
  const ids = useId()
  if (!task) {
    return <div className="task-card tone-info"><h4><CircleDot size={16} />{t('Tarefa em equipe')}</h4><p className="lead">{t('Sem registro desta tarefa. O histórico acima continua como estava.')}</p></div>
  }
  const v = taskView(task, { hasCheck: !!actions?.hasCheck, canAutoCheck: !!actions?.canAutoCheck, reviewer: actions?.reviewer })
  const running = !!actions?.running[task.id]
  const opining = !!actions?.opinions?.[task.id]
  const busy = !!actions?.busy || running || checking || opining
  const chosen = v.findings.filter((f) => !skip[f])
  /** Depois de uma ação, o foco volta ao título do cartão e o resultado é anunciado. */
  const settle = (text: string) => { setSaid(text); requestAnimationFrame(() => head.current?.focus()) }
  const opinion = async () => {
    if (!actions?.onOpinion || busy) return
    const r = await actions.onOpinion(task.id)
    settle(r === 'done' ? t('Segunda opinião registrada nesta tarefa.') : r === 'changed' ? t('A pasta mudou depois da entrega. O cartão mostra a versão atual; peça de novo para opinar sobre ela.')
      : r === 'failed' ? t('A segunda opinião não chegou. Veja o erro na conversa.') : '')
  }
  const extend = () => {
    if (!actions?.onExtend || busy || !chosen.length) return
    actions.onExtend(task.id, chosen)
    settle(t('Correção pedida à implementadora: {n} achado(s).', { n: chosen.length }))
  }
  const confirm = async () => {
    if (!actions || checking) return
    // Com candidato, a pasta é conferida antes de gravar: se mudou, o cartão passa a mostrar a versão atual.
    setChecking(true)
    let r: 'confirmed' | 'changed' | null = null
    try { r = await actions.onConfirm(task.id, task.revision) } finally { setChecking(false) }
    // Foco volta ao título do cartão (o botão some ou o estado muda).
    settle(r === 'confirmed' ? t('Confirmado por você. O registro fica nesta conversa.')
      : r === 'changed' ? t('A pasta mudou depois da entrega. Nada foi confirmado: confira a versão atual.') : '')
  }
  // Exportação por escolha da pessoa (E4 · T17): só metadados da tarefa (sem objetivo, prompts, respostas, caminhos nem comando).
  // O resultado fica visível ao lado do botão (com o caminho escolhido), e é anunciado ao leitor de tela; cancelar não diz nada.
  const exportManifest = async () => {
    setExported(null)
    const version = await api.appVersion().catch(() => null)
    const r: { ok: boolean; path?: string; canceled?: boolean; error?: string } = await api
      .saveManifest(JSON.stringify(buildManifest(task, { appVersion: version }), null, 2), task.id).catch((e) => ({ ok: false, error: String(e?.message ?? e) }))
    setExported(r.ok ? { ok: true, text: r.path ? t('Metadados salvos em {path}', { path: r.path }) : t('Metadados da tarefa exportados.') }
      : r.canceled ? null : { ok: false, text: t('Não deu para exportar: {error}', { error: r.error ?? '' }) })
  }
  return (
    <section className={`task-card tone-${v.tone}`} aria-labelledby={`task-${task.id}`}>
      <h4 id={`task-${task.id}`} ref={head} tabIndex={-1}>
        {running ? <Loader2 size={16} className="spin" /> : TONE_ICON[v.tone]}
        <span>{v.title}</span>
        <span className="muted round">{v.round.n > 0 ? t('rodada {n} de {max}', { n: v.round.n, max: v.round.max }) : t('antes da primeira rodada')}</span>
      </h4>
      <p className="goal" title={task.goal}>{task.goal}</p>
      {v.lead && <p className="lead">{v.lead}</p>}
      <dl className="facts">
        {v.facts.map((f) => <FactRow key={f.label} f={f} />)}
      </dl>
      {actions?.onExtend && v.findings.length > 0 && (
        <fieldset className="findings" disabled={busy}>
          <legend>{t('Achados para a implementadora corrigir')}</legend>
          {v.findings.map((f, i) => (
            <label key={f} className="finding">
              <input type="checkbox" checked={!skip[f]} aria-describedby={`${ids}-f${i}`}
                onChange={(e) => setSkip((x) => { const n = { ...x }; if (e.target.checked) delete n[f]; else n[f] = true; return n })} />
              <span id={`${ids}-f${i}`}>{f}</span>
            </label>
          ))}
        </fieldset>
      )}
      {v.next && <p className="next" id={`${ids}-next`}>{v.next}</p>}
      {actions && (v.canConfirm || v.check || v.opinion || (actions.onExtend && v.findings.length > 0)) && (
        <div className="acts" role="group" aria-label={t('Ações da tarefa')} aria-describedby={v.next ? `${ids}-next` : undefined}>
          {actions.onExtend && v.findings.length > 0 && <button className="btn" disabled={busy || !chosen.length} onClick={extend}
            title={t('Manda os achados marcados para a mesma implementadora, numa rodada a mais. A revisão nova invalida o parecer e o teste desta.')}>
            <RotateCcw size={14} />{t('Pedir correção ({n})', { n: chosen.length })}</button>}
          {v.check === 'run' && <button className="btn" disabled={busy} onClick={() => actions.onRunCheck(task.id)}>{running ? <Loader2 size={14} className="spin" /> : <Play size={14} />}{running ? t('Rodando teste…') : t('Rodar teste')}</button>}
          {v.check === 'configure' && <button className="btn" disabled={busy} onClick={actions.onConfigure}><Settings2 size={14} />{t('Configurar teste')}</button>}
          {v.opinion && actions.onOpinion && <button className="btn" disabled={busy} onClick={opinion}
            title={t('Pede a {name} um parecer sobre esta versão, numa sessão nova e só leitura. É uma opinião: não aceita nada sozinha.', { name: task.reviewer })}>
            {opining ? <Loader2 size={14} className="spin" /> : <MessagesSquare size={14} />}{opining ? t('Pedindo segunda opinião…') : t('Pedir segunda opinião')}</button>}
          {v.canConfirm && <button className="btn primary" disabled={busy} onClick={confirm} title={t('Registra que você conferiu a alteração. Não marca o teste como passado.')}><UserCheck size={14} />{t('Confirmar manualmente')}</button>}
        </div>
      )}
      {task.calls && task.state !== 'running' && (
        <div className="acts export">
          <button className="btn sm-btn" onClick={exportManifest} title={t('Salva um arquivo com os metadados desta tarefa: chamadas, tempos, limites e estado. Sem textos, caminhos nem comandos.')}>
            <Download size={13} />{t('Exportar metadados')}</button>
          <span className={`export-said ${exported && !exported.ok ? 'bad' : ''}`} role="status" aria-live="polite">{exported?.text}</span>
        </div>
      )}
      <div className="sr-only" role="status" aria-live="polite">{said}</div>
    </section>
  )
}

function FactRow({ f }: { f: Fact }) {
  const [open, setOpen] = useState(false)
  const who = f.by ? `${t(ORIGIN_LABEL[f.origin])} · ${f.by}` : t(ORIGIN_LABEL[f.origin])
  return (
    <div className={`fact ${f.tone ? `tone-${f.tone}` : ''}`}>
      <dt>{f.label}<span className={`origin o-${f.origin}`}>{who}</span></dt>
      <dd>
        {f.detail
          ? <button className="fact-toggle" aria-expanded={open} onClick={() => setOpen(!open)}><span>{f.value}</span><ChevronRight size={13} className="chev" /></button>
          : <span>{f.value}</span>}
        {open && f.detail && <pre>{f.detail}</pre>}
      </dd>
    </div>
  )
}
