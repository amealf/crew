# Crew

Crew is a local workspace for asking one or more agents a question and reviewing their work together.

**Meetings** work in ordinary folders and Git repositories. Agents review the project in read-only mode. Crew writes its own meeting history under `.crew/meetings` and saves decisions to `DECISIONS.md` when you choose to save them.

**Code relays** need the root of a Git repository. A designer, builder and reviewer work through a task in an isolated Git worktree. Review the proposed changes before merging them into your branch.

## Install with an AI assistant on Windows

Paste this line into an assistant that can use PowerShell and open a browser **on your PC**.

> Install and open Crew from https://github.com/amealf/crew on this PC. Follow AGENTS.md, then ask me what I’d like to do.

The assistant downloads Crew, installs its dependencies, builds the app, creates a desktop shortcut and opens the local workspace. If it finds a supported agent, **New Meeting** opens with the question field ready. You can type right away and choose a folder before sending. You can also describe the task in your original chat and let the assistant start it in Crew.

With no supported agent installed, Crew opens **Setup Wizard**. Choose one tool to get started. Complete account sign-in and permissions yourself. Setup checks local installations without sending model requests. A link by itself may be treated as a request to read the repository.

### Instructions for the installing assistant

Read [AGENTS.md](AGENTS.md). Use a new folder and keep it in place for the desktop shortcut. Install [Node.js](https://nodejs.org/) with npm (Node 24 recommended) and [Git for Windows](https://git-scm.com/) if missing and authorized. Run these commands from the downloaded repository root.

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\crew\launcher\install-desktop.ps1" -AgentSetup
node .\crew\bin\crew.js ctl status --json
node .\crew\bin\crew.js doctor --json
```

Use the URL in the installer's last line if the browser did not open. Inspect individual tools even if the doctor reports a missing optional CLI. Once setup is ready, end your reply in the original chat with **“What would you like to do?”** Wait for the user's task before selecting a project or running agents.

## Manual Windows setup

Download and extract the [latest release](https://github.com/amealf/crew/releases/latest). Install Node.js with npm and Git for Windows. Double-click **Install Crew.bat** to build the workspace and create a desktop shortcut. Node 24 is recommended. Supported versions are 20.19 or later in 20.x, 22.13 or later in 22.x, and 23.5 or later.

Open **Crew** from the desktop. The first screen checks for Claude Code (`claude`), Codex CLI (`codex`), Antigravity CLI (`agy`) and Grok CLI (`grok`). A detected version does not confirm account or model access.

1. Choose **Copy setup prompt** and paste it into an assistant that has access to this computer. **Preview or choose agents** lets you limit setup to specific tools. The prompt includes the local workspace address and, when available, the installation path.
2. Complete sign-in and permissions yourself. The **Set up manually** section links to each provider's instructions. Return to Crew and select **Recheck**. Restart Crew if a newly installed tool still cannot be found.
3. Choose a folder or finish without one. Opening an ordinary folder for meetings leaves Git untouched. Git initialization is a separate choice that creates a first commit.
4. Review the participants before saving project defaults. Crew starts with detected tools and their local default models for a new project. Saved project settings and recent meeting choices take precedence. You can reopen the wizard in **Settings → Workspace**.

## Upgrading from the command-line version

Version 2 keeps the CLI in `crew/` and the browser app in `crew-web/`. Run CLI commands from the repository root with `node crew/bin/crew.js`, or switch to the `crew` directory for the previous command layout. Stop an older Crew workspace before reopening the new version. Existing project history stays in the project folder.

## Working in Crew

Drag the small grip centered above the message field to resize it. Double-click the grip or press Enter on it to toggle the height. Use the up and down arrows to fine-tune it. Follow-up and decision drafts stay in the current tab when switching meetings. Save important decisions before reloading or closing the tab.

Use **Add to draft** on an answer or selection. If you already have a draft, choose to append or replace. **Save decision** writes it to the project's decision log. A targeted follow-up counts only the agents asked. Check incomplete replies and missing summaries before relying on a round.

The status dot opens **Connections**. It separates live workspace sync from local tool detection. **Diagnostics** shows configuration details and command examples. Press Ctrl+K to search, Ctrl+B to toggle the sidebar, Ctrl+, to open settings, or Alt+N for a new meeting.

## Models and relay roles

The default relay preset uses Claude for design and Codex for building and review, with up to two rounds and human approval. Adjust each role in Settings. Edits made when starting a relay apply only to that run. Removing the history of a relay keeps its Git branch and any remaining worktree.

| Preset | Model |
| --- | --- |
| Designer | `claude:claude-opus-5-5` |
| Builder | `codex:gpt-6.2-astra` |
| Reviewer | `codex:gpt-6.2-sol` |

To use the local CLI models, run `node crew/bin/crew.js config set --use-cli-defaults --cwd <folder>`. Check that the configured tools are installed and signed in before starting work.

## Local service and agent controls

With the service running, the default workspace is [http://127.0.0.1:4173/](http://127.0.0.1:4173/). The [agent console](http://127.0.0.1:4173/agent) accepts a URL-encoded `?cwd=` path. See the local [agent guide](http://127.0.0.1:4173/llms.txt) for the same-origin `window.crew` interface. Use the port shown by your launcher if it differs.

```powershell
# Inspect the running workspace and switch folders
node .\crew\bin\crew.js ctl status --json
node .\crew\bin\crew.js ctl open "D:\path\to\folder" --json

# Change this project's meeting participants
node .\crew\bin\crew.js ctl config --meeting claude,agy,codex --json

# These two examples send model requests
node .\crew\bin\crew.js ctl ask "Review the project structure" --cwd "D:\path\to\folder" --attach "D:\docs\spec.md" --wait --json
node .\crew\bin\crew.js ask "Compare the two implementations" --cwd "D:\path\to\folder"

# Windows startup is optional
node .\crew\bin\crew.js service status
node .\crew\bin\crew.js service install
```

## Handoff after installation

An assistant setting up Crew should report four things.

1. Whether dependencies, the build and the desktop shortcut succeeded.
2. Which tools were detected, their versions and local default models, and what still needs installation or sign-in. Give the user the relevant login command and let them complete sign-in.
3. The current meeting participants and relay roles, including how to switch to CLI defaults.
4. Which screen is open and how to choose a folder. Ask “What would you like to do?” in the original chat when ready.
