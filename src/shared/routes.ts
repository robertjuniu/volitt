// POST-020: cadastro de rotas que o main usa para resolver as operações com agente. A tela manda o cadastro a cada
// mudança de agentes, conexões ou destino de uma conversa (não a cada pedido); o main resolve cada pedido por ele.
// Pedido com id sem cadastro, definição diferente da cadastrada ou destino que não é o do lado da conversa é recusado
// antes de qualquer efeito.
import type { AgentDef, Connection, RunRequest } from './types'

export interface RouteConv { id: string; connectionId: string; path: string; panes: { agentId: string; cwd?: string }[] }
export interface Routes { agents: AgentDef[]; connections: Connection[]; convs: RouteConv[] }
export type RouteRefusal = 'unknown_connection' | 'connection_changed' | 'unknown_agent' | 'agent_changed' | 'unknown_conversation' | 'destination_changed'

const arr = <T>(x: unknown): T[] => (Array.isArray(x) ? x : [])
/** O cadastro de um estado salvo ou da tela: agentes, conexões e, de cada conversa, a conexão, a pasta e os lados. */
export const routesOf = (d: any): Routes => ({
  agents: arr<AgentDef>(d?.agents),
  connections: arr<Connection>(d?.connections),
  convs: arr<any>(d?.conversations).map((c) => ({ id: c.id, connectionId: c.connectionId, path: c.path,
    panes: arr<any>(c.panes).map((p) => (p.cwd === undefined ? { agentId: p.agentId } : { agentId: p.agentId, cwd: p.cwd })) }))
})
/** Assinatura do cadastro: a tela só reenvia quando ela muda. */
export const routesSig = (r: Routes) => canon(r)

/** JSON com chaves em ordem: a mesma definição dá o mesmo texto, venha do disco ou da tela. */
function canon(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canon).join(',')}]`
  if (x && typeof x === 'object') return `{${Object.keys(x).filter((k) => (x as any)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon((x as any)[k])}`).join(',')}}`
  return JSON.stringify(x) ?? 'null'
}

/** Conexão pelo cadastro (diff, branch, pasta remota): id conhecido e definição igual à cadastrada. */
export function resolveConnection(r: Routes, c: Connection): { ok: true; connection: Connection } | { ok: false; reason: RouteRefusal } {
  const connection = r.connections.find((x) => x.id === c.id)
  if (!connection) return { ok: false, reason: 'unknown_connection' }
  if (canon(connection) !== canon(c)) return { ok: false, reason: 'connection_changed' }
  return { ok: true, connection }
}

type Target = { ok: true; connection: Connection; agent: AgentDef } | { ok: false; reason: RouteRefusal }
/** Agente e conexão pelo cadastro: o pedido só nomeia; o que roda é a definição cadastrada, igual à que a tela mostra. */
export function resolveTarget(r: Routes, c: Connection, a: AgentDef): Target {
  const conn = resolveConnection(r, c)
  if (!conn.ok) return conn
  const connection = conn.connection
  const agent = r.agents.find((x) => x.id === a.id)
  if (!agent) return { ok: false, reason: 'unknown_agent' }
  if (canon(agent) !== canon(a)) return { ok: false, reason: 'agent_changed' }
  return { ok: true, connection, agent }
}

/** Execução: além de agente e conexão, o lado da conversa (paneKey) precisa ter esse agente, essa conexão e essa pasta. */
export function resolveRun(r: Routes, req: RunRequest): { ok: true; req: RunRequest } | { ok: false; reason: RouteRefusal } {
  const t = resolveTarget(r, req.connection, req.agent)
  if (!t.ok) return t
  const cut = req.paneKey.lastIndexOf(':')
  const conv = cut > 0 ? r.convs.find((c) => c.id === req.paneKey.slice(0, cut)) : undefined
  const side = req.paneKey.slice(cut + 1)
  const pane = side === '0' || side === '1' ? conv?.panes[Number(side)] : undefined
  if (!conv || !pane) return { ok: false, reason: 'unknown_conversation' }
  if (conv.connectionId !== t.connection.id || pane.agentId !== t.agent.id || (pane.cwd ?? conv.path) !== req.cwd) return { ok: false, reason: 'destination_changed' }
  return { ok: true, req: { ...req, connection: t.connection, agent: t.agent } }
}

/** Pasta de alguma conversa nesta conexão (abrir no terminal, leitura efetiva). */
export const knownFolder = (r: Routes, connectionId: string, cwd: string) =>
  r.convs.some((c) => c.connectionId === connectionId && (c.path === cwd || c.panes.some((p) => p.cwd === cwd)))

const WHY: Record<RouteRefusal, string> = {
  unknown_connection: 'conexão sem cadastro',
  connection_changed: 'conexão diferente da cadastrada',
  unknown_agent: 'agente sem cadastro',
  agent_changed: 'definição do agente diferente da cadastrada',
  unknown_conversation: 'conversa sem cadastro',
  destination_changed: 'agente, conexão ou pasta diferentes dos deste lado da conversa'
}
/** Motivo legível (chave do dicionário; o main traduz). */
export const routeWhy = (r: RouteRefusal) => WHY[r]
