import { toKey } from './paths.mjs'

// Cache de leitura por caminho de arquivo.
export class FileCache {
  #m = new Map()
  set(path, value) { this.#m.set(toKey(path), { path, value }) }
  get(path) { return this.#m.get(path)?.value }
  has(path) { return this.#m.has(path) }
  paths() { return [...this.#m.values()].map((e) => e.path) }
}
