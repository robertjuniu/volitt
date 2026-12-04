// Construtores de estado para os testes da interface: valores mínimos e explícitos, sem depender de defaults() do app.
import { DEFAULT_AGENTS, LOCAL, type AppState, type Conversation, type Msg, type Pane, type Profile } from '../../src/renderer/src/state.ts'

export function makeState(over: Partial<AppState> = {}): AppState {
  return {
    version: 1,
    settings: {
      theme: 'system', fontSize: 14, sidebarOpen: true, split: 0.5, showThinking: false, closeToTray: true, lastCfg: {},
      sidebarWidth: 248, activityOpen: true, activityWidth: 232, autoStart: false, rightTab: 'activity', previewFull: false, userName: '', userAvatar: ''
    },
    connections: [LOCAL],
    agents: DEFAULT_AGENTS,
    profiles: [],
    conversations: [],
    usage: {},
    learnedModels: {},
    acpCaps: {},
    modelEfforts: {},
    cliCommands: {},
    ...over
  }
}

export const makePane = (agentId: string, messages: Msg[] = [], over: Partial<Pane> = {}): Pane =>
  ({ agentId, model: '', effort: '', mode: '', messages, ...over })

export function makeConv(over: Partial<Conversation> & { panes?: [Pane, Pane] } = {}): Conversation {
  return {
    id: 'c1', title: 'Conversa de teste', connectionId: 'local', path: 'C:/projeto', createdAt: 0, updatedAt: 0,
    panes: [makePane('claude'), makePane('codex')], coordinator: 0, target: 0,
    ...over
  }
}

export const makeProfile = (over: Partial<Profile> = {}): Profile => ({
  id: 'p1', name: 'Projeto', connectionId: 'local', path: 'C:/projeto', instructions: '', criteria: '', testCommand: '', testTimeoutSec: 600, maxRounds: 3,
  team: [{ agentId: 'claude', model: '', effort: '', mode: '' }, { agentId: 'codex', model: '', effort: '', mode: '' }], coordinator: 0, tasks: [],
  ...over
})

let seq = 0
export const msg = (from: Msg['from'], text: string, ts: number, over: Partial<Msg> = {}): Msg =>
  ({ id: `m${++seq}`, from, ts, parts: text ? [{ k: 'text', text }] : [], status: 'done', ...over })
