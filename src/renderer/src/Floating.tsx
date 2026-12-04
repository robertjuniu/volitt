import { useRef, type ReactNode } from 'react'

/** Em tela cheia, a caixa de mensagem flutua e pode ser arrastada pela barra de cima; fora dela, fica no lugar normal. */
export function Floating({ on, pos, title, onPos, children }: {
  on: boolean; pos?: { x: number; y: number }; title: string; onPos: (p: { x: number; y: number }) => void; children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  if (!on) return <>{children}</>
  // Posição salva em fração da janela, para continuar visível se a janela mudar de tamanho.
  const p = pos ?? { x: 0.5, y: 0.86 }
  const drag = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const r = box.current!.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top
    document.body.classList.add('dragging')
    const move = (ev: MouseEvent) => {
      if (ev.buttons === 0) return up()
      const x = Math.min(window.innerWidth - r.width, Math.max(0, ev.clientX - dx)) + r.width / 2
      const y = Math.min(window.innerHeight - r.height, Math.max(0, ev.clientY - dy)) + r.height / 2
      onPos({ x: x / window.innerWidth, y: y / window.innerHeight })
    }
    const up = () => { document.body.classList.remove('dragging'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  return (
    <div ref={box} className="floating" style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}>
      <div className="floating-bar" onMouseDown={drag}>{title}</div>
      {children}
    </div>
  )
}
