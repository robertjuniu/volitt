// POST-014 (auditoria pós-implementação): a leitura da assinatura não pode depender do caminho de módulos herdado do
// PowerShell que abriu o app. Ensaio W reproduzido com um módulo de outra edição à frente no PSModulePath (fixture
// inerte criada aqui; nenhum módulo do sistema é tocado). Cobertura: processo real do Windows PowerShell pela função
// que o app usa (authenticode), com o node.exe oficial, uma cópia adulterada e o electron.exe sem assinatura.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { authenticode, readSignature, signatureWithRetry, updateTrust } from '../src/main/release-verify.ts'

const win = process.platform === 'win32'
const tmp = mkdtempSync(join(tmpdir(), 'volitt-post014-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

/** Módulo com o nome do Microsoft.PowerShell.Security que falha ao carregar, como o de outra edição do PowerShell. */
function hostileModules() {
  const dir = join(tmp, 'modulos-hostis'), m = join(dir, 'Microsoft.PowerShell.Security')
  mkdirSync(m, { recursive: true })
  writeFileSync(join(m, 'Microsoft.PowerShell.Security.psd1'), "@{\n  ModuleVersion = '7.0.0.0'\n  GUID = 'a94c8c7e-9810-47c0-b8af-65089c13a35a'\n  RootModule = 'Microsoft.PowerShell.Security.psm1'\n  CmdletsToExport = @()\n  FunctionsToExport = @('Get-AuthenticodeSignature')\n}\n")
  writeFileSync(join(m, 'Microsoft.PowerShell.Security.psm1'), "throw 'modulo de outra edicao do PowerShell (fixture do ensaio W)'\n")
  return dir
}
async function withModulePath<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const keys = Object.keys(process.env).filter((k) => k.toUpperCase() === 'PSMODULEPATH')
  const saved = keys.map((k) => [k, process.env[k]] as const)
  for (const k of keys) delete process.env[k]
  process.env.PSModulePath = path
  try { return await fn() } finally {
    delete process.env.PSModulePath
    for (const [k, v] of saved) process.env[k] = v
  }
}

describe('POST-014: assinatura com ambiente conhecido', { skip: !win && 'só no Windows' }, () => {
  const tampered = join(tmp, 'node-adulterado.exe')
  copyFileSync(process.execPath, tampered)
  const b = readFileSync(tampered); b[Math.floor(b.length / 2)] ^= 0xff; writeFileSync(tampered, b)
  const electron = join(import.meta.dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe')

  test('ensaio W: módulo de outra edição à frente no caminho herdado; o mesmo node.exe continua válido', async () => {
    const inherited = process.env.PSModulePath ?? ''
    const [ok, bad, plain] = await withModulePath(`${hostileModules()};${inherited}`, () =>
      Promise.all([authenticode(process.execPath), authenticode(tampered), existsSync(electron) ? authenticode(electron) : Promise.resolve(null)]))
    assert.deepEqual([ok.status, ok.detail], ['valid', 'Valid'])
    assert.deepEqual([bad.status, bad.detail], ['invalid', 'HashMismatch'], 'adulterado continua bloqueado')
    if (plain) assert.equal(plain.status, 'unsigned')
    assert.equal((updateTrust(ok, bad) as any).reason, 'invalid')
  })

  test('controle: ambiente herdado como está dá o mesmo resultado', async () => {
    const [ok, bad] = await Promise.all([authenticode(process.execPath), authenticode(tampered)])
    assert.deepEqual([ok.status, bad.status, bad.detail], ['valid', 'invalid', 'HashMismatch'])
  })

  test('verificador indisponível: motivo explícito, sem segunda leitura inútil, e a atualização fica bloqueada', async () => {
    const missing = await authenticode(process.execPath, 'win32', { powershell: join(tmp, 'nao-existe', 'powershell.exe') })
    assert.equal(missing.status, 'unknown')
    assert.match(missing.detail ?? '', /verificador indisponível/)
    assert.equal(missing.transient, false)
    let reads = 0
    const r = await signatureWithRetry(async () => { reads++; return missing }, 0)
    assert.equal(reads, 1)
    assert.equal((updateTrust(r, r) as any).reason, 'unknown')
  })
})

describe('POST-014: leitura da saída do verificador', () => {
  test('erro do cmdlet vira motivo explícito e não é tratado como passageiro', () => {
    const s = readSignature(JSON.stringify({ Error: "O módulo 'Microsoft.PowerShell.Security' não pôde ser carregado." }))
    assert.equal(s.status, 'unknown')
    assert.match(s.detail ?? '', /verificador indisponível: O módulo 'Microsoft.PowerShell.Security'/)
    assert.equal(s.transient, false)
  })
  test('controle: saída ilegível continua passageira (vale ler de novo)', () => {
    assert.equal(readSignature('{').transient, true)
  })
})
