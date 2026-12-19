import { toKey } from './paths.mjs'

// Cache de leitura por caminho de arquivo. A mesma pasta escrita de outro jeito é o mesmo arquivo.
export class FileCache {
  #m = new Map()
  set(path, value) { this.#m.set(toKey(path), { path, value }) }
  get(path) { return this.#m.get(toKey(path))?.value }
  has(path) { return this.#m.has(toKey(path)) }
  paths() { return [...this.#m.values()].map((e) => e.path) }
}
