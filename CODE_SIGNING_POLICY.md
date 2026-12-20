# Code signing policy

The [v0.1.5 Windows installer](https://github.com/robertjuniu/volitt/releases/tag/v0.1.5) was published without a code signature. The signing integration is not active. The requirements below apply to future signed releases, not to v0.1.5.

## What future signed releases must sign

The [Release workflow](.github/workflows/release.yml) builds these files from source:

- the app executable (`Volitt.exe`), signed before it is packaged, because it is what the installer and every update install;
- the Windows installer (`Volitt-Setup-<version>.exe`).

Release binaries are built from source in GitHub Actions. For signed builds, the workflow checks that both signatures are valid and come from the expected certificate. It also checks that each update package matches its `RELEASES` entry (`scripts/verify-release.ts`).

## Channels

- **Stable** (`vX.Y.Z` tags): the workflow stops if signing is not configured. A maintainer publishes the draft by hand.
- **Rehearsal** (`vX.Y.Z-ensaio.N` tags): may be unsigned, is marked as a pre-release and is never served by the app's update check.

The installed app also checks the update it downloaded: if the new `Volitt.exe` is not signed by the same certificate as the running one, it is not offered and its folder is set aside (nothing is deleted). The same happens when the signature cannot be checked (for example, when Windows PowerShell's signature module cannot be loaded); the reason is logged. An unsigned installation (rehearsal) accepts an unsigned update with a warning; a signed installation never does.

The signed installation and update path has not yet been exercised in a published release.

## Team

| Role | Members |
|---|---|
| Committers and reviewers | [Robert Júnior](https://github.com/robertjuniu), [Luis Passos Ramos](https://github.com/LuisPassosRamos) |
| Approvers | [Robert Júnior](https://github.com/robertjuniu) |

- Changes from people outside the team are reviewed by a committer before they are merged.
- Future signing requests require manual approval from a listed approver.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

Volitt runs the AI command-line tools you install and log in to yourself (Claude Code, Codex, Antigravity and others), on your computer or on servers you add. What those tools send to their providers is governed by each provider's own terms and privacy policy. Besides the messages you send, Volitt uses the same tools to write conversation titles and summaries (only tools that conversation already uses, on this machine) and, when you ask for it, to suggest models (you see the text and choose the tool first). The app checks GitHub Releases for updates. Volitt has no telemetry and no server of its own.
