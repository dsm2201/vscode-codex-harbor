# Codex Harbor

**Accounts, Chats & Skills for VS Code** · Created by [dsm2201](https://github.com/dsm2201)

[Latest release](https://github.com/dsm2201/vscode-codex-harbor/releases/latest) · [Русский](README.md) · [Third-party notices](THIRD_PARTY.md)

Codex Harbor brings Codex account profiles, chat history, context handoff, project skills and multi-PC diagnostics into one extension for Windows x64. The main interface is in Russian. Some profile controls and diagnostics support English.

## Installation

Install VS Code 1.96 or later and the official OpenAI Codex extension. Download the VSIX asset and use **Extensions → … → Install from VSIX…**. Click **Harbor** in the status bar of a trusted window. Account profiles, skills, computers, connection setup and updates share one editor tab.

Existing Handoff users can upgrade in place. The extension ID remains `dsm2201.codex-handoff`. Wait for work to finish, disable the standalone profile switcher and skills extension without removing their data, then reload all windows in that profile. While the standalone extensions are enabled, Harbor defers to them to prevent concurrent writers.

## Desktop shortcut

The dedicated Desk workspace opens a searchable list of local chats. Click a row to open the native Codex tab in the same window. **Все ПК** retains the multi-computer layout. The list is available before quota checks finish. If Codex requests sign-in, choose **Получить ссылку и код** to start a device login for the selected local profile. Open the link from the terminal in a trusted browser and enter the one-time code there.

For an existing local VS Code and two-RDP setup, update WindowDock on each computer with the installed extension's `scripts/Install-WindowDock.ps1`. The shortcut can then show the list again in running Desk windows. Resizing does not trigger a new selection.

## Context handoff

The history picker groups conversations linked by verified Harbor handoffs. **Актуальные** shows the current branch and any running branches. The count beside a chat opens its own history. **Прежние** lists previous versions of the loaded chats. The original title and retirement time are shown when recorded. Older entries may show the time of the last activity instead.

The local picker also lets you read text from linked archived chats without restoring them or querying a model. Select **Восстановить и продолжить** to restore and open an archived chat. A new message makes that version current. Independent chats keep their own entries even when their names match.

Hover over the Desk context meter to see the last recorded usage, compaction count and the last three before-and-after readings. With monitoring enabled, Harbor can restore these values from the attached Codex session log without a model request. A dash means a reading was unavailable. Historical readings alone cannot trigger a handoff.

Codex can compact a conversation repeatedly. By default, Harbor waits until two consecutive compactions at the same window size each leave at least 80% in use, then starts a new chat after the reply. A lower result resets the sequence. This is a Harbor heuristic. To wait for a terminal context overflow, choose **Только при исчерпании** in **Обзор**. That error also triggers handoff in the default mode. **Выкл.** disables monitoring. Changes take effect when the window restarts.

## Updates

The download icon opens release notes and the update action. Harbor checks GitHub Releases every 12 hours. Automatic installation is opt-in. The extension verifies signed packages before requesting installation from VS Code. Reload the window after active tasks finish.

Use trusted hosts for SSH and RDP. Review sync destinations and protect account exports, which may contain credentials. Keep profile files, chats, logs, machine details and credentials out of public issues.

## Build

On Windows x64 with Node.js 22, Git and the .NET Framework compiler installed, run `npm ci`, `npm run build` and `npm test`. The output is written to `release/`. Official packages are signed by the maintainer using a local non-exportable key.

© dsm2201. Rights in original project code are reserved. Independent project, unaffiliated with OpenAI and Microsoft.
