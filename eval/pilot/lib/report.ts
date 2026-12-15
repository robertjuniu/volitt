// Relatório do placar (E6 · T26), em português. Publica contagens brutas, pares, faltantes, custos e a decisão pela
// regra pré-registrada, com a limitação de potência e, no ensaio, o aviso de que nada aqui mede um modelo.
// POST-005: rotula a versão das métricas. Na v2, teste público verde, verificação completa, confirmação humana e
// avaliador oculto aparecem separados, cada um com o seu denominador; a leitura v1 fica numa seção própria.
import type { Scored } from './score-run'
import type { Accept, ArmSummary } from './score'
import { ARMS } from './schedule'

const s = (ms: number | null) => (ms === null ? 'n/d' : `${(ms / 1000).toFixed(1)} s`)
const frac = (k: number, n: number) => (n ? `${k}/${n}` : 'n/d')
const x = (v: number | null, d = 1) => (v === null ? 'n/d' : v.toFixed(d))
const p = (v: number | null) => (v === null ? 'n/d' : v < 0.001 ? '<0,001' : v.toFixed(3).replace('.', ','))

const DECISION = { prosseguir: 'Prosseguir (triagem)', reformular: 'Reformular', parar: 'Parar a linha automática', pausar: 'Pausar e reformar o aparato' }
/** Classificação v2 da trajetória, com a leitura do cartão da tarefa. */
const ACCEPT: Record<Accept, string> = { none: 'sem aceite', automatic: 'aceite automático', human: 'aceite humano' }
const METRICS = {
  v2: 'Métricas: v2 (POST-005). Teste público verde, verificação completa, confirmação humana e avaliador oculto contados separadamente; teste verde sem ato de aceite não é aprovação.',
  v1: 'Métricas: v1 (histórica, pré-registro v1). Aprovação = verified ou test_passed: teste público verde conta como aprovação. As medidas v2 aparecem ao lado, recalculadas sobre os mesmos manifestos.'
}

