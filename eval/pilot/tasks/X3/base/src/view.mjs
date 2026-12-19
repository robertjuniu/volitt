// Linhas mostradas na tela, na ordem em que os itens chegaram.
export function bindView(store) {
  const rows = []
  store.on('add', ({ id, label }) => rows.push({ id, label }))
  return { rows: () => rows.map((r) => r.label) }
}
