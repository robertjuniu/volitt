import { AlertTriangle, ArrowLeftRight, CheckCircle2, ChevronRight, CircleDot, Download, Link2, Loader2, MessagesSquare, Play, RotateCcw, Settings2, UserCheck, XCircle } from 'lucide-react'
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
  onRunCheck: (taskId: string, extend?: boolean) => void
  onConfigure: () => void
  /** Acesso da coordenadora pela matriz: a segunda opinião só existe com modo só leitura conferido (E5 · T22). */
  reviewer?: ReviewAccess
  /** Tarefas com uma segunda opinião em andamento. */
  opinions?: Record<string, true>
  onOpinion?: (taskId: string, extend?: boolean) => Promise<'done' | 'changed' | 'failed' | 'refused' | 'budget' | null>
  /** Mais uma rodada com os achados escolhidos pela pessoa (E5 · T21). */
  onExtend?: (taskId: string, chosen: string[]) => void
  /**
   * Revalidação de POST-001: o teste de cada tarefa é o que ela exige. hasCheck = há autorização desse comando;
   * adopt = o comando que o projeto usa agora, quando é outro (a troca é decisão registrada, onAdopt).
   */
  checkFor?: (task: TeamTask) => { hasCheck: boolean; adopt?: string }
  onAdopt?: (taskId: string) => boolean
  /** Revalidação de POST-002: vincular uma tarefa anterior ao vínculo antes de pedir a correção. */
  onReconcile?: (taskId: string) => boolean
  /** Tarefas cuja pasta está sendo reconferida ao abrir a conversa (uma ação pedida agora termina depois). */
  rechecking?: Record<string, true>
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
  const cf = actions?.checkFor?.(task)
  const v = taskView(task, { hasCheck: cf ? cf.hasCheck : !!actions?.hasCheck, canAutoCheck: !!actions?.canAutoCheck, reviewer: actions?.reviewer, adopt: cf?.adopt })
  const rechecking = !!actions?.rechecking?.[task.id]
  const running = !!actions?.running[task.id]
  const opining = !!actions?.opinions?.[task.id]
  const busy = !!actions?.busy || running || checking || opining
  const chosen = v.findings.filter((f) => !skip[f])
  /** Depois de uma ação, o foco volta ao título do cartão e o resultado é anunciado. */
  const settle = (text: string) => { setSaid(text); requestAnimationFrame(() => head.current?.focus()) }
  const opinion = async () => {
    if (!actions?.onOpinion || busy) return
    const r = await actions.onOpinion(task.id, v.opinionExtends)
    settle(r === 'done' ? t('Segunda opinião registrada nesta tarefa.') : r === 'changed' ? t('A pasta mudou depois da entrega. O cartão mostra a versão atual; peça de novo para opinar sobre ela.')
      : r === 'failed' ? t('A segunda opinião não chegou. Veja o erro na conversa.')
        : r === 'refused' ? t('A segunda opinião não foi pedida: a leitura exclusiva da coordenadora não foi comprovada nesta combinação. Confira você a alteração.')
          : r === 'budget' ? t('A segunda opinião não foi pedida: o saldo desta tarefa acabou.') : '')
  }
  const extend = () => {
    if (!actions?.onExtend || busy || !chosen.length) return
    actions.onExtend(task.id, chosen)
    settle(t('Correção pedida à implementadora: {n} achado(s).', { n: chosen.length }))
  }
  const adopt = () => {
    if (!actions?.onAdopt || busy || !v.adopt) return
    const cmd = v.adopt
    settle(actions.onAdopt(task.id) ? t('O teste exigido por esta tarefa agora é {cmd}. Rode o teste para conferir esta versão.', { cmd }) : t('Não deu para trocar o teste exigido desta tarefa.'))
  }
  const reconcile = () => {
    if (!actions?.onReconcile || busy) return
    settle(actions.onReconcile(task.id) ? t('Tarefa vinculada a {writer} em {cwd}. Agora dá para pedir a correção.', { writer: task.writer, cwd: task.cwd }) : t('Não deu para vincular esta tarefa. O motivo está na conversa.'))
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
      {(checking || rechecking) && <p className="next wait" role="status"><Loader2 size={13} className="spin" />{checking ? t('Conferindo a pasta antes de registrar…') : t('Conferindo se a pasta ainda é a versão entregue… uma ação pedida agora termina depois da leitura.')}</p>}
      {actions && (v.canConfirm || v.check || v.opinion || v.adopt || (actions.onExtend && v.findings.length > 0)) && (
        <div className="acts" role="group" aria-label={t('Ações da tarefa')} aria-describedby={v.next ? `${ids}-next` : undefined}>
          {v.reconcile && actions.onReconcile && <button className="btn" disabled={busy} onClick={reconcile}
            title={t('Esta tarefa foi gravada por uma versão anterior. Vincular registra que {writer}, em {cwd}, é a implementadora desta tarefa; só vale se for a mesma do registro.', { writer: task.writer, cwd: task.cwd })}>
            <Link2 size={14} />{t('Vincular esta tarefa')}</button>}
          {actions.onExtend && v.findings.length > 0 && <button className="btn" disabled={busy || !chosen.length || v.reconcile} onClick={extend}
            title={t('Manda os achados marcados para a mesma implementadora, numa rodada a mais. A revisão nova invalida o parecer e o teste desta.')}>
            <RotateCcw size={14} />{t('Pedir correção ({n})', { n: chosen.length })}</button>}
          {v.check === 'run' && <button className="btn" disabled={busy} onClick={() => actions.onRunCheck(task.id, v.checkExtends)}
            title={v.checkExtends ? t('O tempo total desta tarefa acabou. Rodar o teste registra uma ampliação: o tempo total de novo, a partir de agora.') : undefined}>
            {running ? <Loader2 size={14} className="spin" /> : <Play size={14} />}{running ? t('Rodando teste…') : v.checkExtends ? t('Rodar teste (+tempo)') : t('Rodar teste')}</button>}
          {v.check === 'configure' && <button className="btn" disabled={busy} onClick={actions.onConfigure}><Settings2 size={14} />{t('Configurar teste')}</button>}
          {v.adopt && actions.onAdopt && <button className="btn" disabled={busy} onClick={adopt}
            title={t('Grava nesta tarefa que o teste exigido passa a ser {cmd}. Não roda nada e não confirma nada: o teste novo ainda precisa passar.', { cmd: v.adopt })}>
            <ArrowLeftRight size={14} />{t('Exigir {cmd} nesta tarefa', { cmd: v.adopt })}</button>}
          {v.opinion && actions.onOpinion && <button className="btn" disabled={busy} onClick={opinion}
            title={[t('Pede a {name} um parecer sobre esta versão, numa sessão nova e só leitura. É uma opinião: não aceita nada sozinha.', { name: task.reviewer }),
              v.opinionExtends && t('O saldo desta tarefa acabou: pedir registra uma ampliação de uma chamada e o tempo total de novo.')].filter(Boolean).join(' ')}>
            {opining ? <Loader2 size={14} className="spin" /> : <MessagesSquare size={14} />}{opining ? t('Pedindo segunda opinião…') : v.opinionExtends ? t('Pedir segunda opinião (+1 chamada)') : t('Pedir segunda opinião')}</button>}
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
