# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## What gets signed

Only the Windows installer (`Volitt-Setup-<version>.exe`) built from this repository by the [Release workflow](.github/workflows/release.yml). Every binary is built from source on GitHub Actions; nothing built on a personal machine is signed.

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
