// Monta o useEngine de verdade, sem React DOM: renderToString executa o hook uma vez e devolve as funções dele.
// Depois da renderização, o setState do React no servidor não faz nada; o estado do app fica em stateRef,
// atualizado por `update` como no App. Serve para testar send/runTeam com o api falso de window.ts.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { useEngine } from '../../src/renderer/src/engine.ts'
import type { AppState } from '../../src/renderer/src/state.ts'

export function mountEngine(initial: AppState) {
  const stateRef: { current: AppState | null } = { current: initial }
  const update = (fn: (s: AppState) => AppState) => { stateRef.current = fn(stateRef.current!) }
  let engine: ReturnType<typeof useEngine> | undefined
  function Host() {
    engine = useEngine(stateRef, update)
    return null
  }
  renderToString(createElement(Host))
  if (!engine) throw new Error('useEngine não foi montado.')
  return { engine, state: () => stateRef.current! }
}
