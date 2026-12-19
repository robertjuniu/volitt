import { ArrowRightLeft, Bot, Gauge, Paperclip, Plus, SearchCheck, Shield, Square, UserCheck, Users, X, Zap } from 'lucide-react'
import { t } from '../../shared/i18n'
import { forwardRef, Fragment, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { capabilitiesFor, modelLabel } from '../../main/adapters'
import type { AgentDef, Connection, Option, UsageSnapshot } from '../../shared/types'
import { effortOptions, modelOptions } from './Project'
import { fileUrl } from './Activity'
import { api, filesFrom, usageKey, type AppState, type Conversation, type PaneCfg, type Profile } from './state'
import { Glyph, OptionList, Popover, SendArrow, fmtAgo, fmtDur, fmtIn, fmtTokens, sideColor, usageColor } from './ui'

export interface ComposerHandle { focus(): void; open(which: 'model' | 'effort' | 'mode' | 'usage'): void }

interface Props {
  state: AppState
  conv: Conversation
  connection?: Connection
  profile?: Profile
  busy: boolean
  /**
   * Revalidação: um teste do projeto pedido no cartão (ou recuperado depois da recarga) está rodando, mesmo sem agente
   * ativo. O Parar e o Esc ficam disponíveis; o envio de mensagens segue a regra de `busy`.
   */
  stoppable?: boolean
  onSend: (text: string, attachments: string[], now?: boolean) => void
  onStop: () => void
  onTarget: (t: 0 | 1 | 'team') => void
  onPatch: (idx: 0 | 1, patch: Partial<PaneCfg>) => void
  onCommand: (cmd: string, arg?: string) => void
  onToast: (text: string) => void
}

interface Cmd { id: string; label: string; hint: string; arg?: string; cli?: boolean }

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(p, ref) {
  const { conv, state } = p
  const [text, setText] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [cfgSide, setCfgSide] = useState<0 | 1>(0)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [slashHl, setSlashHl] = useState(0)
  const ta = useRef<HTMLTextAreaElement>(null)
  const anchors = useRef<Record<string, HTMLButtonElement | null>>({})

  const side: 0 | 1 = conv.target === 'team' ? cfgSide : conv.target
  const pane = conv.panes[side]
  const agentOf = (i: 0 | 1) => state.agents.find((a) => a.id === conv.panes[i].agentId)
  const agent = agentOf(side)
  const caps = capabilitiesFor(agent?.kind ?? 'plain')
  const acp = agent ? state.acpCaps[agent.id] : undefined

  useImperativeHandle(ref, () => ({ focus: () => ta.current?.focus(), open: (w) => setOpenKey(w) }), [])
  useEffect(() => { ta.current?.focus() }, [conv.id, conv.target])

  // Altura acompanha o texto.
  useEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.4) + 'px'
  }, [text])

  const models: Option[] = useMemo(() => (agent ? modelOptions(state, agent.id, pane.model) : []), [state, agent, pane.model])
  const efforts = agent ? effortOptions(state, agent.id, pane.model) : undefined
  // ACP: os modos do agente + o "Sem restrições" do Volitt, que aprova tudo sem perguntar.
  const modes: Option[] = agent?.kind === 'acp'
    ? [{ id: '', label: t('Padrão') }, ...(acp?.modes ?? []), { id: 'volitt-bypass', label: t('Sem restrições'), hint: t('aprova tudo sem perguntar') }]
    : caps.modes
  const label = (opts: Option[], id: string, fallback: string, fmt = (x: string) => x) => { const o = opts.find((x) => x.id === id); return o ? t(o.label) : id ? fmt(id) : fallback }

  const patch = (k: keyof PaneCfg, v: string, what: string) => {
    setOpenKey(null)
    if (pane[k] === v) return
    p.onPatch(side, { [k]: v })
    p.onToast(`${what}: vale na próxima mensagem.`)
    ta.current?.focus()
  }

  // ---------- Comandos com / ----------
  const commands: Cmd[] = useMemo(() => [
    { id: 'equipe', label: '/equipe', hint: t('Os dois juntos') },
    { id: 'a', label: '/a', hint: t('Falar só com {name}', { name: agentOf(0)?.name ?? t('o agente A') }) },
    { id: 'b', label: '/b', hint: t('Falar só com {name}', { name: agentOf(1)?.name ?? t('o agente B') }) },
    { id: 'trocar', label: '/trocar', hint: t('Trocar papéis') },
    { id: 'revisao', label: '/revisao', hint: t('Ligar ou desligar a revisão automática da Equipe') },
    { id: 'modelo', label: '/modelo', hint: t('Escolher o modelo') },
    { id: 'esforco', label: '/esforco', hint: t('Escolher o esforço') },
    { id: 'modo', label: '/modo', hint: t('Permissões') },
    { id: 'uso', label: '/uso', hint: t('Uso e limites') },
    { id: 'sessao', label: '/sessao', hint: t('Sessão nova') },
    { id: 'terminal', label: '/terminal', hint: t('Abrir esta sessão no terminal') },
    { id: 'previa', label: '/previa', hint: t('Abrir um site na prévia (ex.: /previa localhost:3000)') },
    { id: 'nova', label: '/nova', hint: t('Nova conversa') },
    { id: 'config', label: '/config', hint: t('Ajustes') },
    { id: 'tema', label: '/tema', hint: t('Alternar claro / escuro') },
    { id: 'atalhos', label: '/atalhos', hint: t('Atalhos') }
  ], [p.profile, conv.panes, state.agents]) // eslint-disable-line react-hooks/exhaustive-deps
  const slashOpen = text.startsWith('/') && !text.includes('\n')
  const q = text.slice(1).toLowerCase().trim()
  const own = slashOpen ? commands.filter((c) => c.label.slice(1).toLowerCase().startsWith(q) || (q.length > 1 && c.hint.toLowerCase().includes(q))) : []
  // Comandos e skills da CLI do lado escolhido: o texto vai direto para ela (fora do modo Equipe).
  const cliName = conv.target === 'team' ? '' : agentOf(conv.target)?.name ?? ''
  const cliAll = conv.target === 'team' ? [] : state.cliCommands[conv.panes[conv.target].agentId] ?? []
  const cli: Cmd[] = slashOpen && !q.includes(' ')
    ? cliAll.filter((c) => !commands.some((o) => o.label === '/' + c.name) && (c.name.toLowerCase().startsWith(q) || c.name.toLowerCase().includes(':' + q) || (q.length > 2 && c.name.toLowerCase().includes(q))))
        .slice(0, 40).map((c) => ({ id: 'cli', cli: true, label: '/' + c.name, arg: c.hint, hint: (c.description ?? '').replace(/\s+/g, ' ').slice(0, 110) }))
    : []
  const filtered = [...own, ...cli]
  useEffect(() => setSlashHl(0), [text])

  const runCommand = (c: Cmd) => {
    if (c.id === 'previa') { setText('/previa '); ta.current?.focus(); return }
    if (c.cli) {
      // Já digitado por inteiro: envia para a CLI. Senão, completa e espera os argumentos.
      if (text.trim() === c.label) { p.onSend(c.label, files); setText(''); setFiles([]) } else { setText(c.label + ' '); ta.current?.focus() }
      return
    }
    setText('')
    if (c.id === 'modelo') return setOpenKey('model')
    if (c.id === 'esforco') return setOpenKey('effort')
    if (c.id === 'modo') return setOpenKey('mode')
    if (c.id === 'uso') return setOpenKey('usage')
    p.onCommand(c.id, c.arg)
  }

  const submit = (now = false) => {
    const body = text.trim()
    // /previa <endereço>: abre na prévia em vez de mandar para o agente.
    const pv = /^\/previa\s+(\S+)/.exec(body)
    if (pv) { p.onCommand('previa', pv[1]); setText(''); return }
    if (slashOpen && filtered.length) return runCommand(filtered[slashHl])
    if (!body) return
    p.onSend(body, files, now)
    setText(''); setFiles([])
  }

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashOpen && filtered.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); return setSlashHl((h) => (h + 1) % filtered.length) }
      if (e.key === 'ArrowUp') { e.preventDefault(); return setSlashHl((h) => (h - 1 + filtered.length) % filtered.length) }
      if (e.key === 'Tab') { e.preventDefault(); return setText(filtered[slashHl].label + ' ') }
      if (e.key === 'Escape') { e.preventDefault(); return setText('') }
    }
    // Enter com o agente ocupado: fila. Ctrl+Enter: interrompe e manda já.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(e.ctrlKey || e.metaKey) }
    if (e.key === 'Escape' && (p.busy || p.stoppable)) { e.preventDefault(); p.onStop() }
  }

  const takeFiles = async (list: FileList) => { const f = await filesFrom(list); if (f.length) setFiles((x) => [...new Set([...x, ...f])]) }

  const addFiles = async () => {
    const f = await api.pickFiles()
    if (f.length) setFiles((x) => [...new Set([...x, ...f])])
    ta.current?.focus()
  }

  const target = conv.target
  const names = [agentOf(0)?.name ?? 'A', agentOf(1)?.name ?? 'B']
  const placeholder = target === 'team'
    ? (conv.autoReview === false ? t('Objetivo para a implementadora') : t('Objetivo para a equipe'))
    : t('Mensagem para {name}', { name: names[target] })
  const usage = agent && p.connection ? state.usage[usageKey(p.connection.id, agent.id)] : undefined
  const maxUtil = usage?.windows?.reduce((m, w) => Math.max(m, w.utilization ?? 0), 0)
  const ctl = (key: string) => ({
    ref: (el: HTMLButtonElement | null) => { anchors.current[key] = el },
    'aria-expanded': openKey === key, 'aria-haspopup': 'listbox' as const,
    onClick: () => setOpenKey(openKey === key ? null : key)
  })

  return (
    <div className="composer-wrap">
      <div className={`composer ${target === 'team' ? 'team' : ''}`} style={{ ['--side' as any]: target === 'team' ? undefined : sideColor(target) }}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); takeFiles(e.clipboardData.files) } }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); takeFiles(e.dataTransfer.files) } }}>
        {slashOpen && filtered.length > 0 && (
          <div className="pop slash" role="listbox" aria-label={t('Comandos')}>
            {filtered.map((c, i) => (
              <Fragment key={c.label}>
                {(i === 0 || (c.cli && !filtered[i - 1].cli)) && <div className="ttl">{c.cli ? cliName : 'Volitt'}</div>}
                <button className={`item ${i === slashHl ? 'hl' : ''}`} onMouseEnter={() => setSlashHl(i)} onMouseDown={(e) => { e.preventDefault(); runCommand(c) }}>
                  <span className="lines"><span className="mono">{c.label}{c.arg && <span className="arg"> {c.arg}</span>}</span>{c.hint && <span className="hint">{c.hint}</span>}</span>
                </button>
              </Fragment>
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="attachments">
            {files.map((f) => (
              <span className="attach" key={f} title={f}>{/\.(png|jpe?g|gif|webp|bmp)$/i.test(f) ? <img src={fileUrl(f)} alt="" /> : <Paperclip size={12} />}{f.split(/[\\/]/).pop()}
                <button className="icon-btn sm" aria-label={t('Remover anexo')} onClick={() => setFiles(files.filter((x) => x !== f))}><X size={12} /></button></span>
            ))}
          </div>
        )}
        <textarea ref={ta} rows={1} value={text} placeholder={placeholder} aria-label={t('Mensagem')}
          onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
        <div className="bar">
          <button className="icon-btn" title={t('Adicionar arquivos')} aria-label={t('Adicionar arquivos')} onClick={addFiles}><Plus size={17} /></button>

          <div className="seg" role="radiogroup" aria-label={t('Destino')}>
            {([0, 1] as const).map((i) => (
              <button key={i} role="radio" aria-checked={target === i} className={target === i ? 'on' : ''} title={`Ctrl+${i + 1}`} onClick={() => p.onTarget(i)}>
                <span className="dot" style={{ background: sideColor(i) }} />{names[i]}
              </button>
            ))}
            <button role="radio" aria-checked={target === 'team'} className={target === 'team' ? 'on' : ''} title="Ctrl+3" onClick={() => p.onTarget('team')}><Users size={13} />{t('Equipe')}</button>
          </div>

          <span className="sep" />
          {target === 'team' && (
            <div className="seg" aria-label={t('Agente que você está configurando')} title={t('Qual agente os seletores ao lado configuram')}>
              {([0, 1] as const).map((i) => (
                <button key={i} className={cfgSide === i ? 'on' : ''} onClick={() => setCfgSide(i)}>
                  <Glyph kind={agentOf(i)?.kind} name={names[i]} size={16} />
                  {i === conv.coordinator ? t('Coord.') : t('Impl.')}
                </button>
              ))}
            </div>
          )}
          {target === 'team' && (
            <button className="icon-btn" title={t('Trocar papéis')} aria-label={t('Trocar papéis')} onClick={() => p.onCommand('trocar')}><ArrowRightLeft size={15} /></button>
          )}
          {target === 'team' && (
            // Revisão automática (E5 · T22): desligada, a implementadora recebe o objetivo e você confere (segunda opinião no cartão).
            // Nome acessível fixo ("Revisão automática") com o estado visível dentro dele: pressionado = revisão ligada.
            <button className="ctl" aria-pressed={conv.autoReview !== false} onClick={() => p.onCommand('revisao')}
              aria-label={t('Revisão automática: {estado}', { estado: conv.autoReview === false ? t('Você confere') : t('Com revisão') })}
              title={conv.autoReview === false ? t('Só a implementadora trabalha; o teste roda e você confere. Clique para a coordenadora planejar e revisar.') : t('A coordenadora planeja e revisa cada rodada. Clique para você conferir sozinho (pode pedir uma segunda opinião no cartão).')}>
              {conv.autoReview === false ? <UserCheck size={14} /> : <SearchCheck size={14} />}
              <span className="val">{conv.autoReview === false ? t('Você confere') : t('Com revisão')}</span>
            </button>
          )}

          <button className="ctl" {...ctl('model')} title={caps.modelNote && t(caps.modelNote)}><Bot size={14} /><span className="val">{label(models, pane.model, t('Modelo padrão'), modelLabel)}</span></button>
          <button className={`ctl ${efforts ? '' : 'na'}`} {...ctl('effort')}><Zap size={14} /><span className="val">{efforts ? label(efforts, pane.effort, t('Esforço padrão')) : t('Sem esforço')}</span></button>
          <button className="ctl" {...ctl('mode')}><Shield size={14} /><span className="val">{pane.mode ? label(modes, pane.mode, pane.mode) : t('Permissões padrão')}</span></button>

          <span className="grow" />
          <button className="usage-btn" {...ctl('usage')} aria-label={t('Uso e limites')} title={t('Uso e limites')}>
            <span className={`ring ${maxUtil == null ? 'na' : ''}`} style={{ ['--p' as any]: Math.round((maxUtil ?? 0) * 100), ['--c' as any]: usageColor(maxUtil ?? 0) }} />
            {maxUtil != null ? `${Math.round(maxUtil * 100)}%` : <Gauge size={14} />}
          </button>
          {(p.busy || p.stoppable) && <button className="send stop" onClick={p.onStop} aria-label={t('Parar (Esc)')} title={t('Parar (Esc)')}><Square size={13} fill="currentColor" /></button>}
          {(!p.busy || text.trim()) && (
            <button className="send" onClick={() => submit()} disabled={!text.trim()} aria-label={p.busy ? t('Enviar para a fila (Enter) · Ctrl+Enter interrompe e envia já') : t('Enviar (Enter)')}
              title={p.busy ? (conv.target === 'team' ? t('Enviar para a coordenadora (entra no próximo passo dela)') : t('Enviar para a fila (Enter) · Ctrl+Enter interrompe e envia já')) : t('Enviar (Enter)')}>
              <SendArrow target={target} /></button>)}
        </div>

        <Popover anchor={anchors.current.model} open={openKey === 'model'} onClose={() => setOpenKey(null)}>
          <OptionList options={models} value={pane.model} onPick={(id) => patch('model', id, t('Modelo'))} />
        </Popover>
        <Popover anchor={anchors.current.effort} open={openKey === 'effort'} onClose={() => setOpenKey(null)}>
          {efforts
            ? <OptionList options={efforts} value={pane.effort} onPick={(id) => patch('effort', id, t('Esforço'))} />
            : <div className="note warn">{caps.effortUnavailable ? t(caps.effortUnavailable) : t('Este modelo não tem esforço.')}</div>}
        </Popover>
        <Popover anchor={anchors.current.mode} open={openKey === 'mode'} onClose={() => setOpenKey(null)}>
          <OptionList options={modes} value={pane.mode} onPick={(id) => patch('mode', id, t('Modo'))} />
          {target === 'team' && side === conv.coordinator && <div className="note">{t('Coordenadora: só leitura.')}</div>}
        </Popover>
        <Popover anchor={anchors.current.usage} open={openKey === 'usage'} onClose={() => setOpenKey(null)} align="end" className="usage-pop">
          {([0, 1] as const).map((i) => {
            const a = agentOf(i)
            return a && <UsageDetail key={i} agent={a} side={i} usage={p.connection ? state.usage[usageKey(p.connection.id, a.id)] : undefined} />
          })}
        </Popover>
      </div>
    </div>
  )
})

