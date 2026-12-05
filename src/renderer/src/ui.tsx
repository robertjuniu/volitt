import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AdapterKind, Option } from '../../shared/types'
import { getLang, locale, t } from '../../shared/i18n'
import agyIcon from './assets/agents/antigravity.png'
import claudeIcon from './assets/agents/claude.svg'
import codexLightIcon from './assets/agents/codex-light.png'
import codexIcon from './assets/agents/codex.png'
import geminiIcon from './assets/agents/gemini.svg'

// ---------- Logo e glifos ----------

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <>
      {/* "M1 Cordilheira" chapada: duas montanhas 3D (uma por IA); a de trás um tom abaixo separa as camadas */}
      <svg className="logo-m" width={size} height={size} viewBox="0 0 64 64" aria-hidden>
        <g strokeWidth="3" strokeLinejoin="round">
          <path d="M40 8 L22 48 L44 53 Z" fill="#800000" stroke="#800000" />
          <path d="M40 8 L44 53 L60 46 Z" fill="#400000" stroke="#400000" />
          <path d="M22 22 L4 50 L25 55 Z" fill="#E60000" stroke="#E60000" />
          <path d="M22 22 L25 55 L40 48 Z" fill="#800000" stroke="#800000" />
        </g>
      </svg>
      {/* Estilo Legado: a mesma cordilheira em pixel art de 16 cores (gerada junto com build/icon-legado.ico) */}
      <svg className="logo-px" width={size} height={size} viewBox="0 0 32 32" shapeRendering="crispEdges" aria-hidden>
        <path fill="#000000" d="M20 3h1v1h-1zM19 4h3v1h-3zM18 5h1v1h-1zM21 5h1v1h-1zM18 6h1v1h-1zM22 6h1v1h-1zM17 7h1v1h-1zM21 7h2v1h-2zM17 8h1v1h-1zM22 8h2v1h-2zM17 9h1v1h-1zM21 9h1v1h-1zM23 9h1v1h-1zM10 10h1v1h-1zM16 10h1v1h-1zM22 10h1v1h-1zM24 10h1v1h-1zM9 11h1v1h-1zM11 11h1v1h-1zM16 11h1v1h-1zM21 11h1v1h-1zM23 11h1v1h-1zM25 11h1v1h-1zM9 12h1v1h-1zM12 12h1v1h-1zM15 12h1v1h-1zM22 12h1v1h-1zM24 12h2v1h-2zM8 13h1v1h-1zM12 13h1v1h-1zM15 13h1v1h-1zM21 13h1v1h-1zM23 13h1v1h-1zM25 13h2v1h-2zM7 14h1v1h-1zM13 14h2v1h-2zM22 14h1v1h-1zM24 14h1v1h-1zM26 14h1v1h-1zM7 15h1v1h-1zM14 15h1v1h-1zM21 15h1v1h-1zM23 15h1v1h-1zM25 15h1v1h-1zM27 15h1v1h-1zM6 16h1v1h-1zM22 16h1v1h-1zM24 16h1v1h-1zM26 16h2v1h-2zM5 17h1v1h-1zM23 17h1v1h-1zM25 17h1v1h-1zM27 17h2v1h-2zM5 18h1v1h-1zM22 18h1v1h-1zM24 18h1v1h-1zM26 18h1v1h-1zM28 18h1v1h-1zM4 19h1v1h-1zM23 19h1v1h-1zM25 19h1v1h-1zM27 19h1v1h-1zM29 19h1v1h-1zM3 20h1v1h-1zM22 20h1v1h-1zM24 20h1v1h-1zM26 20h1v1h-1zM28 20h2v1h-2zM3 21h1v1h-1zM23 21h1v1h-1zM25 21h1v1h-1zM27 21h1v1h-1zM29 21h2v1h-2zM2 22h1v1h-1zM22 22h1v1h-1zM24 22h1v1h-1zM26 22h1v1h-1zM28 22h1v1h-1zM30 22h1v1h-1zM2 23h1v1h-1zM23 23h1v1h-1zM25 23h1v1h-1zM27 23h1v1h-1zM29 23h1v1h-1zM31 23h1v1h-1zM1 24h1v1h-1zM22 24h1v1h-1zM24 24h1v1h-1zM26 24h1v1h-1zM28 24h3v1h-3zM0 25h1v1h-1zM23 25h1v1h-1zM25 25h1v1h-1zM27 25h2v1h-2zM1 26h2v1h-2zM17 26h1v1h-1zM22 26h1v1h-1zM24 26h3v1h-3zM3 27h5v1h-5zM15 27h2v1h-2zM18 27h7v1h-7zM8 28h7v1h-7z" />
        <path fill="#800000" d="M19 5h2v1h-2zM19 6h3v1h-3zM18 7h3v1h-3zM18 8h4v1h-4zM18 9h3v1h-3zM22 9h1v1h-1zM17 10h5v1h-5zM23 10h1v1h-1zM17 11h4v1h-4zM22 11h1v1h-1zM24 11h1v1h-1zM11 12h1v1h-1zM16 12h6v1h-6zM23 12h1v1h-1zM11 13h1v1h-1zM16 13h5v1h-5zM22 13h1v1h-1zM24 13h1v1h-1zM11 14h2v1h-2zM15 14h7v1h-7zM23 14h1v1h-1zM25 14h1v1h-1zM11 15h3v1h-3zM15 15h6v1h-6zM22 15h1v1h-1zM24 15h1v1h-1zM26 15h1v1h-1zM11 16h11v1h-11zM23 16h1v1h-1zM25 16h1v1h-1zM11 17h12v1h-12zM24 17h1v1h-1zM26 17h1v1h-1zM11 18h11v1h-11zM23 18h1v1h-1zM25 18h1v1h-1zM27 18h1v1h-1zM11 19h12v1h-12zM24 19h1v1h-1zM26 19h1v1h-1zM28 19h1v1h-1zM12 20h10v1h-10zM23 20h1v1h-1zM25 20h1v1h-1zM27 20h1v1h-1zM12 21h11v1h-11zM24 21h1v1h-1zM26 21h1v1h-1zM28 21h1v1h-1zM12 22h10v1h-10zM23 22h1v1h-1zM25 22h1v1h-1zM27 22h1v1h-1zM29 22h1v1h-1zM12 23h11v1h-11zM24 23h1v1h-1zM26 23h1v1h-1zM28 23h1v1h-1zM30 23h1v1h-1zM12 24h10v1h-10zM23 24h1v1h-1zM25 24h1v1h-1zM27 24h1v1h-1zM12 25h11v1h-11zM24 25h1v1h-1zM26 25h1v1h-1zM12 26h5v1h-5zM18 26h4v1h-4zM23 26h1v1h-1zM12 27h3v1h-3z" />
        <path fill="#ff0000" d="M10 11h1v1h-1zM10 12h1v1h-1zM9 13h2v1h-2zM8 14h3v1h-3zM8 15h3v1h-3zM7 16h4v1h-4zM6 17h5v1h-5zM6 18h5v1h-5zM5 19h6v1h-6zM4 20h8v1h-8zM4 21h8v1h-8zM3 22h9v1h-9zM3 23h9v1h-9zM2 24h10v1h-10zM1 25h11v1h-11zM3 26h9v1h-9zM8 27h4v1h-4z" />
      </svg>
    </>
  )
}

