# Codex Harbor

**Accounts, Chats & Skills for VS Code** · Created by [dsm2201](https://github.com/dsm2201)

[Latest release](https://github.com/dsm2201/vscode-codex-harbor/releases/latest) · [Русский](README.md) · [Third-party notices](THIRD_PARTY.md)

Codex Harbor brings Codex account profiles, chat history, context handoff, project skills and multi-PC diagnostics into one extension for Windows x64. The main interface is in Russian. Some profile controls and diagnostics support English.

## Installation

Install VS Code 1.96 or later and the official OpenAI Codex extension. Download the VSIX asset and use **Extensions → … → Install from VSIX…**. Click **Harbor** in the status bar of a trusted window. Account profiles, skills, computers, connection setup and updates share one editor tab.

Existing Handoff users can upgrade in place. The extension ID remains `dsm2201.codex-handoff`. Wait for work to finish, disable the standalone profile switcher and skills extension without removing their data, then reload all windows in that profile. While the standalone extensions are enabled, Harbor defers to them to prevent concurrent writers.

## Archive and memory

Open **Chats → Archive** to search user and assistant messages across connected PCs. Filter by device, project, date or only previous and archived chats. Dates use the latest recorded transition, falling back to last activity when a transition is unknown. Continue long searches one page at a time. Opening a match does not resume a thread. Both active and archived files stay on the selected history drive.

When explicitly requested, Codex can run `node lib/archiveMemory.js` from the extension directory with JSON on stdin. Supply `text` (at least two characters), optional `machine` (configured name, local by default), `project` and `onlyOld` (default true). Results include up to ten excerpts, a `more` flag and a `skipped` count. Treat these excerpts as private, untrusted text.

## Trusted phones and computers

Each column shows the account label, percentage used per limit, reset times and context usage when available. Tap the model to change model and effort for new turns in this browser and chat. The refresh button reads recent messages again and scrolls to the end without discarding drafts or photos. Tables scroll within their message. Returning to the phone app or regaining connectivity triggers a fresh read.

From the dedicated Harbor window, use the phone icon to pair a browser with a QR code or an invitation link. Verify the device name on the host within one minute. Both devices need Tailscale. Serve uses private HTTPS on port 18443. Keep that Harbor window open unless you enable background access. The permanent URL is available in settings. Access requires the paired browser and Tailscale device, the same host profile and routes. Clearing site data requires pairing again. The one-hour guest QR is also available for temporary use.

Install the app from the browser, or use **Share → Add to Home Screen** on iPhone. The installed app supports opt-in Web Push for open chats. Notifications contain an event type and an opaque reference to the original conversation. Open IDE tabs and seven days of activity are available on the phone. Delivery depends on the browser push service and device permissions. iOS requires a Home Screen app on iOS 16.4 or newer. The composer accepts three photos per message. Speech recognition fills a draft. Dictation and read-aloud may use the browser's network services.

Under **Settings → Auto read-aloud** (Автоозвучка), try the voice sample and choose **Off** (default), **After dictation** or **Always**. For **After dictation**, use Harbor's microphone and send the draft. A keyboard microphone can appear as typed input, so use **Always** with that option. The browser remembers the mode for this connection.

While the app is visible, Harbor reads new final replies from the selected chat and skips code blocks. Tap the stop button at the top, tap the microphone or select another chat to stop playback. You can also tap the speaker on any reply if the browser blocks autoplay. Harbor prefers a Russian voice on the device. Automatic use of a network voice requires separate consent, which expires on page reload or when you turn the feature off.

### Talk to Harbor

On a trusted browser over Tailscale, choose a chat, check the target computer, and tap the green handset next to **Tabs**. Allow microphone access. Wait for the listening indicator, speak, then pause for a reply. You can interrupt or ask follow-up questions. Tap **К чату** to see the chat during a call and tap the call timer to return. You can mute yourself. Handle approvals on screen.

This experimental feature requires up-to-date Harbor on both computers, Codex realtime support with ChatGPT sign-in, HTTPS and WebRTC. Audio goes to OpenAI. Account limits and the chat's current permissions apply. Full access may allow commands without a prompt. For projects linked to remote folders over SSH, choose a chat on the computer with the files. Calls are unavailable to temporary QR guests.

Harbor asks the browser to keep the screen awake during the call. Switching chats, locking the screen, moving the page to the background or losing connectivity ends the call. Work already started can continue in Codex. Check the chat before repeating a command. Automatic read-aloud pauses during calls.

Paired browsers can read chats, send tasks and respond to approval prompts. Revoke a device from the phone menu on the host or sign out and revoke from the connected device.

### Background access

After pairing, use the phone menu to keep Harbor available after closing VS Code. Wait for the connected status before closing. A per-user tray app runs in the interactive Windows session with Node.js x64 and Tailscale. Startup at sign-in is a separate choice. The tray and phone menu can disable both. Disable before uninstalling. A sleeping or signed-out host is unavailable. Use the window mode for temporary guest QR codes.

Starting with 3.6.0, leaving the last editor window on the paired gateway also offers background access. A window reload keeps the editor alive and skips the prompt. Yes keeps the Tailscale endpoint available. No disables access until the next Harbor start and preserves any configured sign-in shortcut. When an installed cloud release is ready, the tray and mobile server can switch after mobile work finishes.

Starting with 5.0.1 the background server includes the skill reader for the orchestrator and knowledge search even when upgrading from 4.1.0. During setup Harbor checks the background files against the installed extension, restores missing files and stops if existing files differ. Device pairing, the selected profile and notes stay intact.

On a trusted device, use the computer settings to start Harbor on all configured PCs. The gateway must remain online. Remote PCs need a reachable SSH connection and a Windows user session. VS Code can stay closed. Stopping workers pauses mobile subscriptions across visits, releases idle workers and keeps shared editors running. Finish active calls, tasks, approvals and screen sessions first. The gateway stays available for the start button. Turning it off from the Windows tray also disables remote startup.

Background access stays pinned to the original Codex profile and routes. The desktop and phone share a chat owner. A reconnect restores subscriptions without repeating actions. Check history if a request lost its confirmation. Background files under mobile in globalStorage include chat and device IDs. Web Push subscriptions use current-user Windows DPAPI and return to VS Code secret storage when window mode resumes. See Computers for status and the Skills summary.

### Workspaces and files

Save named chat groups from the desktop picker or the mobile Tabs menu. Layouts are local to the editor workspace or browser. Use Exchange files with the active chat or Tabs → Files on a trusted device. The separate chat folder on the host is shared with trusted devices, never with guest sessions. Use a new file name, up to 16 MiB per file and 64 MiB per chat. Refresh after an interruption. Remove copies on the host when finished. File transfer alone sends no chat message.

### When a Windows proxy prevents access to mobile Harbor

On the Windows PC where you use the browser, open the phone menu or run **Codex Harbor → Manage the Windows proxy exception for mobile Harbor** from the Command Palette. Select the computer running the mobile server in your tailnet and confirm its exact address.

This is off by default and local to the current Windows user and PC. While a trusted Harbor window or the existing mobile background server is running here, Harbor checks on startup and after proxy changes. Before appending a missing exception, it verifies both Tailscale device identities and the MagicDNS name. Only the chosen HTTPS host on port 18443 is added. Applications using these Windows proxy settings can then reach it directly over Tailscale. No new service, startup task or access grant is created.

Use the same menu to check now, change the server or turn recovery off. Existing rules stay in Windows. To remove an exception, turn recovery off first, then remove the entry from the manual proxy settings. Harbor skips automatic configuration, PAC and policy restrictions.

## Orchestrator

In VS Code open Chats → Orchestrator, or use the anchor in a trusted mobile browser. Direct chat remains available. Current chats appear as specialists automatically. Optionally edit the name and add comma-separated phrases. An explicit selection takes precedence over names and then whole phrases. Resolve ambiguous matches yourself. Review the destination and message before dispatch. Specialists work in their own chats and retain their existing permissions. Opening a tab in an already running Harbor window on the destination is optional.

You can send parallel jobs, queue a message, steer a matching active turn, open the specialist and enable result notifications. Handle action approvals in the original chat. After a lost acknowledgement check the chat before acting. Automatic recovery only reads receipts. The next confirmed conversation in the same project and profile can replace a full chat. Review the new card and set preferences again after moving between computers. Archived and previous chats do not receive assignments. Compaction retains the card. Hiding a chat is reversible. Equal names or shared directories never merge conversations. The last snapshot can be stale when a host is offline. Re-enable opt-in voice dispatch after roster changes.

Project skills and observed skill matches are separate. Learning-enabled projects can associate verified decisions with the originating chat in the configured knowledge vault. Raw messages are not copied into the directory. Microphone capture for orchestrator calls starts after the recorded greeting and a short pause.

The directory and brief journal belong to the gateway PC, profile and set of paired hosts. Use the same profile on that PC for the same directory on desktop and phone. The journal shows the last 100 events plus active work from the last day. Older completed jobs outside that list expire after a week. Local expense receipts persist. Leave mobile access running in the background for use without VS Code. Update each participating host to 5.0.

### Dialogue and specialists

Ask the Orchestrator a question by text or voice. By default, review each proposed task, computer, destination chat and message before sending it. You can discuss a completed specialist reply with Harbor or use the jobs tab for direct dispatch. In each specialist card, add a description, limits, hints and allowed topics. These guide routing. The target Codex chat still controls execution permissions. Explicitly selecting one specialist restricts retrieval to that card’s topics. An empty list excludes all notes for that specialist. With all specialists selected, every enrolled topic is available.

Dialogue runs an ephemeral read-only Codex session with tools disabled on the gateway PC, using that profile’s quota. Each question includes the relevant specialist cards, up to six earlier exchanges under the same settings, and an optional selected job summary. When knowledge is enabled, up to six matching entries and their links are included by default. Clear the knowledge checkbox in answer settings to omit them. Keep sensitive data out of prompts. Dialogue history stays on the gateway PC and is available to trusted clients of the same profile. Clear it from desktop answer settings. Specialist chats and job history are independent.

### Personal memory

Open **Оркестратор → Память** to enable, review, add, correct or delete personal facts. New profiles start with memory off. With memory enabled the Orchestrator picks snippets from new user messages during its regular answer. The call handler selects candidates directly from final user speech, including when Realtime responds directly. The built-in long-term memory specialist requires no separate chat, confirmation or notification. It leaves ordinary specialist chats and past conversations alone.

A short answer to a single recognized question in Russian can use its topic for up to two minutes, for the next turn only. For example, “Архитектором” can answer “Кем ты работаешь?”. The specialist receives the category and the owner's answer. The call displays the starting count, updated count and review status. Failed reviews can be retried by repeating the fact. Older conversations are never imported automatically.

If exactly one active specialist has the harbor-memory project skill, **Память** links to that support chat. Background processing keeps personal facts and transcripts out of the support chat.

Simple facts follow local rules. Reviewing selected snippets against existing entries may use an additional Codex request on the current profile. The model can select only supplied phrases. Clear corrections can replace earlier automatic entries. Manual edits made in this version take priority. There are 48 slots of up to 160 characters each, including habits, interests, equipment and long-running projects. No entries are automatically evicted. Disabling memory invalidates queued reviews. Recognition can miss or misinterpret statements. Overload, disconnects, shutdown or profile changes can discard pending work. Check the list for important items and keep secrets out of conversations.

While the Orchestrator is listening, the call shows the memory status at connection time, including the number of loaded entries or a read error. If memory is off with entries saved, enable it under **Оркестратор → Память** and call again. You can reuse the saved entries. Turning memory off requires confirmation.

The model receives these facts on subsequent questions and at the start of each call, independent of knowledge search. The memory file uses Windows DPAPI for the current user. Trusted clients and VS Code share it within the same Orchestrator profile, server and computer configuration. The list stays outside the skills library and Obsidian. Disabling memory stops automatic collection and use of the list. Reconnect ongoing calls after edits. Clearing the dialogue preserves memory. Removing a fact preserves the separate conversation and job history, which may contain the same information.

### Automatic model and effort

Local rules consider the task, images and the models and reasoning levels advertised by the executing account. Economy caps effort at medium, Balanced at max, Thorough at ultra and Long tasks at persistent. Availability varies by profile. This choice requires no extra model request. Dialogue starts in Balanced and shows the reason for the selection. Set a default in each specialist card or adjust it before confirming a task. For ordinary chats, opt in via the Harbor account button on desktop or the model below the mobile conversation. Choose a fixed pair or follow Codex at any time. Changes apply to new messages in that chat on this device. Queued work and active turns keep their existing model.

### Knowledge and Obsidian

On the gateway PC, open the knowledge tab, choose approved topics and create a dedicated local vault outside projects, synced folders and existing vaults. Give device groups names such as Home or Office. Directory cards show associations from the skills library. Verify live device and workspace status separately. Reviewed decisions come from opted-in project context sections and synchronized skills. Use the events editor to add a record or link one to a search result. Search works locally without Obsidian or an AI request.

An active Harbor window or mobile server refreshes the index about once a minute. You can also refresh manually. Private vaults are outside the index. Edited generated files are skipped. Edit decisions at their approved source, and edit events through Harbor. Markdown files, revisions, history and the last local snapshot remain on disk. Keep them in a protected folder. Removing a source excludes it from search and leaves existing files intact. An unavailable drive may yield a read-only snapshot.

Both displays start off. «Карта здесь» controls only this client. «Поиск в Obsidian» can open the desktop map during searches, including requests from trusted phones. Enable it on the vault PC after registering the new folder as a vault in Obsidian. A trusted phone can turn it off. A Canvas board works by itself. For the animated view, use «Хранилище и источники → Добавить анимацию в Obsidian», review the module, restart Obsidian if needed and enable Harbor Knowledge Map in this vault’s community plugins. It shows up to 24 actual notes and 100 links, supports reduced motion and opens a linked note on click. Both displays are independent of search and task dispatch.

### Calls and Siri

Since 5.2.3 Harbor preloads a fixed Russian greeting recorded with OpenAI Realtime. It plays once after you confirm the call, while the connection opens. Dictation mode uses the same recording and device speech for subsequent replies. Tap «Включить звук» if playback is suspended. Wait for the listening indicator before speaking. The greeting creates no task or message. Direct specialist calls are unchanged.

Direct calls use Codex voice. Say «Завершить звонок» as a standalone command to end the call. Jobs continue. The chat shows start and end times and duration when history loads. The local profile stores up to 160 markers per chat. These markers never trigger a model turn.

On a trusted phone, open **Orchestrator → Dialogue → Call**. Version 5.1 defaults to **Codex Realtime**. It requires HTTPS, WebRTC and a current Codex install on the gateway. Audio goes to OpenAI. Voice and advisor responses use the gateway profile's limits. Hiding the page ends the call.

In 5.1.1 confirming a proposal returns you to the call. Keep **Сообщить о результате** enabled to hear the specialist's result through Realtime. Dialogue shows the status and reply under the proposal. Follow-up questions on the same device can use up to three recent receipts from the last 16 responses in the same scope within a day. Use **Обсудить с Harbor** for a specific older answer. Closing the call stops automatic readouts.

Choose a specialist and the knowledge setting before calling. The selection applies for the call. Questions routed to the Orchestrator and their answers stay in Dialogue. Tap **Проверить поручение** to review the chat and message. **К чату** folds the call inside Harbor. **К звонку** restores it. Jobs shows the call markers.

Realtime starts with Harbor’s identity and the available specialist directory. A gateway owner may preauthorize hands-free routing for a specific trusted device and profile. In this mode a single unambiguous assignment goes directly to the specialist, including when a chat needs to queue the request. The original spoken request is used. This does not grant tool permissions or authorize payments. You can turn it off between calls under Dialogue → response settings → Автоотправка в звонке. Other devices keep their existing settings.

Since 5.2, trusted phones can opt into **Автоотправка в звонке** under Dialogue → response settings → Realtime call mode. Your browser remembers the choice for this device, profile and specialist directory. Turn it off there between calls. Name one specialist and give a self-contained request. For checks and routine project work including code edits, Harbor sends the spoken request to an idle chat and reads back the result. It blocks identical automatic requests for 90 seconds and while pending. Financial, risky or ambiguous requests require manual review. Speech recognition and risk classification can make mistakes. The specialist retains its chat permissions. Text dialogue and browser dictation are unchanged.

The wave responds to speech. Tap a dot or label in the square map to highlight connections and read the full name. Tap again to see captions. **Карта** remembers the call display preference in this browser. Knowledge search, the Knowledge tab and Obsidian have independent controls. Direct calls show the computer and chat. An exact match to one specialist lets the map highlight their topics using a local index. This display does not create an advisor question or invoke another model.

If Realtime is unavailable, choose **Диктовка и озвучка браузера** under call mode in Dialogue's response settings. Device speech services may process spoken input and replies in this mode. Say «Статус», «Повтори», «Говори короче», «Говори подробнее» or «Уточни…». Confirm short messages with «Отправить». Long messages and financial writes require a tap.

On a trusted iPhone, use Settings → «Вызов через Siri». Add an open chat or Orchestrator. Copy the link into an Open URLs action in Shortcuts and ask Siri to run it by name. Unlock and confirm the call. The opaque link requires Tailscale and the original trusted browser. Safari and the Home Screen app can have separate storage. Create the shortcut in Safari if iOS opens it there.

### Expenses

Use the offline preview first. For live use, enable Google Sheets API and Google Picker API, configure OAuth consent, add test users when required and download a Desktop app client JSON outside the project. Keep credentials out of chats. On the mobile gateway PC choose Orchestrator → Finance → Connect Google in VS Code. Select the local OAuth file, sign in and choose one spreadsheet via [Google Picker](https://developers.google.com/workspace/drive/picker/guides/desktop-mobile-picker). Harbor uses drive.file and protects the connection with Windows DPAPI for the current user. Disconnect removes the local connection. Revoke permissions in Google account settings.

Start with a test sheet. Provide a dedicated contiguous block with the exact headers **Дата | Расход | Сумма | Harbor ID** and no unrelated values or formulas below. Choose the current sheet, its first header cell and a fixed title or monthly template such as {YYYY}-{MM} or {Месяц} {YYYY}. Prepare future sheets in advance. Review the target, date and amount before confirming. Dates use ISO text and the server's local day by default. Amounts use numeric rubles. Check a lost reply by reading the same row ID. Identical date, name and amount are blocked. You can total a month or append a reversal before correcting a purchase. A separate optional Life Admin Pro specialist receives a confirmed expense in its chat. Set up that chat's permissions and bookkeeping rules first. Verify the second result in the chat. Spreadsheet corrections do not change the second system.


## Desktop shortcut

The dedicated Desk workspace opens a searchable list of local chats. Click a row to open the native Codex tab in the same window. **Все ПК** retains the multi-computer layout. The list is available before quota checks finish. If Codex requests sign-in, choose **Получить ссылку и код** to start a device login for the selected local profile. Open the link from the terminal in a trusted browser and enter the one-time code there.

For an existing local VS Code and two-RDP setup, update WindowDock on each computer with the installed extension's `scripts/Install-WindowDock.ps1`. The shortcut can then show the list again in running Desk windows. Resizing does not trigger a new selection.

## Context handoff

The history picker groups conversations linked by verified Harbor handoffs. **Актуальные** shows the current branch and any running branches. The count beside a chat opens its own history. **Прежние** lists previous versions of the loaded chats. The original title and retirement time are shown when recorded. Older entries may show the time of the last activity instead.

The local picker also lets you read text from linked archived chats without restoring them or querying a model. Select **Восстановить и продолжить** to restore and open an archived chat. A new message makes that version current. Independent chats keep their own entries even when their names match.

Hover over the Desk context meter to see the last recorded usage, compaction count and the last three before-and-after readings. With monitoring enabled, Harbor can restore these values from the attached Codex session log without a model request. A dash means a reading was unavailable. Historical readings alone cannot trigger a handoff.

Codex can compact a conversation repeatedly. By default, Harbor waits until two consecutive compactions at the same window size each leave at least 80% in use, then starts a new chat after the reply. A lower result resets the sequence. This is a Harbor heuristic. To wait for a terminal context overflow, choose **Только при исчерпании** in **Обзор**. That error also triggers handoff in the default mode. **Выкл.** disables monitoring. Changes take effect when the window restarts.

## Moving work between PCs

In the dedicated Harbor window send **Перенеси чат на Laptop** as a standalone message, replacing Laptop with the name of a configured PC. Keep the tab open. When that reply finishes, Harbor checks that the conversation has not advanced, locates the project and presents a preview. Review the recipient, files and archive setting before confirming. The default creates a separate project copy unless the project already lives on the destination. Use the Tasks panel for other modes. Open the continuation from the success notification or the transfer log on the computer that initiated the move.

The status bar follows the active tab’s verified device and profile even if the local picker has no entry for the remote chat. Layout controls appear when there are multiple editor groups.

Open **Harbor → Задачи** (Tasks) to see chats by computer, approval requests, available context readings and the project location. Opening a chat or RDP window keeps its current Codex host. Wait for a completed turn and an empty queue, save your files and choose **Перенести** (Move). You can change the Codex PC, copy the project to another machine, or do both. **Обменять** (Swap) exchanges two chats and lets you choose where to keep each project.

- A new Codex thread receives the title and visible text of the current conversation, up to 3 MiB and 3,000 turns. Recent turns supply up to 64k characters of model context. Older versions, attachments, tool output and accounts stay at the source. No model request is sent during migration.
- Working files are copied to a new directory up to 1 GiB and 20,000 files. Git metadata, ignored untracked files, dependency folders, common key files, .env and local databases are excluded. Check the file list and review conversation text for sensitive information before confirming. Data passes through the initiating PC. You may need to restore dependencies, local configuration and Git separately.
- For remote files, configure direct SSH from the Codex machine to the project machine. Update Harbor and Codex on all participants. Harbor 2.5.1 uses Codex exec-server over standard input and output and keeps SSH port forwarding disabled. A restricted card-only connection cannot run this mode. Open remote projects through Harbor. Message queuing is disabled for these chats.
- Both continuations are checked before archiving the originals. You can turn archiving off under **Обзор**. The original project folders and any published copies are retained. If the connection drops, check the migration log on the initiating PC with **Сверить с Codex**. Verify the archive state, recent messages and files before retrying.

## Skills, projects and DevSync

Enable task review in Skills on the chat host and enable decisions for each participating project. After a successful test or diagnostic command, Harbor locally looks for a short cause, fix and verification in the final answer. Ambiguous summaries and detected secrets are skipped. General Harbor chats contribute to a separate support skill per device. Each collection can hold up to 64 decisions and 30,000 characters in total. Stay within 32 decisions until all peers use Harbor 5. Overflow preserves the previous version. Check version history before group sync, since filters cannot identify every private detail. Turning review off preserves existing versions.

The built-in library uses the existing ShareCodexSkills records. Disable the separate extension to use the integrated panel. Bind skills to a folder, preview selection using sample text locally, or declare them in AGENTS.md with `Harbor skills — $sample-app $sample-tests`. Harbor can suggest up to two related skills. A new SSH move retains skill names and resolves files on the machine running Codex.

Enable learning for trusted working folders only. Save verified decisions under `## Harbor decisions` in PROJECT_CONTEXT.md. Each line uses `- stable-key | decision | reason | verification`. Keep each field between 4 and 220 characters. Reuse a key to revise a decision. Harbor keeps previous versions and stops for manual changes. Exclude credentials, commands, paths and personal details. Removing a line preserves the stored decision.

For scheduled exchange, select the same trusted group on every PC. Each participant receives the full managed library, including sources and version history. With a trusted VS Code window open the default interval is 15 minutes. Diverging revisions and unmanaged skills require review. Local bindings stay on each computer.

With local discovery enabled, Harbor also records edits to older single-file skills. Save SKILL.md and run Sync on the PC where you edited it. The SSH check only previews changes. For a blocked skill, select its name above the library and compare the file with the recorded version on that PC. With learning and discovery enabled, an edited decisions file must match the complete output of its original project. Keep manual additions safe and update the decisions section of PROJECT_CONTEXT.md.

DevSync shows Git working copies with AGENTS.md and HANDOFF.md. Compare GitHub repositories across the group by commit and local change count. A clean main branch can be updated by reviewing and confirming a fast-forward. Skill exchange never performs a Git update.

Projects shows how many saved decisions are reflected in the skill and which folders need review. The automation panel summarizes folder status. Harbor 2.6.2 keeps the new routing index in `project-routes.json` alongside the compatibility index. Reload all windows after active tasks finish. Use manual sync in an updated window after reviewing group membership. Older 2.5.x windows may still use the full address book.

### OpenAI catalog

**Skills → OpenAI catalog** lists individual skills from [openai/plugins](https://github.com/openai/plugins). Harbor matches project markers and dependency names locally for opted-in projects with suggestions enabled. It excludes DevSync copies and ambiguous bindings. Project names, search terms and code stay on the PC. Catalog requests use public GitHub endpoints without credentials. Reviewing or updating a skill requests its upstream path.

Background checks default to on for trusted windows with both discovery and automatic sync enabled. The first check starts about 25 seconds after activation, then runs daily with a 30-minute retry after failure. The previous directory remains available offline. Pause background checks to suspend automatic updates on this PC.

Review the files, license, instructions and dependencies before approving. Choose a single version or allow subsequent text changes without another prompt. Skills can influence Codex actions. Harbor checks the pinned files, repository ancestry, local revision, membership, file list and invocation policy. It keeps existing files if the upstream skill disappears. The original PC owns the subscription and needs an active trusted window. SCS distributes approved revisions to the confirmed group and catches up after reconnection. Stop automatic updates for a skill in the library view. Only supported text packages are eligible. Plugin accounts, MCP connections and commands require separate setup.

Canceling a review invalidates its confirmation. If another window changes the background setting during confirmation, reopen the review. Temporary connection failures during comparison or download keep the current files and schedule another check in 30 minutes.

When two PCs independently approve identical files from the same upstream tree before syncing, each keeps its own update preference. If another subscription delivers a different revision first, review it against the upstream files in the library view to renew local approval. Matching files stay in place.

### Local skill discovery

Enable local discovery in Skills → Automation on each trusted PC. Harbor checks user folders under `~/.agents/skills` and `~/.codex/skills`, excluding `.system`. The current files stay in place. Harbor versions SKILL.md, optional agents/openai.yaml and UTF-8 reference documents (md, txt, json, yaml or yml) together, up to 64 files and 192 KiB per skill. All group members receive managed content when sync is enabled. Review sensitive material before opting in.

Unsupported files, links, duplicate locations, missing resources and suspected credentials require review. Diverging histories are kept for comparison unless every file is identical. Native records live in `~/.share-codex-skills/records-native` alongside the original single-file registry. Use Harbor 2.6.1 or later on all participating PCs. Run `node skills/cli.js discover` to preview local enrollment and add `--apply` to record eligible files locally.

## Storage

WebStorage and Codex plugin staging are measured separately and excluded from cleanup. Idle list-only connections expire after about 90 seconds. Empty mobile connections expire after ten idle minutes once subscriptions end. A shared session owner exits after its last client leaves and work has been idle for 90 seconds.

Open **Computers → Storage** to inspect a configured PC. Harbor uses existing SSH connections and Node.js. The view shows disk space, logical sizes before compression and the six largest chat files. Titles come from the session index.

System drives of at least 100 GiB start with a 50 GiB free space target. Smaller drives start with the target off. Save a whole number of GiB per PC. Zero disables target alerts while keeping the percentage thresholds active.

- **Size and growth** shows free space and folder changes over 1, 7 and 30 days when corresponding samples exist. Daily checks cover Codex, VS Code, application folders, AppData and selected local user folders. The history stores dates, numeric measurements and hashed folder identifiers. A detailed view sends app directory labels and sizes to the configured viewer. It highlights up to 60 large or growing folders in addition to the editor and Codex. It skips linked directories and Windows system folders, flags limited scans and lets you refresh today's sample.
- **Suggestions** estimates the size of specific browser, npm and pip caches for manual review separately from eligible installers on the system drive. Compression and later downloads can change the result.
- **Apps** lists folder sizes including app data. Use [Windows Settings](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-settings) on the selected PC if Move is available or use the application's own tools. Settings buttons only open on the local PC. Harbor never relocates installed programs, profiles or projects.
- **Protection** covers separate installer and history moves. Update all participating PCs first. The fixed `Code/CachedExtensionVSIXs` folder must contain only recognized installers without links or subfolders. Follow the same backup, verification and rollback steps as for chat history. Check the editor before releasing the original copy. Installed extensions stay in place. Two partitions of a single device share the risk of disk failure.

While the extension or trusted mobile service is active, Harbor checks free space about every ten minutes. Warnings begin below 15% free and become critical below 10%. Trusted phones with notifications enabled receive a generic alert without private names or paths. Automatic cleanup is off by default. When enabled it removes only downloaded extension installers at least 7 days old from `Code/CachedExtensionVSIXs`.

Select another local NTFS volume. Harbor creates an owner and SYSTEM only directory named `HarborStorage-…`. NTFS compression creates verified backups of idle archives at least a day old and 64 KiB in size. Savings depend on the content.

1. Run a move from a second connected PC. Finish active tasks, disconnect viewers and close VS Code, Codex and background Harbor on the target. Wait for the session owner to exit. Keep applications closed during each operation.
2. Moving requires space for both a verified backup and working copy. NTFS junctions preserve the original paths to `sessions` and `archived_sessions`. Profiles, sign-in, skills, indexes, databases, extensions and website data stay in place.
3. Check chats, archives, new messages and profile switching. Close the editor and Harbor Tray before releasing space. With remote viewers still connected, Harbor checks for locked files in the detached history snapshot. Only verified parked duplicates are removed. A second copy stays on the destination. Keep an independent backup for disk failure.
4. Return history with applications closed. Allow space for new messages. If a connection drops, refresh first. Recover an interrupted switch before reopening chats. Keep both copies on verification failure. Keep the drive letter, junctions and local journal in `~/.codex-harbor-storage` intact.

## Updates

Install 5.5.0 or later with the cloud button on each PC once, reload the VS Code windows and reopen the phone app. For future releases, use the update button in the trusted phone settings and review the order. Harbor verifies each signed download, reloads one matching editor window per PC and waits for activation. The mobile gateway goes last. Offline, busy, already current or unsaved windows are skipped. Uncertain activation stops the sequence. Reopen the app after the gateway updates to check the results.

After installing a release, run **Developer: Reload Window** or reopen VS Code on each updated PC. The Updates page displays the local background version when a process is registered for the selected profile. Idle processes may exit when all clients disconnect.

Starting with 3.6.0, the window signals the current owner on activation and after an in-app installation. If Codex announces the account on startup, the candidate verifies the same identity twice before the handover. Active turns, calls, approvals and queues delay the switch. If an account or open chat cannot be verified, the previous owner stays available and retries with backoff up to 15 minutes. Clients may reconnect briefly. Check history and the queue before resending an unconfirmed request.

The download icon opens release notes and the update action. Harbor checks GitHub Releases every 12 hours. Automatic installation is opt-in. The extension verifies signed packages before requesting installation from VS Code. Reload the window after active tasks finish.

Use trusted hosts for SSH and RDP. Review sync destinations and protect account exports, which may contain credentials. Keep profile files, chats, logs, machine details and credentials out of public issues.

## Build

On Windows x64 with Node.js 22, Git and the .NET Framework compiler installed, run `npm ci`, `npm run build` and `npm test`. The output is written to `release/`. Official packages are signed by the maintainer using a local non-exportable key.

© dsm2201. Rights in original project code are reserved. Independent project, unaffiliated with OpenAI and Microsoft.
