// Contrato de aceite de uma tarefa (primeira entrega da solução A).
// A entrega da escritora, o resultado do teste e a decisão de quem conferiu são fatos com origens próprias:
// - o parecer da revisora é uma opinião, válida só dentro do vocabulário versionado (um único bloco, enum exato);
// - o resultado do teste vem do processo principal (host), nunca do relato da IA;
// - a confirmação humana atesta só a conferência da revisão apresentada.
// Tudo aqui é puro: o motor da interface, o processo principal e os testes usam as mesmas regras.
import { candidatePaths, type CandidateSummary, type Snapshot } from './candidate'
import type { CallRecord } from './manifest'
import type { ReviewAccessRefusal } from './review-access'

// ---------- Configuração do teste no perfil ----------

export const CHECK_LIMITS = { timeoutMin: 1, timeoutMax: 3600, roundsMin: 1, roundsMax: 5, minutesMin: 1, minutesMax: 240 } as const
/** teamMinutes: tempo total de uma tarefa da Equipe (E4 · T19), com o teste dentro e sem a espera por permissão. */
export const CHECK_DEFAULTS = { timeoutSec: 600, maxRounds: 3, teamMinutes: 30 } as const

export interface CheckConfig { command: string; timeoutSec: number; maxRounds: number; teamMinutes: number }
export type ConfigProblem = { field: 'timeoutSec' | 'maxRounds' | 'command' | 'teamMinutes'; value: unknown }

const absent = (v: unknown) => v === undefined || v === null || v === ''
const intIn = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

/**
 * Lê a configuração do perfil sem perder o que estava salvo: campo ausente recebe o padrão (600 s, 3 rodadas);
 * valor antigo fora da faixa fica como está e volta em `problems`, para a interface explicar o ajuste antes de
 * uma nova execução autônoma. O tempo só importa quando há comando.
 */
export function readCheckConfig(p: { testCommand?: unknown; testTimeoutSec?: unknown; maxRounds?: unknown; teamMinutes?: unknown } | undefined): { config: CheckConfig; problems: ConfigProblem[] } {
  const command = typeof p?.testCommand === 'string' ? p.testCommand.trim() : ''
  const timeoutSec = absent(p?.testTimeoutSec) ? CHECK_DEFAULTS.timeoutSec : (p!.testTimeoutSec as number)
  const maxRounds = absent(p?.maxRounds) ? CHECK_DEFAULTS.maxRounds : (p!.maxRounds as number)
  const teamMinutes = absent(p?.teamMinutes) ? CHECK_DEFAULTS.teamMinutes : (p!.teamMinutes as number)
  const problems: ConfigProblem[] = []
  if (/[\r\n]/.test(command) || command.length > 1000) problems.push({ field: 'command', value: command })
  if (command && !intIn(timeoutSec, CHECK_LIMITS.timeoutMin, CHECK_LIMITS.timeoutMax)) problems.push({ field: 'timeoutSec', value: timeoutSec })
  if (!intIn(maxRounds, CHECK_LIMITS.roundsMin, CHECK_LIMITS.roundsMax)) problems.push({ field: 'maxRounds', value: maxRounds })
  if (!intIn(teamMinutes, CHECK_LIMITS.minutesMin, CHECK_LIMITS.minutesMax)) problems.push({ field: 'teamMinutes', value: teamMinutes })
  return { config: { command, timeoutSec, maxRounds, teamMinutes }, problems }
}

// ---------- Resultado do teste (observado pelo host) ----------

/** Estados separados: não configurado, passou, falhou, expirou, cancelado, resultado desconhecido e não rodado (com motivo). */
export type CheckStatus = 'not_configured' | 'passed' | 'failed' | 'timed_out' | 'cancelled' | 'unknown' | 'not_run'
/** Por que o teste não rodou ou não tem resultado confiável. */
export type CheckReason =
  | 'not_authorized'   // comando sem autorização registrada no processo principal
  | 'unsupported'      // fluxo automático só no Windows local por enquanto (SSH fica manual)
  | 'destination'      // pasta fora do projeto autorizado e das worktrees dele
  | 'script_changed'   // o script do teste mudou desde a autorização
  | 'identity_unknown' // não deu para conferir qual script o comando roda
  | 'error'            // o processo não chegou a rodar ou a resposta se perdeu
  | 'no_change'        // nada mudou na pasta: uma explicação não roda o teste
  | 'candidate_changed' // a pasta não era (ou deixou de ser) o candidato entregue, antes ou durante o teste
  | 'deadline'         // POST-004: o tempo total da tarefa acabou durante o teste (cortado no prazo, sem resultado)

/**
 * Rascunho do diálogo de projeto (E7 · T30): abre com os padrões o que falta e guarda todo o resto do perfil como está,
 * inclusive campos que esta versão não usa mais (tarefas salvas de versões antigas) ou ainda não conhece.
 */
export function profileDraft<P extends { testCommand?: unknown; testTimeoutSec?: unknown; maxRounds?: unknown; teamMinutes?: unknown }>(base: P): P & CheckDraft {
  const { config } = readCheckConfig(base)
  return { ...base, testCommand: typeof base.testCommand === 'string' ? base.testCommand : '', testTimeoutSec: config.timeoutSec, maxRounds: config.maxRounds, teamMinutes: config.teamMinutes }
}
interface CheckDraft { testCommand: string; testTimeoutSec: number; maxRounds: number; teamMinutes: number }
/** Perfil a gravar: só os campos editados mudam; a autorização do teste é refeita ao salvar. */
export function profileToSave<P extends object>(draft: P, v: { path: string; name: string; command: string; timeoutSec: number; maxRounds: number; teamMinutes?: number }): P & CheckDraft & { path: string; name: string; checkAuthId: undefined } {
  return { ...draft, testCommand: v.command, testTimeoutSec: v.timeoutSec, maxRounds: v.maxRounds, teamMinutes: v.teamMinutes as number, checkAuthId: undefined, path: v.path, name: v.name }
}

export interface CheckRecord {
  status: CheckStatus
  reason?: CheckReason
  /** Sempre o host: o relato da escritora sobre testes nunca vira check. */
  origin: 'host'
  /** Revisão lógica do trabalho em que o teste rodou. */
  revision: number
  command?: string
  cwd?: string
  timeoutSec?: number
  exitCode?: number | null
  durationMs?: number
  /** Fim da saída (stdout + stderr). */
  output?: string
  detail?: string
  /** Rodado depois da entrega, a pedido do usuário. */
  later?: boolean
  /** Digest do candidato em que o teste rodou, igual antes e depois da execução (E2). */
  candidate?: string
  /**
   * POST-004: o resultado voltou depois do prazo da tarefa. Fica no recibo como o processo devolveu (código, saída),
   * mas não cumpre o teste exigido nem libera a confirmação.
   */
  expired?: boolean
  /** POST-017: o que a identidade do verificador conferiu antes de rodar (nomes, nunca conteúdo). */
  scope?: CheckScope
  /**
   * REV-001: quantas trocas do teste exigido a tarefa tinha quando este teste foi pedido. Um recibo pedido antes de uma
   * troca feita na mesma revisão não cumpre o teste (nem quando o comando volta a ser o mesmo: A → B → A).
   */
  criterion?: number
  /** REV-006: tentativa que o processo principal controla (um pedido repetido da mesma tentativa não roda de novo). */
  attempt?: string
  at: number
}

/**
 * POST-017: o alcance da conferência do verificador. checked: entradas conferidas (scripts do package.json, configuração,
 * arquivos); unchecked: ferramentas instaladas cujo conteúdo o app não confere; changed: entradas que mudaram desde a
 * autorização; unknown: o que impediu a conferência; outdated: autorização de uma versão anterior do app.
 */
export interface CheckScope { checked: string[]; unchecked: string[]; changed?: string[]; unknown?: string[]; outdated?: boolean }

