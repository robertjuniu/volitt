import { Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { t } from '../../shared/i18n'
import { useCallback, useEffect, useState } from 'react'
import type { AgentDef, Connection } from '../../shared/types'
import { api, type AppState } from './state'
import { Glyph, Select } from './ui'
import type { SkillPreview } from '../../main/skills'
import { connOptions } from './Settings'

/** Quais CLIs têm gerenciamento de extensões e como falar com cada uma. */
type Flavor = 'claude' | 'codex' | 'agy'
const flavorOf = (a: AgentDef): Flavor | null =>
  a.kind === 'claude' ? 'claude' : a.kind === 'codex' ? 'codex' : a.kind === 'acp' && /(^|[\\/])agy(\.exe)?$/i.test(a.command) ? 'agy' : null

interface Mcp { name: string; target: string; status: 'ok' | 'auth' | 'off' | 'err' | 'unknown'; label: string; removable: boolean; enabled?: boolean }
interface Plugin { id: string; version?: string; enabled: boolean }

// ---------- Leitura das listas (formato de cada CLI) ----------

function parseClaudeMcp(out: string): Mcp[] {
  return out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /: .* - /.test(l)).map((l) => {
    const i = l.indexOf(': '), j = l.lastIndexOf(' - ')
    const name = l.slice(0, i), target = l.slice(i + 2, j).trim(), st = l.slice(j + 3)
    const status: Mcp['status'] = /connected/i.test(st) ? 'ok' : /auth/i.test(st) ? 'auth' : /not configured|disabled|pending/i.test(st) ? 'off' : /fail|error/i.test(st) ? 'err' : 'unknown'
    // Servidores de plugin e conectores do claude.ai não saem por aqui (são do plugin / da conta).
    return { name, target, status, label: st.replace(/^[^A-Za-z]+/, ''), removable: !name.startsWith('plugin:') && !name.startsWith('claude.ai ') }
  })
}
function parseCodexMcp(out: string): Mcp[] {
  try {
    return (JSON.parse(out) as any[]).map((m) => ({
      name: m.name, target: m.transport?.url ?? [m.transport?.command, ...(m.transport?.args ?? [])].filter(Boolean).join(' '),
      status: m.enabled ? 'ok' : 'off', label: m.enabled ? t('Ativo') : t('Desligado'), removable: true, enabled: m.enabled
    }))
  } catch { return [] }
}
function parseAgyMcp(out: string): Mcp[] {
  const lines = out.split(/\r?\n/).filter((l) => l.trim() && !/^NAME\s/.test(l))
  return lines.map((l) => {
    const [name, , status, ...rest] = l.trim().split(/\s{2,}/)
    const on = /enabled/i.test(status ?? '')
    return { name, target: rest.join(' '), status: on ? 'ok' : 'off', label: on ? t('Ativo') : t('Desligado'), removable: true, enabled: on } as Mcp
  }).filter((m) => m.name)
}
function parsePlugins(out: string): Plugin[] {
  try {
    const j = JSON.parse(out)
    // Claude/Antigravity: lista simples. Codex: { installed: [{ pluginId, version, enabled }] }.
    const arr: any[] = Array.isArray(j) ? j : j.installed ?? []
    return arr.map((p) => ({ id: p.pluginId ?? p.id ?? p.name, version: p.version, enabled: p.enabled !== false })).filter((p) => p.id)
  } catch { return [] }
}

/** Argumentos de "mcp add" de cada CLI (URL = servidor remoto; senão, comando local). */
function mcpAddArgs(flavor: Flavor, n: string, t: string) {
  const url = /^https?:\/\//i.test(t), cmd = splitArgs(t)
  return flavor === 'claude' ? (url ? ['mcp', 'add', '-s', 'user', '-t', 'http', n, t] : ['mcp', 'add', '-s', 'user', n, '--', ...cmd])
    : flavor === 'codex' ? (url ? ['mcp', 'add', n, '--url', t] : ['mcp', 'add', n, '--', ...cmd])
    : ['mcp', 'add', n, '--', ...cmd]
}

