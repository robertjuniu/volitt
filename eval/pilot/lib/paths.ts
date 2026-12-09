// Caminhos do piloto no repositório e o hash canônico do pré-registro (sem depender do executor).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256 } from './tree'

export interface Paths { root: string; pilot: string; tasks: string; prereg: string; fakeCli: string; overlays: string; scenarios: string }
export function pathsOf(root: string): Paths {
  const pilot = join(root, 'eval', 'pilot')
  return {
    root, pilot, tasks: join(pilot, 'tasks'), prereg: join(pilot, 'prereg.json'),
    fakeCli: join(pilot, 'sim', 'fake-cli.mjs'), overlays: join(pilot, 'sim', 'overlays'), scenarios: join(pilot, 'sim', 'scenarios.json')
  }
}

/** Texto com fim de linha normalizado (o mesmo hash em checkout com CRLF ou LF). */
export const norm = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
/** Hash do pré-registro: JSON canônico (fim de linha e espaços não mudam o valor; qualquer campo muda). */
export const preregHash = (text: string) => sha256(JSON.stringify(JSON.parse(text)))
