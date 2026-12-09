// Pacote da revisora (E6 · T25 extraiu do motor): o pedido de parecer e o fato do teste como a revisora recebe.
// O motor da Equipe, a segunda opinião e o executor do piloto (eval/pilot) montam o mesmo texto com estas funções.
import type { CheckRecord, Criterion } from './acceptance'

/** Pedido de parecer (revisora da Equipe e segunda opinião): critérios com IDs, evidências da revisão e o formato do bloco. */
export function reviewPrompt(o: { head: string; criteria: Criterion[]; refs: string[]; evidence: string; inLang: string; round: number }) {
  return [
    o.head,
    `Critérios desta tarefa (use estes IDs):\n${o.criteria.map((c) => `- ${c.id}: ${c.text}${c.source === 'check' ? ' (o app roda o comando e registra o resultado)' : ''}`).join('\n')}`,
    `Evidências desta revisão (IDs para "artifactRef"): ${o.refs.join(', ')}`,
    o.evidence, o.inLang,
    'As saídas acima foram capturadas pelo próprio app: o resultado do teste vem do executor; o relato da implementadora é só o relato dela. Aceite quando o objetivo foi atendido. Peça correção só se o resultado estiver errado ou incompleto, com um achado para cada problema; formato, ausência de relatório ou texto a mais nunca são motivo. Seja breve: no máximo 3 frases antes do bloco.',
    `Termine com um único bloco review, em JSON válido. Em "decision", escreva exatamente "accept", "revise" ou "blocked", mesmo respondendo em outro idioma. Em "criteria", os IDs dos critérios que você avaliou. Para "revise", cada item de "findings" é {"criterionId": "c1", "artifactRef": "diff-r${o.round}", "observation": "o que corrigir"}. Para "blocked", diga em "reason" o que falta para avaliar.`,
    '```review\n' + JSON.stringify({ v: 1, decision: 'accept', criteria: o.criteria.map((c) => c.id), findings: [] }) + '\n```'
  ].filter(Boolean).join('\n\n')
}

/** O que a revisora recebe sobre o teste: fato do executor, com comando, pasta, código e fim da saída. */
export function checkEvidence(c: CheckRecord) {
  const head = `Teste do projeto, rodado pelo app (${c.command} em ${c.cwd})`
  switch (c.status) {
    case 'passed': return `${head}: passou (código 0).\n${(c.output ?? '').slice(-3000)}`
    case 'failed': return `${head}: FALHOU (código ${c.exitCode ?? '?'}).\n${(c.output ?? '').slice(-3000)}`
    case 'timed_out': return `${head}: excedeu o tempo limite de ${c.timeoutSec}s.\n${(c.output ?? '').slice(-3000)}`
    case 'not_run': return `${head}: não rodou (${c.reason}). Não há resultado do teste nesta revisão.`
    default: return `${head}: resultado desconhecido. Não há resultado do teste nesta revisão.`
  }
}
