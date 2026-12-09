// Política de endereços (E3 · T11). Funções puras: o processo principal decide com elas e a interface usa as mesmas
// para explicar a recusa. Protocolo, host e porta são conferidos depois do parse da URL, nunca por prefixo de texto.

/** Por que um endereço não entra na prévia ou não abre fora do app. */
export type UrlRefusal = 'invalid' | 'scheme' | 'remote' | 'credentials' | 'file_type' | 'remote_file'

export type PreviewDecision = { ok: true; url: string } | { ok: false; reason: UrlRefusal }
/** open: abre no programa padrão; reveal: só mostra o arquivo na pasta (nada é executado); deny: nada acontece. */
export type LinkDecision = { action: 'open'; url: string } | { action: 'reveal'; path: string } | { action: 'deny'; reason: UrlRefusal }

/** Partição da prévia: sessão própria, sem a ponte do app. */
export const PREVIEW_PARTITION = 'persist:volitt-preview'

const parse = (raw: unknown): URL | null => {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 8192) return null
  try { return new URL(raw.trim()) } catch { return null }
}

/** Endereço deste computador: localhost, *.localhost, 127.0.0.0/8 e [::1] (depois da normalização do parse). */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h === '[::1]') return true
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  return !!m && m.slice(1).every((x) => Number(x) <= 255)
}

/**
 * Caminho de um file: deste computador. Com host, ou com caminho de rede disfarçado (file:////servidor),
 * seria uma pasta de rede: null. Caracteres que o Windows trata à parte (fluxos alternativos, curingas) também: null.
 */
function localPath(u: URL): string | null {
  if (u.protocol !== 'file:' || u.host) return null
  let p: string
  try { p = decodeURIComponent(u.pathname) } catch { return null }
  if (/^\/[a-zA-Z]:\//.test(p)) p = p.slice(1)
  if (!p || p.includes('\0') || /^[\\/]{2}/.test(p)) return null
  if (/[:*?"<>|]/.test(p.replace(/^[a-zA-Z]:/, ''))) return null
  return p
}

const isHttp = (u: URL) => u.protocol === 'http:' || u.protocol === 'https:'
const HTML = /\.html?$/i
/** Arquivos que abrem no programa padrão sem executar nada; o resto só aparece selecionado na pasta. */
const OPEN_FILES = /\.(html?|pdf|png|jpe?g|gif|webp|svg|txt|md|log|csv|json)$/i

/** A prévia carrega só endereços deste computador (localhost) e arquivos .html locais. */
export function previewPolicy(raw: unknown): PreviewDecision {
  const u = parse(raw)
  if (!u) return { ok: false, reason: 'invalid' }
  if (isHttp(u)) {
    if (u.username || u.password) return { ok: false, reason: 'credentials' }
    return isLoopbackHost(u.hostname) ? { ok: true, url: u.href } : { ok: false, reason: 'remote' }
  }
  if (u.protocol === 'file:') {
    const p = localPath(u)
    if (p === null) return { ok: false, reason: u.host ? 'remote_file' : 'invalid' }
    return HTML.test(p) ? { ok: true, url: u.href } : { ok: false, reason: 'file_type' }
  }
  return { ok: false, reason: 'scheme' }
}

/**
 * Link clicado no app: http(s) e e-mail abrem no programa padrão; arquivo local abre só se for documento ou imagem,
 * senão aparece selecionado na pasta (nunca executado). Outros protocolos, pastas de rede e endereços com senha: nada.
 */
export function linkPolicy(raw: unknown): LinkDecision {
  const u = parse(raw)
  if (!u) return { action: 'deny', reason: 'invalid' }
  if (isHttp(u)) return u.username || u.password ? { action: 'deny', reason: 'credentials' } : { action: 'open', url: u.href }
  if (u.protocol === 'mailto:') return { action: 'open', url: u.href }
  if (u.protocol === 'file:') {
    const p = localPath(u)
    if (p === null) return { action: 'deny', reason: u.host ? 'remote_file' : 'invalid' }
    return OPEN_FILES.test(p) ? { action: 'open', url: u.href } : { action: 'reveal', path: p }
  }
  return { action: 'deny', reason: 'scheme' }
}

/** Origem do próprio app: o servidor de desenvolvimento exato (protocolo, host e porta) ou o index.html empacotado. */
export type AppOrigin = { kind: 'dev'; origin: string } | { kind: 'file'; path: string }

const filePathOf = (u: URL) => { try { return decodeURIComponent(u.pathname).replace(/\\/g, '/').toLowerCase() } catch { return null } }

/** Servidor de desenvolvimento só vale em endereço local; qualquer outro cai no arquivo empacotado (falha fechada). */
export function appOrigin(devUrl: string | undefined, indexFileUrl: string): AppOrigin {
  const d = devUrl ? parse(devUrl) : null
  if (d && isHttp(d) && isLoopbackHost(d.hostname)) return { kind: 'dev', origin: d.origin }
  const f = parse(indexFileUrl)
  return { kind: 'file', path: (f && f.protocol === 'file:' && !f.host && filePathOf(f)) || '\0' }
}

/** O endereço é a página do próprio app? (Fragmento e consulta não contam; no Windows a caixa do caminho também não.) */
export function isAppUrl(raw: unknown, o: AppOrigin): boolean {
  const u = parse(raw)
  if (!u) return false
  if (o.kind === 'dev') return isHttp(u) && u.origin === o.origin
  return u.protocol === 'file:' && !u.host && filePathOf(u) === o.path
}
