<div align="center"><a name="readme-top"></a>

<img src="docs/assets/logo.svg" width="96" alt="Volitt logo">

# Volitt

**Two AI coding agents, side by side, in one desktop window.**<br>
Claude Code, Codex, Antigravity and more, running on *your* subscriptions through their official CLIs.

[![Platform](https://img.shields.io/badge/platform-Windows-0a246a?style=flat-square&logo=windows11&logoColor=white)](#-getting-started)
[![Electron](https://img.shields.io/badge/Electron-45-47848f?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-149eca?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-E60000?style=flat-square)](LICENSE)
[![No API keys](https://img.shields.io/badge/API%20keys-none%20needed-800000?style=flat-square)](#-privacy--security)

[**Features**](#-features) · [**Screenshots**](#-screenshots) · [**Getting started**](#-getting-started) · [**How it works**](#-how-it-works) · [**FAQ**](#-faq)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/main-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/main-light.png">
  <img src="docs/screenshots/main-dark.png" alt="Volitt with Claude Code and Codex working side by side" width="100%">
</picture>

<sub>Claude Code writes the rate limiter on the left while Codex reviews it on its own git branch on the right. The activity log tracks every tool call.</sub>

</div>

> [!NOTE]
> The interface speaks **English** and **Brazilian Portuguese**. It follows your Windows language and can be switched in *Settings → Appearance → Language*.

---

<details>
<summary><kbd>Table of contents</kbd></summary>

- [Why Volitt](#-why-volitt)
- [Features](#-features)
- [Screenshots](#-screenshots)
- [Supported agents](#-supported-agents)
- [Getting started](#-getting-started)
- [Usage guide](#-usage-guide)
- [How it works](#-how-it-works)
- [Project structure](#-project-structure)
- [Privacy & security](#-privacy--security)
- [FAQ](#-faq)
- [Contributing](#-contributing)
- [Credits](#-credits)
- [License](#-license)

</details>

## 💡 Why Volitt

Every AI coding agent has strengths. Claude is great at planning and careful refactors, Codex is a sharp reviewer, Gemini models are fast. In practice you end up juggling terminals, copying answers between them and losing track of what each one knows.

Volitt puts **two agents in one window** and wires them together:

- you talk to each one separately, or hand a goal to the **Team**, where one coordinates and reviews while the other implements;
- each side sees what was said on the other side, so neither starts from zero;
- everything goes through the **official CLIs you already pay for**. Volitt never asks for an API key and never touches your credentials.

<div align="right"><a href="#readme-top">↑ back to top</a></div>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🤝 Two agents, one conversation
Run any two CLIs side by side (Claude Code, Codex, Antigravity, Gemini CLI, or any ACP or plain-text CLI). Each side keeps its own native session, so `--resume` and history work exactly like in the terminal.

</td>
<td width="50%" valign="top">

### 👥 Team mode
Give one goal and Volitt runs the loop: **coordinate → implement → run your tests → review with evidence** (git diff + real tool output). It repeats until the reviewer asks for nothing more, the test fails for good, or the round limit is hit; then **you** confirm the change. A passing test or an approving review is evidence, not a finished task. The coordinator plans and reviews only where its read-only mode has been verified (local Windows with Claude, Codex or Gemini CLI); elsewhere the implementer gets the goal and you check the change. One writer per folder.

</td>
</tr>
<tr>
<td valign="top">

### 🧠 Shared context and project memory
Before each message, a side receives what was said on the other side since its last reply. Inside a project, every conversation leaves a short summary that the next conversations can read.

</td>
<td valign="top">

### 🔁 Switch agents without losing the thread
Swap Claude for Codex mid-conversation and the new agent gets a summary of what was done on that side plus the last messages, verbatim.

</td>
</tr>
<tr>
<td valign="top">

### 🌿 A git branch per side
One click puts a side on its own **git worktree** and branch (`volitt/<conversation>-a`), so both agents can edit the same repo without stepping on each other.

</td>
<td valign="top">

### 📏 Context window meter
See how much of the model's context window each side is using (e.g. *82k of 200k*), with a **Compact now** action for Claude Code. Codex usage is read from its session file.

</td>
</tr>
<tr>
<td valign="top">

### 📊 Subscription usage
Your Claude **5-hour and weekly** limits and Antigravity quotas, right in the composer, next to the last run's tokens and duration.

</td>
<td valign="top">

### 🖥️ Live preview
A tabbed browser panel that opens `localhost` servers and `.html` files the agents create, automatically. Go full screen and the composer becomes a **floating, draggable** chat.

</td>
</tr>
<tr>
<td valign="top">

### 🎛️ Native controls for every CLI
Models, reasoning effort and permission modes come straight from each CLI (Claude's control protocol, `codex debug models`, `agy models`). Slash commands and skills the CLI announces show up in the `/` menu.

</td>
<td valign="top">

### 🧩 Extensions manager
List, add and remove **MCP servers, plugins and skills** for each CLI, using the CLI's own commands. Flip one switch to install an MCP server or skill in **all agents at once**.

</td>
</tr>
<tr>
<td valign="top">

### 📥 Import your history
Bring in conversations and projects from **Claude Code**, **Codex** and the **Antigravity app**, and continue exactly where you stopped.

</td>
<td valign="top">

### 🌐 Local or over SSH
Run the CLIs on this PC or on a **VPS via SSH** (key, SSH agent or password encrypted by Windows). The server fingerprint is pinned on first connect.

</td>
</tr>
<tr>
<td valign="top">

### 📁 Projects with AI-picked models
A project stores the folder, instructions, a "done when" criterion, a test command and the team. **Suggest models with AI** reads the project and picks model and effort for each side, after you see the text and choose which of the project's CLIs gets it.

</td>
<td valign="top">

### 🎨 Two looks, light and dark
A warm **Modern** theme and a **Legacy** theme straight out of Windows 2000: bevelled controls, title-bar gradients, no animations, and a matching pixel-art taskbar icon.

</td>
</tr>
</table>

Plus: paste screenshots and drop files into the chat, approve tool actions inline, keyboard-first navigation, tray icon with recent conversations, start with Windows, and state that survives restarts.

<div align="right"><a href="#readme-top">↑ back to top</a></div>

## 📸 Screenshots

#### Team mode
The coordinator plans and hands off a task, the implementer works, the configured test command runs, and the review ends with a summary and its evidence. You confirm the result.

<img src="docs/screenshots/team.png" alt="Team mode with handoff, test run and approval summary" width="100%">

#### Live preview with a floating composer
<img src="docs/screenshots/preview.png" alt="Full-screen preview of a local server with the floating composer" width="100%">

#### Legacy theme

<table>
<tr>
<td width="50%"><img src="docs/screenshots/legacy-dark.png" alt="Legacy theme, dark"></td>
<td width="50%"><img src="docs/screenshots/legacy-light.png" alt="Legacy theme, light"></td>
</tr>
<tr>
<td align="center"><sub>Legacy · dark</sub></td>
<td align="center"><sub>Legacy · light, the classic #c0c0c0</sub></td>
</tr>
</table>

<details>
<summary><b>More screenshots</b> (usage, context, models, commands, projects, settings)</summary>
<br>

| | |
|:--:|:--:|
| <img src="docs/screenshots/usage.png" alt="Subscription usage popover"><br><sub>Subscription usage per agent</sub> | <img src="docs/screenshots/context.png" alt="Context window meter"><br><sub>Context window meter with Compact now</sub> |
| <img src="docs/screenshots/models.png" alt="Model picker"><br><sub>Models announced by the CLI</sub> | <img src="docs/screenshots/slash.png" alt="Slash command menu"><br><sub>Volitt and CLI slash commands</sub> |
| <img src="docs/screenshots/project.png" alt="Project dialog"><br><sub>Project with AI-suggested models</sub> | <img src="docs/screenshots/agents.png" alt="Agent diagnostics"><br><sub>Agent diagnostics: version, login, plan</sub> |
| <img src="docs/screenshots/home.png" alt="Home screen"><br><sub>Start screen</sub> | <img src="docs/screenshots/appearance.png" alt="Appearance settings"><br><sub>Style and theme settings</sub> |

</details>

<div align="right"><a href="#readme-top">↑ back to top</a></div>

## 🤖 Supported agents

| | Claude Code | Codex | Antigravity (`agy`) | Gemini CLI | Any ACP / plain CLI |
|---|:--:|:--:|:--:|:--:|:--:|
| Streaming | ✅ | per item | ✅ | ✅ | ✅ / stdout |
| Resume session | `--resume` | `exec resume` | `session/load` | `--resume` | if supported |
| Models · effort | ✅ · `low…max` | ✅ · per model | ✅ · per model | ✅ · — | announced by agent |
| Approve actions in chat | ✅ | sandbox | ✅ | — | ✅ (ACP) |
| Subscription usage | 5 h + week | — | ✅ quotas | — | — |
| Context meter | ✅ + compact | ✅ (local) | — | — | — |
| Images in prompt | ✅ | — | ✅ | — | ACP |
| MCP · plugins · skills | ✅ · ✅ · ✅ | ✅ · ✅ · ✅ | ✅ · ✅ · ✅ | — | — |

Volitt only shows what the CLI officially reports. When a value isn't available, the UI says so instead of guessing.

## 🚀 Getting started

### Download

Grab **`Volitt-Setup-<version>.exe`** from the [latest release](https://github.com/robertjuniu/volitt/releases/latest) and run it. Installation is one click: no wizard, no admin rights, and Volitt opens when it is done. Uninstall it from *Windows Settings → Apps*.

> [!IMPORTANT]
> The Windows installer for [v0.1.5](https://github.com/robertjuniu/volitt/releases/tag/v0.1.5) was built from this repository in GitHub Actions and published without a code signature. Windows may warn about an unverified publisher. To explore Volitt without installing it, see the [screenshots](#-screenshots) and the source code above.

This README follows the `main` branch. Some features described here may not be available in the installer yet. See the [release notes](https://github.com/robertjuniu/volitt/releases) for published builds.

### Requirements

- **Windows 10/11**: the app is developed and tested on Windows. Linux and macOS may need small adjustments.
- **Node.js 20+** and npm
- At least one agent CLI, logged in with your own account:

| CLI | Install | Log in |
|---|---|---|
| Claude Code | `irm https://claude.ai/install.ps1 \| iex` | run `claude`, then `/login` |
| Codex | `npm i -g @openai/codex` | `codex login` |
| Antigravity | install the `agy` CLI | follow the vendor's login |
| Gemini CLI | `npm i -g @google/gemini-cli` | run `gemini` once |

### Run from source

```powershell
git clone https://github.com/robertjuniu/volitt.git
cd volitt
npm install
npx install-electron   # downloads Electron (npm 11 blocks install scripts)
npm run dev            # development mode with hot reload
```

### Build

```powershell
npm run build          # production bundle in out/
npm run dist           # one-click Windows installer in dist/squirrel-windows/
npm test               # parser tests against real CLI output
npm run typecheck
```

> [!TIP]
> Open **Settings → Agents** after the first launch. It shows, for each connection, whether every CLI was found, its version, login state and plan, and has a one-click **Log in** that opens the CLI's own login in a terminal.

<div align="right"><a href="#readme-top">↑ back to top</a></div>

## 📖 Usage guide

<details>
<summary><b>Talking to one side, both sides, or the Team</b></summary>
<br>

The composer's target switch picks who gets the message: side **A**, side **B**, or **Team**. Talking to one side still shares context: the other side learns what was said the next time you talk to it.

In **Team** mode you write a goal. The coordinator plans, the implementer edits, the project's test command runs, and the coordinator reviews the result against the git diff and the real tool output. The task card shows who checks each criterion: the app runs the test, every other criterion is yours, and the task is done only when you confirm it. Without a test command the change is delivered for you to check; a failing test blocks acceptance. Planning and review by the coordinator need a verified read-only mode (local Windows with Claude, Codex or Gemini CLI); on SSH or with other CLIs Volitt skips them and tells you why. Swap roles with `/trocar`.

</details>

<details>
<summary><b>Projects</b></summary>
<br>

A project holds the folder (local or remote), instructions for the agents, a "done when" criterion, a test command with a timeout, the maximum number of Team rounds, and the default team. Conversations inside a project share a memory of short summaries.

Use **Suggest models with AI** to let a light model read the project (name, instructions, root files, README) and choose model and effort for each side. You see the exact text first and pick which CLI receives it: only one of the project's own agents, on this machine. Projects on SSH don't send it.

</details>

<details>
<summary><b>Branches per side</b></summary>
<br>

From a side's agent menu, choose **Work on a separate branch**. Volitt runs `git worktree add` next to your repo (`<repo>-volitt/<branch>`) and points that side at it. The branch shows in the side's header. **Back to the main folder** detaches the side; the branch stays in git for you (or an agent) to merge.

</details>

<details>
<summary><b>Preview panel</b></summary>
<br>

Use `/previa <url>` or just let the agents work: `localhost` URLs and `.html` files they write open in the **Preview** tab automatically. Tabs can be added and closed, and full screen turns the composer into a floating window you can drag anywhere.

</details>

<details>
<summary><b>Remote machines over SSH</b></summary>
<br>

**Settings → Connections → Add SSH connection.** Fill in host, user and port, then choose a private key, the Windows SSH agent, or a password (stored with Windows encryption via Electron `safeStorage`). The server's host key is pinned on first connect and any change is refused. CLIs must be on the `PATH` of a login shell (`bash -lc`); `~/.local/bin`, `~/.npm-global/bin` and `~/.bun/bin` are also searched.

</details>

<details>
<summary><b>Keyboard shortcuts</b></summary>
<br>

| Action | Keys |
|---|---|
| Send / new line | <kbd>Enter</kbd> / <kbd>Shift</kbd> + <kbd>Enter</kbd> |
| Stop the run | <kbd>Esc</kbd> |
| Commands | <kbd>/</kbd> |
| New conversation | <kbd>Ctrl</kbd> + <kbd>N</kbd> |
| Search conversations | <kbd>Ctrl</kbd> + <kbd>K</kbd> |
| Toggle sidebar | <kbd>Ctrl</kbd> + <kbd>B</kbd> |
| Talk to side A / B / Team | <kbd>Ctrl</kbd> + <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> |
| Settings | <kbd>Ctrl</kbd> + <kbd>,</kbd> |
| Rename conversation | <kbd>F2</kbd> |

</details>

<div align="right"><a href="#readme-top">↑ back to top</a></div>

## ⚙️ How it works

Volitt is an Electron app. The renderer (React) never runs anything itself: it asks the main process, which spawns the official CLIs locally or over SSH and translates their output into one common event stream.

```mermaid
flowchart LR
    UI["Renderer · React<br/>chat panes · composer · activity · preview"]
    Main["Main process<br/>runner · adapters · detection · importer"]
    UI <-- "IPC (preload bridge)" --> Main
    Main --> Claude["claude<br/>stream-json + control protocol"]
    Main --> Codex["codex<br/>exec --json / resume"]
    Main --> Agy["agy<br/>ACP · JSON-RPC"]
    Main --> Other["gemini · any ACP or plain CLI"]
    Main -. "ssh2" .-> VPS["Remote machine<br/>same CLIs over SSH"]
    Main --> Store[("%APPDATA%/Volitt<br/>volitt.json")]
```

Each CLI speaks a different dialect. **Adapters** turn all of them into the same small set of events (text, thinking, tool call, permission request, usage, session), so the UI and the Team loop don't care which agent is on which side.

```mermaid
sequenceDiagram
    participant U as You
    participant C as Coordinator
    participant I as Implementer
    participant T as Test command
    U->>C: Goal
    C->>I: Plan and task (handoff)
    I->>I: Edits files, runs tools
    I-->>T: npm test (project setting)
    T-->>C: Exit code + output
    C->>C: Review git diff + evidence
    alt approved
        C-->>U: Summary with evidence
    else needs fixes
        C->>I: Corrections (next round)
    end
```

<details>
<summary><b>Design decisions</b></summary>
<br>

- **Official CLIs only.** No API keys and no scraping. Usage, models and limits come from what each CLI reports.
- **Native sessions.** Each side keeps the CLI's own session id, so you can open the same conversation in a terminal (*Open in terminal*) and keep going.
- **One writer per folder.** In Team mode the coordinator works only in a verified read-only mode; without one it does not plan or review on its own. A second writer in the same folder is refused. For parallel edits, give each side its own worktree.
- **Atomic, debounced persistence.** State is written to a temp file and renamed, with a synchronous save on quit.
- **Cheap helpers.** Titles and summaries use the lightest model of a CLI the conversation already uses, on this machine (with none, the last messages are kept instead). Model suggestions go only to the CLI you pick after seeing the text. Helpers never create persistent sessions.

</details>

<div align="right"><a href="#readme-top">↑ back to top</a></div>

## 🗂️ Project structure

```text
volitt/
├─ src/
│  ├─ main/            # Electron main process
│  │  ├─ index.ts      # window, tray, IPC handlers
│  │  ├─ runner.ts     # spawns CLIs, streams events (stream-json, exec --json, ACP)
│  │  ├─ adapters.ts   # per-CLI parsers, args, models and usage
│  │  ├─ detect.ts     # finds CLIs, versions, login, models and commands
│  │  ├─ exec.ts       # local/SSH processes, terminals, cheap one-shot asks
│  │  ├─ importer.ts   # imports Claude Code, Codex and Antigravity app history
│  │  ├─ skills.ts     # skills folders per CLI
│  │  └─ context.ts    # context-window usage from Codex sessions
│  ├─ preload/         # typed bridge exposed as window.api
│  ├─ renderer/src/    # React UI: App, ChatPane, Composer, Activity, Settings…
│  │  ├─ styles.css    # Modern theme (light/dark)
│  │  └─ legacy.css    # Legacy theme (Windows 2000 style)
│  └─ shared/types.ts  # types shared by main and renderer
├─ tests/              # parser tests with real (anonymized) CLI output
├─ build/              # app icons (modern + pixel-art legacy)
└─ docs/               # README assets and screenshots
```

## 🔒 Privacy & security

- **No API keys, no telemetry.** Volitt talks only to the CLIs on your machine (or your server), and to GitHub Releases to check for updates. Their logins stay where they are. What reaches a provider is what its CLI sends: your messages and, automatically, conversation titles and summaries through a CLI that conversation already uses.
- **Your data stays local** in `%APPDATA%\Volitt\volitt.json`. Set `VOLITT_DATA_DIR` to use a separate profile.
- **SSH host keys are pinned**, and SSH passwords are encrypted with Windows (`safeStorage`).
- **Imports are read-only.** Nothing in Claude Code, Codex or Antigravity data is modified.
- **Extension commands are allow-listed:** only `mcp` and `plugin` subcommands of the agent's own CLI can run from the Extensions screen.

## ❓ FAQ

<details>
<summary><b>Does it use my subscription or an API key?</b></summary>
<br>
Whatever the CLI itself is logged in with. Volitt runs the same CLI you run in the terminal, with that CLI's own login (a subscription or another method the CLI supports). Volitt never asks for or stores API keys. Whether this use is covered by your plan is set by each provider's terms, not by Volitt.
</details>

<details>
<summary><b>Do the two agents share memory?</b></summary>
<br>
They share the conversation: before each message, a side receives what was said on the other side since its last reply. They don't see each other's tool calls or private reasoning. Inside a project, conversations also share short summaries.
</details>

<details>
<summary><b>What happens when I switch the agent on one side?</b></summary>
<br>
The new agent starts a fresh native session, and its first message carries a summary of what was done on that side plus the last three messages. The same happens when a side moves to another branch.
</details>

<details>
<summary><b>Can I continue a conversation from the Antigravity desktop app?</b></summary>
<br>
Yes. Its history is imported for reading and the next message carries a summary, because the <code>agy</code> CLI can't reopen the desktop app's sessions directly.
</details>

<details>
<summary><b>Is it only for Windows?</b></summary>
<br>
It is built and tested on Windows today. Most of the code is cross-platform (Electron + Node), but paths, terminals and the tray have only been validated on Windows.
</details>

## 🤝 Contributing

Issues and pull requests are welcome.

1. Fork and create a branch: `git checkout -b feat/my-change`
2. `npm install`, `npx install-electron`, `npm run dev`
3. Keep `npm run typecheck` and `npm test` green
4. Open a PR describing what changed and how you tested it

Good first contributions: more UI languages (`src/shared/i18n-en.ts` shows the format), Linux/macOS testing, and adapters for new CLIs.

## 🙌 Credits

<table>
<tr>
<td align="center" width="180"><a href="https://github.com/robertjuniu"><img src="https://github.com/robertjuniu.png?size=120" width="80" alt=""><br><b>Robert Júnior</b></a><br><sub>Creator & lead developer</sub></td>
<td align="center" width="180"><a href="https://github.com/LuisPassosRamos"><img src="https://github.com/LuisPassosRamos.png?size=120" width="80" alt=""><br><b>Luis Passos Ramos</b></a><br><sub>Contributor</sub></td>
<td align="center" width="180"><a href="https://claude.com/claude-code"><img src="https://github.com/anthropics.png?size=120" width="80" alt=""><br><b>Claude Code</b></a><br><sub>AI assistant used during development</sub></td>
</tr>
</table>

Built with [Electron](https://www.electronjs.org/), [electron-vite](https://electron-vite.org/), [React](https://react.dev/), [ssh2](https://github.com/mscdex/ssh2), [marked](https://marked.js.org/), [DOMPurify](https://github.com/cure53/DOMPurify), [Lucide](https://lucide.dev/) icons and the [Funnel](https://fontsource.org/fonts/funnel-sans) and [Geist Mono](https://vercel.com/font) typefaces. The Legacy theme's bevels follow the classic Windows palette, as documented by [98.css](https://jdan.github.io/98.css/).

Claude, Codex, Gemini and Antigravity are trademarks of their respective owners. Volitt is an independent project and is not affiliated with or endorsed by them.

## ✍️ Code signing policy

See the [code signing policy](CODE_SIGNING_POLICY.md) for the status of published builds and the signing requirements for future releases.

## 📄 License

[MIT](LICENSE) © 2026 Robert Júnior

<div align="right"><a href="#readme-top">↑ back to top</a></div>
