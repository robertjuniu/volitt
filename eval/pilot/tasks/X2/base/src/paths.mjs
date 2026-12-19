// Chave de comparação de caminhos do Windows: \ no lugar de /, sem barra no fim e sem diferença de maiúsculas.
export function toKey(p) {
  return String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}
