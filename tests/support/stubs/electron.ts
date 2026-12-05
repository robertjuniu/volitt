// Stub do módulo 'electron' para os testes: só o que o processo principal usa ao carregar e nos caminhos testados.
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const app = {
  getPath: (name: string) => join(tmpdir(), 'volitt-test', name),
  getVersion: () => '0.0.0-test',
  isPackaged: false
}

/** Cifra de mentira e reversível: 'enc:' + texto. Decifrar o que não veio daqui falha, como no cofre real. */
export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
  decryptString: (buf: Buffer) => {
    const s = buf.toString('utf8')
    if (!s.startsWith('enc:')) throw new Error('Não foi possível decifrar (stub).')
    return s.slice(4)
  }
}

export default { app, safeStorage }
