// Junta objetos de configuração: o da direita ganha.
export function merge(base, over) {
  return { ...base, ...over }
}
