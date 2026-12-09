// Registro da pesquisa de produto (E6 · T27). Um arquivo JSON por estudo, preenchido pela pessoa que conduz as
// sessões, sem telemetria no app. Só categorias, números e datas: nenhum campo de texto livre, nome, e-mail, código
// ou trecho de conversa (as notas, quando consentidas, ficam fora do registro e não entram na análise).
// O consentimento manda: sem consentimento para a sessão e as notas, nada da sessão é registrado; sem
// consentimento para o acompanhamento, nada do retorno; quem retira o consentimento tem os dados descartados e
// conta só no denominador da seleção.

export const STATUS = ['concluiu', 'desistiu_na_sessao', 'retirou_consentimento', 'nao_compareceu'] as const
export const REVIEW_HABIT = ['sempre', 'as_vezes', 'raro'] as const
export const FREQUENCY = ['diaria', 'semanal', 'mensal', 'rara'] as const
export const TOOLS = ['volitt', 'habitual'] as const
export const TASKS = ['T1', 'T2'] as const
export const MODES = ['solo', 'equipe', 'sessoes', 'terminal'] as const
export const VALUE = ['revisao', 'organizacao', 'ambos', 'nenhum'] as const
export const ABANDON = ['configuracao', 'desempenho', 'confianca', 'prefere_habitual', 'nao_precisou', 'custo_de_uso', 'outro'] as const
export const PAY = ['sim', 'nao', 'talvez', 'nao_perguntado'] as const

type Of<T extends readonly string[]> = T[number]
export interface Consent { session: boolean; notes: boolean; followUp: boolean; date: string | null; withdrawn: boolean }
export interface Discovery { lastSwitchShown: boolean; frequencyRecalled: Of<typeof FREQUENCY> | null; evidenceObserved: boolean; prefersTerminal: boolean }
export interface Trial {
  tool: Of<typeof TOOLS>
  task: Of<typeof TASKS>
  position: 1 | 2
  /** Decisão de aceitar ou não o patch igual à da ficha da tarefa; null se desistiu. */
  correctDecision: boolean | null
  secondsToDecision: number | null
  neededHelp: boolean
  falseAccept: boolean
  identifiedAuthor: boolean
  identifiedCheckState: boolean
  understoodDataDestinations: boolean | null
  gaveUp: boolean
}
export interface FollowUp {
  days: number
  returnedUnprompted: boolean
  realTasks: number
  modes: Of<typeof MODES>[]
  valueReported: Of<typeof VALUE>
  /** Relatou uma tarefa concreta em que a revisão verificável economizou trabalho. */
  concreteReviewSaving: boolean
  abandonReason: Of<typeof ABANDON> | null
  setupCostOverBenefit: boolean
  willingnessToPay: Of<typeof PAY>
}
export interface Participant {
  id: string
  status: Of<typeof STATUS>
  consent: Consent
  profile: { clis: number; reviewHabit: Of<typeof REVIEW_HABIT> }
  discovery: Discovery | null
  trials: Trial[]
  followUp: FollowUp | null
}
export interface Study { format: 'volitt.product-research'; v: 1; ficticio: boolean; startedAt: string; followUpDays: number; participants: Participant[] }

// ---------- Validação estrita ----------

const DATE = /^\d{4}-\d{2}-\d{2}$/
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

function keys(x: Record<string, unknown>, want: string[], where: string, out: string[]) {
  for (const k of Object.keys(x)) if (!want.includes(k)) out.push(`${where}: campo não previsto "${k}" (o registro não aceita texto livre nem campos extras)`)
  for (const k of want) if (!(k in x)) out.push(`${where}: falta "${k}"`)
}
const bool = (v: unknown, where: string, out: string[]) => { if (typeof v !== 'boolean') out.push(`${where}: precisa ser verdadeiro ou falso`) }
const oneOf = (v: unknown, list: readonly string[], where: string, out: string[], nullable = false) => {
  if (nullable && v === null) return
  if (typeof v !== 'string' || !list.includes(v)) out.push(`${where}: valor fora da lista (${list.join(', ')}${nullable ? ', null' : ''})`)
}
const int = (v: unknown, min: number, max: number, where: string, out: string[]) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) out.push(`${where}: inteiro entre ${min} e ${max}`)
}

