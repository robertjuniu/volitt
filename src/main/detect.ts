// Diagnóstico: o CLI existe nesta conexão? Qual versão? Está logado?
import type { AgentDef, Connection, Detection } from '../shared/types'
import { t } from '../shared/i18n'
import { modelLabel, parseVariantModels } from './adapters'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolveLocal, runShell, shq } from './exec'

const INSTALL_HINT: Record<string, string> = {
  claude: 'Windows: irm https://claude.ai/install.ps1 | iex · Linux: curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm i -g @openai/codex, depois "codex login".',
  gemini: 'npm i -g @google/gemini-cli, depois rode "gemini" para entrar.',
  acp: 'Antigravity: irm https://antigravity.google/cli/install.ps1 | iex, depois rode "agy" para entrar.',
  plain: 'Confira o comando ou o caminho do executável.'
}

export async function detect(c: Connection, a: AgentDef): Promise<Detection> {
  const base: Detection = { agentId: a.id, found: false }
  try {
    let exe: string
    if (c.kind === 'local') {
      const p = await resolveLocal(a.command)
      if (!p) return { ...base, hint: t(INSTALL_HINT[a.kind]) }
      exe = `"${p}"`
      base.path = p
    } else {
      const r = await runShell(c, '~', `command -v ${shq(a.command)}`, 20000)
      if (r.code !== 0) return { ...base, hint: `${t(INSTALL_HINT[a.kind])} ${t('Se já está instalado, confira o PATH.')}` }
      base.path = r.stdout.trim().split('\n').pop()
      exe = shq(a.command)
    }
    base.found = true
    const v = await runShell(c, '~', `${exe} --version`, 20000)
    base.version = (v.stdout || v.stderr).trim().split('\n')[0]?.slice(0, 80) || undefined
    base.login = await loginState(c, a, exe)
    if (a.kind === 'codex') Object.assign(base, await codexModels(c, exe))
    if (a.kind === 'claude' && base.login?.ok) Object.assign(base, await claudeInit(c, exe))
    if (a.kind === 'acp' && c.kind === 'local' && base.path) base.commands = await acpCommands(base.path, a.args)
    if (a.kind === 'acp' && /(^|[\\/])agy(\.exe)?$/i.test(a.command)) {
      const r = await runShell(c, '~', `${exe} models`, 30000, undefined, true)
      const v = parseVariantModels(r.stdout)
      // Modelos de uso direto (Gemini, Claude…); o Orchestrator fica de fora.
      v.models = v.models.filter((m) => !m.id.includes('orchestrator'))
      if (v.models.length) { base.models = v.models; base.efforts = { slug: true, map: v.efforts } }
    }
    return base
  } catch (e: any) {
    return { ...base, error: e?.message ?? String(e) }
  }
}

async function loginState(c: Connection, a: AgentDef, exe: string): Promise<Detection['login']> {
  if (a.kind === 'claude') {
    const r = await runShell(c, '~', `${exe} auth status`, 20000)
    try {
      const j = JSON.parse(r.stdout)
      if (!j.loggedIn) return { ok: false, label: t('Sem login: rode "claude" e use /login.') }
      // loginExpiresAt é a validade do login (renova sozinho), não a da assinatura: não mostramos.
      const plan = j.subscriptionType ? ' ' + String(j.subscriptionType).replace(/^\w/, (c: string) => c.toUpperCase()) : ''
      const how = j.authMethod === 'claude.ai' ? t('Assinatura Claude{plan}', { plan }) : j.authMethod === 'api_key' || j.apiKeySource ? t('Chave de API (cobrança por uso)') : j.authMethod
      return { ok: true, label: how }
    } catch { return { ok: null, label: 'Login desconhecido' } }
  }
  if (a.kind === 'codex') {
    const r = await runShell(c, '~', `${exe} login status`, 20000)
    const out = (r.stdout + r.stderr).trim()
    if (/logged in using chatgpt/i.test(out)) return { ok: true, label: t('Assinatura ChatGPT') }
    if (/logged in/i.test(out)) return { ok: true, label: out.split('\n')[0] }
    return { ok: false, label: t('Sem login: rode "codex login".') }
  }
  return { ok: null, label: t('Confirmado na primeira mensagem') }
}

