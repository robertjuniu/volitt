// Matriz de permissões da Equipe (E3 · T13). Uma escritora por pasta: a coordenadora/revisora só trabalha sozinha
// numa combinação (CLI, conexão, sistema) em que o modo de leitura foi conferido. Fora dela, a Equipe não planeja
// nem revisa por conta própria: a implementadora recebe o objetivo e a pessoa confere a entrega.
//
// POST-003: esta matriz é só a condição necessária. O nome do modo não prova leitura: quem decide é o processo
// principal (src/main/read-access.ts), pela configuração efetiva e por uma prova registrada para a combinação.
//
// | CLI    | Modo pedido ao CLI                | Base da restrição                                                      | Windows local | SSH / outro sistema |
// |--------|-----------------------------------|------------------------------------------------------------------------|---------------|---------------------|
// | claude | --permission-mode dontAsk         | ferramenta sem regra prévia é negada (regras "allow" do usuário valem)  | sim           | não conferido       |
// | codex  | -c sandbox_mode="read-only"       | sandbox de leitura do próprio Codex                                    | sim           | não conferido       |
// | gemini | --approval-mode default           | sem interação, edição e comando que pedem aprovação são negados        | sim           | não conferido       |
// | acp    | o modo depende do agente          | nenhum modo de leitura garantido pelo protocolo                        | não           | não                 |
// | plain  | —                                 | sem restrição                                                          | não           | não                 |
//
// Em todas, o app confere o conteúdo da pasta antes e depois da revisão (digest do candidato): se mudou, o parecer
// não vale e a tarefa fica pendente para a pessoa. Isso detecta, não impede: por isso a lista acima é fechada.
import type { AdapterKind } from './types'

/** Modo que a coordenadora recebe para só ler, por CLI. */
export const READ_ONLY_MODE: Partial<Record<AdapterKind, string>> = { claude: 'dontAsk', codex: 'read-only', gemini: 'default' }

export type ReviewAccessRefusal = 'unknown_agent' | 'no_read_only_mode' | 'transport_unverified' | 'platform_unverified'
  | 'read_unproven'     // POST-003: a leitura exclusiva desta combinação não foi comprovada (sem prova ou configuração ilegível)
  | 'config_permissive' // POST-003: argumentos ou configuração do CLI liberam escrita ou comandos sem perguntar
export type ReviewAccess = { ok: true; mode: string } | { ok: false; reason: ReviewAccessRefusal }

/**
 * Pode a coordenadora planejar e revisar sozinha nesta combinação? Só com CLI de modo de leitura conhecido,
 * conexão local e Windows (onde as permissões e o fluxo foram conferidos).
 */
export function reviewAccess(i: { kind?: AdapterKind; connection?: 'local' | 'ssh'; platform: string }): ReviewAccess {
  if (!i.kind) return { ok: false, reason: 'unknown_agent' }
  const mode = READ_ONLY_MODE[i.kind]
  if (mode === undefined) return { ok: false, reason: 'no_read_only_mode' }
  if (i.connection !== 'local') return { ok: false, reason: 'transport_unverified' }
  if (i.platform !== 'win32') return { ok: false, reason: 'platform_unverified' }
  return { ok: true, mode }
}

/**
 * A execução pode escrever na pasta? Só os modos de leitura da matriz contam como leitura; modo vazio usa o padrão
 * configurado no próprio CLI, que o app não conhece: conta como escrita.
 */
export function writesWorkspace(kind: AdapterKind, mode?: string): boolean {
  const ro = READ_ONLY_MODE[kind]
  return ro === undefined || (mode ?? '') !== ro
}
