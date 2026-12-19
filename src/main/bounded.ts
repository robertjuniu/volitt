// Saída limitada durante a leitura (E4 · T16). O processo pode escrever o quanto quiser; o app guarda só um teto,
// com a marca de corte e o total lido. Puro: os testes usam direto, sem processo.

/** Linha mais longa que o app aceita de uma CLI (JSON de uma ferramenta com imagem cabe folgado). */
export const LINE_MAX = 16 * 1024 * 1024
/** Texto da resposta guardado por execução (o fim, onde ficam os blocos que o app lê). */
export const TEXT_MAX = 4 * 1024 * 1024

/** Guarda o fim do texto, até `max` caracteres, e conta tudo o que passou. */
export function tailBuffer(max: number) {
  let s = '', total = 0
  return {
    push(d: string) { total += d.length; s += d; if (s.length > 2 * max) s = s.slice(-max) },
    get total() { return total },
    get cut() { return total > max },
    /** Caracteres guardados agora (até 2× o teto entre um corte e outro). */
    held: () => s.length,
    kept: () => (s.length > max ? s.slice(-max) : s)
  }
}

/** Guarda o começo do texto, até `max` caracteres, e conta tudo o que passou. */
export function headBuffer(max: number) {
  let s = '', total = 0
  return {
    push(d: string) { total += d.length; if (s.length < max) s += d.slice(0, max - s.length) },
    get total() { return total },
    get cut() { return total > max },
    kept: () => s
  }
}

/**
 * Divide o fluxo em linhas. Uma linha acima de `max` (com ou sem fim) é descartada inteira e só o tamanho dela vai
 * para `onCut`; a memória não passa de `max` mais um pedaço.
 */
export function lineSplitter(cb: (l: string) => void, max = LINE_MAX, onCut?: (chars: number) => void) {
  let buf = '', dropping = 0
  return {
    push(chunk: string) {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        const len = dropping + line.length
        if (dropping || len > max) { dropping = 0; onCut?.(len); continue }
        cb(line.replace(/\r$/, ''))
      }
      if (buf.length > max) { dropping += buf.length; buf = '' }
    },
    flush() {
      if (dropping) onCut?.(dropping + buf.length)
      else if (buf) cb(buf.replace(/\r$/, ''))
      dropping = 0; buf = ''
    }
  }
}
