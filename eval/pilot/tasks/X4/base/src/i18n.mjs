import { MESSAGES } from './messages.mjs'

// Texto traduzido com as variáveis preenchidas; sem a chave no idioma, usa o português.
export function t(lang, key, vars = {}) {
  const s = MESSAGES[lang]?.[key] ?? MESSAGES['pt-BR'][key] ?? key
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`))
}
