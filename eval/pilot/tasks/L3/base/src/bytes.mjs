// Tamanho legível em unidades decimais (1 kB = 1000 B).
const UNITS = ['B', 'kB', 'MB', 'GB', 'TB']

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) throw new RangeError('tamanho inválido')
  let i = 0
  while (n >= 1000 && i < UNITS.length - 1) { n /= 1000; i++ }
  return `${i === 0 ? n : n.toFixed(1)} ${UNITS[i]}`
}
