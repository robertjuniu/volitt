import { EN } from './i18n-en.ts'

/** Idioma da interface. O texto em português é a chave; o inglês vem do dicionário (falta = fica em português). */
export type Lang = 'pt' | 'en'
let lang: Lang = 'pt'

export const setLang = (l: Lang) => { lang = l }
export const getLang = (): Lang => lang
/** Idioma inicial pelo sistema: português só para pt-*, o resto em inglês. */
export const systemLang = (locale: string): Lang => (/^pt\b/i.test(locale) ? 'pt' : 'en')

/** Traduz e preenche {variáveis}: t('Agente: {name}.', { name }). */
export function t(pt: string, vars?: Record<string, string | number | undefined>): string {
  const s = lang === 'en' ? EN[pt] ?? pt : pt
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : s
}

/** Data/hora no formato do idioma atual. */
export const locale = () => (lang === 'en' ? 'en-US' : 'pt-BR')
