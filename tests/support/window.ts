// window.api falso para o código da interface (state.ts lê window.api ao carregar).
// Cada chamada fica gravada em `calls`; a resposta de cada método é programada com `respond`.
// Método sem resposta programada devolve Promise<undefined>, como um ipcRenderer.invoke sem retorno.
import type { Api } from '../../src/preload/index.ts'
import { reviewAccess } from '../../src/shared/review-access.ts'

type Fn = (...args: any[]) => any
export interface ApiCall { method: string; args: any[] }

export const calls: ApiCall[] = []
const handlers = new Map<string, Fn>()
/**
 * Respostas padrão, que valem sem `respond` e sobrevivem a resetApi. readAccess: leitura comprovada onde a matriz
 * permite (condição 3 da POST-003, fixture da decisão do app); tests/post-003-read-access.test.ts programa a falta de
 * prova e a configuração permissiva.
 */
const DEFAULTS: Record<string, Fn> = {
  readAccess: (c: any, a: any) => Promise.resolve(reviewAccess({ kind: a?.kind, connection: c?.kind, platform: process.platform }))
}

/** Programa a resposta de um método da api (substitui a anterior). */
export function respond<K extends keyof Api>(method: K, fn: Api[K] extends Fn ? (...args: Parameters<Api[K]>) => unknown : never) {
  handlers.set(method, fn as Fn)
}

/** Argumentos de cada chamada a um método, em ordem. */
export const callsTo = (method: keyof Api) => calls.filter((c) => c.method === method).map((c) => c.args)

/** Limpa as chamadas gravadas e as respostas programadas. */
export function resetApi() {
  calls.length = 0
  handlers.clear()
}

export const api = new Proxy({} as Api, {
  get(_target, prop) {
    if (typeof prop !== 'string' || prop === 'then') return undefined
    if (prop === 'platform') return process.platform
    return (...args: any[]) => {
      calls.push({ method: prop, args })
      const h = handlers.get(prop) ?? DEFAULTS[prop]
      return h ? h(...args) : Promise.resolve(undefined)
    }
  }
})

// O renderer roda num navegador: aqui só existe o que o código testado usa.
Object.defineProperty(globalThis, 'window', { value: { api }, configurable: true, writable: true })
globalThis.requestAnimationFrame ??= (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0) as unknown as number
globalThis.cancelAnimationFrame ??= (id: number) => clearTimeout(id as unknown as NodeJS.Timeout)
