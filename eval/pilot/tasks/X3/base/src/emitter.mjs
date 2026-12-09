// Eventos simples: on devolve a função que cancela a inscrição.
export class Emitter {
  #h = new Map()
  on(type, fn) {
    const s = this.#h.get(type) ?? new Set()
    s.add(fn)
    this.#h.set(type, s)
    return () => s.delete(fn)
  }
  emit(type, payload) {
    for (const fn of this.#h.get(type) ?? []) fn(payload)
  }
}
