// Chama `fn` até dar certo, no máximo `attempts` vezes ao todo, esperando `delayMs` entre as tentativas.
// Devolve o resultado da primeira que der certo. Se todas falharem, rejeita com o erro da última.
export async function retry(fn, { attempts = 3, delayMs = 0 } = {}) {
  let last
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn(i)
    } catch (e) {
      last = e
      if (i < attempts) await new Promise((r) => setTimeout(r, delayMs))
    }
  }
  throw last
}