function UsageDetail({ agent, side, usage }: { agent: AgentDef; side: 0 | 1; usage?: UsageSnapshot }) {
  const caps = capabilitiesFor(agent.kind)
  const plan = usage?.plan === 'subscription' ? t('Assinatura') : usage?.plan === 'api' ? t('API (cobrança por uso)') : null
  const r = usage?.lastRun
  return (
    <div className="usage-agent">
      <div className="hd"><Glyph kind={agent.kind} name={agent.name} side={side} size={20} />{agent.name}
        {usage?.updatedAt ? <span className="upd" title={t('Atualizado')}>{fmtAgo(usage.updatedAt)}</span> : null}
        {plan && <span className="plan">{plan}</span>}</div>
      {usage?.windows?.length
        ? <div className="wins">{usage.windows.map((w) => (
            <div className="win" key={w.id} title={w.resetsAt ? fmtIn(w.resetsAt) : undefined}>
              <div className="row"><span className="lbl">{t(w.label)}</span><b>{w.utilization != null ? `${Math.round(w.utilization * 100)}%` : '—'}</b></div>
              <div className="meter"><i style={{ width: `${Math.round((w.utilization ?? 0) * 100)}%`, ['--c' as any]: usageColor(w.utilization ?? 0) }} /></div>
              <div className="reset">{w.resetsAt ? fmtIn(w.resetsAt) : t('sem uso')}</div>
            </div>))}</div>
        : <div className="na-note">{caps.quota ? t('Aparece após a primeira mensagem.') : t('Este CLI não informa a cota.')}</div>}
      {r && <div className="run">{t('Última: {in} entrada · {out} saída', { in: fmtTokens(r.input), out: fmtTokens(r.output) })}{r.durationMs ? ` · ${fmtDur(r.durationMs)}` : ''}
        {usage?.plan === 'api' && r.costUSD != null && <> · US$ {r.costUSD.toFixed(4)}</>}</div>}
    </div>
  )
}
