# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## What gets signed

Two files built from this repository by the [Release workflow](.github/workflows/release.yml):

- the app executable (`Volitt.exe`), signed before it is packaged, because it is what the installer and every update install;
- the Windows installer (`Volitt-Setup-<version>.exe`).

Every binary is built from source on GitHub Actions; nothing built on a personal machine is signed. Before a draft release is created, the workflow checks that both signatures are valid and come from the expected certificate, and that each update package matches its `RELEASES` line (`scripts/verify-release.ts`).

## Channels

- **Stable** (`vX.Y.Z` tags): the workflow stops if signing is not configured. A maintainer publishes the draft by hand.
- **Rehearsal** (`vX.Y.Z-ensaio.N` tags): may be unsigned, is marked as a pre-release and is never served by the app's update check.

The installed app also checks the update it downloaded: if the new `Volitt.exe` is not signed by the same certificate as the running one, it is not offered and its folder is set aside (nothing is deleted).

## Team

| Role | Members |
|---|---|
| Committers and reviewers | [Robert Júnior](https://github.com/robertjuniu), [Luis Passos Ramos](https://github.com/LuisPassosRamos) |
| Approvers | [Robert Júnior](https://github.com/robertjuniu) |

- Changes from people outside the team are reviewed by a committer before they are merged.
- Every signing request is approved by hand by an approver.
- All team members use multi-factor authentication on GitHub and SignPath.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

Volitt runs the AI command-line tools you install and log in to yourself (Claude Code, Codex, Antigravity and others), on your computer or on servers you add. What those tools send to their providers is governed by each provider's own terms and privacy policy. Volitt has no telemetry and no server of its own.
