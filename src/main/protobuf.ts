/** Textos (caminho de campos → string) de uma mensagem protobuf, sem conhecer o esquema. */
export function pbStrings(buf: Uint8Array, path = '', out: [string, string][] = [], depth = 0): [string, string][] | null {
  let i = 0
  const varint = () => { let v = 0, sh = 0, b; do { if (i >= buf.length) throw 0; b = buf[i++]; v += (b & 127) * 2 ** sh; sh += 7 } while (b & 128); return v }
  try {
    while (i < buf.length) {
      const key = varint(), f = Math.floor(key / 8), w = key % 8
      if (w === 0) varint()
      else if (w === 1) i += 8
      else if (w === 5) i += 4
      else if (w === 2) {
        const len = varint(); if (i + len > buf.length) throw 0
        const sub = buf.subarray(i, i + len); i += len
        const t = Buffer.from(sub).toString('utf8'), p = `${path}.${f}`
        if (t.length > 1 && !/[\x00-\x08\x0e-\x1f\ufffd]/.test(t)) out.push([p, t])
        else if (depth < 10) { const inner = pbStrings(sub, p, [], depth + 1); if (inner) out.push(...inner) }
      } else throw 0
      if (i > buf.length) throw 0
    }
    return out
  } catch { return null }
}
