// Tamanho legível em unidades decimais (1 kB = 1000 B) ou binárias com { binary: true } (1 KiB = 1024 B).
const DEC = ['B', 'kB', 'MB', 'GB', 'TB']
const BIN = ['B', 'KiB', 'MiB', 'GiB', 'TiB']

export function formatBytes(n, opts = {}) {
  if (!Number.isFinite(n) || n < 0) throw new RangeError('tamanho inválido')
  const step = opts.binary ? 1024 : 1000
  const units = opts.binary ? BIN : DEC
  let i = 0
  while (n >= step && i < units.length - 1) { n /= step; i++ }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`
}
