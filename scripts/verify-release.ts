// Porta de verificação do release (E7 · T28). Roda no workflow depois de empacotar e antes de publicar, e localmente
// num artefato de ensaio. Uso:
//   npm run release:verify -- <pasta com RELEASES, .nupkg e Setup.exe> --canal estavel|ensaio
//        [--identidade "SignPath Foundation"] [--versao 0.1.5] [--tag v0.1.5] [--json relatorio.json]
// Sai com 1 se algo não confere: pacote fora do RELEASES, hash ou tamanho divergente, versão errada, executável da
// atualização ou instalador sem a assinatura exigida pelo canal.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { identityOf, verifyRelease, type Channel } from '../src/main/release-verify.ts'

const argv = process.argv.slice(2)
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined }
const dir = argv[0] && !argv[0].startsWith('--') ? resolve(argv[0]) : ''
const channel = arg('--canal') as Channel | undefined
if (!dir || (channel !== 'estavel' && channel !== 'ensaio')) {
  console.error('Uso: npm run release:verify -- <pasta> --canal estavel|ensaio [--identidade NOME] [--versao X.Y.Z] [--tag vX.Y.Z] [--json arquivo]')
  process.exit(2)
}
const version = arg('--versao') ?? JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).version
const tag = arg('--tag')
const r = await verifyRelease(dir, { channel, expect: arg('--identidade') || undefined, version })
if (tag && tag !== `v${version}`) { r.problems.push(`a tag ${tag} não é a versão do package.json (v${version})`); r.ok = false }

const sig = (s: { status: string; subject: string | null } | null) => (!s ? '—' : s.status === 'valid' ? `válida (${identityOf(s.subject)})` : s.status === 'unsigned' ? 'sem assinatura' : `${s.status}`)
console.log(`Release ${r.version ?? '?'} · canal ${channel}`)
for (const p of r.packages) console.log(`  ${p.file}: ${p.sha1 && p.size ? 'hash e tamanho conferem' : 'NÃO confere com o RELEASES'}${p.kind === 'full' ? ` · Volitt.exe ${sig(p.exe)}` : ' · delta'}`)
console.log(`  instalador: ${r.setup ? `${r.setup.file} ${sig(r.setup.signature)}` : '—'}`)
for (const w of r.warnings) console.log(`  aviso: ${w}`)
for (const p of r.problems) console.log(`  PROBLEMA: ${p}`)
console.log(r.ok ? 'Release conferida.' : 'Release recusada.')
const json = arg('--json')
if (json) writeFileSync(json, JSON.stringify(r, null, 1))
process.exit(r.ok ? 0 : 1)