/** Comando de terminal digitado em uma linha → argumentos (respeita aspas). */
const splitArgs = (s: string) => (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((x) => x.replace(/^["']|["']$/g, ''))

// ---------- Aba ----------

export function Extensions({ state, detections }: { state: AppState; detections: Record<string, any> }) {
  const [connId, setConnId] = useState('local')
  const conn = state.connections.find((c) => c.id === connId) ?? state.connections[0]
  const agents = state.agents.filter((a) => flavorOf(a) && (detections[`${conn.id}:${a.id}`] as any)?.found !== false)
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '')
  const agent = agents.find((a) => a.id === agentId) ?? agents[0]
  if (!agent) return <div className="section"><p className="desc">{t('Nenhuma CLI com extensões encontrada nesta conexão.')}</p></div>
  return (
    <>
      <div className="section ext-top">
        <div className="seg" role="tablist">
          {agents.map((a) => (
            <button key={a.id} role="tab" aria-selected={a.id === agent.id} className={a.id === agent.id ? 'on' : ''} onClick={() => setAgentId(a.id)}>
              <Glyph kind={a.kind} name={a.name} size={16} />{a.name}
            </button>
          ))}
        </div>
        {state.connections.length > 1 && <div style={{ width: 200 }}><Select value={conn.id} onChange={setConnId} options={connOptions(state)} label={t('Conexão')} /></div>}
      </div>
      <AgentExtensions key={`${conn.id}:${agent.id}`} conn={conn} agent={agent} flavor={flavorOf(agent)!} commands={state.cliCommands[agent.id] ?? []} others={agents.filter((a) => a.id !== agent.id)} />
    </>
  )
}

function AgentExtensions({ conn, agent, flavor, commands, others }: { conn: Connection; agent: AgentDef; flavor: Flavor; commands: { name: string; description?: string }[]; others: AgentDef[] }) {
  // Instalar MCP e skill também nos outros agentes desta conexão.
  const [everywhere, setEverywhere] = useState(false)
  const [mcps, setMcps] = useState<Mcp[] | null>(null)
  const [plugins, setPlugins] = useState<Plugin[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState(''), [target, setTarget] = useState('')
  const [install, setInstall] = useState('')
  const [armed, setArmed] = useState<string | null>(null)
  const run = (args: string[]) => api.extRun(conn, agent, args)
  // Skills ficam numa pasta local da CLI (Claude e Codex).
  const skillsOk = conn.kind === 'local'
  const [skills, setSkills] = useState<{ id: string; name: string; description?: string }[] | null>(null)
  const skillAct = async (key: string, f: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(key); setErr('')
    const r = await f()
    setBusy(null); setArmed(null)
    if (r.error) setErr(r.error)
    if (r.ok) setSkills(await api.listSkills(flavor))
  }
  // Adicionar skill em dois passos (E7 · T30): a prévia mostra origem, conteúdo e destino; nada é copiado antes de
  // confirmar, e cancelar não deixa rastro. Destinos: esta CLI e, com a opção acima ligada, as outras desta conexão.
  const [preview, setPreview] = useState<SkillPreview | null>(null)
  const [dest, setDest] = useState<Set<string>>(new Set())
  const nameOf = (f: string) => (f === flavor ? agent.name : others.find((o) => flavorOf(o) === f)?.name ?? f)
  const pickSkill = async () => {
    setErr(''); setBusy('skill')
    const p = await api.pickSkill([flavor, ...others.map((o) => flavorOf(o)).filter((f): f is Flavor => !!f)]).catch(() => null)
    setBusy(null)
    if (!p) return
    setPreview(p)
    setDest(new Set(p.destinations.filter((d) => d.path && !d.exists && (d.flavor === flavor || everywhere)).map((d) => d.flavor)))
  }
  const installSkill = async () => {
    if (!preview) return
    setBusy('skill')
    const r = await api.installSkill(preview.token, [...dest]).catch((e) => ({ ok: false, installed: [], errors: [String(e?.message ?? e)] }))
    setBusy(null); setPreview(null)
    if (r.errors.length) setErr(r.errors.join(' '))
    if (r.ok) setSkills(await api.listSkills(flavor))
  }
  const cancelSkill = () => { if (preview) void api.cancelSkill(preview.token); setPreview(null) }
  const kb = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
  // O Codex usa add/remove e não liga/desliga plugin pela linha de comando.
  const pInstall = flavor === 'codex' ? 'add' : 'install', pRemove = flavor === 'codex' ? 'remove' : 'uninstall'

  const load = useCallback(async () => {
    setErr('')
    if (skillsOk) api.listSkills(flavor).then(setSkills) // local e rápido: não espera os comandos da CLI
    const r = await run(flavor === 'codex' ? ['mcp', 'list', '--json'] : ['mcp', 'list'])
    setMcps(flavor === 'claude' ? parseClaudeMcp(r.stdout) : flavor === 'codex' ? parseCodexMcp(r.stdout) : parseAgyMcp(r.stdout))
    if (r.code !== 0 && !r.stdout.trim()) setErr((r.stderr || t('Não deu para listar os servidores.')).trim().split('\n').pop()!)
    const p = await run(['plugin', 'list', '--json']); setPlugins(parsePlugins(p.stdout))
  }, [conn.id, agent.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])

  // Toda alteração passa pelo comando oficial da CLI e a lista é relida depois.
  const act = async (key: string, args: string[]) => {
    setBusy(key); setErr('')
    const r = await run(args)
    setBusy(null); setArmed(null)
    if (r.code !== 0) setErr((r.stderr || r.stdout || t('O comando falhou.')).trim().split('\n').slice(-2).join(' '))
    await load()
    return r.code === 0
  }
  const addMcp = async () => {
    const n = name.trim(), tgt = target.trim()
    if (!n || !tgt) return
    if (!(await act('add', mcpAddArgs(flavor, n, tgt)))) return
    if (everywhere) {
      setBusy('add')
      const fails: string[] = []
      for (const o of others) { const r = await api.extRun(conn, o, mcpAddArgs(flavorOf(o)!, n, tgt)); if (r.code !== 0) fails.push(o.name) }
      setBusy(null)
      if (fails.length) setErr(t('Não entrou em: {list}.', { list: fails.join(', ') }))
    }
    setName(''); setTarget(''); setAdding(false)
  }
  const removeMcp = (m: Mcp) => act(`rm:${m.name}`, flavor === 'claude' ? ['mcp', 'remove', '-s', 'user', m.name] : ['mcp', 'remove', m.name])

  return (
    <>
      {others.length > 0 && (
        <label className="ext-all">
          <button className={`toggle ${everywhere ? 'on' : ''}`} role="switch" aria-checked={everywhere} onClick={() => setEverywhere(!everywhere)} />
          {t('Ao adicionar servidor ou skill, instalar também em {nomes}', { nomes: others.map((o) => o.name).join(t(' e ')) })}
        </label>
      )}
      <div className="section">
        <div className="ext-head"><h4>{t('Servidores MCP')}</h4>
          <button className="icon-btn sm" title={t('Atualizar')} aria-label={t('Atualizar')} onClick={() => { setMcps(null); load() }}><RefreshCw size={13} /></button></div>
        {err && <p className="desc bad-text">{err}</p>}
        {mcps === null ? <p className="desc"><Loader2 size={13} className="spin" /> {t('Verificando…')}</p> : (
          <div className="ext-list">
            {!mcps.length && <div className="ext-empty">{t('Nenhum servidor.')}</div>}
            {mcps.map((m) => (
              <div key={m.name} className="ext-row">
                <i className={`state-dot ${m.status === 'ok' ? 'ok' : m.status === 'err' ? 'bad' : ''}`} title={m.label} />
                <span className="ext-name">{m.name}</span>
                <span className="ext-sub mono" title={m.target}>{m.status === 'auth' ? t('precisa de login') : m.target}</span>
                {flavor === 'agy' && <button className={`toggle ${m.enabled ? 'on' : ''}`} role="switch" aria-checked={!!m.enabled} title={m.enabled ? t('Desligar') : t('Ligar')}
                  disabled={!!busy} onClick={() => act(`t:${m.name}`, ['mcp', m.enabled ? 'disable' : 'enable', m.name])} />}
                {m.removable && (armed === m.name
                  ? <button className="btn danger sm-btn" disabled={!!busy} onClick={() => removeMcp(m)}>{busy === `rm:${m.name}` ? <Loader2 size={12} className="spin" /> : t('Remover')}</button>
                  : <button className="icon-btn sm danger-ico" title={t('Remover')} aria-label={`Remover ${m.name}`} onClick={() => setArmed(m.name)}><Trash2 size={13} /></button>)}
              </div>
            ))}
            {adding ? (
              <div className="ext-add">
                <input className="input ext-nm" autoFocus value={name} placeholder={t('Nome')} onChange={(e) => setName(e.target.value)} />
                <input className="input mono" value={target} placeholder={t('Comando (npx …) ou URL')} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addMcp() }} />
                <button className="btn primary" disabled={busy === 'add' || !name.trim() || !target.trim()} onClick={addMcp}>{busy === 'add' ? <Loader2 size={13} className="spin" /> : t('Adicionar')}</button>
                <button className="btn ghost" onClick={() => setAdding(false)}>{t('Cancelar')}</button>
              </div>
            ) : <button className="ext-row ext-new" onClick={() => setAdding(true)}><Plus size={13} />{t('Adicionar servidor')}</button>}
          </div>
        )}
      </div>

      {(
        <div className="section">
          <h4>{t('Plugins')}</h4>
          {plugins === null ? <p className="desc"><Loader2 size={13} className="spin" /> {t('Verificando…')}</p> : (
            <div className="ext-list">
              {!plugins.length && <div className="ext-empty">{t('Nenhum plugin.')}</div>}
              {plugins.map((p) => (
                <div key={p.id} className="ext-row">
                  <span className="ext-name">{p.id}</span>
                  <span className="ext-sub">{p.version}</span>
                  {flavor !== 'codex' && <button className={`toggle ${p.enabled ? 'on' : ''}`} role="switch" aria-checked={p.enabled} title={p.enabled ? t('Desligar') : t('Ligar')} disabled={!!busy}
                    onClick={() => act(`p:${p.id}`, ['plugin', p.enabled ? 'disable' : 'enable', p.id])} />}
                  {armed === p.id
                    ? <button className="btn danger sm-btn" disabled={!!busy} onClick={() => act(`u:${p.id}`, ['plugin', pRemove, p.id])}>{t('Desinstalar')}</button>
                    : <button className="icon-btn sm danger-ico" title={t('Desinstalar')} aria-label={`Desinstalar ${p.id}`} onClick={() => setArmed(p.id)}><Trash2 size={13} /></button>}
                </div>
              ))}
              <div className="ext-add">
                <input className="input mono" value={install} placeholder={flavor === 'agy' ? t('plugin ou plugin@marketplace') : 'plugin@marketplace'} onChange={(e) => setInstall(e.target.value)}
                  onKeyDown={async (e) => { if (e.key === 'Enter' && install.trim() && await act('inst', ['plugin', pInstall, install.trim()])) setInstall('') }} />
                <button className="btn" disabled={!install.trim() || busy === 'inst'} onClick={async () => { if (await act('inst', ['plugin', pInstall, install.trim()])) setInstall('') }}>
                  {busy === 'inst' ? <Loader2 size={13} className="spin" /> : t('Instalar')}</button>
              </div>
            </div>
          )}
        </div>
      )}

      {skillsOk && (
        <div className="section">
          <h4>{t('Skills')}</h4>
          {skills === null ? <p className="desc"><Loader2 size={13} className="spin" /> {t('Verificando…')}</p> : (
            <div className="ext-list ext-skills">
              {!skills.length && <div className="ext-empty">{t('Nenhuma skill.')}</div>}
              {skills.map((k) => (
                <div key={k.id} className="ext-row" title={k.description}>
                  <span className="ext-name">{k.name}</span>
                  <span className="ext-sub">{k.description}</span>
                  {armed === `s:${k.id}`
                    ? <button className="btn danger sm-btn" disabled={!!busy} onClick={() => skillAct(`rs:${k.id}`, () => api.removeSkill(flavor, k.id))}>{t('Remover')}</button>
                    : <button className="icon-btn sm danger-ico" title={t('Remover (vai para a Lixeira)')} aria-label={t('Remover {name}', { name: k.name })} onClick={() => setArmed(`s:${k.id}`)}><Trash2 size={13} /></button>}
                </div>
              ))}
              {!preview && <button className="ext-row ext-new" disabled={busy === 'skill'} onClick={pickSkill}><Plus size={13} />{t('Adicionar skill (pasta com SKILL.md)')}</button>}
            </div>
          )}
          {preview && (
            <div className="skill-preview" role="group" aria-label={t('Prévia da skill')}>
              <div><b>{preview.name}</b>{preview.description && <span className="muted"> · {preview.description}</span>}</div>
              <p className="desc mono" title={preview.source}>{t('Origem: {origem}', { origem: preview.source })}</p>
              <p className="desc">{t('Conteúdo: {n} arquivo(s), {tamanho}', { n: preview.totalFiles, tamanho: kb(preview.totalBytes) })}</p>
              <ul className="skill-files mono">
                {preview.files.map((f) => <li key={f.rel}>{f.rel} <span className="muted">({kb(f.bytes)})</span></li>)}
                {preview.totalFiles > preview.files.length && <li className="muted">{t('e mais {n}', { n: preview.totalFiles - preview.files.length })}</li>}
              </ul>
              {preview.scripts.length > 0 && <p className="desc">{t('Tem scripts ou executáveis ({lista}). A skill pode pedir ao agente que os rode.', { lista: preview.scripts.slice(0, 6).join(', ') + (preview.scripts.length > 6 ? '…' : '') })}</p>}
              {preview.problems.map((x) => <p key={x} className="desc bad-text" role="alert">{t('Não dá para instalar: {motivo}', { motivo: x })}</p>)}
              <fieldset className="skill-dests">
                <legend>{t('Destino')}</legend>
                {preview.destinations.map((d) => (
                  <label key={d.flavor} className="skill-dest">
                    <input type="checkbox" disabled={!d.path || d.exists || preview.problems.length > 0} checked={dest.has(d.flavor)}
                      onChange={(e) => setDest((x) => { const n = new Set(x); if (e.target.checked) n.add(d.flavor); else n.delete(d.flavor); return n })} />
                    <span>{nameOf(d.flavor)}</span>
                    <span className="mono muted" title={d.path ?? ''}>{d.path ?? t('sem pasta de skills')}</span>
                    {d.exists && <span>· {t('já existe uma skill com esse nome aqui')}</span>}
                  </label>
                ))}
              </fieldset>
              <div className="inline">
                <button className="btn primary" disabled={!!busy || preview.problems.length > 0 || !dest.size} onClick={installSkill}>{t('Instalar em {n} destino(s)', { n: dest.size })}</button>
                <button className="btn" onClick={cancelSkill}>{t('Cancelar')}</button>
              </div>
            </div>
          )}
        </div>
      )}

      {commands.length > 0 && (
        <div className="section">
          <h4>{t('Comandos')} <span className="muted">· {commands.length}</span></h4>
          <div className="ext-list ext-skills">
            {commands.map((c) => (
              <div key={c.name} className="ext-row" title={c.description}>
                <span className="ext-name mono">/{c.name}</span>
                <span className="ext-sub">{c.description}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
