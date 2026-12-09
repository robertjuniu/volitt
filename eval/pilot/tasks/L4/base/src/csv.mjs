// Lê uma linha de CSV separada por vírgulas.
export function parseRow(line) {
  return line.split(',').map((f) => f.trim())
}
