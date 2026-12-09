// Erros das CLIs prontos para a tela (src/main/adapters.ts, cliError): sem códigos de terminal, sem linha repetida e,
// no caso conhecido do Gemini sem confiança na pasta, com o que fazer. Texto do erro copiado do Gemini CLI 0.72.0 real.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { cliError, stripAnsi } from '../src/main/adapters.ts'

const WARN = 'Approval mode overridden to "default" because the current folder is not trusted.'
const FATAL = 'Gemini CLI is not running in a trusted directory. To proceed, either use `--skip-trust`, set the `GEMINI_CLI_TRUST_WORKSPACE=true` environment variable, or trust this directory in interactive mode. For more details, see https://geminicli.com/docs/cli/trusted-folders/#headless-and-automated-environments'
const REAL = `${WARN}\n${WARN}\n\u001b[31m${FATAL}\u001b[39m`

describe('erros das CLIs', () => {
  test('códigos de cor, cursor e título saem; o texto fica', () => {
    assert.equal(stripAnsi('\u001b[1;31mfalhou\u001b[0m \u001b[2K\u001b]0;título\u0007ok\u001b7'), 'falhou ok')
  })

  test('Gemini sem confiança na pasta: tipo próprio, explicação do que fazer e a frase do Gemini, sem repetição nem códigos', () => {
    const e = cliError('gemini', { t: 'error', message: REAL, kind: 'other' })
    assert.equal(e.kind, 'trust')
    assert.match(e.message, /não confia nesta pasta/)
    assert.match(e.message, /O Volitt não pula essa verificação/)
    assert.ok(e.message.endsWith(`Mensagem do Gemini: ${FATAL}`))
    assert.ok(!e.message.includes('\u001b'))
    assert.ok(!e.message.includes(WARN), 'o aviso repetido não vai para a tela')
  })

  test('mesma frase em outra CLI não vira pedido de confiança; só limpa e tira a repetição', () => {
    const e = cliError('codex', { t: 'error', message: REAL, kind: 'other' })
    assert.equal(e.kind, 'other')
    assert.equal(e.message, `${WARN}\n${FATAL}`)
  })

  test('só o aviso (sem o erro de confiança) continua sendo o erro da CLI', () => {
    const e = cliError('gemini', { t: 'error', message: `${WARN}\n\u001b[31mquota exceeded\u001b[0m`, kind: 'quota' })
    assert.deepEqual(e, { t: 'error', message: `${WARN}\nquota exceeded`, kind: 'quota' })
  })

  test('erro que era só código de terminal: texto que diz isso, nunca vazio', () => {
    assert.equal(cliError('claude', { t: 'error', message: '\u001b[31m\u001b[0m\n' }).message, 'A CLI informou um erro sem descrição.')
  })
})
