// Sonda para testar o Volitt aberto em modo dev, de fora, sem mudar o app nem instalar nada.
// Conecta no renderer pelo Chrome DevTools Protocol (abra com `npm run dev -- --remoteDebuggingPort 9333`)
// usando só fetch e WebSocket do Node. Porta: VOLITT_CDP_PORT (padrão 9333).
//
//   node tests/e2e/probe.mts watch <log.jsonl>     fica conectado e grava console, exceções, avisos do Chromium,
//                                                   falhas de rede e diálogos (reconecta se o app reiniciar)
//   node tests/e2e/probe.mts shot <arquivo.png>    print da janela
//   node tests/e2e/probe.mts text [alvo]           texto visível da página ou de um elemento
//   node tests/e2e/probe.mts find <alvo>           lista os elementos que o alvo encontra
//   node tests/e2e/probe.mts click <alvo>          clique de mouse no centro do elemento
//   node tests/e2e/probe.mts fill <alvo> <texto>   foca, seleciona o conteúdo e digita por cima
//   node tests/e2e/probe.mts type <texto>          digita no elemento com foco
//   node tests/e2e/probe.mts key <tecla>           Enter, Escape, Tab, ctrl+n, ctrl+, …
//   node tests/e2e/probe.mts wait <alvo|/regex/> [ms]  espera o elemento ou o texto aparecer (padrão 15 s)
//   node tests/e2e/probe.mts eval <expressão>      avalia JS na página (aceita await)
//   node tests/e2e/probe.mts state <pasta de dados>    resumo do volitt.json: conversas, mensagens, status e erros
//
// Alvo: label=… (aria-label ou title), text=… (texto do botão/item), ph=… (placeholder), css=…;
// sem prefixo tenta label e depois text. Com mais de um resultado, vale o último (popovers e modais ficam por cima);
// use alvo#n para escolher o n-ésimo (a partir de 1).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.env.VOLITT_CDP_PORT || 9333)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Cdp { send(method: string, params?: object): Promise<any>; on(fn: (m: any) => void): void; closed: Promise<void>; close(): void }

async function connect(): Promise<Cdp> {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json() as { type: string; url: string; webSocketDebuggerUrl: string }[]
  const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'))
  if (!page) throw new Error(`Nenhuma página do app no CDP da porta ${PORT}.`)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error('Falha ao conectar no CDP.')) })
  let seq = 0
  const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>()
  const listeners: ((m: any) => void)[] = []
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data))
    const p = m.id ? pending.get(m.id) : undefined
    if (p) { pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result) } else listeners.forEach((f) => f(m))
  }
  const closed = new Promise<void>((res) => { ws.onclose = () => res() })
  return {
    send: (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })) }),
    on: (fn) => { listeners.push(fn) },
    closed,
    close: () => ws.close()
  }
}

async function evaluate(c: Cdp, expression: string): Promise<any> {
  const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true, replMode: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}

// Roda na página: acha os elementos visíveis de um alvo e devolve o escolhido (centro, descrição, quantos).
const FIND = String.raw`(q, act) => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
  const vis = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' }
  let pick = 0
  const hm = /#(\d+)$/.exec(q); if (hm) { pick = Number(hm[1]); q = q.slice(0, hm.index) }
  const m = /^(label|text|ph|css)=([\s\S]*)$/.exec(q)
  const kind = m ? m[1] : 'auto', val = m ? m[2] : q
  const all = (sel) => [...document.querySelectorAll(sel)].filter(vis)
  const CLICKABLE = 'button,[role=button],[role=option],[role=radio],[role=tab],[role=menuitem],[role=checkbox],[role=switch],a,label,summary,.item'
  const byLabel = () => all('[aria-label],[title]').filter((e) => e.getAttribute('aria-label') === val || e.getAttribute('title') === val)
  const byText = () => { const xs = all(CLICKABLE); const ex = xs.filter((e) => norm(e.textContent) === val); return ex.length ? ex : xs.filter((e) => norm(e.textContent).startsWith(val)) }
  const found = kind === 'label' ? byLabel() : kind === 'text' ? byText() : kind === 'ph' ? all('[placeholder]').filter((e) => e.getAttribute('placeholder') === val)
    : kind === 'css' ? all(val) : (byLabel().length ? byLabel() : byText())
  const desc = (e) => (e.tagName.toLowerCase() + (e.getAttribute('aria-label') ? ' [' + e.getAttribute('aria-label') + ']' : '') + ' "' + norm(e.innerText || e.value || '').slice(0, 60) + '"')
  if (act === 'list') return found.map(desc)
  const el = pick ? found[pick - 1] : found[found.length - 1]
  if (!el) return null
  if (act === 'text') return el.innerText
  el.scrollIntoView({ block: 'center', inline: 'center' })
  if (act === 'focus') { el.focus(); if (el.select) el.select(); else if (el.isContentEditable) document.execCommand('selectAll') }
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  const top = document.elementFromPoint(x, y)
  return { x, y, n: pick ? 1 : found.length, desc: desc(el), covered: !!top && top !== el && !el.contains(top) ? desc(top) : null }
}`

