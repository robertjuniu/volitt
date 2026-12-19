import { GitBranch, Minimize2, SquareTerminal, AlertTriangle, ArrowRightLeft, Ban, Check, CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Info, KeyRound, Loader2, ShieldCheck, ShieldQuestion, ShieldX, Terminal, TimerOff, X, XCircle } from 'lucide-react'
import { t } from '../../shared/i18n'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EFFORT_LABEL, modelLabel } from '../../main/adapters'
import { isBackstage } from './Activity'
import type { AgentDef, Detection } from '../../shared/types'
import { bubbleAuthor, stripBlocks, type PaneStatus, type Runtime } from './engine'
import type { Msg, Pane, Part } from './state'
import type { TeamTask } from '../../shared/acceptance'
import { TaskCard, type TaskActions } from './TaskCard'
import { Fold, Glyph, Markdown, OptionList, Popover, fmtDur, fmtTokens, sideColor } from './ui'

const STATUS: Record<PaneStatus, string> = {
  idle: 'Pronto', thinking: 'Pensando', writing: 'Respondendo', tool: 'Executando ferramenta',
  perm: 'Aguardando aprovação', error: 'Erro', done: 'Concluído'
}

interface Props {
  idx: 0 | 1
  pane: Pane
  agent?: AgentDef
  agents: AgentDef[]
  detection?: Detection | 'loading'
  runtime?: Runtime
  role: 'coord' | 'impl' | null
  onSwapRoles: () => void
  onTerminal: () => void
  focused: boolean
  showThinking: boolean
  peerName: (from: string | undefined) => string
  onFocus: () => void
  onAgent: (agentId: string) => void
  onAnswer: (msgId: string, part: Extract<Part, { k: 'perm' }>, allow: boolean) => void
  onOpenSettings: () => void
  onLogin: () => void
  onCompact: () => void
  /** Liga/desliga a branch separada deste lado (ausente sem pasta de projeto). */
  onBranch?: () => void
  /** Tarefas da Equipe desta conversa (o cartão mostra o estado atual, não uma cópia). */
  tasks?: TeamTask[]
  taskActions?: TaskActions
  style?: React.CSSProperties
}

export function ChatPane(p: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const status = p.runtime?.status ?? 'idle'
  const busy = !!p.runtime?.runId

  const onScroll = () => {
    const el = scrollRef.current!
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }
  // Acompanha a resposta enquanto ela chega, sem puxar a tela se o usuário subiu para ler.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [p.pane.messages])

  // Bastidores (repasses, resumo da equipe, avisos) ficam no painel de atividade.
  const shown = p.pane.messages.filter((m) => !isBackstage(m))
  return (
    <section className={`pane ${p.focused ? 'focused' : ''}`} style={{ ...p.style, ['--side' as any]: sideColor(p.idx) }} onMouseDown={p.onFocus}>
      <PaneHead {...p} status={status} busy={busy} />
      <div className="scroll" ref={scrollRef} onScroll={onScroll}>
        {!shown.length
          ? <EmptyPane agent={p.agent} detection={p.detection} side={p.idx} onOpenSettings={p.onOpenSettings} onLogin={p.onLogin} />
          : (
            <div className="thread">
              {shown.map((m) => (
                <Message key={m.id} m={m} side={p.idx} agentName={m.agent ?? p.agent?.name ?? t('Agente')} author={bubbleAuthor(m, p.agent?.name)} showThinking={p.showThinking}
                  peerName={p.peerName} onAnswer={(part, allow) => p.onAnswer(m.id, part, allow)} onLogin={p.onLogin}
                  tasks={p.tasks} taskActions={p.taskActions} />
              ))}
            </div>
          )}
      </div>
    </section>
  )
}