/** O que o processo principal devolve ao rodar o teste autorizado. */
export interface CheckRunResult {
  status: Exclude<CheckStatus, 'not_configured'>
  reason?: CheckReason
  exitCode?: number | null
  timedOut?: boolean
  durationMs?: number
  output?: string
  detail?: string
  command?: string
  cwd?: string
  timeoutSec?: number
  /** Digest do candidato conferido antes e depois da execução. */
  candidate?: string
  /** POST-004: o processo foi cortado pelo prazo da tarefa (menor que o tempo do teste), não pelo tempo do teste. */
  deadline?: boolean
  /** POST-017: o que a identidade conferiu (e o que mudou ou ficou de fora). */
  scope?: CheckScope
  /** Revalidação (item 6): quando o verificador terminou (epoch ms), antes da leitura posterior do Git. */
  endedAt?: number
  /** O pedido se juntou a um teste da mesma tarefa que já rodava: owner é a tentativa que de fato rodou. */
  joined?: boolean
  owner?: { id: string; revision: number; attempt: string; criterion?: number }
}

/**
 * Revalidação (item 6): o resultado voltou depois do prazo da tarefa? Vale a hora em que o verificador terminou (não o
 * fim da leitura posterior do Git nem a chegada à tela); sem ela, a hora em que o resultado chegou. Só resultados com
 * veredito do processo podem ficar expirados.
 */
export function checkExpired(r: Pick<CheckRunResult, 'status' | 'endedAt' | 'deadline'>, deadlineAt: number | undefined, arrivedAt: number): boolean {
  if (r.deadline || deadlineAt === undefined) return false
  if (r.status !== 'passed' && r.status !== 'failed' && r.status !== 'timed_out' && r.status !== 'cancelled') return false
  return (r.endedAt ?? arrivedAt) >= deadlineAt
}

/** Teste obrigatório falho, expirado ou interrompido: impede o aceite, com ou sem parecer favorável. */
export const vetoes = (c?: Pick<CheckRecord, 'status'>) => !!c && (c.status === 'failed' || c.status === 'timed_out' || c.status === 'cancelled')

// ---------- Parecer da revisora ----------

export type Decision = 'accept' | 'revise' | 'blocked'
export type ReviewProblem =
  | 'missing'           // nenhum bloco de revisão (texto livre)
  | 'unterminated'      // bloco aberto sem fechamento
  | 'duplicate'         // mais de um bloco: ambíguo
  | 'malformed'         // JSON inválido
  | 'wrong_types'       // campos ausentes, a mais ou com tipo errado
  | 'mixed_protocol'    // campos do legado e do v1 juntos
  | 'unknown_version'   // versão principal desconhecida
  | 'no_version'        // POST-010: formato novo sem "v" (versão indeterminada)
  | 'contradictory'     // POST-010: aceite junto com achado que pede correção
  | 'unknown_decision'  // decisão fora do vocabulário (inclusive por prefixo)
  | 'unknown_criterion' // critério que não é desta tarefa
  | 'foreign_evidence'  // evidência de outra tarefa ou revisão
  | 'no_findings'       // pedido de correção sem achado identificável
  | 'no_reason'         // bloqueio sem motivo

export interface ParsedReview {
  status: 'valid' | 'invalid'
  protocol?: 'legacy' | 'v1'
  decision?: Decision
  /** A decisão como veio escrita (só para exibir). */
  written?: string
  problem?: ReviewProblem
  /** Achados (v1) ou correções (legado), em texto. */
  findings: string[]
  /** Evidências citadas pela revisora: opinião, não prova. */
  evidence: string[]
  /** Critérios que a revisora diz ter avaliado (v1). */
  criteria: string[]
  /** Motivo de um bloqueio (v1). */
  reason?: string
}
export interface ReviewRecord extends ParsedReview {
  revision: number; by: string; at: number
  /** Digest do candidato que a revisora recebeu (E2). */
  candidate?: string
  /** Segunda opinião pedida pela pessoa no cartão, em sessão nova só leitura (E5 · T22). */
  requested?: true
}

/** Vocabulário legado documentado (prompt antigo): mapeado só por igualdade exata, nunca por prefixo. */
const LEGACY: Record<string, Decision> = { aprovado: 'accept', approved: 'accept', corrigir: 'revise' }
const V1_KEYS = new Set(['v', 'decision', 'criteria', 'findings', 'reason'])
/** POST-010: campos do formato legado documentado; qualquer outro deixa o parecer pendente. */
const LEGACY_KEYS = new Set(['decisao', 'correcoes', 'evidencias'])
const FINDING_KEYS = ['criterionId', 'artifactRef', 'observation']

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isStr = (x: unknown, min = 0, max = Infinity): x is string => typeof x === 'string' && x.length >= min && x.length <= max
const strList = (x: unknown) => Array.isArray(x) && x.every((v) => typeof v === 'string')

/**
 * Lê o parecer da revisora. Aceita exatamente um bloco ```review com JSON válido, no vocabulário v1
 * (accept/revise/blocked, critérios e evidências desta tarefa) ou no legado documentado (aprovado/approved/corrigir).
 * Qualquer outra coisa é inválida com motivo: o chamador deixa a tarefa pendente, sem gastar outra chamada.
 */
