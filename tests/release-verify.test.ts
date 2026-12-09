// Cadeia de distribuição (E7 · T28): RELEASES ↔ pacotes, executável de dentro do pacote e instalador assinados pela
// identidade esperada conforme o canal, e a decisão do app instalado sobre a versão baixada (mesma identidade, ou
// recusa com a pasta posta de lado). Cobertura: funções puras e pastas sintéticas; assinatura real do Windows nos
// binários disponíveis (node.exe assinado, cópia adulterada, electron.exe sem assinatura quando existir).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import {
  authenticode, compareVersions, identityOf, parseReleases, pendingApp, previousApp, quarantineApp, readSignature, signatureWithRetry, squirrelVersion,
  updateTrust, verifyRelease, zipEntries, zipRead, zipWrite, type Signature
} from '../src/main/release-verify.ts'

const SP = 'CN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US'
const valid = (subject = SP): Signature => ({ status: 'valid', subject, thumbprint: 'AA', detail: 'Valid' })
const unsigned: Signature = { status: 'unsigned', subject: null, thumbprint: null, detail: 'NotSigned' }
const broken: Signature = { status: 'invalid', subject: SP, thumbprint: 'AA', detail: 'HashMismatch' }
const unknown: Signature = { status: 'unknown', subject: null, thumbprint: null, detail: 'não deu para conferir' }
const tmp = mkdtempSync(join(tmpdir(), 'volitt-release-teste-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

describe('RELEASES e pacote', () => {
  test('lê as linhas do RELEASES e recusa linha estranha ou caminho fora da pasta', () => {
    const r = parseReleases('﻿' + 'a'.repeat(40) + ' Volitt-0.1.5-full.nupkg 123\r\n\r\n' + 'B'.repeat(40) + ' Volitt-0.1.5-delta.nupkg 7\n')
    assert.deepEqual(r.problems, [])
    assert.deepEqual(r.entries.map((e) => [e.sha1, e.file, e.size]), [['A'.repeat(40), 'Volitt-0.1.5-full.nupkg', 123], ['B'.repeat(40), 'Volitt-0.1.5-delta.nupkg', 7]])
    assert.equal(parseReleases('x Volitt.nupkg 1').problems.length, 1)
    assert.equal(parseReleases('a'.repeat(40) + ' ..\\fora.nupkg 1').problems.length, 1)
    assert.deepEqual(parseReleases('').problems, ['RELEASES vazio'])
  })

  test('zip: ida e volta, e conteúdo adulterado é recusado pelo CRC', () => {
    const z = zipWrite([{ name: 'Volitt.nuspec', data: Buffer.from('<version>0.1.5</version>') }, { name: 'lib/net45/Volitt.exe', data: Buffer.from('MZ binário') }])
    const es = zipEntries(z)
    assert.deepEqual(es.map((e) => e.name), ['Volitt.nuspec', 'lib/net45/Volitt.exe'])
    assert.equal(zipRead(z, es[1]).toString(), 'MZ binário')
    const bad = Buffer.from(z)
    bad[bad.indexOf('MZ bin') + 3] ^= 0xff
    assert.throws(() => zipRead(bad, zipEntries(bad)[1]), /CRC/)
    assert.throws(() => zipEntries(Buffer.from('não é zip')), /não é um zip/)
  })

  test('versão no formato do Squirrel e comparação de versões', () => {
    assert.equal(squirrelVersion('0.1.5'), '0.1.5')
    assert.equal(squirrelVersion('0.1.6-ensaio.1'), '0.1.6-ensaio1')
    assert.ok(compareVersions('0.1.6', '0.1.5') > 0)
    assert.ok(compareVersions('0.1.10', '0.1.9') > 0)
    assert.ok(compareVersions('0.1.6-ensaio1', '0.1.6') < 0)
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  })
})

describe('assinatura', () => {
  test('lê a saída do Windows e resume a identidade', () => {
    assert.equal(readSignature('{"Status":"Valid","Subject":"CN=X","Thumbprint":"T"}').status, 'valid')
    assert.equal(readSignature('{"Status":"NotSigned","Subject":null}').status, 'unsigned')
    assert.equal(readSignature('{"Status":"HashMismatch"}').status, 'invalid')
    assert.equal(readSignature('lixo').status, 'unknown')
    assert.equal(identityOf(SP), 'SignPath Foundation · SignPath Foundation')
    assert.equal(identityOf('CN="Fulano, Ltda", O=Empresa'), 'Fulano, Ltda · Empresa')
    assert.equal(identityOf(null), null)
  })

  test('decisão sobre a versão baixada', () => {
    assert.deepEqual(updateTrust(valid(), valid()), { ok: true, note: null })
    assert.equal((updateTrust(valid(), unsigned) as any).reason, 'unsigned')
    assert.equal((updateTrust(valid(), valid('CN=Outro, O=Outro')) as any).reason, 'identity')
    assert.equal((updateTrust(valid(), broken) as any).reason, 'invalid')
    assert.equal((updateTrust(valid(), unknown) as any).reason, 'unknown')
    assert.equal((updateTrust(unknown, valid()) as any).reason, 'unknown')
    assert.equal(updateTrust(unsigned, unsigned).ok, true, 'ensaio sem assinatura segue, com aviso')
    assert.equal(updateTrust(unsigned, valid()).ok, true)
    assert.equal((updateTrust(unsigned, broken) as any).reason, 'invalid', 'assinatura quebrada nunca passa')
  })

  test('Windows de verdade: assinado, adulterado e sem assinatura', { skip: process.platform !== 'win32' && 'só no Windows' }, async () => {
    const copy = join(tmp, 'node-adulterado.exe')
    copyFileSync(process.execPath, copy)
    const b = readFileSync(copy)
    b[Math.floor(b.length / 2)] ^= 0xff
    writeFileSync(copy, b)
    const electron = join(import.meta.dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe')
    const [ok, tampered, plain] = await Promise.all([authenticode(process.execPath), authenticode(copy), existsSync(electron) ? authenticode(electron) : Promise.resolve(null)])
    assert.equal(ok.status, 'valid', 'o node.exe oficial é assinado')
    assert.ok(identityOf(ok.subject))
    assert.equal(tampered.status, 'invalid', 'um byte trocado quebra a assinatura')
    assert.equal(tampered.detail, 'HashMismatch')
    if (plain) assert.equal(plain.status, 'unsigned', 'o electron.exe do npm não vem assinado: o pipeline precisa assinar o Volitt.exe')
    assert.equal((updateTrust(ok, tampered) as any).reason, 'invalid')
  })
})

// ---------- Release sintética ----------

const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex').toUpperCase()
/** Pasta de release: pacote completo com Volitt.exe (conteúdo marca a assinatura simulada) e instalador. */
function release(o: { version?: string; exe?: string | null; setup?: string; extra?: boolean; tamper?: boolean; sizeOff?: number } = {}) {
  const dir = mkdtempSync(join(tmp, 'rel-'))
  const files = [{ name: 'Volitt.nuspec', data: Buffer.from(`<package><metadata><version>${o.version ?? '0.1.5'}</version></metadata></package>`) }]
  if (o.exe !== null) files.push({ name: 'lib/net45/Volitt.exe', data: Buffer.from(o.exe ?? 'sig:valid') })
  const pkg = zipWrite(files)
  writeFileSync(join(dir, 'Volitt-0.1.5-full.nupkg'), o.tamper ? Buffer.concat([pkg.subarray(0, 10), Buffer.from('X'), pkg.subarray(11)]) : pkg)
  writeFileSync(join(dir, 'RELEASES'), `${sha1(pkg)} Volitt-0.1.5-full.nupkg ${pkg.length + (o.sizeOff ?? 0)}\r\n`)
  writeFileSync(join(dir, 'Volitt-Setup-0.1.5.exe'), o.setup ?? 'sig:valid')
  if (o.extra) writeFileSync(join(dir, 'Volitt-0.1.4-full.nupkg'), 'x')
  return dir
}
/** Assinatura simulada pelo conteúdo: sig:valid, sig:unsigned, sig:broken, sig:other. */
const fakeSig = async (f: string): Promise<Signature> => {
  const c = readFileSync(f, 'utf8')
  return c === 'sig:valid' ? valid() : c === 'sig:other' ? valid('CN=Outro, O=Outro') : c === 'sig:broken' ? broken : unsigned
}

describe('nova tentativa antes de recusar por "não deu para conferir"', () => {
  /** Leitor falso: devolve as respostas em ordem e conta as leituras; a pausa é registrada, sem esperar de verdade. */
  const reader = (...answers: Signature[]) => {
    const r = { reads: 0, pauses: [] as number[], read: async () => answers[Math.min(r.reads++, answers.length - 1)], sleep: async (ms: number) => { r.pauses.push(ms) } }
    return r
  }
  const slow: Signature = { status: 'unknown', subject: null, thumbprint: null, detail: 'não deu para conferir', transient: true }

  test('a leitura que falhou por lentidão é repetida uma vez, depois da pausa, e a resposta da segunda vale', async () => {
    const r = reader(slow, valid())
    const s = await signatureWithRetry(r.read, 10_000, r.sleep)
    assert.equal(s.status, 'valid')
    assert.equal(s.attempts, 2)
    assert.equal(r.reads, 2)
    assert.deepEqual(r.pauses, [10_000])
    assert.deepEqual(updateTrust(valid(), s), { ok: true, note: null }, 'a atualização segue')
  })

  test('as duas leituras sem resposta: continua "não deu para conferir", e a atualização é recusada como antes', async () => {
    const r = reader(slow, slow, valid())
    const s = await signatureWithRetry(r.read, 10_000, r.sleep)
    assert.equal(s.status, 'unknown')
    assert.equal(s.attempts, 2)
    assert.equal(r.reads, 2, 'só uma tentativa a mais')
    const d = updateTrust(valid(), s)
    assert.equal(d.ok, false)
    assert.equal(!d.ok && d.reason, 'unknown')
  })

  test('assinatura lida não é lida de novo, mesmo recusada', async () => {
    for (const first of [valid(), unsigned, broken, valid('CN=Outro, O=Outro')]) {
      const r = reader(first, valid())
      const s = await signatureWithRetry(r.read, 10_000, r.sleep)
      assert.equal(s.status, first.status)
      assert.equal(s.attempts, 1)
      assert.deepEqual([r.reads, r.pauses.length], [1, 0], first.detail ?? '')
    }
  })

  test('sem o arquivo ou fora do Windows não adianta tentar de novo', async () => {
    for (const read of [() => authenticode(join(tmpdir(), 'nao-existe-volitt.exe')), () => authenticode(process.execPath, 'linux')]) {
      const r = { pauses: 0 }
      const s = await signatureWithRetry(read, 10_000, async () => { r.pauses++ })
      assert.equal(s.status, 'unknown')
      assert.ok(!s.transient)
      assert.deepEqual([s.attempts, r.pauses], [1, 0], s.detail ?? '')
    }
  })

  test('saída ilegível ou sem status do PowerShell conta como falha passageira; status lido, não', () => {
    assert.equal(readSignature('não é json').transient, true)
    assert.equal(readSignature('{}').transient, true)
    assert.equal(readSignature('{"Status":"HashMismatch"}').transient, undefined)
    assert.equal(readSignature('{"Status":"NotSigned"}').transient, undefined)
  })
})

describe('porta de verificação da release', () => {
  test('estável: tudo assinado pela identidade esperada passa', async () => {
    const r = await verifyRelease(release(), { channel: 'estavel', expect: 'SignPath Foundation', version: '0.1.5', sig: fakeSig })
    assert.deepEqual(r.problems, [])
    assert.equal(r.ok, true)
    assert.equal(r.packages[0].exe?.status, 'valid')
    assert.equal(r.version, '0.1.5')
  })

  test('estável: executável da atualização sem assinatura bloqueia, mesmo com o instalador assinado', async () => {
    const r = await verifyRelease(release({ exe: 'sig:unsigned' }), { channel: 'estavel', expect: 'SignPath Foundation', version: '0.1.5', sig: fakeSig })
    assert.equal(r.ok, false)
    assert.ok(r.problems.some((p) => p.includes('Volitt.exe dentro de') && p.includes('sem assinatura')))
  })

  test('estável: outra identidade, identidade não informada, assinatura quebrada', async () => {
    const other = await verifyRelease(release({ setup: 'sig:other' }), { channel: 'estavel', expect: 'SignPath Foundation', version: '0.1.5', sig: fakeSig })
    assert.ok(other.problems.some((p) => p.includes('esperado "SignPath Foundation"')))
    const noExpect = await verifyRelease(release(), { channel: 'estavel', version: '0.1.5', sig: fakeSig })
    assert.ok(noExpect.problems.includes('canal estável sem identidade esperada para a assinatura'))
    const br = await verifyRelease(release({ exe: 'sig:broken' }), { channel: 'ensaio', version: '0.1.5', sig: fakeSig })
    assert.ok(br.problems.some((p) => p.includes('assinatura inválida')), 'quebrada não passa nem no ensaio')
  })

  test('ensaio: sem assinatura passa com aviso', async () => {
    const r = await verifyRelease(release({ exe: 'sig:unsigned', setup: 'sig:unsigned' }), { channel: 'ensaio', version: '0.1.5', sig: fakeSig })
    assert.equal(r.ok, true)
    assert.equal(r.warnings.length, 2)
  })

  test('pacote adulterado, tamanho errado, pacote fora do RELEASES, versão errada, executável ausente', async () => {
    const o = { channel: 'ensaio' as const, version: '0.1.5', sig: fakeSig }
    assert.ok((await verifyRelease(release({ tamper: true }), o)).problems.some((p) => p.includes('SHA-1 diferente')))
    assert.ok((await verifyRelease(release({ sizeOff: 1 }), o)).problems.some((p) => p.includes('tamanho diferente')))
    assert.ok((await verifyRelease(release({ extra: true }), o)).problems.some((p) => p.includes('pacote fora do RELEASES')))
    assert.ok((await verifyRelease(release({ version: '0.1.4' }), o)).problems.some((p) => p.includes('esperada 0.1.5')))
    assert.ok((await verifyRelease(release({ exe: null }), o)).problems.some((p) => p.includes('Volitt.exe ausente')))
  })

  test('o executável extraído para conferir não fica para trás', async () => {
    // Confere a pasta que esta conferência usou, e não a contagem da pasta temporária: outra suíte rodando ao mesmo
    // tempo cria as dela.
    const seen: string[] = []
    const sig = (f: string) => { seen.push(f); return fakeSig(f) }
    await verifyRelease(release(), { channel: 'ensaio', version: '0.1.5', sig })
    const extracted = seen.filter((f) => dirname(f).startsWith(tmpdir()) && basename(dirname(f)).startsWith('volitt-release-'))
    assert.ok(extracted.length >= 1, `o executável do pacote foi conferido numa pasta temporária: ${seen.join(', ')}`)
    for (const f of extracted) assert.equal(existsSync(dirname(f)), false, `${dirname(f)} ficou para trás`)
  })
})

describe('atualização no app instalado (layout do Squirrel)', () => {
  function install(versions: string[]) {
    const root = mkdtempSync(join(tmp, 'inst-'))
    writeFileSync(join(root, 'Update.exe'), '')
    for (const v of versions) { mkdirSync(join(root, `app-${v}`)); writeFileSync(join(root, `app-${v}`, 'Volitt.exe'), v) }
    return root
  }

  test('acha a versão nova ao lado da que está rodando e põe de lado a recusada, sem apagar', () => {
    const root = install(['0.1.4', '0.1.5', '0.1.6'])
    const p = pendingApp(join(root, 'app-0.1.5', 'Volitt.exe'))
    assert.equal(p.next, join(root, 'app-0.1.6'))
    assert.equal(p.exe, join(root, 'app-0.1.6', 'Volitt.exe'))
    const moved = quarantineApp(p.next!, 1234)
    assert.equal(moved, join(root, 'recusada-app-0.1.6-1234'))
    assert.equal(readFileSync(join(moved!, 'Volitt.exe'), 'utf8'), '0.1.6', 'o conteúdo fica guardado')
    assert.equal(pendingApp(join(root, 'app-0.1.5', 'Volitt.exe')).next, null, 'o Squirrel não escolhe mais a pasta recusada')
  })

  test('na abertura, a versão em uso é conferida contra a anterior guardada ao lado', () => {
    const root = install(['0.1.4', '0.1.5', '0.1.6', '0.1.6-ensaio1'])
    assert.deepEqual(previousApp(join(root, 'app-0.1.6', 'Volitt.exe')), { version: '0.1.6-ensaio1', exe: join(root, 'app-0.1.6-ensaio1', 'Volitt.exe') })
    assert.deepEqual(previousApp(join(root, 'app-0.1.5', 'Volitt.exe')), { version: '0.1.4', exe: join(root, 'app-0.1.4', 'Volitt.exe') })
    assert.equal(previousApp(join(root, 'app-0.1.4', 'Volitt.exe')), null, 'primeira instalação: nada a comparar')
    // A decisão é a mesma da atualização, com a anterior no papel de "instalada".
    assert.equal((updateTrust(valid(), unsigned) as any).reason, 'unsigned')
  })

  test('fora de uma instalação Squirrel não há versão pendente nem quarentena', () => {
    const root = install(['0.1.5', '0.1.6'])
    rmSync(join(root, 'Update.exe'))
    assert.equal(pendingApp(join(root, 'app-0.1.5', 'Volitt.exe')).next, null)
    assert.equal(quarantineApp(join(root, 'outra-pasta')), null)
  })
})