/** Pasta de projeto: fundo cheio em tom baixo e uma aba frontal que se abre quando o projeto está expandido. */
export function FolderIcon({ size = 16, open }: { size?: number; open?: boolean }) {
  return (
    <svg className={`folder-ico ${open ? 'open' : ''}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path className="back" d="M1.5 4c0-.83.67-1.5 1.5-1.5h2.9l1.5 1.5H13c.83 0 1.5.67 1.5 1.5v6.5c0 .83-.67 1.5-1.5 1.5H3c-.83 0-1.5-.67-1.5-1.5z" />
      <path className="front" d="M1.5 6.5h13v5.5c0 .83-.67 1.5-1.5 1.5H3c-.83 0-1.5-.67-1.5-1.5z" />
    </svg>
  )
}

/** Enviar: duas linhas (A e B) que se juntam numa seta. A linha do agente que não recebe a mensagem fica apagada. */
export function SendArrow({ target = 'team' }: { target?: 0 | 1 | 'team' }) {
  return (
    <svg className="send-ico" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M2.6 4.8 8.2 10" stroke="var(--a)" strokeWidth="2.2" strokeLinecap="round" opacity={target === 1 ? 0.25 : 1} />
      <path d="M2.6 15.2 8.2 10" stroke="var(--b)" strokeWidth="2.2" strokeLinecap="round" opacity={target === 0 ? 0.25 : 1} />
      <path d="M8.2 10h9M13.4 5.6l4.1 4.4-4.1 4.4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export const kindColor =(k?: AdapterKind) => `var(--c-${k ?? 'plain'})`
export const kindLetter = (name: string) => name.replace(/[^A-Za-z0-9]/g, '').slice(0, 1).toUpperCase() || '?'
export const sideColor = (i: 0 | 1) => (i === 0 ? 'var(--a)' : 'var(--b)')

// Logos oficiais: Claude e Gemini (Simple Icons, CC0), Codex e Antigravity tirados dos apps instalados.
const ICONS: Record<string, { dark: string; light: string }> = {
  claude: { dark: claudeIcon, light: claudeIcon }, gemini: { dark: geminiIcon, light: geminiIcon },
  codex: { dark: codexIcon, light: codexLightIcon }, antigravity: { dark: agyIcon, light: agyIcon }
}
export function agentIcon(kind?: AdapterKind, name = '') {
  if (kind === 'acp' && /antigravity|agy/i.test(name)) return ICONS.antigravity
  return kind ? ICONS[kind] : undefined
}

export function Glyph({ kind, name, side, size = 24 }: { kind?: AdapterKind; name: string; side?: 0 | 1; size?: number }) {
  const icon = agentIcon(kind, name)
  return (
    <span className={`glyph ${icon ? 'logo' : ''}`} style={{ background: icon ? undefined : kindColor(kind), width: size, height: size, ['--side' as any]: side !== undefined ? sideColor(side) : undefined }}>
      {icon ? <><img className="only-dark" src={icon.dark} alt="" /><img className="only-light" src={icon.light} alt="" /></> : kindLetter(name)}
      {side !== undefined && <span className="side">{'AB'[side]}</span>}
    </span>
  )
}

/** Foto do perfil (ou a inicial do nome). */
export function Avatar({ src, name, size = 24 }: { src?: string; name?: string; size?: number }) {
  return src
    ? <img className="avatar" src={src} alt="" width={size} height={size} />
    : <span className="avatar empty" style={{ width: size, height: size, fontSize: size * 0.45 }}>{(name || '?').slice(0, 1).toUpperCase()}</span>
}

// ---------- Popover ----------

interface PopProps {
  anchor: HTMLElement | null
  open: boolean
  onClose: () => void
  children: ReactNode
  placement?: 'top' | 'bottom'
  align?: 'start' | 'end'
  className?: string
  width?: number
}

export function Popover({ anchor, open, onClose, children, placement = 'top', align = 'start', className = '', width }: PopProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' })
  useLayoutEffect(() => {
    if (!open || !anchor || !ref.current) return
    const r = anchor.getBoundingClientRect(), w = ref.current.offsetWidth, vw = window.innerWidth
    const left = Math.max(8, Math.min(align === 'end' ? r.right - w : r.left, vw - w - 8))
    setStyle(placement === 'top'
      ? { left, bottom: window.innerHeight - r.top + 6, ['--origin' as any]: `bottom ${align === 'end' ? 'right' : 'left'}`, width }
      : { left, top: r.bottom + 6, ['--origin' as any]: `top ${align === 'end' ? 'right' : 'left'}`, width })
  }, [open, anchor, placement, align, width])
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); anchor?.focus() } }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key, true)
    window.addEventListener('resize', onClose)
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key, true); window.removeEventListener('resize', onClose) }
  }, [open, anchor, onClose])
  if (!open) return null
  // Portal: dentro de um modal animado, position:fixed ficaria relativo ao modal e o menu sairia do lugar.
  return createPortal(<div ref={ref} className={`pop ${className}`} style={style} role="dialog">{children}</div>, document.body)
}

/** Lista de opções com navegação por setas, Enter e Esc. */
export function OptionList({ options, value, onPick, disabledReason }: { options: Option[]; value: string; onPick: (id: string) => void; disabledReason?: (o: Option) => string | undefined }) {
  const [hl, setHl] = useState(Math.max(0, options.findIndex((o) => o.id === value)))
  // Destaque só para quem navega pelo teclado; com o mouse vale o :hover, para não ficar item marcado à toa.
  const [kbd, setKbd] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.querySelectorAll<HTMLButtonElement>('.item')[hl]?.focus() }, [hl])
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setKbd(true)
    if (e.key === 'ArrowDown') { e.preventDefault(); setHl((h) => Math.min(options.length - 1, h + 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHl((h) => Math.max(0, h - 1)) }
  }
  return (
    <div ref={ref} onKeyDown={onKey} onMouseMove={() => setKbd(false)} role="listbox">
      {options.map((o, i) => {
        const why = disabledReason?.(o)
        return (
          <button key={o.id || '_default'} className={`item ${kbd && i === hl ? 'hl' : ''}`} role="option" aria-selected={o.id === value}
            disabled={!!why} title={why} onMouseEnter={() => setHl(i)} onClick={() => onPick(o.id)}>
            <span className="lines">{t(o.label)}{(why || o.hint) && <span className="hint">{why ?? t(o.hint ?? "")}</span>}</span>
            {o.id === value && <Check size={15} className="check" />}
          </button>
        )
      })}
    </div>
  )
}

/** Menu de escolha no lugar do <select> nativo (que o Windows desenha fora do tema). */
export function Select({ value, options, onChange, disabled, title, className = '', label }: {
  value: string; options: Option[]; onChange: (id: string) => void; disabled?: boolean; title?: string; className?: string; label?: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const cur = options.find((o) => o.id === value)
  return (
    <>
      <button ref={ref} type="button" className={`select ${className}`} disabled={disabled} title={title} aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="val">{cur ? t(cur.label) : value}</span><ChevronDown size={14} className="drop" />
      </button>
      <Popover anchor={ref.current} open={open} onClose={() => setOpen(false)} placement="bottom" width={ref.current?.offsetWidth}>
        <OptionList options={options} value={value} onPick={(id) => { onChange(id); setOpen(false); ref.current?.focus() }} />
      </Popover>
    </>
  )
}

/** Caixa de texto que cresce com o conteúdo, sem alça de redimensionar. */
export function AutoText({ value, onChange, placeholder, className = '' }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 2 + 'px' } }, [value])
  return <textarea ref={ref} rows={1} className={`auto-text ${className}`} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
}

// ---------- Bloco expansível ----------

export function Fold({ head, children, defaultOpen = false, className = '' }: { head: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={`fold ${open ? 'open' : ''} ${className}`}>
      <button className="fold-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className="chev" />
        {head}
      </button>
      <div className="fold-body"><div>{open && children}</div></div>
    </div>
  )
}

// ---------- Markdown ----------

marked.setOptions({ gfm: true, breaks: false })
DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noreferrer') } })

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false }) as string), [text])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelectorAll('pre').forEach((pre) => {
      if (pre.querySelector('.copy')) return
      const b = document.createElement('button')
      b.className = 'copy'; b.textContent = t('Copiar')
      b.onclick = () => { navigator.clipboard.writeText(pre.querySelector('code')?.textContent ?? ''); b.textContent = t('Copiado'); setTimeout(() => (b.textContent = t('Copiar')), 1400) }
      pre.appendChild(b)
    })
  }, [html])
  return <div ref={ref} className="md" dangerouslySetInnerHTML={{ __html: html }} />
})

// ---------- Formatação ----------

export const fmtTokens = (n?: number) => (n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}${getLang() === 'en' ? 'M' : ' mi'}` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}${getLang() === 'en' ? 'k' : ' mil'}` : String(n))
export const fmtDur = (ms?: number) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`)
export function fmtIn(ts?: number) {
  if (!ts) return ''
  const d = ts - Date.now()
  if (d <= 0) return t('renovando')
  const h = Math.floor(d / 3.6e6), m = Math.round((d % 3.6e6) / 6e4)
  if (h >= 24) return t('renova {day} às {time}', { day: new Date(ts).toLocaleDateString(locale(), { weekday: 'short', day: '2-digit', month: 'short' }), time: new Date(ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) })
  return t('renova em {time}', { time: `${h ? `${h} h ` : ''}${m} min` })
}
export function fmtAgo(ts?: number) {
  if (!ts) return ''
  const s = Math.round((Date.now() - ts) / 1000)
  if (s < 60) return t('agora')
  if (s < 3600) return t('há {n} min', { n: Math.round(s / 60) })
  if (s < 86400) return t('há {n} h', { n: Math.round(s / 3600) })
  return new Date(ts).toLocaleDateString(locale())
}
export const usageColor = (u: number) => (u >= 0.9 ? 'var(--err)' : u >= 0.7 ? 'var(--warn)' : 'var(--ok)')
