// Identidade do servidor SSH no primeiro uso e pool de conexões (E3 · T12), com TRANSPORTE SIMULADO: um cliente falso
// no lugar do ssh2 apresenta uma de duas chaves sintéticas e registra a ordem dos eventos. Nenhuma rede, nenhum servidor real.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import type { Client } from 'ssh2'
import { closeSsh, setHostTrust, setSshTransport, sshClient, sshDest } from '../src/main/exec.ts'
import { checkHostKey, fingerprintOf, hostDest, HostKeyStore, verifyHostKey, type HostPins } from '../src/main/hostkeys.ts'
import type { Connection } from '../src/shared/types.ts'

const KEY_A = Buffer.from('chave-sintetica-A'), KEY_B = Buffer.from('chave-sintetica-B')
const FP_A = fingerprintOf(KEY_A), FP_B = fingerprintOf(KEY_B)
const dir = mkdtempSync(join(tmpdir(), 'volitt-hostkey-'))
after(() => rmSync(dir, { recursive: true, force: true }))

let seq = 0
const conn = (extra: Partial<Connection> = {}): Connection =>
  ({ id: `srv-${++seq}`, name: 'Servidor sintético', kind: 'ssh', host: 'build.example.test', port: 2222, user: 'dev', auth: 'agent', ...extra })
const DEST = hostDest('build.example.test', 2222)

type Mode = 'ok' | 'throw' | 'hang' | 'authfail'
/** Cliente falso: no connect, apresenta a chave ao hostVerifier e só "autentica" se a chave for aceita. */
class FakeClient extends EventEmitter {
  log: string[]
  key: Buffer
  mode: Mode
  constructor(log: string[], key: Buffer, mode: Mode) { super(); this.log = log; this.key = key; this.mode = mode }
  connect(cfg: { hostVerifier: (key: Buffer, verify: (ok: boolean) => void) => void }) {
    if (this.mode === 'throw') throw new Error('falha síncrona do transporte')
    this.log.push('connect')
    if (this.mode === 'hang') return
    setImmediate(() => {
      this.log.push('hostkey')
      cfg.hostVerifier(this.key, (ok) => {
        this.log.push(ok ? 'host-ok' : 'host-recusado')
        if (!ok) { this.emit('error', new Error('Host denied (verification failed)')); this.emit('close'); return }
        this.log.push('auth')
        if (this.mode === 'authfail') { this.emit('error', new Error('All configured authentication methods failed')); this.emit('close'); return }
        this.emit('ready')
      })
    })
  }
  end() { this.log.push('end') }
}

let log: string[] = []
let made: FakeClient[] = []
let plan: { key: Buffer; mode: Mode }[] = []
setSshTransport(() => {
  const next = plan.shift() ?? { key: KEY_A, mode: 'ok' as Mode }
  const c = new FakeClient(log, next.key, next.mode)
  made.push(c)
  return c as unknown as Client
})
after(() => { setSshTransport(null); setHostTrust(null) })

/** Pins num arquivo temporário, registrando quando gravam; a pergunta da primeira conexão fica nas mãos do teste. */
function trust(file = join(dir, `known-${++seq}.json`)) {
  const store = new HostKeyStore(file)
  const pins: HostPins & { fail?: boolean } = {
    get: (d) => store.get(d),
    set: (d, fp) => { if (pins.fail) throw new Error('disco cheio (simulado)'); log.push('persist'); store.set(d, fp) }
  }
  const asked: { dest: string; fp: string; answer: (yes: boolean) => void }[] = []
  let waiting: { n: number; go: () => void } | null = null
  const confirm = (dest: string, fp: string) => new Promise<boolean>((answer) => {
    log.push('confirm'); asked.push({ dest, fp, answer })
    if (waiting && asked.length >= waiting.n) waiting.go()
  })
  /** Espera a n-ésima pergunta (por padrão, a primeira). */
  const askedOnce = (n = 1) => (asked.length >= n ? Promise.resolve() : new Promise<void>((go) => { waiting = { n, go } }))
  setHostTrust({ pins, confirm })
  return { store, pins, asked, askedOnce, file }
}

beforeEach(() => { log = []; made = []; plan = [] })