export function parseReview(text: string, ctx: { criteria: string[]; artifacts: string[] }): ParsedReview {
  const bad = (problem: ReviewProblem, extra: Partial<ParsedReview> = {}): ParsedReview => ({ status: 'invalid', problem, findings: [], evidence: [], criteria: [], ...extra })
  const opens = text.match(/```review\b/g)?.length ?? 0
  if (!opens) return bad('missing')
  if (opens > 1) return bad('duplicate')
  const m = text.match(/```review[^\S\n]*\n([\s\S]*?)```/)
  if (!m) return bad('unterminated')
  let j: unknown
  try { j = JSON.parse(m[1]) } catch { return bad('malformed') }
  if (!isObj(j)) return bad('wrong_types')
  const v1 = 'decision' in j || 'v' in j, legacy = 'decisao' in j
  if (v1 && legacy) return bad('mixed_protocol')

  if (legacy) {
    if (Object.keys(j).some((k) => !LEGACY_KEYS.has(k))) return bad('wrong_types', { protocol: 'legacy' })
    if (!isStr(j.decisao)) return bad('wrong_types', { protocol: 'legacy' })
    const written = j.decisao
    if ((j.correcoes !== undefined && !strList(j.correcoes)) || (j.evidencias !== undefined && !strList(j.evidencias))) return bad('wrong_types', { protocol: 'legacy', written })
    const decision = LEGACY[written.trim().toLowerCase()]
    if (!decision) return bad('unknown_decision', { protocol: 'legacy', written })
    const findings = ((j.correcoes as string[] | undefined) ?? []).map((s) => s.trim()).filter(Boolean)
    const evidence = (j.evidencias as string[] | undefined) ?? []
    if (decision === 'revise' && !findings.length) return bad('no_findings', { protocol: 'legacy', written, decision })
    // POST-010: "aprovado" com correções é ambíguo; a objeção fica à vista, sem aceite nem nova rodada.
    if (decision === 'accept' && findings.length) return bad('contradictory', { protocol: 'legacy', written, findings })
    return { status: 'valid', protocol: 'legacy', decision, written, findings, evidence, criteria: [] }
  }

  if (!v1) return bad('wrong_types')
  if (Object.keys(j).some((k) => !V1_KEYS.has(k))) return bad('wrong_types', { protocol: 'v1' })
  // POST-010: o formato novo exige a versão; sem ela, a leitura não é presumida.
  if (!('v' in j)) return bad('no_version', { protocol: 'v1' })
  if (j.v !== 1) return bad('unknown_version', { protocol: 'v1' })
  if (!isStr(j.decision)) return bad('wrong_types', { protocol: 'v1' })
  const written = j.decision
  if (written !== 'accept' && written !== 'revise' && written !== 'blocked') return bad('unknown_decision', { protocol: 'v1', written })
  const decision: Decision = written
  const crit = j.criteria
  if (!Array.isArray(crit) || crit.length < 1 || crit.length > 64 || !crit.every((c) => isStr(c, 1, 128)) || new Set(crit).size !== crit.length) return bad('wrong_types', { protocol: 'v1', written })
  const fs = j.findings
  if (!Array.isArray(fs) || fs.length > 64 || !fs.every((f) => isObj(f) && Object.keys(f).length === 3 && FINDING_KEYS.every((k) => k in f)
    && isStr(f.criterionId, 1, 128) && isStr(f.artifactRef, 1, 128) && isStr(f.observation, 1, 2048))) return bad('wrong_types', { protocol: 'v1', written })
  if (j.reason !== undefined && !isStr(j.reason, 1, 2048)) return bad('wrong_types', { protocol: 'v1', written })
  const findings = fs as { criterionId: string; artifactRef: string; observation: string }[]
  const known = new Set(ctx.criteria), refs = new Set(ctx.artifacts)
  if (!(crit as string[]).every((c) => known.has(c)) || !findings.every((f) => known.has(f.criterionId))) return bad('unknown_criterion', { protocol: 'v1', written })
  if (!findings.every((f) => refs.has(f.artifactRef))) return bad('foreign_evidence', { protocol: 'v1', written })
  if (decision === 'revise' && !findings.length) return bad('no_findings', { protocol: 'v1', written, decision })
  if (decision === 'blocked' && !j.reason) return bad('no_reason', { protocol: 'v1', written, decision })
  const lines = findings.map((f) => `${f.criterionId} · ${f.artifactRef}: ${f.observation}`)
  // POST-010: aceite com achado é contraditório. Pendente, com os achados guardados para a pessoa decidir.
  if (decision === 'accept' && findings.length) return bad('contradictory', { protocol: 'v1', written, findings: lines })
  return {
    status: 'valid', protocol: 'v1', decision, written, criteria: crit as string[], reason: j.reason as string | undefined,
    findings: lines,
    evidence: [...new Set(findings.map((f) => f.artifactRef))]
  }
}

// ---------- Tarefa ----------

export interface Criterion {
  id: string
  text: string
  /** plan = da coordenadora; project = do perfil; check = o comando escolhido pelo usuário precisa passar. */
  source: 'plan' | 'project' | 'check'
}

export type TaskState =
  | 'running'
  | 'verified'     // prova integral: só depois da atribuição do candidato (E2)
  | 'test_passed'  // teste passou nesta rodada; falta a conferência humana
  | 'delivered'    // alteração entregue, sem teste: aguardando conferência
  | 'answered'     // resposta sem alteração de código
  | 'vetoed'       // teste obrigatório falhou, expirou ou foi interrompido
  | 'pending'      // decisão humana necessária (motivo em reason)
  | 'confirmed'    // confirmado por você
  | 'cancelled'
  | 'interrupted'  // o app fechou no meio: estado incerto, pedir reconciliação
  | 'superseded'   // uma tarefa mais nova da conversa passou a valer

export type TaskReason =
  | `review_${ReviewProblem}`
  | 'review_blocked' | 'round_limit' | 'no_new_information' | 'agent_failed' | 'test_files_changed'
  | `check_${CheckReason}`
  // Candidato (E2): o que se conferiu não é, com certeza, só o que a tarefa fez.
  | 'diff_incomplete'     // a lista de mudanças veio cortada ou não deu para ler a pasta
  | 'attribution_overlap' // a tarefa mexeu em mudanças que já existiam antes dela
  | 'concurrent_change'   // o HEAD saiu da linha da base durante a tarefa (troca de branch, reset)
  | 'candidate_changed'   // a pasta mudou depois da entrega: o parecer e o teste são de outra versão
  // Uma escritora por pasta (E3 · T13).
  | 'reviewer_unrestricted' // a coordenadora não tem modo só leitura conferido nesta combinação: a pessoa confere
  | 'changed_during_review' // a pasta mudou enquanto a revisora conferia: o parecer não vale para a versão atual
  // Orçamento e prazos (E4 · T19).
  | 'budget_calls'   // o teto de chamadas da tarefa (1 + 2 × rodadas) foi atingido: nenhuma chamada nova
  | 'budget_time'    // o tempo total da tarefa acabou (sem contar a espera por permissão)
  | 'remote_unknown' // SSH: o resultado remoto da escritora se perdeu; o app não reenvia sozinho
  | 'bridge_failed'  // POST-007: a ponte com o processo do app falhou no meio da etapa; nada é reenviado
  // Revisão opcional e posse no processo principal (E5).
  | 'review_revise'   // a segunda opinião pedida pela pessoa pediu correção (achados no cartão)
  | 'controller_lost' // a tela recarregou no meio da tarefa: nada foi reenviado; a pessoa confere a última revisão
  // Vínculo da tentativa (POST-002).
  | 'binding_changed' // papéis, agente, conexão ou pasta mudaram desde o início: parou antes de enviar ao destino novo
  // Critério da tarefa (POST-001).
  | 'criterion_changed' // a pessoa trocou o teste exigido por esta tarefa: o teste novo ainda precisa passar

export interface TaskRound {
  revision: number
  change?: 'yes' | 'no' | 'unknown'
  diffStat?: string
  /** Digest do candidato desta rodada (E2). */
  candidate?: string
  check?: CheckRecord
  review?: ReviewRecord
  /** O que voltou para a escritora (achados válidos e falha do teste). */
  corrections?: string[]
  /** As correções foram escolhidas pela pessoa no cartão (mais uma rodada pedida por ela, E5 · T21). */
  correctionsBy?: 'human'
}

export interface TeamTask {
  v: 1
  id: string
  goal: string
  attempt: number
  /** Revisão lógica: cada nova entrega da escritora (rodada) tem a sua. */
  revision: number
  state: TaskState
  reason?: TaskReason
  /** Texto do motivo (erro do CLI, bloqueio da revisora). */
  note?: string
  createdAt: number
  updatedAt: number
  writer: string
  reviewer: string
  /** Pasta da implementadora (destino do teste) e conexão, fixadas antes do despacho. */
  cwd: string
  connectionId: string
  profileId?: string
  /** Configuração congelada no início: editar o perfil vale para a próxima execução. Tarefa anterior à E4: sem teamMinutes. */
  config: Omit<CheckConfig, 'teamMinutes'> & { teamMinutes?: number; authId?: string }
  criteria: Criterion[]
  /** Rodadas já avaliadas (histórico). */
  rounds: TaskRound[]
  /** Fatos da revisão atual. */
  change?: 'yes' | 'no' | 'unknown'
  diffStat?: string
  check?: CheckRecord
  review?: ReviewRecord
  /** Relato da escritora sobre a revisão atual (não é prova). */
  writerReport?: { changes: string[]; tests: string[]; pending: string[] }
  /** A escritora terminou a revisão atual. */
  delivered: boolean
  /** Foto da pasta antes do despacho (E2, Windows local com git): base do candidato. */
  base?: Snapshot
  /** O que a tarefa mudou desde a base, identificado pelo conteúdo (sem o texto do diff). */
  candidate?: CandidateSummary
  /** candidate = digest do que a pessoa confirmou. */
  confirmation?: { by: 'human'; at: number; revision: number; from: TaskState; candidate?: string }
  /** A pasta mudou depois da confirmação: o resultado ficou obsoleto (só histórico). */
  stale?: { at: number }
  /** Sem revisora autônoma nesta combinação (E3 · T13): a coordenadora não planejou nem revisou; a pessoa confere. */
  noReviewer?: ReviewAccessRefusal
  /**
   * Orçamento congelado no início (E4 · T19): no máximo maxCalls chamadas de modelo (1 + 2 × rodadas; só a escritora:
   * 1 por rodada) e totalMs de tempo total. Novas tentativas contam e não aumentam o teto. deadlineAt não muda: a espera
   * por permissão registrada nas chamadas é somada a ele (taskDeadline).
   */
  budget?: { maxCalls: number; totalMs: number; deadlineAt: number }
  /**
   * Ampliações explícitas pedidas pela pessoa no cartão (POST-004): segunda opinião além do teto ou teste depois do
   * prazo. Cada uma fica gravada, com a revisão, o teto novo e o prazo novo, antes da etapa que ela libera.
   */
  grants?: Grant[]
  /** Uma entrada por chamada de modelo da tarefa, inclusive as que falharam (E4 · T17). */
  calls?: CallRecord[]
  /** Chamadas auxiliares (título, resumo) feitas durante a tarefa: na Equipe, zero. */
  helpers?: number
  /**
   * E5. solo = sem revisão automática, por escolha da pessoa: a implementadora recebe o objetivo, o teste roda e a
   * pessoa confere (pode pedir uma segunda opinião no cartão). Ausente = Equipe com coordenadora e revisora.
   */
  mode?: 'solo'
  /** Plano entregue à implementadora (para uma rodada pedida depois pela pessoa). */
  brief?: Brief
  /** Rodadas a mais pedidas pela pessoa no cartão (cada uma renova o tempo e soma as chamadas da rodada). */
  extensions?: number
  /** Último evento aplicado (E5 · T20): a tarefa é a projeção dos eventos até aqui. Tarefa antiga: ausente (0). */
  seq?: number
  /**
   * Vínculo da tarefa (POST-002): papéis, IDs dos agentes, conexão e pasta de cada lado no início. Toda continuação
   * reconfere este vínculo logo antes de despachar. Tarefa anterior: ausente (a pessoa reconcilia antes de corrigir).
   */
  bind?: TaskBinding
  /** Trocas do teste exigido decididas pela pessoa no cartão (POST-001), na ordem. */
  criterionChanges?: CriterionChange[]
  /**
   * REV-001: recibos do teste que deixaram de valer para o aceite porque o teste exigido mudou depois deles. Ficam como
   * histórico (o cartão e a exportação continuam vendo o que rodou); nenhum deles libera a confirmação.
   */
  supersededChecks?: CheckRecord[]
  /**
   * REV-006: teste pedido pela pessoa depois da entrega, ainda sem resultado registrado (tentativa e revisão). Se o app
   * reiniciar no meio, ninguém sabe o resultado: a tela marca o teste como desconhecido, sem rodar de novo sozinha.
   */
  pendingCheck?: { attempt: string; revision: number; at: number; criterion?: number }
  /** Dono da execução (E5 · T23): main = o processo principal guarda a tarefa e recusa um segundo despacho. */
  owner?: 'main'
}

/** O que a implementadora recebe (do plano da coordenadora ou do objetivo, na tarefa solo). */
export interface Brief { objetivo: string; instrucoes: string[]; criterios: string[] }

/** Ids opacos das evidências que o host junta para a revisora numa revisão. */
export const artifactRefs = (revision: number, has: { check?: boolean; diff?: boolean; report?: boolean; tools?: boolean }) =>
  [`impl-r${revision}`, has.report && `report-r${revision}`, has.tools && `tools-r${revision}`, has.check && `check-r${revision}`, has.diff && `diff-r${revision}`].filter(Boolean) as string[]

/** Pendências em que a pessoa pode decidir sozinha (não há veto do executor e a revisão terminou). */
const HUMAN_CAN_DECIDE = (r?: TaskReason) => !!r && r !== 'agent_failed' && r !== 'check_error' && r !== 'remote_unknown' && r !== 'bridge_failed'

/**
 * A tarefa espera uma decisão da pessoa sobre a revisão entregue: sem veto, sem confirmação e numa parada em que cabe
 * decidir. Libera rodar o teste depois da entrega e pedir segunda opinião; confirmar exige também o teste (canConfirm).
 */
export function awaitsDecision(t: Pick<TeamTask, 'state' | 'reason' | 'delivered' | 'check' | 'confirmation'>) {
  if (t.confirmation || !t.delivered || vetoes(t.check)) return false
  return t.state === 'test_passed' || t.state === 'delivered' || (t.state === 'pending' && HUMAN_CAN_DECIDE(t.reason))
}

/**
 * Teste obrigatório cumprido (POST-001): com comando congelado no início, só vale um teste que passou nesta revisão e,
 * com candidato, no mesmo digest para o qual a tarefa aponta agora (pasta ilegível não tem versão para comparar).
 * Sem comando, nada a cumprir. Onde o app não roda testes (SSH ou fora do Windows: unsupported), o teste fica manual
 * e a decisão continua da pessoa, com a pendência à vista.
 */
export function checkSatisfied(t: Pick<TeamTask, 'config' | 'check' | 'revision' | 'candidate' | 'criterionChanges'>): boolean {
  if (!t.config?.command) return true
  const c = t.check
  if (c?.status === 'not_run' && c.reason === 'unsupported') return true
  return !!c && !checkProblem(t, c) && c.status === 'passed' && (!t.candidate || (t.candidate.ok && c.candidate === t.candidate.digest))
}

/**
 * Por que um teste que passou não vale para o aceite da revisão atual (REV-001, REV-004). undefined = vale (ou não
 * passou: a falha e a ausência têm as regras próprias do contrato).
 * - POST-004: voltou depois do prazo da tarefa;
 * - é de outra revisão;
 * - revalidação de POST-001: é de outro comando que não o exigido pela tarefa;
 * - REV-001: foi pedido antes de uma troca do teste exigido feita nesta revisão (A → B → A não reaproveita o de A).
 */
export function checkProblem(t: Pick<TeamTask, 'config' | 'revision' | 'criterionChanges'>, c: CheckRecord): TaskReason | undefined {
  if (c.status !== 'passed') return undefined
  if (c.expired) return 'budget_time'
  if (c.revision !== t.revision) return 'check_error'
  if (t.config?.command && c.command !== t.config.command) return 'criterion_changed'
  const changes = t.criterionChanges ?? []
  const last = changes.at(-1)
  if (last && last.revision === t.revision && c.criterion !== changes.length) return 'criterion_changed'
  return undefined
}

/**
 * "Confirmar manualmente" só existe sem veto, com a revisão entregue, uma única vez e, com teste configurado, depois
 * de o teste passar na versão atual. A mesma regra vale para o botão do cartão e para o evento (replay).
 */
export function canConfirm(t: Pick<TeamTask, 'state' | 'reason' | 'delivered' | 'check' | 'confirmation' | 'config' | 'revision' | 'candidate' | 'criterionChanges' | 'pendingCheck'>) {
  // Revalidação: com um teste pedido ainda sem resultado registrado, nenhuma prova anterior confirma (espera a reconciliação).
  return awaitsDecision(t) && checkSatisfied(t) && !t.pendingCheck
}

/**
 * Grava a confirmação humana uma única vez, para a revisão apresentada. Um clique repetido, de um cartão
 * antigo ou de outra revisão devolve a tarefa como está (o chamador mostra o estado corrente).
 */
export function confirmTask(t: TeamTask, shownRevision: number, now: number, candidate?: string): { task: TeamTask; applied: boolean } {
  if (shownRevision !== t.revision || !canConfirm(t)) return { task: t, applied: false }
  // REV-001 (2ª rodada): com candidato válido, a confirmação só vale com a evidência da versão atual (o digest lido de
  // novo ao confirmar, igual ao da tarefa). Digest ausente ou de outra versão é recusado. Compatibilidade legada: tarefa
  // sem candidato (sem git, SSH, anterior à E2) ou com a pasta ilegível confirma sem digest, como antes.
  if (t.candidate?.ok && candidate !== t.candidate.digest) return { task: t, applied: false }
  return { task: { ...t, state: 'confirmed', updatedAt: now, confirmation: { by: 'human', at: now, revision: t.revision, from: t.state, ...(candidate ? { candidate } : {}) } }, applied: true }
}

/**
 * A pasta deixou de ser o candidato da tarefa (conferido ao confirmar, ao rodar o teste depois ou ao reabrir a
 * conversa). Tarefa em aberto: pendente com motivo, e o candidato passa a ser o atual (parecer e teste anteriores
 * ficam como de outra versão). Tarefa confirmada: a confirmação fica, marcada como obsoleta.
 */
export function withCandidateChanged(t: TeamTask, now: CandidateSummary, at: number): TeamTask {
  if (t.state === 'confirmed') return t.stale ? t : { ...t, stale: { at } }
  if (!awaitsDecision(t) && !(t.state === 'pending' && t.reason === 'check_error')) return t
  return { ...t, state: 'pending', reason: 'candidate_changed', candidate: now, updatedAt: at }
}

/** Atribuição do candidato à tarefa: completo, sem mudança concorrente nem sobreposição. */
export function candidateProblem(c?: Pick<CandidateSummary, 'ok' | 'complete' | 'attribution'>): TaskReason | undefined {
  if (!c) return undefined
  if (!c.ok || !c.complete) return 'diff_incomplete'
  if (c.attribution === 'concurrent') return 'concurrent_change'
  if (c.attribution === 'overlap') return 'attribution_overlap'
  return c.attribution === 'ok' ? undefined : 'diff_incomplete'
}

/** Ferramentas que gravam arquivos e comandos que só leem: separam uma explicação de uma mudança de código. */
const WRITE_TOOL = /^(write|edit|multiedit|notebookedit|create|str_replace|apply_patch|arquivos alterados|file\b)/i
/** Comando de shell: "Bash · npm test" (Claude), "Comando · ls" (Codex) ou o próprio comando no título. */
const CMD_TOOL = /^(?:(?:bash|comando|powershell|shell|run|exec) · |(?:git|npm|npx|pnpm|yarn|bun|node|python3?|pip|cargo|go|make|ls|dir|cd|cat|type|echo|mkdir|rm|del|cp|copy|mv|move|sed|curl|gh|[A-Z][a-z]+-[A-Z]\w*)\b)/i
const READ_CMD = /^(?:[\w-]+ · )?(ls|dir|cat|type|head|tail|less|more|pwd|echo|grep|rg|find|findstr|tree|wc|git (status|log|diff|show|branch|rev-parse|ls-files|blame)|get-(childitem|content|location|item)|select-string)\b/i

/** Houve mudança de código? Pelo git (quando há), pelas ferramentas de escrita e pelo relato; sem como observar, "unknown". */
export function observedChange(o: { gitOk: boolean; diff: string; tools: { title: string; status: string }[]; reported: string[] }): 'yes' | 'no' | 'unknown' {
  if (o.diff.trim()) return 'yes'
  if (o.reported.length || o.tools.some((t) => t.status !== 'error' && WRITE_TOOL.test(t.title))) return 'yes'
  // Sem diff e sem escrita: um comando que não só lê pode ter mudado algo (ou feito commit) que o E1 não enxerga.
  return o.tools.some((t) => t.status !== 'error' && CMD_TOOL.test(t.title) && !READ_CMD.test(t.title)) ? 'unknown' : 'no'
}

/**
 * Houve mudança, pelo candidato (E2)? Arquivo diferente da base = sim. Sem arquivo: lista incerta, HEAD ou índice
 * mexidos, ou escrita relatada sem nada na pasta (arquivo ignorado, fora do repositório) = desconhecido.
 */
export function candidateChange(
  c: Pick<CandidateSummary, 'ok' | 'complete' | 'attribution' | 'files' | 'headMoved' | 'indexChanged'>,
  o: { tools: { title: string; status: string }[]; reported: string[] }
): 'yes' | 'no' | 'unknown' {
  if (c.ok && c.files.length) return 'yes'
  if (!c.ok || !c.complete || c.attribution !== 'ok' || c.headMoved || c.indexChanged) return 'unknown'
  return o.reported.length || o.tools.some((t) => t.status !== 'error' && WRITE_TOOL.test(t.title)) ? 'unknown' : 'no'
}

/**
 * Arquivos de teste ou de configuração do executor entre os alterados (heurística de E1; a prova por conteúdo vem
 * com E2). O script do comando (package.json, Makefile, arquivo citado) o processo principal confere à parte.
 */
export const testFilesIn = (paths: string[]) =>
  paths.filter((p) => /(^|[\\/])(tests?|__tests__|spec)[\\/]|[._-](test|spec)\.[cm]?[jt]sx?$|(^|[\\/])(test_[^\\/]+\.py|[^\\/]+_test\.(py|go)|pytest\.ini|conftest\.py|(vitest|jest|playwright)\.config\.\w+)$/i.test(p.trim()))

/** Caminhos do `git diff --stat` (sem a linha de totais). */
export const statPaths = (stat: string) =>
  stat.split('\n').map((l) => l.match(/^\s*(.+?)\s+\|\s/)?.[1]).filter((x): x is string => !!x).map((p) => p.replace(/\{[^}]*=> ([^}]*)\}/, '$1').replace(/^.* => /, '').replace(/\/\//g, '/'))

export interface Evaluation {
  /** next = mandar correções à mesma escritora; os demais encerram a tarefa. */
  next: 'continue' | 'stop'
  state: TaskState
  reason?: TaskReason
  corrections: string[]
}

/**
 * Decide o que fazer depois de uma rodada. Regras na ordem:
 * 1. teste obrigatório falho/expirado/interrompido veta o aceite (a falha volta à escritora enquanto houver saldo);
 * 2. parecer inválido deixa a tarefa pendente, sem nova chamada;
 * 3. correção válida volta à escritora enquanto houver saldo e informação nova;
 * 4. aceite: "Verificado" só com prova integral (critérios cobertos pelo controlador, parecer válido e atribuição
 *    garantida); teste passou → falta a conferência; sem teste → entregue aguardando conferência; sem mudança → respondido.
 */
export function evaluateRound(i: {
  review: ParsedReview
  check: CheckRecord
  change: 'yes' | 'no' | 'unknown'
  revision: number
  roundsLeft: number
  /** Mesma revisão, mesma falha e mesma informação da rodada anterior. */
  repeated: boolean
  criteria: Criterion[]
  /** Critério → verificadores registrados pelo controlador (o parecer não cria essa associação). */
  coverage: Record<string, string[]>
  /** Verificador → resultado nesta revisão. */
  results: Record<string, CheckRecord | undefined>
  /**
   * Candidato da rodada (E2): sem ele (pasta sem git, SSH), nada chega a "Verificado". reviewed = digest do que a
   * revisora recebeu; diferente do atual, o parecer é de outra versão.
   */
  candidate?: Pick<CandidateSummary, 'ok' | 'complete' | 'attribution' | 'digest'> & { reviewed?: string }
  /**
   * Digest do candidato lido de novo depois da revisão (E3): diferente do revisado, alguém escreveu na pasta enquanto
   * a revisora conferia; null = não deu para ler. Em qualquer dos dois, o ciclo para antes de misturar as mudanças.
   */
  afterReview?: string | null
  testFilesChanged?: boolean
}): Evaluation {
  const { review, check } = i
  const pending = (reason: TaskReason): Evaluation => ({ next: 'stop', state: 'pending', reason, corrections: [] })
  if (i.candidate && i.afterReview !== undefined) {
    if (i.afterReview === null) return pending('diff_incomplete')
    if (i.afterReview !== (i.candidate.reviewed ?? i.candidate.digest)) return pending('changed_during_review')
  }
  const findings = review.status === 'valid' && review.decision === 'revise' ? review.findings : []
  const more = i.roundsLeft > 0 && !i.repeated
  if (vetoes(check)) return vetoed(check, findings, more, i)
  if (review.status === 'invalid') return { next: 'stop', state: 'pending', reason: `review_${review.problem!}`, corrections: [] }
  if (review.decision === 'revise') {
    if (more) return { next: 'continue', state: 'running', corrections: findings }
    return { next: 'stop', state: 'pending', reason: i.roundsLeft > 0 ? 'no_new_information' : 'round_limit', corrections: [] }
  }
  if (review.decision === 'blocked') return { next: 'stop', state: 'pending', reason: 'review_blocked', corrections: [] }
  // Aceite da revisora. Uma explicação, sem mudança na pasta, termina com a resposta.
  if (i.change === 'no') return { next: 'stop', state: 'answered', corrections: [] }
  // Candidato (E2): o parecer e o teste valem para o que a tarefa fez, e só para a versão em que foram feitos.
  const cand = i.candidate
  if (cand && cand.reviewed !== undefined && cand.reviewed !== cand.digest) return pending('candidate_changed')
  const problem = candidateProblem(cand)
  if (problem) return pending(problem)
  if (check.status === 'not_configured') return { next: 'stop', state: 'delivered', corrections: [] }
  if (check.status === 'not_run' || check.status === 'unknown') return pending(`check_${check.reason ?? 'error'}`)
  // check.status === 'passed'
  if (cand && check.candidate !== undefined && check.candidate !== cand.digest) return pending('candidate_changed')
  if (i.testFilesChanged) return pending('test_files_changed')
  const covered = i.criteria.length > 0 && i.criteria.every((c) => (i.coverage[c.id] ?? []).some((v) => i.results[v]?.status === 'passed' && i.results[v]!.revision === i.revision))
  const reviewed = review.protocol === 'v1' && i.criteria.every((c) => review.criteria.includes(c.id))
  // Atribuição garantida: candidato completo e só da tarefa, e o teste rodou nele (mesmo digest antes e depois).
  const attributed = !!cand && check.candidate === cand.digest
  const verified = covered && reviewed && check.revision === i.revision && attributed
  return { next: 'stop', state: verified ? 'verified' : 'test_passed', corrections: [] }
}

/** Teste obrigatório que veta: a falha volta para a mesma escritora enquanto houver rodada e informação nova. */
function vetoed(check: CheckRecord, findings: string[], more: boolean, i: { repeated: boolean; roundsLeft: number }): Evaluation {
  const failure = checkFailure(check)
  if (check.status !== 'cancelled' && more) return { next: 'continue', state: 'running', corrections: [...findings, ...failure] }
  // Motivo da parada: a mesma falha de novo (sem informação nova) ou o fim das rodadas; interrompido não tem.
  const reason = check.status === 'cancelled' ? undefined : i.repeated ? 'no_new_information' : i.roundsLeft <= 0 ? 'round_limit' : undefined
  return { next: 'stop', state: 'vetoed', reason, corrections: [] }
}

/** A falha do teste como volta para a escritora (interrompido não volta: não diz o que corrigir). */
export function checkFailure(check: CheckRecord): string[] {
  if (check.status === 'timed_out') return [`O teste "${check.command}" excedeu o tempo limite de ${check.timeoutSec}s.`]
  if (check.status === 'failed') return [`O teste "${check.command}" falhou (código ${check.exitCode ?? '?'}). Saída final:\n${(check.output ?? '').slice(-1500)}`]
  return []
}

/**
 * Rodada sem revisora autônoma (E3 · T13: combinação fora da matriz de permissões). Os fatos do host continuam
 * valendo: teste que falha veta e volta para a escritora; o resto fica pendente para a pessoa conferir. Nunca
 * "Verificado" nem "Teste passou" sozinho: falta o parecer, e ele é da pessoa.
 */
export function evaluateWithoutReview(i: {
  check: CheckRecord
  change: 'yes' | 'no' | 'unknown'
  roundsLeft: number
  repeated: boolean
  candidate?: Pick<CandidateSummary, 'ok' | 'complete' | 'attribution' | 'digest'>
  testFilesChanged?: boolean
  /**
   * E5 · T22: sem revisão por escolha da pessoa (tarefa solo). Nada faltou: o teste que passou mostra "Teste passou
   * nesta rodada" e, sem teste, "Alteração entregue"; a conferência continua dela. Sem isso, a revisão faltou.
   */
  chosen?: boolean
}): Evaluation {
  const { check } = i
  const pending = (reason: TaskReason): Evaluation => ({ next: 'stop', state: 'pending', reason, corrections: [] })
  if (vetoes(check)) return vetoed(check, [], i.roundsLeft > 0 && !i.repeated, i)
  if (i.change === 'no') return { next: 'stop', state: 'answered', corrections: [] }
  const problem = candidateProblem(i.candidate)
  if (problem) return pending(problem)
  if (check.status === 'not_run' || check.status === 'unknown') return pending(`check_${check.reason ?? 'error'}`)
  if (check.status === 'passed' && i.candidate && check.candidate !== undefined && check.candidate !== i.candidate.digest) return pending('candidate_changed')
  if (i.testFilesChanged) return pending('test_files_changed')
  if (i.chosen) return { next: 'stop', state: check.status === 'passed' ? 'test_passed' : 'delivered', corrections: [] }
  return pending('reviewer_unrestricted')
}

/**
 * Teste rodado depois da entrega, na mesma revisão (o usuário configurou agora ou repetiu um resultado desconhecido).
 * Reavalia com o parecer já registrado, sem abrir nova rodada: falha veta; sucesso mostra o teste e mantém a conferência.
 * Sem revisora autônoma (noReviewer), reavalia só com os fatos do host.
 */
export function withLaterCheck(t: TeamTask, check: CheckRecord): TeamTask {
  const rounds = t.rounds.map((r) => (r.revision === t.revision ? { ...r, check } : r))
  // POST-004: depois do prazo (cortado pelo main, não começou ou voltou tarde), o resultado fica registrado e a tarefa
  // para por tempo. Rodar de novo só com a ampliação explícita da pessoa.
  if (check.expired || check.reason === 'deadline') return { ...t, check, state: 'pending', reason: 'budget_time', note: undefined, updatedAt: check.at, rounds }
  const ev = settle(t, check, t.review)
  return { ...t, check, state: ev.state, reason: ev.reason, updatedAt: check.at, rounds }
}

/** Arquivos de teste entre os alterados pela tarefa (pelo candidato; sem ele, pela lista do git). */
const testFilesOf = (t: TeamTask) => testFilesIn(t.candidate ? candidatePaths(t.candidate) : statPaths(t.diffStat ?? '')).length > 0

/** Resultado preso a outro candidato: o parecer ou o teste foram feitos numa versão anterior da pasta. */
const otherVersion = (t: Pick<TeamTask, 'candidate'>, digest?: string) => !!digest && !!t.candidate?.ok && digest !== t.candidate.digest

/**
 * Reavalia a revisão atual, sem abrir rodada nova, com o parecer que existe. Sem parecer: tarefa solo, sem revisora
 * autônoma ou parada antes da revisão (orçamento, tela recarregada); só a falta de revisora autônoma (noReviewer)
 * deixa a pendência dela. A segunda opinião pedida que pede correção fica pendente com os achados (não é rodada).
 */
function settle(t: TeamTask, check: CheckRecord, review?: ReviewRecord): Evaluation {
  // REV-004: nenhum parecer (automático, pedido ou tardio) transforma em "teste passou" um recibo que não vale para a
  // revisão atual: depois do prazo, de outra revisão, de outro comando ou de antes da troca do teste exigido.
  const invalid = checkProblem(t, check)
  if (invalid) return { next: 'stop', state: 'pending', reason: invalid, corrections: [] }
  const testFilesChanged = testFilesOf(t)
  if (!review) return evaluateWithoutReview({ check, change: t.change ?? 'unknown', roundsLeft: 0, repeated: false, candidate: t.candidate, testFilesChanged, chosen: !t.noReviewer })
  if (review.requested && review.status === 'valid' && review.decision === 'revise' && !vetoes(check) && !otherVersion(t, review.candidate)) {
    return { next: 'stop', state: 'pending', reason: 'review_revise', corrections: [] }
  }
  return evaluateRound({
    review, check, change: t.change ?? 'unknown', revision: t.revision, roundsLeft: 0, repeated: false, criteria: t.criteria,
    coverage: check.command && t.criteria.some((c) => c.id === 'check') ? { check: ['check'] } : {}, results: { check },
    candidate: t.candidate ? { ...t.candidate, reviewed: review.candidate } : undefined, testFilesChanged
  })
}

/** O teste pode rodar depois da entrega enquanto ainda cabe uma decisão sobre a tarefa (nunca sobre um veto). */
export const checkable = (x: TeamTask) => awaitsDecision(x) || (x.state === 'pending' && x.reason === 'check_error' && x.delivered && !x.confirmation)

// ---------- Reserva de orçamento (POST-004) ----------

/** Uma ampliação explícita: para quê, em que revisão, o teto de chamadas e o prazo que ela deixou. */
export interface Grant { at: number; revision: number; purpose: 'opinion' | 'check'; maxCalls: number; deadlineAt: number }

// ---------- Teste exigido pela tarefa (revalidação de POST-001) ----------

/**
 * Troca do teste exigido, decidida pela pessoa: de (ausente = a tarefa não tinha teste), para e em que revisão.
 * REV-003: o limite individual do teste também é parte do que a tarefa exige (fromSec → toSec, quando gravado).
 */
export interface CriterionChange { at: number; revision: number; from?: string; to: string; fromSec?: number; toSec?: number }

/** Perfil como o cartão o lê para rodar o teste (comando, tempo e autorização do comando atual). */
type ProfileCheck = { testCommand?: unknown; testTimeoutSec?: unknown; maxRounds?: unknown; teamMinutes?: unknown; checkAuthId?: string }

/**
 * Como rodar o teste que a tarefa exige. O comando é o congelado na tarefa. A autorização do perfil só vale se for
 * desse mesmo comando (autorizar depois o comando exigido continua possível); senão, vale a que a tarefa fixou no
 * início (o main confere comando, pasta e script de novo). other: o comando que o perfil usa agora, quando é outro.
 * Ele só passa a valer para a tarefa por decisão registrada nela (withCriterion).
 */
export function taskCheckAuth(t: Pick<TeamTask, 'config'>, p?: ProfileCheck): { command?: string; timeoutSec?: number; authId?: string; other?: { command: string; timeoutSec: number; authId?: string } } {
  const { config, problems } = readCheckConfig(p)
  const now = config.command && !problems.length ? config.command : ''
  const command = t.config?.command || undefined
  const other = now && now !== command ? { command: now, timeoutSec: config.timeoutSec, ...(p?.checkAuthId ? { authId: p.checkAuthId } : {}) } : undefined
  if (!command) return { ...(other ? { other } : {}) }
  // REV-003: o limite individual do teste é o congelado na tarefa. A autorização do perfil só substitui a da tarefa
  // quando é do mesmo comando e do mesmo limite (ou quando a tarefa não fixou nenhuma); o main roda com o limite pedido,
  // que só encurta o da autorização. Ajustar o perfil depois não muda o que a tarefa exige.
  const timeoutSec = t.config.timeoutSec
  const profileAuth = now === command && !!p?.checkAuthId && (config.timeoutSec === timeoutSec || !t.config.authId)
  const authId = profileAuth ? p!.checkAuthId : t.config.authId
  return { command, timeoutSec, ...(authId ? { authId } : {}), ...(other ? { other } : {}) }
}

/** A pessoa pode trocar o teste exigido agora: cabe decidir sobre a revisão entregue (nunca sobre um veto). */
export const canChangeCriterion = (t: TeamTask) => checkable(t) && !t.confirmation

/**
 * Troca do teste exigido por decisão da pessoa no cartão. Só para um comando válido e diferente do atual. Fica
 * registrada (de, para, revisão); o critério do comando passa a citar o novo e o resultado anterior deixa de cumprir
 * o requisito (checkSatisfied compara o comando). Nada é confirmado aqui: o teste novo ainda precisa passar.
 */
export function withCriterion(t: TeamTask, next: { command: string; timeoutSec: number; authId?: string }, at: number): { task: TeamTask; applied: boolean } {
  const { config, problems } = readCheckConfig({ testCommand: next?.command, testTimeoutSec: next?.timeoutSec, maxRounds: CHECK_LIMITS.roundsMin })
  // REV-003: trocar só o limite individual também é decisão registrada (nunca um ajuste silencioso pelo perfil).
  const same = config.command === t.config.command && config.timeoutSec === t.config.timeoutSec
  if (!config.command || problems.length || same || !canChangeCriterion(t)) return { task: t, applied: false }
  const text = `o comando "${config.command}" passa`
  const criteria = t.criteria.some((c) => c.id === 'check') ? t.criteria.map((c) => (c.id === 'check' ? { ...c, text } : c))
    : [...t.criteria, { id: 'check', text, source: 'check' as const }]
  const change: CriterionChange = { at, revision: t.revision, ...(t.config.command ? { from: t.config.command } : {}), to: config.command,
    ...(t.config.command ? { fromSec: t.config.timeoutSec } : {}), toSec: config.timeoutSec }
  const cfg = { ...t.config, command: config.command, timeoutSec: config.timeoutSec, authId: typeof next.authId === 'string' && next.authId ? next.authId : undefined }
  // REV-001: o recibo anterior sai do lugar de "teste desta revisão" e fica no histórico. Voltar depois ao mesmo
  // comando (A → B → A) exige rodar de novo nesta revisão: o recibo antigo não volta a valer.
  const history = t.check ? { supersededChecks: [...(t.supersededChecks ?? []), t.check] } : {}
  return { task: { ...t, config: cfg, criteria, criterionChanges: [...(t.criterionChanges ?? []), change], ...history, check: undefined,
    state: 'pending', reason: 'criterion_changed', note: undefined, updatedAt: at }, applied: true }
}

// ---------- Vínculo da tarefa (revalidação de POST-002) ----------

/**
 * Papéis, IDs dos agentes, conexão e pasta de cada lado (índice do painel), como estavam no início da tarefa.
 * config (REV-002): resumo da configuração efetiva sem credenciais (definição dos agentes e destino real da conexão);
 * ausente em vínculos gravados antes dele.
 */
export interface TaskBinding { coordinator: 0 | 1; agents: [string, string]; connectionId: string; cwds: [string, string]; config?: string }

const pair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'string' && x.length > 0)
/**
 * 4ª rodada: vínculo que comprova o destino para uma rodada nova: completo e com a assinatura da configuração efetiva
 * (REV-002). Vínculo legado sem ela continua legível, mas a continuação pede a reconciliação humana.
 */
export const isProvenBinding = (b: unknown): b is TaskBinding & { config: string } => isBinding(b) && typeof b.config === 'string' && b.config.length > 0
export const isBinding = (b: unknown): b is TaskBinding => !!b && typeof b === 'object' && ((b as TaskBinding).coordinator === 0 || (b as TaskBinding).coordinator === 1)
  && pair((b as TaskBinding).agents) && pair((b as TaskBinding).cwds) && typeof (b as TaskBinding).connectionId === 'string'
const samePath = (a: string, b: string) => a.replace(/\\/g, '/').replace(/\/+$/, '') === b.replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * Reconciliação de uma tarefa gravada antes do vínculo: a pessoa confere que a implementadora e a pasta atuais são as
 * da tarefa. Uma vez, sem vínculo gravado, na mesma conexão e com a pasta da implementadora igual à do registro; o
 * histórico fica como está (só o vínculo entra).
 */
export function withBinding(t: TeamTask, bind: TaskBinding, at: number): { task: TeamTask; applied: boolean } {
  // Migração defensiva: vínculo legado incompleto (sem papéis, agentes, conexão ou pastas comprováveis) conta como
  // ausente; a reconciliação humana grava o completo. Vínculo completo e válido não é substituído.
  if (isProvenBinding(t.bind) || !isBinding(bind) || bind.connectionId !== t.connectionId || !samePath(bind.cwds[1 - bind.coordinator], t.cwd)) return { task: t, applied: false }
  return { task: { ...t, bind: { coordinator: bind.coordinator, agents: [bind.agents[0], bind.agents[1]], connectionId: bind.connectionId, cwds: [bind.cwds[0], bind.cwds[1]],
    ...(typeof bind.config === 'string' && bind.config ? { config: bind.config } : {}) }, updatedAt: at }, applied: true }
}

/**
 * Reserva de uma etapa da tarefa, a mesma regra para toda chamada de modelo (plano, escrita, revisão, nova tentativa e
 * segunda opinião) e para o teste do projeto: com orçamento, a chamada precisa de saldo de chamadas e toda etapa, de
 * tempo. Devolve o prazo a levar ao executor (o teste roda com o menor entre o tempo dele e o que falta). Tarefa
 * anterior à E4, sem orçamento: sem limite.
 */
export function reserveStep(t: Pick<TeamTask, 'budget' | 'calls'>, kind: 'call' | 'check', now: number):
  { ok: true; deadlineAt?: number } | { ok: false; reason: 'budget_calls' | 'budget_time' } {
  if (!t.budget) return { ok: true }
  if (kind === 'call' && (t.calls?.length ?? 0) >= t.budget.maxCalls) return { ok: false, reason: 'budget_calls' }
  const deadlineAt = taskDeadline(t)!
  return now >= deadlineAt ? { ok: false, reason: 'budget_time' } : { ok: true, deadlineAt }
}

/**
 * Ampliação explícita (POST-004): só quando a etapa pedida (segunda opinião ou teste depois da entrega) não cabe no
 * saldo e ainda é permitida. Uma chamada a mais, se for o que falta, e o tempo total de novo a partir de agora.
 */
export function withGrant(t: TeamTask, purpose: Grant['purpose'], at: number): { task: TeamTask; applied: boolean } {
  const kind = purpose === 'opinion' ? 'call' : 'check'
  if (!t.budget || reserveStep(t, kind, at).ok || (purpose === 'opinion' ? !canAskOpinion(t) : !checkable(t))) return { task: t, applied: false }
  const maxCalls = kind === 'call' ? Math.max(t.budget.maxCalls, (t.calls?.length ?? 0) + 1) : t.budget.maxCalls
  const budget = { maxCalls, totalMs: t.budget.totalMs, deadlineAt: at + t.budget.totalMs }
  const grant: Grant = { at, revision: t.revision, purpose, maxCalls, deadlineAt: budget.deadlineAt }
  return { task: { ...t, budget, grants: [...(t.grants ?? []), grant], updatedAt: at }, applied: true }
}

// ---------- Revisão opcional e ação sobre achado (E5 · T21/T22) ----------

/** Rodadas permitidas: as do perfil (congeladas no início) mais as que a pessoa pediu no cartão. */
export const roundsAllowed = (t: Pick<TeamTask, 'config' | 'extensions'>) => t.config.maxRounds + (t.extensions ?? 0)

/**
 * O que a pessoa pode mandar de volta à implementadora: os achados válidos do parecer desta versão (o motivo, num
 * bloqueio) e a falha do teste desta versão. Parecer ou teste de uma versão anterior da pasta não entram.
 */
export function correctionsFor(t: TeamTask): string[] {
  const r = t.review
  const out = !r || r.status !== 'valid' || otherVersion(t, r.candidate) ? []
    : r.decision === 'revise' ? [...r.findings] : r.decision === 'blocked' && r.reason ? [r.reason] : []
  if (t.check && !otherVersion(t, t.check.candidate)) out.push(...checkFailure(t.check))
  return out
}

/**
 * Mais uma rodada pedida pela pessoa sobre os achados (ação sobre achado): só com algo concreto para corrigir, sem
 * confirmação, fora de execução e numa parada em que a correção é o próximo passo (rodadas acabaram, sem informação
 * nova, correção pedida pela segunda opinião, bloqueio da revisora, teste que vetou).
 */
export function canExtend(t: TeamTask): boolean {
  if (t.confirmation || !t.delivered || t.state === 'running' || t.stale) return false
  const stop = t.state === 'vetoed' ? t.check?.status !== 'cancelled'
    : t.state === 'pending' && (t.reason === 'round_limit' || t.reason === 'no_new_information' || t.reason === 'review_revise' || t.reason === 'review_blocked')
  return stop && correctionsFor(t).length > 0
}

/**
 * Fim do tempo total da tarefa (epoch ms): o prazo congelado no orçamento mais a espera pela pessoa (pedidos de
 * permissão) das chamadas feitas dentro dele. Uma rodada pedida depois recomeça o orçamento, e a espera de antes fica de
 * fora. Sem orçamento (tarefa anterior à E4): sem prazo.
 */
export function taskDeadline(t: Pick<TeamTask, 'budget' | 'calls'>): number | undefined {
  const b = t.budget
  if (!b) return undefined
  const from = b.deadlineAt - b.totalMs
  const waited = (t.calls ?? []).reduce((sum, c) => sum + (c.startedAt >= from && typeof c.waitMs === 'number' && c.waitMs > 0 ? c.waitMs : 0), 0)
  return b.deadlineAt + waited
}

/**
 * Grava a rodada a mais: as correções escolhidas (só as que o cartão mostrou) voltam para a mesma implementadora.
 * O orçamento ganha as chamadas de uma rodada a partir de agora e o tempo total de novo; nada além disso.
 */
export function withExtension(t: TeamTask, chosen: string[], at: number): { task: TeamTask; applied: boolean } {
  if (!canExtend(t)) return { task: t, applied: false }
  const all = correctionsFor(t)
  const corrections = [...new Set(chosen)].filter((c) => all.includes(c))
  if (!corrections.length) return { task: t, applied: false }
  const perRound = t.mode === 'solo' || t.noReviewer ? 1 : 2
  const totalMs = t.budget?.totalMs ?? (t.config.teamMinutes ?? CHECK_DEFAULTS.teamMinutes) * 60_000
  const budget = { maxCalls: (t.calls?.length ?? 0) + perRound, totalMs, deadlineAt: at + totalMs }
  // Revisão que parou sem decisão (tela recarregada, parada depois da entrega): o registro dela nasce aqui, com os
  // fatos que o cartão mostrou; sem ele, as correções se perderiam e a rodada seguinte não poderia começar.
  const own: TaskRound = { revision: t.revision, change: t.change, diffStat: t.diffStat || undefined, candidate: t.candidate?.ok ? t.candidate.digest : undefined,
    check: t.check, review: t.review, corrections, correctionsBy: 'human' }
  const rounds = t.rounds.some((r) => r.revision === t.revision)
    ? t.rounds.map((r) => (r.revision === t.revision ? { ...r, corrections, correctionsBy: 'human' as const } : r))
    : [...t.rounds, own]
  return { task: { ...t, state: 'running', reason: undefined, note: undefined, extensions: (t.extensions ?? 0) + 1, budget, rounds, updatedAt: at }, applied: true }
}

/**
 * Segunda opinião (E5 · T22): pedida pela pessoa sobre a revisão entregue, em sessão nova só leitura. Uma decisão por
 * versão: com um parecer válido desta versão (automático ou pedido), não abre outro; um pedido que voltou ilegível
 * pode ser refeito.
 */
export function canAskOpinion(t: TeamTask): boolean {
  if (!awaitsDecision(t)) return false
  const r = t.review
  return !r || otherVersion(t, r.candidate) || (!!r.requested && r.status === 'invalid')
}

/**
 * Registra a segunda opinião da revisão atual. É opinião: não fecha nada sozinha. Pede correção → pendente com os
 * achados no cartão; bloqueia → pendente com o motivo; aceita → a tarefa é reavaliada com esse parecer pelas mesmas
 * regras do contrato. afterReview = digest lido de novo depois do parecer (diferente: a pasta mudou enquanto ela lia).
 */
export function withOpinion(t: TeamTask, review: ReviewRecord, afterReview: string | null | undefined, at: number, after?: CandidateSummary): { task: TeamTask; applied: boolean } {
  if (!canAskOpinion(t) || review.revision !== t.revision) return { task: t, applied: false }
  // Revalidação (item 6): parecer que terminou depois do prazo efetivo da tarefa (o congelado mais as esperas
  // autorizadas por permissão, taskDeadline) não muda a decisão. review.at é a hora em que a resposta terminou.
  const end = taskDeadline(t)
  if (end !== undefined && review.at >= end) return { task: t, applied: false }
  const rv: ReviewRecord = { ...review, requested: true }
  const base: TeamTask = { ...t, review: rv, note: undefined, updatedAt: at, rounds: t.rounds.map((r) => (r.revision === t.revision ? { ...r, review: rv } : r)) }
  const pending = (reason: TaskReason, extra: Partial<TeamTask> = {}) => ({ task: { ...base, state: 'pending' as const, reason, ...extra }, applied: true })
  if (t.candidate && afterReview !== undefined) {
    if (afterReview === null) return pending('diff_incomplete')
    if (afterReview !== rv.candidate) return pending('changed_during_review', after ? { candidate: after } : {})
  }
  if (rv.status === 'valid' && rv.decision === 'blocked') return pending('review_blocked', { note: rv.reason })
  const check: CheckRecord = t.check ?? (t.config.command ? { status: 'not_run', reason: 'error', origin: 'host', revision: t.revision, at } : { status: 'not_configured', origin: 'host', revision: t.revision, at })
  const ev = settle(base, check, rv)
  return { task: { ...base, state: ev.state, reason: ev.reason }, applied: true }
}