/** Modelos liberados para a conta (o config.toml pode apontar para um que a conta não tem). */
async function codexModels(c: Connection, exe: string): Promise<Pick<Detection, 'models' | 'efforts'>> {
  const r = await runShell(c, '~', `${exe} debug models`, 30000, undefined, true)
  try {
    const list = ((JSON.parse(r.stdout).models ?? []) as { slug: string; visibility?: string; supported_reasoning_levels?: ({ effort: string } | string)[] }[])
      .filter((m) => m.visibility !== 'hide')
    const map = Object.fromEntries(list.map((m) => [m.slug, (m.supported_reasoning_levels ?? []).map((x) => (typeof x === 'string' ? x : x.effort))]))
    return { models: list.map((m) => ({ id: m.slug, label: modelLabel(m.slug) })), efforts: { slug: false, map } }
  } catch { return {} }
}

/** Claude: o pedido "initialize" do protocolo de controle devolve comandos/skills e modelos sem gastar mensagem. */
async function claudeInit(c: Connection, exe: string): Promise<Pick<Detection, 'commands' | 'models' | 'efforts'>> {
  const req = JSON.stringify({ type: 'control_request', request_id: 'volitt-init', request: { subtype: 'initialize' } })
  const echo = c.kind === 'ssh' ? `echo ${shq(req)} |` : `echo ${req}|`
  const r = await runShell(c, '~', `${echo} ${exe} -p --input-format stream-json --output-format stream-json --verbose --no-session-persistence`, 40000, undefined, true)
  for (const line of r.stdout.split('\n')) {
    try {
      const m = JSON.parse(line)
      if (m.type !== 'control_response') continue
      const res = m.response?.response ?? {}
      const models = ((res.models ?? []) as { value: string; displayName?: string; overflow?: boolean; supportedEffortLevels?: string[] }[])
        .filter((x) => x.value && x.value !== 'default' && !x.overflow)
      return {
        commands: ((res.commands ?? []) as { name: string; description?: string; argumentHint?: string; descriptionEnding?: string }[])
          .map((x) => ({ name: x.name, description: (x.description ?? '').replace(x.descriptionEnding ?? '', '').trim(), hint: x.argumentHint || undefined })),
        models: models.map((x) => ({ id: x.value, label: x.displayName || x.value })),
        efforts: { slug: false, map: Object.fromEntries(models.map((x) => [x.value, x.supportedEffortLevels ?? []])) }
      }
    } catch { /* linha que não é JSON */ }
  }
  return {}
}

/** ACP (Antigravity etc.): abre uma sessão rápida só para receber a lista de comandos que o agente anuncia. */
function acpCommands(path: string, args: string[]): Promise<Detection['commands']> {
  return new Promise((res) => {
    const child = spawn(path, args, { cwd: tmpdir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let buf = '', done = false
    const finish = (v: Detection['commands']) => { if (done) return; done = true; clearTimeout(timer); child.kill(); res(v) }
    const timer = setTimeout(() => finish(undefined), 15000)
    const send = (id: number, method: string, params: unknown) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    child.on('error', () => finish(undefined))
    child.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d
      const lines = buf.split('\n'); buf = lines.pop() ?? ''
      for (const l of lines) {
        let m: any; try { m = JSON.parse(l) } catch { continue }
        if (m.id === 1) send(2, 'session/new', { cwd: tmpdir(), mcpServers: [] })
        const u = m.params?.update
        if (m.method === 'session/update' && u?.sessionUpdate === 'available_commands_update')
          finish((u.availableCommands ?? []).map((x: any) => ({ name: x.name, description: x.description, hint: x.input?.hint })))
      }
    })
    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
  })
}