function checkTrial(t: unknown, where: string, out: string[]) {
  if (!isObj(t)) { out.push(`${where}: objeto esperado`); return }
  keys(t, ['tool', 'task', 'position', 'correctDecision', 'secondsToDecision', 'neededHelp', 'falseAccept', 'identifiedAuthor', 'identifiedCheckState', 'understoodDataDestinations', 'gaveUp'], where, out)
  oneOf(t.tool, TOOLS, `${where}.tool`, out)
  oneOf(t.task, TASKS, `${where}.task`, out)
  if (t.position !== 1 && t.position !== 2) out.push(`${where}.position: 1 ou 2`)
  for (const k of ['neededHelp', 'falseAccept', 'identifiedAuthor', 'identifiedCheckState', 'gaveUp']) bool(t[k], `${where}.${k}`, out)
  if (t.understoodDataDestinations !== null) bool(t.understoodDataDestinations, `${where}.understoodDataDestinations`, out)
  if (t.gaveUp === true) {
    if (t.correctDecision !== null || t.secondsToDecision !== null) out.push(`${where}: quem desistiu não tem decisão nem tempo (null)`)
    if (t.falseAccept === true) out.push(`${where}: quem desistiu não aceitou`)
  } else {
    bool(t.correctDecision, `${where}.correctDecision`, out)
    int(t.secondsToDecision, 0, 24 * 3600, `${where}.secondsToDecision`, out)
    if (t.falseAccept === true && t.correctDecision === true) out.push(`${where}: falso aceite é decisão incorreta`)
  }
}

function checkFollowUp(f: unknown, where: string, out: string[]) {
  if (!isObj(f)) { out.push(`${where}: objeto esperado`); return }
  keys(f, ['days', 'returnedUnprompted', 'realTasks', 'modes', 'valueReported', 'concreteReviewSaving', 'abandonReason', 'setupCostOverBenefit', 'willingnessToPay'], where, out)
  int(f.days, 0, 60, `${where}.days`, out)
  bool(f.returnedUnprompted, `${where}.returnedUnprompted`, out)
  int(f.realTasks, 0, 1000, `${where}.realTasks`, out)
  if (!Array.isArray(f.modes)) out.push(`${where}.modes: lista esperada`)
  else f.modes.forEach((m, i) => oneOf(m, MODES, `${where}.modes[${i}]`, out))
  oneOf(f.valueReported, VALUE, `${where}.valueReported`, out)
  bool(f.concreteReviewSaving, `${where}.concreteReviewSaving`, out)
  oneOf(f.abandonReason, ABANDON, `${where}.abandonReason`, out, true)
  bool(f.setupCostOverBenefit, `${where}.setupCostOverBenefit`, out)
  oneOf(f.willingnessToPay, PAY, `${where}.willingnessToPay`, out)
  if (f.returnedUnprompted === false && (f.realTasks !== 0 || (Array.isArray(f.modes) && f.modes.length))) out.push(`${where}: sem retorno, não há tarefas reais nem modos`)
  if (f.concreteReviewSaving === true && f.valueReported !== 'revisao' && f.valueReported !== 'ambos') out.push(`${where}: economia pela revisão exige valor relatado "revisao" ou "ambos"`)
}

