import { Emitter } from './emitter.mjs'

// Lista de itens com eventos para quem mostra a lista.
export class Store extends Emitter {
  #items = new Map()
  add(id, label) {
    this.#items.set(id, label)
    this.emit('add', { id, label })
  }
  remove(id) {
    this.#items.delete(id)
  }
  get size() { return this.#items.size }
}
