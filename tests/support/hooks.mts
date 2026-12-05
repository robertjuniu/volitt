// Hooks de resolução: deixam o Node carregar o código do app como o bundler carrega, sem mudar o código.
// - import relativo sem extensão ('./state') vira './state.ts', './state.tsx' ou './state/index.ts';
// - 'electron' vira um stub (o app real só existe dentro do Electron);
// - .ts do repositório (fora de node_modules) carrega como ESM, sem a heurística de formato do Node;
// - .tsx do repositório para com uma mensagem clara: o type stripping do Node não aceita JSX, então
//   componentes não carregam nos testes. A busca continua achando o .tsx para o erro nomear o arquivo certo.
// Precisa de Node >= 22.18 ou >= 23.6: module.registerHooks existe desde 22.15/23.5 e o type stripping
// vem ligado por padrão desde 22.18/23.6.
import { statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const STUBS: Record<string, string> = {
  electron: new URL('./stubs/electron.ts', import.meta.url).href
}

const isFile = (p: string) => { try { return statSync(p).isFile() } catch { return false } }
const isRelative = (s: string) => s.startsWith('./') || s.startsWith('../')

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stub = STUBS[specifier]
    if (stub) return { url: stub, shortCircuit: true }
    if (isRelative(specifier) && context.parentURL?.startsWith('file:')) {
      const base = fileURLToPath(new URL(specifier, context.parentURL))
      if (!isFile(base)) {
        const hit = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find(isFile)
        if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const repo = url.startsWith('file:') && !url.includes('/node_modules/')
    if (repo && url.endsWith('.ts')) return nextLoad(url, { ...context, format: 'module-typescript' })
    if (repo && url.endsWith('.tsx')) {
      throw new Error(`${fileURLToPath(url)}: arquivos .tsx não carregam nos testes, porque o type stripping do Node não aceita JSX. ` +
        'Teste a lógica a partir de um módulo .ts que não importe componentes.')
    }
    return nextLoad(url, context)
  }
})
