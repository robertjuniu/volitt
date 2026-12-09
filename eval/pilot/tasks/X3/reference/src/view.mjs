// Linhas mostradas na tela, na ordem em que os itens chegaram.
export function bindView(store) {
  const rows = []
  store.on('add', ({ id, label }) => rows.push({ id, label }))
  store.on('remove', ({ id }) => {
    const i = rows.findIndex((r) => r.id === id)
    if (i >= 0) rows.splice(i, 1)
  })
  return { rows: () => rows.map((r) => r.label) }
}
