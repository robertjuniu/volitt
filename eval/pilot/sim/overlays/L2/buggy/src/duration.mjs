// Converte "1h30m" em milissegundos. Unidades: h e m; segundos sozinhos ("45s").
const UNIT = { h: 3_600_000, m: 60_000 }

export function parseDuration(text) {
  const s = String(text).trim()
  if (/^\d+s$/.test(s)) return Number(s.slice(0, -1)) * 1000
  if (!/^(\d+[hm])+$/.test(s)) throw new Error(`duração inválida: ${text}`)
  let total = 0
  for (const [, n, u] of s.matchAll(/(\d+)([hm])/g)) total += Number(n) * UNIT[u]
  return total
}
