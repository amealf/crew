# Using Crew with a local assistant

Read [README.md](README.md) first. Crew has a Node backend in `crew/` and a browser app in `crew-web/`. These instructions apply when the user asks you to install or operate Crew.

## Install and open on Windows

1. If you received only a URL and the user's intent is unclear, confirm they want a local installation. When they ask you to install Crew, use the local Windows terminal and browser. A remote sandbox cannot open the user's desktop. If you lack local access, give the manual setup path in the README.
2. Reuse the downloaded copy if available. Otherwise clone `https://github.com/amealf/crew.git` into a new, permanent user-writable folder, or download and extract the latest source ZIP. Keep both packages together. Never overwrite an existing checkout or work in a temporary extraction folder.
3. Check Node, npm and Git. Use official installers for missing prerequisites with the user's permission. From the folder containing this file run the following commands in PowerShell. Stop and report a failed installer before proceeding.

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\crew\launcher\install-desktop.ps1" -AgentSetup
node .\crew\bin\crew.js ctl status --json
node .\crew\bin\crew.js doctor --json
```

4. The installer creates the desktop shortcut and opens a browser. Its last line gives the actual loopback URL and the installed tools. Use that URL if opening failed. Read the individual doctor results even if a provider is missing. Keep credentials and local tokens private. Skip live model checks, project changes and Windows startup registration during setup.
5. One supported CLI is enough. Preserve existing settings. If none are detected, ask which tool to set up, use its official guide in **Setup Wizard**, then let the user complete sign-in or permissions. Provide the relevant login command if required. Never sign in for the user. Recheck detection. To reopen the correct screen from the repository root, run `node .\crew\launcher\launch-ui.mjs --new-task`. A detected executable alone cannot verify account access.
6. Once **New Meeting** is open, briefly cover the four handoff points in the README. End your response in the **original chat** with **“What would you like to do?”** Wait for the answer. Never send a sample question.

## Carry out the user's task

- Confirm the running workspace with `node .\crew\bin\crew.js ctl status --json`. Use the folder the user identifies. If it is unclear, ask where to work or offer a new empty folder for a general discussion. Keep the Crew installation separate.
- For review or discussion, participants read the project. Crew stores its own history in the chosen folder. Use `node .\crew\bin\crew.js ctl ask "<question>" --cwd "<folder>" --wait --json` after the user requests work. Pass `--with codex` or another supported tool to limit participants. Check each reply and the summary for errors. A meeting started this way appears in the workspace.
- Prefer `ctl open`, `ctl config`, `ctl decide`, `ctl approve` and `ctl revise` when appropriate. Use approvals and save decisions only as directed. If the UI is offline, `config --cwd <folder>` and `ask --cwd <folder>` also work from the CLI.
- Meetings support ordinary folders, including paths with spaces. Code relays require a Git repository root. During an active relay, monitor progress and convey the user's review decisions. Leave file edits to the relay.
- For browser control, use `/agent` with an optional URL-encoded `?cwd=` on the reported origin. See `/llms.txt` and the same-origin `window.crew` interface. In the main workspace, enter a folder path and press Enter to avoid the native folder picker.