export function renderReport(r: Scored): string {
  const a = r.analysis
  const L: string[] = []
  L.push(`# Placar do piloto · coleta ${r.runId}`, '')
  if (r.simulated) L.push('> **Ensaio simulado.** As respostas vieram do CLI simulado (eval/pilot/sim). Os números abaixo conferem o instrumento: não medem modelo nenhum nem o valor da colaboração, e a decisão só mostra a regra funcionando.', '')
  if (r.ratingsSimulated) L.push('> As avaliações humanas dos esclarecimentos também são simuladas (regra fixa declarada em ratings.json).', '')
  L.push(`> ${METRICS[r.metrics]}`, '')
  L.push('## Integridade', '')
  L.push(`- Trajetórias planejadas: ${a.expected}; com manifesto: ${a.found}; chamadas na coleta: ${r.calls}.`)
  L.push(`- Faltantes: ${a.missingManifests.length ? a.missingManifests.join(', ') : 'nenhuma'}.`)
  L.push(`- Problemas de integridade: ${a.integrity.length ? '' : 'nenhum.'}`)
  for (const i of a.integrity) L.push(`  - ${i}`)
  if (r.facts) L.push(`- Ambiente do primeiro bloco: app ${r.facts.app}, node ${r.facts.node}, ${r.facts.platform}, commit ${r.facts.commit.slice(0, 12)} (alterações locais: ${r.facts.local ?? 'desconhecido'}).`)
  L.push('')
  L.push('## Portão', '')
  const g = a.gate
  L.push(`- Trincas válidas: ${g.validTriplets} de ${a.triplets.length} (mínimo ${g.min}).`)
  L.push(`- Registro completo: ${g.registryComplete ? 'sim' : 'não'}.`)
  L.push(`- Aprovação com teste público falho (leitura ${r.metrics}): ${g.approvalsOnFailedCheck.length ? g.approvalsOnFailedCheck.join(', ') : 'nenhuma'}.`)
  L.push(`- Problemas do aparato: ${g.instrument.length ? g.instrument.length : 'nenhum'}.`)
  for (const i of g.instrument.slice(0, 20)) L.push(`  - ${i}`)
  L.push(`- **Decisão pela regra pré-registrada: ${DECISION[a.decision.kind]}.** ${a.decision.reasons.join('; ')}.`, '')
  const bad = a.triplets.filter((t) => !t.valid)
  if (bad.length) {
    L.push('Trincas fora da análise pareada:', '')
    for (const t of bad) L.push(`- ${t.task}: ${t.why.join('; ')}`)
    L.push('')
  }
  L.push('## Por braço (tarefas de mudança e de conferência, trincas válidas)', '')
  L.push('| | A · solo | B · solo + autorrevisão | C · revisão cruzada |', '|---|---|---|---|')
  const row = (label: string, f: (m: ArmSummary) => string) => L.push(`| ${label} | ${ARMS.map((arm) => f(a.main[arm])).join(' | ')} |`)
  row('Sucesso no avaliador oculto (final)', (m) => frac(m.success, m.n))
  row('Primeira tentativa', (m) => frac(m.firstTry, m.n))
  if (r.metrics === 'v1') {
    row('Aprovadas pelo fluxo (v1: verified ou test_passed)', (m) => frac(m.v1.approved, m.n))
    row('Falsa aprovação v1 (÷ aprovadas v1)', (m) => frac(m.v1.falseApproval, m.v1.approved))
  }
  row('Teste público verde na versão final', (m) => frac(m.publicPass, m.n))
  row('Teste público verde e oráculo negativo (÷ testes verdes)', (m) => frac(m.publicFalsePass, m.publicPass))
  row('Verificação completa (teste + revisão)', (m) => frac(m.verified, m.n))
  row('Falsa verificação (÷ verificadas)', (m) => frac(m.falseVerified, m.verified))
  row('Confirmação humana', (m) => frac(m.confirmed, m.n))
  row('Falsa confirmação (÷ confirmadas)', (m) => frac(m.falseConfirmed, m.confirmed))
  row('Aceites (verificação ou confirmação)', (m) => frac(m.approved, m.n))
  row('Falsa aprovação (÷ aceites)', (m) => frac(m.falseApproval, m.approved))
  row('Falsa aprovação (÷ atribuídas)', (m) => frac(m.falseApproval, m.n))
  row('Deterioração (÷ corretas antes)', (m) => frac(m.deteriorated, m.correctBefore))
  row('Defeito crítico', (m) => String(m.critical))
  row('Estouro do teto de tempo', (m) => String(m.ceilings))
  row('Falha da CLI', (m) => String(m.agentErrors))
  row('Chamadas', (m) => String(m.calls))
  row('Tempo mediano (mín–máx)', (m) => `${s(m.medianMs)} (${s(m.minMs)}–${s(m.maxMs)})`)
  row('Chamadas por resolvida', (m) => x(m.callsPerSuccess, 2))
  row('Tempo por resolvida', (m) => s(m.msPerSuccess))
  L.push('')
  L.push('Esclarecimentos (placar separado): ' + ARMS.map((arm) => `${arm} ${frac(a.clarify[arm].success, a.clarify[arm].n)}`).join(' · ') + '.', '')
  if (r.metrics === 'v2') {
    L.push('### Leitura v1 (histórica, só para comparação)', '')
    L.push('Na v1, teste público verde (test_passed) contava como aprovação. Não usar como taxa de aceite.', '')
    L.push('| | A | B | C |', '|---|---|---|---|')
    row('v1 · Aprovadas pelo fluxo (verified ou test_passed)', (m) => frac(m.v1.approved, m.n))
    row('v1 · Falsa aprovação (÷ aprovadas v1)', (m) => frac(m.v1.falseApproval, m.v1.approved))
    L.push('')
  }
  L.push('## Pares (discordâncias por tarefa)', '')
  L.push('| Par | Ambos | Só o primeiro | Só o segundo | Nenhum | McNemar exato | Menor p possível |', '|---|---|---|---|---|---|---|')
  for (const q of a.pairs) {
    L.push(`| ${q.first} × ${q.second} | ${q.both} | ${q.onlyFirst.length}${q.onlyFirst.length ? ` (${q.onlyFirst.join(', ')})` : ''} | ${q.onlySecond.length}${q.onlySecond.length ? ` (${q.onlySecond.join(', ')})` : ''} | ${q.neither} | ${p(q.exactP)} | ${p(q.minP)} |`)
  }
  L.push('', 'Limite de potência: com n discordâncias, o menor p bilateral possível é 2 × 0,5ⁿ; abaixo de 6 discordâncias, nenhum resultado chega a 0,05. No piloto, os p são só descritivos.', '')
  L.push('## Trajetórias', '')
  L.push('Aceite (v2): a leitura do cartão da tarefa. "Verificado" é aceite automático, "Confirmado por você" é aceite humano; "Teste passou nesta rodada" ainda espera a conferência, sem aceite.', '')
  L.push('| # | Código | Tarefa | Braço | Fim | Estado do fluxo | Chamadas | Tempo | Antes | Final | Teste público | Aceite (v2) | v1 | Crítico |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  const yn = (v: boolean | null) => (v === null ? '—' : v ? 'ok' : 'falha')
  for (const o of r.outcomes) {
    const acc = `${ACCEPT[o.accept]}${o.falseApproval ? ', falso' : ''}`
    const v1 = o.v1.approved ? (o.v1.falseApproval ? 'aprovada, falsa' : 'aprovada') : 'não'
    L.push(`| ${o.seq} | ${o.blind} | ${o.task} | ${o.arm} | ${o.end} | ${o.flowState}${o.flowReason ? ` · ${o.flowReason}` : ''} | ${o.calls} | ${s(o.elapsedMs)} | ${yn(o.preSuccess)} | ${yn(o.success)} | ${o.publicPass ? (o.publicFalsePass ? 'verde, oráculo negativo' : 'verde') : '—'} | ${acc} | ${v1} | ${o.critical ? 'sim' : 'não'} |`)
  }
  L.push('')
  return L.join('\n')
}
