import { merge } from './merge.mjs'

export const DEFAULTS = Object.freeze({ ui: { theme: 'claro', lang: 'pt-BR', font: { size: 14, family: 'mono' } }, plugins: ['git'], retries: 2 })

// Configuração efetiva: padrões + o que o usuário mudou.
export function loadConfig(user = {}) {
  return merge(DEFAULTS, user)
}