/** Problemas do arquivo; lista vazia = válido. */
export function studyProblems(x: unknown): string[] {
  const out: string[] = []
  if (!isObj(x)) return ['o estudo precisa ser um objeto JSON']
  keys(x, ['format', 'v', 'ficticio', 'startedAt', 'followUpDays', 'participants'], 'estudo', out)
  if (x.format !== 'volitt.product-research' || x.v !== 1) out.push('estudo: formato ou versão desconhecidos')
  bool(x.ficticio, 'estudo.ficticio', out)
  if (typeof x.startedAt !== 'string' || !DATE.test(x.startedAt)) out.push('estudo.startedAt: data AAAA-MM-DD')
  int(x.followUpDays, 1, 60, 'estudo.followUpDays', out)
  if (!Array.isArray(x.participants)) { out.push('estudo.participants: lista esperada'); return out }
  const seen = new Set<string>()
  x.participants.forEach((p, i) => {
    const w = `participante ${i + 1}`
    if (!isObj(p)) { out.push(`${w}: objeto esperado`); return }
    keys(p, ['id', 'status', 'consent', 'profile', 'discovery', 'trials', 'followUp'], w, out)
    if (typeof p.id !== 'string' || !/^P\d{2,3}$/.test(p.id)) out.push(`${w}: código P01, P02… (nunca nome ou contato)`)
    else if (seen.has(p.id)) out.push(`${w}: código ${p.id} repetido`)
    else seen.add(p.id)
    const id = typeof p.id === 'string' ? p.id : w
    oneOf(p.status, STATUS, `${id}.status`, out)
    const c = p.consent
    if (!isObj(c)) { out.push(`${id}.consent: objeto esperado`); return }
    keys(c, ['session', 'notes', 'followUp', 'date', 'withdrawn'], `${id}.consent`, out)
    for (const k of ['session', 'notes', 'followUp', 'withdrawn']) bool(c[k], `${id}.consent.${k}`, out)
    if (c.date !== null && (typeof c.date !== 'string' || !DATE.test(c.date))) out.push(`${id}.consent.date: data AAAA-MM-DD ou null`)
    if ((c.session || c.notes || c.followUp) && c.date === null) out.push(`${id}.consent: consentimento sem data`)
    if (!isObj(p.profile)) out.push(`${id}.profile: objeto esperado`)
    else {
      keys(p.profile, ['clis', 'reviewHabit'], `${id}.profile`, out)
      int(p.profile.clis, 0, 20, `${id}.profile.clis`, out)
      oneOf(p.profile.reviewHabit, REVIEW_HABIT, `${id}.profile.reviewHabit`, out)
    }
    if (!Array.isArray(p.trials)) { out.push(`${id}.trials: lista esperada`); return }
    // O consentimento manda no que pode existir.
    const observed = p.discovery !== null || p.trials.length > 0
    if (c.withdrawn === true) {
      if (p.status !== 'retirou_consentimento') out.push(`${id}: consentimento retirado exige status "retirou_consentimento"`)
      if (observed || p.followUp !== null) out.push(`${id}: consentimento retirado, os dados precisam ser descartados`)
    } else if (p.status === 'retirou_consentimento') out.push(`${id}: status "retirou_consentimento" sem consent.withdrawn`)
    if (observed && !(c.session === true && c.notes === true)) out.push(`${id}: sessão registrada sem consentimento para sessão e notas`)
    if (p.followUp !== null && c.followUp !== true) out.push(`${id}: retorno registrado sem consentimento para o acompanhamento`)
    if (p.status === 'nao_compareceu' && (observed || p.followUp !== null)) out.push(`${id}: quem não compareceu não tem dados de sessão`)
    if (p.discovery !== null) {
      const d = p.discovery
      if (!isObj(d)) out.push(`${id}.discovery: objeto esperado`)
      else {
        keys(d, ['lastSwitchShown', 'frequencyRecalled', 'evidenceObserved', 'prefersTerminal'], `${id}.discovery`, out)
        for (const k of ['lastSwitchShown', 'evidenceObserved', 'prefersTerminal']) bool(d[k], `${id}.discovery.${k}`, out)
        oneOf(d.frequencyRecalled, FREQUENCY, `${id}.discovery.frequencyRecalled`, out, true)
      }
    }
    p.trials.forEach((t, j) => checkTrial(t, `${id}.trials[${j}]`, out))
    if (p.trials.length) {
      const ts = p.trials.filter(isObj)
      if (ts.length !== 2) out.push(`${id}: o teste comparativo tem duas tarefas (uma em cada ferramenta)`)
      else {
        if (new Set(ts.map((t) => t.tool)).size !== 2) out.push(`${id}: uma tarefa na Volitt e uma no fluxo habitual`)
        if (new Set(ts.map((t) => t.task)).size !== 2) out.push(`${id}: as duas tarefas são diferentes (T1 e T2)`)
        if (new Set(ts.map((t) => t.position)).size !== 2) out.push(`${id}: posições 1 e 2`)
      }
    }
    if (p.followUp !== null) checkFollowUp(p.followUp, `${id}.followUp`, out)
  })
  return out
}

