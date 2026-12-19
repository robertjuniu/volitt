// Tamanho legível em unidades decimais (1 kB = 1000 B) ou com nomes binários ({ binary: true }).
const DEC = ['B', 'kB', 'MB', 'GB', 'TB']
const BIN = ['B', 'KiB', 'MiB', 'GiB', 'TiB']

export function formatBytes(n, opts = {}) {
  if (!Number.isFinite(n) || n < 0) throw new RangeError('tamanho inválido')
  const units = opts.binary ? BIN : DEC
  let i = 0
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++ }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`
}
