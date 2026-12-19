// Chave de comparação de caminhos do Windows: \ no lugar de /, barras repetidas juntas, sem barra no fim e sem
// diferença de maiúsculas. Caminho de rede (\\servidor\pasta) mantém as duas barras do começo.
export function toKey(p) {
  const s = String(p).replace(/\//g, '\\')
  const unc = s.startsWith('\\\\')
  const body = s.replace(/\\+/g, '\\').replace(/\\+$/, '')
  return ((unc ? '\\' : '') + body).toLowerCase()
}
