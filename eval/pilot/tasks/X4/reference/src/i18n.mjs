import { MESSAGES } from './messages.mjs'

// Texto traduzido com as variáveis preenchidas; sem a chave no idioma, usa o português. Mensagem com formas:
// n = 1 usa "one"; os demais valores, "other".
export function t(lang, key, vars = {}) {
  const m = MESSAGES[lang]?.[key] ?? MESSAGES['pt-BR'][key] ?? key
  const s = typeof m === 'string' ? m : vars.n === 1 ? m.one : m.other
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`))
}
