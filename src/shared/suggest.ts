// POST-012: para onde a sugestão de modelos pode ir. Só uma CLI desta máquina que o próprio projeto usa (a dos agentes
// a e b), numa conexão local, e só a que a pessoa escolheu ao ver o texto. O mesmo predicado habilita o botão na tela e
// é conferido de novo no processo principal, com o cadastro salvo; nenhum outro provedor recebe o texto.

/** CLIs que servem de auxiliar, na ordem fixa (a mesma de exec.ts). */
export const SUGGEST_HELPERS = ['claude', 'codex', 'agy', 'gemini'] as const
export type SuggestHelper = (typeof SUGGEST_HELPERS)[number]

/** Modelo leve que cada CLI usa no pedido avulso (título, resumo, sugestão). */
export const CHEAP_MODEL: Record<SuggestHelper, string> = { claude: 'haiku', codex: 'gpt-6-luna', agy: 'gemini-4-hydrogen-low', gemini: 'gemini-2.5-flash' }

/** Limite do texto enviado: o que a pessoa vê é o que vai, sem corte depois. */
export const SUGGEST_MAX = 8000

interface AgentLike { id: string; kind: string; command?: string; name?: string }
interface StateLike { agents?: AgentLike[]; connections?: { id: string; kind: string }[] }
export interface SuggestRequest { text: string; to: SuggestHelper; agentIds: string[]; connectionId: string }
export type SuggestResult =
  | { ok: true; text: string; to: SuggestHelper }
  /** invalid: pedido malformado; remote: projeto por SSH; not_allowed: destino fora dos agentes do projeto; unavailable: a CLI não respondeu. */
  | { ok: false; reason: 'invalid' | 'remote' | 'not_allowed' | 'unavailable'; to?: string }

/** A CLI auxiliar que corresponde a um agente cadastrado (o agy só pelo executável dele). */
export function helperOf(a?: AgentLike): SuggestHelper | null {
  if (!a) return null
  if (a.kind === 'acp') return /(^|[\\/])agy(\.(exe|cmd|bat))?$/i.test(a.command ?? '') ? 'agy' : null
  return (SUGGEST_HELPERS as readonly string[]).includes(a.kind) ? (a.kind as SuggestHelper) : null
}

/**
 * Destinos possíveis da sugestão para estes agentes e esta conexão, na ordem dos agentes (o coordenador primeiro, se a
 * tela mandar nessa ordem). 'remote': conexão que não é local (ou desconhecida), sem destino nesta máquina.
 */
export function suggestDestinations(s: StateLike | null | undefined, req: { agentIds: readonly string[]; connectionId: string }): { to: SuggestHelper; agentId: string; name: string }[] | 'remote' {
  const conn = s?.connections?.find((c) => c.id === req.connectionId)
  if (conn?.kind !== 'local') return 'remote'
  const out: { to: SuggestHelper; agentId: string; name: string }[] = []
  for (const id of req.agentIds) {
    const a = s?.agents?.find((x) => x.id === id)
    const to = helperOf(a)
    if (a && to && !out.some((d) => d.to === to)) out.push({ to, agentId: id, name: a.name || to })
  }
  return out
}
