import { loadConfig } from './config.mjs'
import { merge } from './merge.mjs'

// Configuração de um projeto: a do usuário + o que o projeto muda.
export function projectConfig(user = {}, project = {}) {
  return merge(loadConfig(user), project)
}