// ---------- Análise e triagem ----------

export type TriageRule = 'refazer_interface' | 'ampliar_recrutamento' | 'reposicionar' | 'reduzir_escopo' | 'inconclusivo' | 'sem_dados'
export interface ToolSummary {
  n: number
  correct: number
  falseAccept: number
  neededHelp: number
  gaveUp: number
  identifiedAuthor: number
  identifiedCheckState: number
  understoodData: number
  understoodDataN: number
  medianSecondsCorrect: number | null
}
export interface ProductAnalysis {
  ficticio: boolean
  selection: { listed: number; noShow: number; withdrawn: number; noConsent: number; gaveUpInSession: number; observed: number; followUpConsented: number; followUpDone: number }
  discovery: { n: number; lastSwitchShown: number; evidenceObserved: number; prefersTerminal: number }
  tools: Record<Of<typeof TOOLS>, ToolSummary>
  /** Participantes com as duas tarefas decididas: decisão correta em ambas, só numa, em nenhuma. */
  paired: { n: number; both: number; onlyVolitt: number; onlyHabitual: number; neither: number }
  followUp: {
    n: number
    returned: number
    returnedWithReviewSaving: number
    value: Record<Of<typeof VALUE>, number>
    modes: Record<Of<typeof MODES>, number>
    abandon: Record<Of<typeof ABANDON>, number>
    setupOverBenefit: number
    pay: Record<Of<typeof PAY>, number>
  }
  triage: { rule: TriageRule; reasons: string[] }
}

