// Lê uma linha de CSV separada por vírgulas. Campo entre aspas pode ter vírgulas; "" dentro dele é uma aspa.
export function parseRow(line) {
  const out = []
  const n = line.length
  let i = 0
  for (;;) {
    while (i < n && line[i] === ' ') i++
    let field = ''
    if (line[i] === '"') {
      i++
      for (;;) {
        if (i >= n) throw new SyntaxError('aspas sem fechamento')
        const ch = line[i++]
        if (ch !== '"') field += ch
        else if (line[i] === '"') { field += '"'; i++ }
        else break
      }
      while (i < n && line[i] === ' ') i++
      if (i < n && line[i] !== ',') throw new SyntaxError('texto depois das aspas')
    } else {
      const end = line.indexOf(',', i)
      field = (end === -1 ? line.slice(i) : line.slice(i, end)).trim()
      i = end === -1 ? n : end
    }
    out.push(field)
    if (i >= n) return out
    i++
  }
}