describe('identidade do servidor no primeiro uso (transporte simulado)', () => {
  test('primeira conexão espera a decisão; o pin é gravado antes de autenticar', async () => {
    const tr = trust()
    const c = conn()
    const p = sshClient(c)
    await tr.askedOnce()
    // Esperando a pessoa: nada autenticou, nada gravado.
    assert.deepEqual(log, ['connect', 'hostkey', 'confirm'])
    assert.equal(tr.store.get(DEST), undefined)
    assert.deepEqual({ dest: tr.asked[0].dest, fp: tr.asked[0].fp }, { dest: DEST, fp: FP_A })
    tr.asked[0].answer(true)
    await p
    assert.deepEqual(log, ['connect', 'hostkey', 'confirm', 'persist', 'host-ok', 'auth'])
    assert.equal(tr.store.get(DEST), FP_A)
    // Reaberto do disco: o pin sobrevive.
    assert.equal(new HostKeyStore(tr.file).get(DEST), FP_A)
    closeSsh(c.id)
  })

  test('conexão seguinte com a mesma chave não pergunta de novo', async () => {
    const tr = trust()
    tr.store.set(DEST, FP_A)
    const c = conn()
    await sshClient(c)
    assert.deepEqual(log, ['connect', 'hostkey', 'host-ok', 'auth'])
    assert.equal(tr.asked.length, 0)
    closeSsh(c.id)
  })

  test('troca de identidade interrompe antes de autenticar e não substitui o pin salvo', async () => {
    const tr = trust()
    tr.store.set(DEST, FP_A)
    plan = [{ key: KEY_B, mode: 'ok' }]
    const c = conn()
    await assert.rejects(sshClient(c), (e: any) => e.code === 'host_mismatch' && e.message.includes(FP_A) && e.message.includes(FP_B))
    assert.deepEqual(log, ['connect', 'hostkey', 'host-recusado'])
    assert.equal(tr.asked.length, 0, 'divergência não vira pergunta')
    assert.equal(tr.store.get(DEST), FP_A)
  })

  test('recusada na primeira vez: nada gravado, nada autenticado; nova tentativa pode confirmar', async () => {
    const tr = trust()
    const c = conn()
    const p = sshClient(c)
    await tr.askedOnce()
    tr.asked[0].answer(false)
    await assert.rejects(p, (e: any) => e.code === 'host_unconfirmed')
    assert.deepEqual(log, ['connect', 'hostkey', 'confirm', 'host-recusado'])
    assert.equal(tr.store.get(DEST), undefined)
    // A entrada que falhou saiu do pool: a nova tentativa abre outro cliente e pergunta de novo.
    log.length = 0
    const p2 = sshClient(c)
    await tr.askedOnce(2)
    tr.asked[1].answer(true)
    await p2
    assert.equal(made.length, 2)
    assert.equal(tr.store.get(DEST), FP_A)
    closeSsh(c.id)
  })

  test('duas conexões simultâneas ao mesmo destino novo fazem uma pergunta só', async () => {
    const tr = trust()
    const c1 = conn(), c2 = conn()
    const p1 = sshClient(c1), p2 = sshClient(c2)
    await tr.askedOnce()
    await new Promise((r) => setImmediate(r))
    assert.equal(tr.asked.length, 1)
    tr.asked[0].answer(true)
    await Promise.all([p1, p2])
    assert.equal(log.filter((x) => x === 'auth').length, 2)
    closeSsh(c1.id); closeSsh(c2.id)
  })

  test('sem conseguir gravar o pin, não autentica', async () => {
    const tr = trust()
    tr.pins.fail = true
    const c = conn()
    const p = sshClient(c)
    await tr.askedOnce()
    tr.asked[0].answer(true)
    await assert.rejects(p, (e: any) => e.code === 'host_unconfirmed' && /gravar/.test(e.message))
    assert.equal(log.includes('auth'), false)
  })

  test('pin antigo do perfil (hostFingerprint na conexão) vale e passa para o main; divergente recusa', async () => {
    const tr = trust()
    const c = conn({ hostFingerprint: FP_A })
    await sshClient(c)
    assert.equal(tr.asked.length, 0)
    assert.equal(tr.store.get(DEST), FP_A)
    closeSsh(c.id)
    const tr2 = trust()
    plan = [{ key: KEY_B, mode: 'ok' }]
    await assert.rejects(sshClient(conn({ hostFingerprint: FP_A })), (e: any) => e.code === 'host_mismatch')
    assert.equal(tr2.store.get(DEST), undefined)
    assert.equal(tr2.asked.length, 0)
  })

  test('sem a pergunta configurada no main, destino novo não conecta (falha fechada)', async () => {
    setHostTrust(null)
    await assert.rejects(sshClient(conn()), (e: any) => e.code === 'host_unconfirmed')
    assert.equal(log.includes('auth'), false)
  })

  test('endereço vazio é recusado antes de abrir o transporte de rede', async () => {
    trust()
    await assert.rejects(sshClient(conn({ host: '  ' })), /endereço/)
    assert.equal(log.includes('connect'), false)
  })
})