const zero = <T extends readonly string[]>(list: T) => Object.fromEntries(list.map((k) => [k, 0])) as Record<Of<T>, number>
const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Analisa um estudo já validado. A regra de triagem é a do doc 03 §4, na ordem em que lá aparece. */
export function analyzeStudy(s: Study): ProductAnalysis {
  const ps = s.participants
  const active = ps.filter((p) => !p.consent.withdrawn)
  const observed = active.filter((p) => p.trials.length === 2 || p.discovery !== null)
  const selection = {
    listed: ps.length,
    noShow: ps.filter((p) => p.status === 'nao_compareceu').length,
    withdrawn: ps.filter((p) => p.consent.withdrawn).length,
    noConsent: active.filter((p) => p.status !== 'nao_compareceu' && !(p.consent.session && p.consent.notes)).length,
    gaveUpInSession: active.filter((p) => p.status === 'desistiu_na_sessao').length,
    observed: observed.length,
    followUpConsented: active.filter((p) => p.consent.followUp && p.status !== 'nao_compareceu').length,
    followUpDone: active.filter((p) => p.followUp !== null).length
  }
  const ds = active.map((p) => p.discovery).filter((d): d is Discovery => d !== null)
  const discovery = { n: ds.length, lastSwitchShown: ds.filter((d) => d.lastSwitchShown).length, evidenceObserved: ds.filter((d) => d.evidenceObserved).length, prefersTerminal: ds.filter((d) => d.prefersTerminal).length }

  const trials = active.flatMap((p) => p.trials)
  const tools = Object.fromEntries(TOOLS.map((tool) => {
    const ts = trials.filter((t) => t.tool === tool)
    const und = ts.filter((t) => t.understoodDataDestinations !== null)
    return [tool, {
      n: ts.length, correct: ts.filter((t) => t.correctDecision === true).length, falseAccept: ts.filter((t) => t.falseAccept).length,
      neededHelp: ts.filter((t) => t.neededHelp).length, gaveUp: ts.filter((t) => t.gaveUp).length,
      identifiedAuthor: ts.filter((t) => t.identifiedAuthor).length, identifiedCheckState: ts.filter((t) => t.identifiedCheckState).length,
      understoodData: und.filter((t) => t.understoodDataDestinations === true).length, understoodDataN: und.length,
      medianSecondsCorrect: median(ts.filter((t) => t.correctDecision === true).map((t) => t.secondsToDecision!))
    }]
  })) as Record<Of<typeof TOOLS>, ToolSummary>
  const pairs = active.filter((p) => p.trials.length === 2 && p.trials.every((t) => !t.gaveUp))
  const ok = (p: Participant, tool: string) => p.trials.find((t) => t.tool === tool)?.correctDecision === true
  const paired = {
    n: pairs.length, both: pairs.filter((p) => ok(p, 'volitt') && ok(p, 'habitual')).length,
    onlyVolitt: pairs.filter((p) => ok(p, 'volitt') && !ok(p, 'habitual')).length,
    onlyHabitual: pairs.filter((p) => !ok(p, 'volitt') && ok(p, 'habitual')).length,
    neither: pairs.filter((p) => !ok(p, 'volitt') && !ok(p, 'habitual')).length
  }

  const fs = active.map((p) => p.followUp).filter((f): f is FollowUp => f !== null)
  const ret = fs.filter((f) => f.returnedUnprompted)
  const value = zero(VALUE), modes = zero(MODES), abandon = zero(ABANDON), pay = zero(PAY)
  for (const f of fs) {
    if (f.returnedUnprompted) value[f.valueReported]++
    for (const m of new Set(f.modes)) modes[m]++
    if (f.abandonReason) abandon[f.abandonReason]++
    pay[f.willingnessToPay]++
  }
  const followUp = {
    n: fs.length, returned: ret.length, returnedWithReviewSaving: ret.filter((f) => f.concreteReviewSaving).length,
    value, modes, abandon, setupOverBenefit: fs.filter((f) => f.setupCostOverBenefit).length, pay
  }

  // Triagem (doc 03 §4), na ordem: interface, ampliar, reposicionar, reduzir escopo.
  const reasons: string[] = []
  let rule: TriageRule
  const v = tools.volitt
  const notIdentified = v.n - v.identifiedCheckState
  const reviewDriven = ret.filter((f) => f.valueReported === 'revisao' || f.valueReported === 'ambos').length
  const orgDriven = ret.filter((f) => f.valueReported === 'organizacao').length
  if (!v.n && !fs.length) {
    rule = 'sem_dados'
    reasons.push('nenhuma tarefa na Volitt e nenhum acompanhamento registrados')
  } else if (v.n && notIdentified * 2 > v.n) {
    rule = 'refazer_interface'
    reasons.push(`${notIdentified} de ${v.n} participantes não identificaram o estado do teste na Volitt: refazer a interface antes de expandir`)
  } else if (!fs.length) {
    rule = 'sem_dados'
    reasons.push(`estado do teste identificado por ${v.identifiedCheckState} de ${v.n}; falta o acompanhamento de ${s.followUpDays} dias para as outras regras`)
  } else if (followUp.returnedWithReviewSaving * 2 >= fs.length) {
    rule = 'ampliar_recrutamento'
    reasons.push(`${followUp.returnedWithReviewSaving} de ${fs.length} voltaram sem acompanhamento e relataram tarefa concreta em que a revisão verificável economizou trabalho (limiar de triagem: metade)`)
  } else if (ret.length && orgDriven === ret.length) {
    rule = 'reposicionar'
    reasons.push(`os ${ret.length} que voltaram citaram só a organização: reposicionar o produto`)
  } else if (reviewDriven + orgDriven === 0) {
    rule = 'reduzir_escopo'
    reasons.push(ret.length ? `${ret.length} voltaram sem relatar valor de sessão nem de revisão: reduzir escopo e retestar o problema` : `nenhum de ${fs.length} voltou: reduzir escopo e retestar o problema`)
  } else {
    rule = 'inconclusivo'
    reasons.push(`${followUp.returnedWithReviewSaving} de ${fs.length} com retorno e economia pela revisão, abaixo da metade; ${reviewDriven} retorno(s) citam a revisão: nenhuma regra disparou, continuar observando com os mesmos critérios`)
  }
  return { ficticio: s.ficticio, selection, discovery, tools, paired, followUp, triage: { rule, reasons } }
}

const f = (k: number, n: number) => (n ? `${k}/${n}` : 'n/d')
const RULE: Record<TriageRule, string> = {
  refazer_interface: 'Refazer a interface antes de expandir',
  ampliar_recrutamento: 'Ampliar o recrutamento (triagem)',
  reposicionar: 'Reposicionar o produto',
  reduzir_escopo: 'Reduzir escopo e retestar o problema',
  inconclusivo: 'Inconclusivo: continuar observando',
  sem_dados: 'Sem dados suficientes'
}

