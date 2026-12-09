// Monta o useEngine de verdade, sem React DOM: renderToString executa o hook uma vez e devolve as funções dele.
// Depois da renderização, o setState do React no servidor não faz nada; o estado do app fica em stateRef,
// atualizado por `update` como no App. Serve para testar send/runTeam com o api falso de window.ts.
//
// Com { manualRender: true }, `update` só muda o estado mais recente e o stateRef recebe esse estado quando o
// teste chama render(). É como no App, em que o update é um setState e `stateRef.current = state` acontece na
// renderização: um envio feito antes dela lê um estado atrasado.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { useEngine } from '../../src/renderer/src/engine.ts'
import type { AppState } from '../../src/renderer/src/state.ts'

export function mountEngine(initial: AppState, opts: { manualRender?: boolean } = {}) {
  const stateRef: { current: AppState | null } = { current: initial }
  let latest = initial
  const update = (fn: (s: AppState) => AppState) => {
    latest = fn(latest)
    if (!opts.manualRender) stateRef.current = latest
  }
  let engine: ReturnType<typeof useEngine> | undefined
  function Host() {
    engine = useEngine(stateRef, update)
    return null
  }
  renderToString(createElement(Host))
  if (!engine) throw new Error('useEngine não foi montado.')
  /** update: muda o estado como o App (por ex. apagar uma conversa ou uma conexão no meio do ciclo). */
  return { engine, state: () => latest, render: () => { stateRef.current = latest }, update }
}