/**
 * Com a janela escondida atrás de outras, o Chromium não roda requestAnimationFrame e o app não aplica os eventos
 * dos agentes na tela (o engine aplica em rAF). Um print de 1×1 força um quadro sem trazer a janela para a frente.
 */
async function pump(c: Cdp) {
  if (await evaluate(c, 'document.hidden')) await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } })
}

const find = (c: Cdp, target: string, act: string) => evaluate(c, `(${FIND})(${JSON.stringify(target)}, ${JSON.stringify(act)})`)

async function locate(c: Cdp, target: string, act = 'point') {
  const hit = await find(c, target, act)
  if (!hit) throw new Error(`Alvo não encontrado: ${target}`)
  if (hit.n > 1) console.error(`aviso: ${hit.n} elementos para "${target}"; usei ${hit.desc}`)
  if (hit.covered) console.error(`aviso: o ponto do clique está coberto por ${hit.covered}`)
  return hit as { x: number; y: number; desc: string }
}

async function click(c: Cdp, target: string) {
  const { x, y, desc } = await locate(c, target)
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  return desc
}

const KEYS: Record<string, [string, string, number]> = {
  enter: ['Enter', 'Enter', 13], escape: ['Escape', 'Escape', 27], tab: ['Tab', 'Tab', 9], f2: ['F2', 'F2', 113],
  arrowdown: ['ArrowDown', 'ArrowDown', 40], arrowup: ['ArrowUp', 'ArrowUp', 38], ',': [',', 'Comma', 188]
}
async function key(c: Cdp, combo: string) {
  const parts = combo.toLowerCase().split('+'), k = parts.pop()!
  const mods = (parts.includes('alt') ? 1 : 0) | (parts.includes('ctrl') ? 2 : 0) | (parts.includes('shift') ? 8 : 0)
  const [keyName, code, vk] = KEYS[k] ?? [k, `Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0)]
  const text = !mods && keyName === 'Enter' ? '\r' : undefined
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: vk, modifiers: mods, text })
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, modifiers: mods })
}

async function watch(file: string) {
  const log = (o: object) => { const line = JSON.stringify({ at: new Date().toISOString(), ...o }); appendFileSync(file, line + '\n'); console.log(line) }
  for (;;) {
    let c: Cdp
    try { c = await connect() } catch { await sleep(1000); continue }
    const urls = new Map<string, string>()
    c.on(({ method, params: p }) => {
      if (method === 'Runtime.consoleAPICalled') {
        const text = p.args.map((a: any) => a.value ?? a.description ?? a.unserializableValue ?? '').join(' ')
        const f = p.stackTrace?.callFrames?.[0]
        log({ kind: 'console', level: p.type, text, where: f ? `${f.url.split('/').pop()}:${f.lineNumber + 1}` : undefined })
      } else if (method === 'Runtime.exceptionThrown') {
        const d = p.exceptionDetails
        log({ kind: 'exception', level: 'error', text: d.exception?.description ?? d.text, where: d.url ? `${d.url.split('/').pop()}:${d.lineNumber + 1}` : undefined })
      } else if (method === 'Log.entryAdded') {
        log({ kind: 'chromium', level: p.entry.level, text: p.entry.text, where: p.entry.url })
      } else if (method === 'Network.requestWillBeSent') {
        // Só guarda o endereço enquanto a requisição está em andamento: o watch pode ficar horas conectado.
        urls.set(p.requestId, p.request.url)
      } else if (method === 'Network.loadingFinished') {
        urls.delete(p.requestId)
      } else if (method === 'Network.loadingFailed') {
        if (!p.canceled) log({ kind: 'network', level: 'error', text: p.errorText, where: urls.get(p.requestId) })
        urls.delete(p.requestId)
      } else if (method === 'Network.responseReceived' && p.response.status >= 400) {
        log({ kind: 'network', level: 'error', text: `HTTP ${p.response.status}`, where: p.response.url })
      } else if (method === 'Page.javascriptDialogOpening') {
        log({ kind: 'dialog', level: 'warning', text: `${p.type}: ${p.message}` })
      }
    })
    await Promise.all(['Runtime.enable', 'Log.enable', 'Network.enable', 'Page.enable'].map((m) => c.send(m)))
    log({ kind: 'probe', level: 'info', text: `conectado na porta ${PORT}` })
    await c.closed
    log({ kind: 'probe', level: 'warning', text: 'conexão perdida (app fechou ou recarregou); tentando de novo' })
    await sleep(1000)
  }
}

function summarizeState(dir: string) {
  const s = JSON.parse(readFileSync(join(dir, 'volitt.json'), 'utf8'))
  const clip = (t: string, n = 90) => { const x = (t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x }
  const out = [`projetos: ${s.profiles?.length ?? 0} · conversas: ${s.conversations?.length ?? 0} · agentes: ${s.agents?.map((a: any) => a.id).join(', ')}`]
  for (const p of s.profiles ?? []) out.push(`projeto ${p.name} | ${p.path} | A=${p.team[0].agentId}/${p.team[0].model || 'padrão'} B=${p.team[1].agentId}/${p.team[1].model || 'padrão'} | coordena ${'AB'[p.coordinator]} | memória ${p.memory?.length ?? 0}`)
  for (const c of s.conversations ?? []) {
    out.push(`\n■ ${c.title} | ${c.path} | destino ${c.target} | coordena ${'AB'[c.coordinator]}`)
    c.panes.forEach((p: any, i: number) => {
      out.push(`  ${'AB'[i]} ${p.agentId} (${[p.model || 'modelo padrão', p.effort, p.mode].filter(Boolean).join(', ')})${p.sessionId ? ` sessão ${String(p.sessionId).slice(0, 8)}` : ''}${p.ctx ? ` ctx ${p.ctx.used}/${p.ctx.window ?? '?'}` : ''}`)
      for (const m of p.messages) {
        const kinds = m.parts.map((x: any) => (x.k === 'tool' ? `tool:${x.status}` : x.k === 'perm' ? `perm:${x.state}` : x.k)).join(',')
        const text = m.parts.filter((x: any) => x.k === 'text' || x.k === 'handoff' || x.k === 'summary').map((x: any) => x.text ?? x.title ?? x.decision).join(' ')
        out.push(`    ${m.from}${m.peer ? `←${m.peer}` : ''} ${m.status ?? ''} [${kinds}] ${clip(text)}${m.error ? `  ERRO(${m.error.kind ?? '?'}): ${clip(m.error.message, 160)}` : ''}${m.meta?.model ? ` · ${m.meta.model}` : ''}`)
      }
    })
  }
  return out.join('\n')
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (cmd === 'watch') return watch(args[0] ?? 'probe-log.jsonl')
  if (cmd === 'state') return console.log(summarizeState(args[0]))
  const c = await connect()
  try {
    await pump(c)
    switch (cmd) {
      case 'shot': {
        const r = await Promise.race([c.send('Page.captureScreenshot', { format: 'png' }), sleep(15000).then(() => { throw new Error('Print demorou demais (janela minimizada?)') })])
        writeFileSync(args[0], Buffer.from(r.data, 'base64'))
        return console.log(args[0])
      }
      case 'text': return console.log(args[0] ? await find(c, args[0], 'text') : await evaluate(c, 'document.body.innerText'))
      case 'find': return console.log((await find(c, args[0], 'list')).join('\n') || '(nada)')
      case 'click': return console.log(`clicado: ${await click(c, args[0])}`)
      case 'fill': {
        const { desc } = await locate(c, args[0], 'focus')
        await c.send('Input.insertText', { text: args.slice(1).join(' ') })
        return console.log(`preenchido: ${desc}`)
      }
      case 'type': return void (await c.send('Input.insertText', { text: args.join(' ') }))
      case 'key': return void (await key(c, args[0]))
      case 'eval': return console.log(JSON.stringify(await evaluate(c, args.join(' ')), null, 2))
      case 'wait': {
        const [target, ms = '15000'] = args
        const until = Date.now() + Number(ms)
        const re = /^\/(.*)\/([a-z]*)$/.exec(target)
        while (Date.now() < until) {
          const ok = re ? new RegExp(re[1], re[2]).test(await evaluate(c, 'document.body.innerText')) : !!(await find(c, target, 'list')).length
          if (ok) return console.log(`ok: ${target}`)
          await sleep(300)
          await pump(c)
        }
        console.error(`tempo esgotado esperando ${target}`)
        process.exitCode = 1
        return
      }
      default:
        console.error('Comandos: watch, shot, text, find, click, fill, type, key, wait, eval, state')
        process.exitCode = 2
    }
  } finally { c.close() }
}

main().catch((e) => { console.error(String(e?.message ?? e)); process.exitCode = 1 })