function PaneHead(p: Props & { status: PaneStatus; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const [, tick] = useState(0)
  useEffect(() => { if (!p.busy) return; const timer = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(timer) }, [p.busy])
  const elapsed = p.busy && p.runtime?.startedAt ? Math.floor((Date.now() - p.runtime.startedAt) / 1000) : 0
  const sub = [p.pane.branch && `⑂ ${p.pane.branch.replace(/^volitt\//, '')}`, t(modelLabel(p.pane.model)), p.pane.effort && t('esforço {level}', { level: t(EFFORT_LABEL[p.pane.effort] ?? p.pane.effort).toLowerCase() })].filter(Boolean).join(' · ')
  // Bolinha de estado: verde = pronto, cor do lado pulsando = trabalhando, amarelo = aguardando aprovação, vermelho = problema, cinza = verificando.
  const d = p.detection && p.detection !== 'loading' ? p.detection : undefined
  const broken = d && (!d.found || d.login?.ok === false)
  const cls = p.status === 'perm' ? 'perm' : p.busy ? 'busy' : p.status === 'error' || broken ? 'error' : d ? 'done' : ''
  const label = p.busy || p.status === 'perm' || p.status === 'error' ? t(STATUS[p.status]) : !d ? t('Verificando') : !d.found ? t('CLI não encontrada') : d.login?.ok === false ? t('Sem login') : t('Pronto')
  return (
    <header className="pane-head">
      <button ref={btn} className="agent-btn" onClick={() => setOpen(!open)} aria-expanded={open} disabled={p.busy} title={p.busy ? t('Aguarde a resposta terminar para trocar o agente') : t('Trocar agente')}>
        <Glyph kind={p.agent?.kind} name={p.agent?.name ?? '?'} side={p.idx} />
        <span className="lbl"><span className="nm">{p.agent?.name ?? t('Sem agente')}</span><span className="sub">{sub}</span></span>
        <ChevronDown size={14} className="muted" />
      </button>
      {p.pane.ctx && <ContextMeter ctx={p.pane.ctx} kind={p.agent?.kind} busy={p.busy} onCompact={p.onCompact} />}
      <span className={`status ${cls}`} aria-live="polite" title={label} aria-label={label}>
        <i />{p.busy && elapsed > 1 && <span className="timer">{elapsed}s</span>}
      </span>
      <Popover anchor={btn.current} open={open} onClose={() => setOpen(false)} placement="bottom">
        <div className="ttl">Agente do lado {'AB'[p.idx]}</div>
        <OptionList value={p.pane.agentId} options={p.agents.map((a) => ({ id: a.id, label: a.name, hint: `${a.command} ${a.args.join(' ')}`.trim() }))}
          onPick={(id) => { setOpen(false); if (id !== p.pane.agentId) p.onAgent(id) }} />
        <hr />
        <button className="item" onClick={() => { setOpen(false); p.onTerminal() }}><SquareTerminal size={14} />{t('Abrir no terminal')}</button>
        {p.onBranch && <button className="item" onClick={() => { setOpen(false); p.onBranch!() }}><GitBranch size={14} />{p.pane.cwd ? t('Voltar à pasta principal') : t('Trabalhar numa branch separada')}</button>}
      </Popover>
    </header>
  )
}

/** Quanto da janela de contexto a conversa deste lado ocupa; no Claude dá para compactar na hora. */
function ContextMeter({ ctx, kind, busy, onCompact }: { ctx: NonNullable<Pane['ctx']>; kind?: string; busy: boolean; onCompact: () => void }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const pct = ctx.window ? Math.min(100, Math.round((ctx.used / ctx.window) * 100)) : null
  const level = pct == null ? '' : pct >= 85 ? 'hot' : pct >= 65 ? 'warm' : ''
  return (
    <>
      <button ref={btn} className={`ctx-btn ${level}`} onClick={() => setOpen(!open)} aria-expanded={open} title={t('Janela de contexto')}>
        <span className="ctx-bar"><i style={{ width: `${pct ?? 0}%` }} /></span>{pct != null ? `${pct}%` : fmtTokens(ctx.used)}
      </button>
      <Popover anchor={btn.current} open={open} onClose={() => setOpen(false)} placement="bottom">
        <div className="note">{ctx.window ? t('{used} de {window} tokens na janela de contexto.', { used: fmtTokens(ctx.used), window: fmtTokens(ctx.window) }) : t('{used} tokens na janela de contexto.', { used: fmtTokens(ctx.used) })} {t('O CLI compacta sozinho perto do limite.')}</div>
        {kind === 'claude' && <button className="item" disabled={busy} onClick={() => { setOpen(false); onCompact() }}><Minimize2 size={14} />{t('Compactar agora')}</button>}
      </Popover>
    </>
  )
}

function EmptyPane({ agent, detection, side, onOpenSettings, onLogin }: { agent?: AgentDef; detection?: Detection | 'loading'; side: 0 | 1; onOpenSettings: () => void; onLogin: () => void }) {
  const d = detection && detection !== 'loading' ? detection : null
  return (
    <div className="empty">
      <div className="inner">
        <div className="big-glyph-wrap" style={{ ['--side' as any]: sideColor(side) }}><Glyph kind={agent?.kind} name={agent?.name ?? '?'} size={52} /></div>
        <h3>{agent ? t('Converse com {name}', { name: agent.name }) : t('Escolha um agente')}</h3>
        {detection === 'loading' && <p style={{ marginTop: 12 }}><Loader2 size={13} className="spin" style={{ verticalAlign: -2 }} /> {t('Verificando…')}</p>}
        {d && !d.found && (
          <div className="warn"><b>{t('CLI não encontrado')}</b>{d.error ?? d.hint}
            <div style={{ marginTop: 8 }}><button className="btn" onClick={onOpenSettings}>{t('Diagnóstico')}</button></div></div>
        )}
        {d?.found && d.login?.ok === false && (
          <div className="warn"><b>{t('Login necessário')}</b>{d.login.label}
            <div style={{ marginTop: 8 }}><button className="btn" onClick={onLogin}><KeyRound size={14} />{t('Entrar')}</button></div></div>
        )}
      </div>
    </div>
  )
}

const Message = memo(function Message({ m, side, agentName, author, showThinking, peerName, onAnswer, onLogin, tasks, taskActions }: {
  m: Msg; side: 0 | 1; agentName: string; author?: string | null; showThinking: boolean; peerName: (f?: string) => string; onLogin: () => void
  onAnswer: (part: Extract<Part, { k: 'perm' }>, allow: boolean) => void
  tasks?: TeamTask[]; taskActions?: TaskActions
}) {
  if (m.from === 'user') return <div className={`msg user ${m.status === 'queued' ? 'queued' : ''}`}>{m.parts.map((x, i) => x.k === 'text' && <Markdown key={i} text={x.text} />)}{m.status === 'queued' && <span className="queued-tag">{t('na fila')}</span>}</div>
  if (m.from === 'peer') {
    return (
      <div className="msg">
        <Relay side={side} title={t('Recebido de {name}', { name: peerName(m.peer) })} body={m.parts.map((x) => (x.k === 'text' ? x.text : '')).join('\n')} markdown />
      </div>
    )
  }
  if (m.from === 'app') {
    const card = m.parts.find((x) => x.k === 'task')
    if (card?.k === 'task') return <div className="msg"><TaskCard task={tasks?.find((x) => x.id === card.taskId)} actions={taskActions} /></div>
    const special = m.parts.find((x) => x.k === 'handoff' || x.k === 'check' || x.k === 'summary')
    if (special) return <div className="msg">{m.parts.map((x, i) => <PartView key={i} part={x} side={side} onAnswer={onAnswer} showThinking={showThinking} />)}</div>
    return (
      <div className={`msg app ${m.error ? 'error' : ''}`} role={m.error ? 'alert' : undefined}>
        {m.error ? <AlertTriangle size={14} /> : <Info size={14} />}
        <span><b style={{ fontWeight: 600 }}>Volitt · </b>{m.parts.map((x) => (x.k === 'text' ? x.text : '')).join(' ') || m.error?.message}</span>
      </div>
    )
  }
  const streaming = m.status === 'streaming'
  const last = m.parts[m.parts.length - 1]
  return (
    <div className="msg agent" aria-busy={streaming}>
      {author && <div className="msg-author">{author}</div>}
      {m.parts.map((x, i) => <PartView key={i} part={x} side={side} onAnswer={onAnswer} showThinking={showThinking} caret={streaming && x === last && x.k === 'text'} />)}
      {streaming && (!last || last.k !== 'text') && <div className="typing" aria-label={t('{name} está trabalhando', { name: agentName })}><i /><i /><i /></div>}
      {m.error && <ErrorCard error={m.error} onLogin={onLogin} />}
      {m.status === 'stopped' && <div className="stopped-note"><CircleSlash size={13} /> {t('Interrompido')}</div>}
      {m.status === 'done' && m.meta && (
        <div className="meta">
          {m.meta.model && <span>{modelLabel(m.meta.model)}</span>}
          {m.meta.input != null && <span>{t('{in} entrada · {out} saída', { in: fmtTokens(m.meta.input), out: fmtTokens(m.meta.output) })}</span>}
          {m.meta.durationMs != null && <span>{fmtDur(m.meta.durationMs)}</span>}
        </div>
      )}
    </div>
  )
})

/** Passagem entre agentes: uma linha com prévia; abre com animação ao clicar. */
function Relay({ side, title, body, out, markdown }: { side: 0 | 1; title: string; body: string; out?: boolean; markdown?: boolean }) {
  const [open, setOpen] = useState(false)
  const preview = body.replace(/[#*`>_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return (
    <div className={`relay ${out ? 'out' : 'in'} ${open ? 'open' : ''}`}
      style={{ ['--peer' as any]: sideColor((1 - side) as 0 | 1), ['--dx' as any]: side === 0 ? '-12px' : '12px' }}>
      <button className="relay-head" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? t('Recolher') : t('Ver tudo')}>
        <ArrowRightLeft size={13} className="arrow" />
        <span className="ttl">{title}</span>
        {!open && <span className="pv">{preview}</span>}
        <ChevronRight size={14} className="chev" />
      </button>
      <div className="relay-body"><div><div className="inner">{markdown ? <Markdown text={body} /> : <div className="plain">{body}</div>}</div></div></div>
    </div>
  )
}

function ErrorCard({ error, onLogin }: { error: { message: string; kind?: string }; onLogin: () => void }) {
  // Prazo da tarefa (E4): a execução parou no limite que a pessoa definiu, não falhou; o cartão da tarefa diz o que ficou pendente.
  const title = error.kind === 'auth' ? t('Sem login') : error.kind === 'quota' ? t('Limite atingido') : error.kind === 'missing' ? t('CLI não encontrado')
    : error.kind === 'deadline' ? t('Tempo esgotado') : error.kind === 'trust' ? t('Pasta não confiável') : t('Falhou')
  const fix = error.kind === 'auth' ? '' : error.kind === 'missing' ? t('Veja Ajustes → Agentes.') : ''
  return (
    <div className={`err-card ${error.kind === 'quota' || error.kind === 'deadline' || error.kind === 'trust' ? 'quota' : ''}`} role="alert">
      {error.kind === 'auth' ? <KeyRound size={16} /> : error.kind === 'quota' ? <Ban size={16} /> : error.kind === 'deadline' ? <TimerOff size={16} />
        : error.kind === 'trust' ? <ShieldQuestion size={16} /> : <XCircle size={16} />}
      <div><b>{title}</b><div className="body">{error.message}{fix && `\n${fix}`}</div>
        {error.kind === 'auth' && <button className="btn" style={{ marginTop: 8 }} onClick={onLogin}><KeyRound size={14} />{t('Entrar')}</button>}</div>
    </div>
  )
}

function PartView({ part, side, onAnswer, showThinking, caret }: { part: Part; side: 0 | 1; showThinking: boolean; caret?: boolean; onAnswer: (p: Extract<Part, { k: 'perm' }>, allow: boolean) => void }) {
  // Ferramentas, raciocínio e avisos da CLI ficam no painel de atividade, não no chat; o cartão da tarefa é da mensagem.
  if (part.k === 'tool' || part.k === 'thinking' || part.k === 'task') return null
  switch (part.k) {
    case 'text':
      { const body = stripBlocks(part.text); return <>{body && <Markdown text={body} />}{caret && <span className="caret" />}</> }
    case 'perm':
      if (part.state !== 'pending') {
        return (
          <Fold className={`perm-done ${part.state}`} head={<>
            <span className={`st-ico ${part.state === 'allowed' ? 'done' : 'error'}`}>{part.state === 'allowed' ? <ShieldCheck size={14} /> : <ShieldX size={14} />}</span>
            <span className="t">{part.state === 'allowed' ? t('Permitido') : t('Negado')} · <span className="mono">{part.title}</span></span></>}>
            {part.detail && <pre>{part.detail}</pre>}
          </Fold>
        )
      }
      return (
        <div className={`perm-card ${part.state}`}>
          <div className="h"><ShieldQuestion size={16} style={{ color: 'var(--warn)' }} />{part.state === 'pending' ? t('O agente pede permissão para:') : t('Pedido de permissão')}</div>
          <div className="mono" style={{ marginTop: 6, fontSize: 12.5 }}>{part.title}</div>
          {part.detail && <pre>{part.detail}</pre>}
          {part.state === 'pending'
            ? <div className="acts">
                <button className="btn primary" onClick={() => onAnswer(part, true)}><Check size={14} />{t('Permitir')}</button>
                <button className="btn" onClick={() => onAnswer(part, false)}><X size={14} />{t('Negar')}</button>
              </div>
            : <div className="res">{part.state === 'allowed' ? t('Permitido por você.') : t('Negado.')}</div>}
        </div>
      )
    case 'handoff':
      return (
        <Relay side={side} out title={`${part.title} → ${part.peer}`} body={part.body} />
      )
    case 'check':
      return (
        <div className={`check ${part.ok === true ? 'ok' : part.ok === false ? 'bad' : ''}`}>
          <Fold defaultOpen={part.ok === false} head={<>
            <span className={`st-ico ${part.ok === true ? 'done' : part.ok === false ? 'error' : ''}`}>{part.ok === true ? <CheckCircle2 size={14} /> : part.ok === false ? <XCircle size={14} /> : <Info size={14} />}</span>
            <Terminal size={13} className="muted" /><span className="t">{part.title}</span><span className="muted">{fmtDur(part.durationMs)}</span></>}>
            <pre>{part.output || t('Sem saída.')}</pre>
          </Fold>
        </div>
      )
    case 'summary':
      return (
        <div className="summary">
          <h4><CheckCircle2 size={16} />{t('Tarefa em equipe')} · {part.decision}</h4>
          {part.items.map((it) => (
            <div className="it" key={it.label}><b>{it.label}</b><ul>{it.values.map((v, i) => <li key={i}>{v}</li>)}</ul></div>
          ))}
        </div>
      )
  }
}