describe('pool de conexões', () => {
  test('falha síncrona do transporte não contamina a próxima conexão', async () => {
    const tr = trust()
    tr.store.set(DEST, FP_A)
    plan = [{ key: KEY_A, mode: 'throw' }, { key: KEY_A, mode: 'ok' }]
    const c = conn()
    await assert.rejects(sshClient(c), /falha síncrona/)
    const cl = await sshClient(c)
    assert.equal(made.length, 2)
    assert.equal(cl as unknown, made[1])
    closeSsh(c.id)
  })

  test('erro de um cliente antigo não remove o cliente mais novo da mesma conexão', async () => {
    const tr = trust()
    tr.store.set(DEST, FP_A)
    plan = [{ key: KEY_A, mode: 'hang' }, { key: KEY_A, mode: 'ok' }]
    const c = conn()
    const old = sshClient(c)
    old.catch(() => {})
    // Mudou a configuração (outro usuário): entra um cliente novo para a mesma conexão.
    const fresh = sshClient({ ...c, user: 'outro' })
    await fresh
    made[0].emit('error', new Error('queda do cliente antigo'))
    made[0].emit('close')
    await assert.rejects(old, /queda/)
    assert.equal(sshClient({ ...c, user: 'outro' }), fresh, 'o cliente novo continua no pool')
    assert.equal(made.length, 2)
    closeSsh(c.id)
  })

  test('falha de autenticação depois da chave aceita mantém o pin e tira a entrada do pool', async () => {
    const tr = trust()
    tr.store.set(DEST, FP_A)
    plan = [{ key: KEY_A, mode: 'authfail' }, { key: KEY_A, mode: 'ok' }]
    const c = conn()
    await assert.rejects(sshClient(c), /authentication methods failed/)
    assert.equal(tr.store.get(DEST), FP_A)
    await sshClient(c)
    assert.equal(made.length, 2)
    closeSsh(c.id)
  })
})

describe('pins (sem transporte)', () => {
  test('checkHostKey e destino', () => {
    assert.equal(checkHostKey(undefined, FP_A), 'first_use')
    assert.equal(checkHostKey(FP_A, FP_A), 'match')
    assert.equal(checkHostKey(FP_A, FP_B), 'mismatch')
    assert.equal(hostDest(' Build.Example.TEST ', undefined), 'build.example.test:22')
    assert.equal(sshDest(conn({ port: undefined })), 'build.example.test:22')
  })

  test('esquecer remove só aquele destino; gravação atômica não deixa temporário', () => {
    const file = join(dir, 'forget.json')
    const s = new HostKeyStore(file)
    s.set('a.example.test:22', FP_A); s.set('b.example.test:22', FP_B)
    assert.equal(s.forget('a.example.test:22'), true)
    assert.equal(s.forget('a.example.test:22'), false)
    const again = new HostKeyStore(file)
    assert.equal(again.get('a.example.test:22'), undefined)
    assert.equal(again.get('b.example.test:22'), FP_B)
    assert.equal(readdirSync(dir).some((f) => f.endsWith('.tmp')), false)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).v, 1)
  })

  test('arquivo de pins ilegível começa vazio sem apagar nada', () => {
    const file = join(dir, 'nao-existe', 'known.json')
    const s = new HostKeyStore(file)
    assert.equal(s.get('x:22'), undefined)
    assert.equal(existsSync(file), false)
    assert.equal(s.get('__proto__'), undefined)
  })

  test('verifyHostKey: pergunta que falha conta como recusa', async () => {
    const v = await verifyHostKey({ pins: new HostKeyStore(join(dir, 'v.json')), confirm: () => Promise.reject(new Error('janela fechada')) }, DEST, FP_A, undefined, new Map())
    assert.deepEqual({ ok: v.ok, reason: !v.ok && v.reason }, { ok: false, reason: 'declined' })
  })
})
