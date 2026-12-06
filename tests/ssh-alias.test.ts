// Apelido do ~/.ssh/config na conexão SSH (src/main/exec.ts: sshAlias, withSshAlias).
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { sshAlias, withSshAlias } from '../src/main/exec.ts'
import type { Connection } from '../src/shared/types.ts'

const CFG = `# comentário
Host *
    ServerAliveInterval 30
Host vps projetos-gerais
    HostName 35.208.221.8
    User waagnerbr
    IdentityFile ~/.ssh/gcp
    Port 2222
    User outro
Host outro
    HostName 10.0.0.1
`
const base: Connection = { id: 'x', name: 'VPS', kind: 'ssh', host: 'projetos-gerais', port: 22, auth: 'agent' }

describe('sshAlias', () => {
  test('lê o bloco do apelido, com vários nomes no mesmo Host; vale o primeiro valor', () => {
    assert.deepEqual(sshAlias('projetos-gerais', CFG), { host: '35.208.221.8', user: 'waagnerbr', port: 2222, keyPath: join(homedir(), '.ssh/gcp') })
    assert.equal(sshAlias('vps', CFG).host, '35.208.221.8')
  })
  test('apelido desconhecido ou arquivo vazio: nada', () => {
    assert.deepEqual(sshAlias('nao-existe', CFG), {})
    assert.deepEqual(sshAlias('vps', ''), {})
  })
  test('não mistura blocos', () => assert.deepEqual(sshAlias('outro', CFG), { host: '10.0.0.1' }))
})

describe('withSshAlias', () => {
  test('só o apelido preenchido: completa tudo e usa a chave do config', () => {
    const c = withSshAlias(base, CFG)
    assert.equal(c.host, '35.208.221.8'); assert.equal(c.user, 'waagnerbr'); assert.equal(c.port, 2222)
    assert.equal(c.auth, 'key'); assert.equal(c.keyPath, join(homedir(), '.ssh/gcp'))
  })
  test('o que foi preenchido no Volitt vale mais', () => {
    const c = withSshAlias({ ...base, user: 'root', port: 2200, auth: 'key', keyPath: 'C:/k' }, CFG)
    assert.deepEqual([c.user, c.port, c.keyPath], ['root', 2200, 'C:/k'])
  })
  test('senha continua senha', () => assert.equal(withSshAlias({ ...base, auth: 'password' }, CFG).auth, 'password'))
  test('host que não é apelido fica igual', () => {
    const c: Connection = { ...base, host: '1.2.3.4', user: 'u' }
    assert.equal(withSshAlias(c, CFG), c)
  })
})
