const isPlain = (x) => !!x && typeof x === 'object' && !Array.isArray(x)

// Junta objetos de configuração: o da direita ganha. Objetos aninhados se completam em qualquer nível; listas e
// valores simples são substituídos. Devolve objetos novos: nada do que entra é alterado.
export function merge(base, over) {
  const out = { ...base }
  for (const [k, v] of Object.entries(over ?? {})) out[k] = isPlain(v) && isPlain(base?.[k]) ? merge(base[k], v) : v
  return out
}