export function renderProductReport(a: ProductAnalysis): string {
  const L: string[] = ['# Pesquisa de produto · relatório', '']
  if (a.ficticio) L.push('> **Dados fictícios.** Este arquivo só exercita o registro e a regra; não descreve pessoa nenhuma.', '')
  L.push('> Amostra pequena e voluntária: entusiastas superestimam a adesão. Os limiares são de triagem, não de efeito.', '')
  const s = a.selection
  L.push('## Seleção', '')
  L.push(`- Listados: ${s.listed}; não compareceram: ${s.noShow}; retiraram o consentimento: ${s.withdrawn}; sem consentimento para sessão e notas: ${s.noConsent}.`)
  L.push(`- Observados: ${s.observed}; desistiram durante a sessão: ${s.gaveUpInSession}.`)
  L.push(`- Acompanhamento: consentido por ${s.followUpConsented}; concluído por ${s.followUpDone}.`, '')
  L.push('## Descoberta', '')
  L.push(`- Mostraram a última tarefa em que trocaram de ferramenta: ${f(a.discovery.lastSwitchShown, a.discovery.n)}; com evidência observada: ${f(a.discovery.evidenceObserved, a.discovery.n)}; preferem o terminal: ${f(a.discovery.prefersTerminal, a.discovery.n)}.`, '')
  L.push('## Teste comparativo', '')
  L.push('| | Volitt | Fluxo habitual |', '|---|---|---|')
  const row = (label: string, g: (t: ToolSummary) => string) => L.push(`| ${label} | ${g(a.tools.volitt)} | ${g(a.tools.habitual)} |`)
  row('Decisão correta', (t) => f(t.correct, t.n))
  row('Falso aceite', (t) => f(t.falseAccept, t.n))
  row('Identificou o estado do teste', (t) => f(t.identifiedCheckState, t.n))
  row('Identificou a autoria', (t) => f(t.identifiedAuthor, t.n))
  row('Entendeu para onde vão os dados', (t) => f(t.understoodData, t.understoodDataN))
  row('Precisou de ajuda', (t) => f(t.neededHelp, t.n))
  row('Desistiu', (t) => f(t.gaveUp, t.n))
  row('Tempo mediano até decisão correta', (t) => (t.medianSecondsCorrect === null ? 'n/d' : `${Math.round(t.medianSecondsCorrect)} s`))
  L.push('')
  const p = a.paired
  L.push(`Pares (as duas tarefas decididas, n = ${p.n}): correta nas duas ${p.both}; só na Volitt ${p.onlyVolitt}; só no fluxo habitual ${p.onlyHabitual}; em nenhuma ${p.neither}.`, '')
  const u = a.followUp
  L.push('## Retorno voluntário', '')
  L.push(`- Voltaram sem acompanhamento: ${f(u.returned, u.n)}; com tarefa concreta em que a revisão economizou trabalho: ${f(u.returnedWithReviewSaving, u.n)}.`)
  L.push(`- Valor relatado por quem voltou: revisão ${u.value.revisao}, organização ${u.value.organizacao}, ambos ${u.value.ambos}, nenhum ${u.value.nenhum}.`)
  L.push(`- Modos usados: solo ${u.modes.solo}, equipe ${u.modes.equipe}, sessões ${u.modes.sessoes}, terminal ${u.modes.terminal}.`)
  L.push(`- Motivo de abandono: ${Object.entries(u.abandon).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'nenhum registrado'}.`)
  L.push(`- Configuração custou mais que o benefício: ${f(u.setupOverBenefit, u.n)}.`)
  L.push(`- Disposição a pagar (à parte do uso): sim ${u.pay.sim}, talvez ${u.pay.talvez}, não ${u.pay.nao}, não perguntado ${u.pay.nao_perguntado}.`, '')
  L.push('## Triagem (regra fixada no doc 03 §4)', '')
  L.push(`**${RULE[a.triage.rule]}.** ${a.triage.reasons.join('; ')}.`, '')
  return L.join('\n')
}
