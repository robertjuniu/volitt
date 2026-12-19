// Converte "1h2m3s" em milissegundos. Unidades: h, m e s.
const UNIT = { h: 3_600_000, m: 60_000, s: 1000 }

export function parseDuration(text) {
  const s = String(text).trim()
  if (!/^(\d+[hms])+$/.test(s)) throw new Error(`duração inválida: ${text}`)
  let total = 0
  for (const [, n, u] of s.matchAll(/(\d+)([hms])/g)) total += Number(n) * UNIT[u]
  return total
}
