import path from 'node:path';
import { access, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execute } from '../adapters/process.js';

const CREW_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const LAUNCHER_DIR = path.join(CREW_ROOT, 'launcher');
const SERVICE_VBS = path.join(LAUNCHER_DIR, 'launch-crew-service.vbs');
const ICON_PATH = path.join(LAUNCHER_DIR, 'crew-icon.ico');
const SHORTCUT_NAME = 'crew-workbench-service.lnk';

export function getStartupShortcutPath(env = process.env) {
  if (process.platform !== 'win32') return null;
  const appData = env.APPDATA;
  if (!appData) return null;
  return path.join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    SHORTCUT_NAME,
  );
}

export async function getAutoStartStatus(options = {}) {
  const shortcutPath = options.shortcutPath ?? getStartupShortcutPath(options.env);
  if (process.platform !== 'win32' || !shortcutPath) {
    return {
      supported: false,
      enabled: false,
      method: 'unsupported',
      shortcutPath: null,
    };
  }
  let enabled = false;
  try {
    await access(shortcutPath);
    enabled = true;
  } catch {
    enabled = false;
  }
  return {
    supported: true,
    enabled,
    method: 'windows-startup-shortcut',
    shortcutPath,
  };
}

export async function setAutoStartEnabled(enabled, options = {}) {
  const shortcutPath = options.shortcutPath ?? getStartupShortcutPath(options.env);
  if (process.platform !== 'win32' || !shortcutPath) {
    throw new Error('Automatic startup is only available on Windows.');
  }

  if (!enabled) {
    try {
      await unlink(shortcutPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return getAutoStartStatus({ shortcutPath });
  }

  const wscriptExe = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'wscript.exe');
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$shortcutPath = [Environment]::GetEnvironmentVariable("CREW_AUTOSTART_LNK")',
    '$targetPath = [Environment]::GetEnvironmentVariable("CREW_AUTOSTART_TARGET")',
    '$vbsPath = [Environment]::GetEnvironmentVariable("CREW_AUTOSTART_VBS")',
    '$workDir = [Environment]::GetEnvironmentVariable("CREW_AUTOSTART_CWD")',
    '$iconPath = [Environment]::GetEnvironmentVariable("CREW_AUTOSTART_ICON")',
    '$dir = Split-Path -Parent $shortcutPath',
    'if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }',
    '$wsh = New-Object -ComObject WScript.Shell',
    '$shortcut = $wsh.CreateShortcut($shortcutPath)',
    '$shortcut.TargetPath = $targetPath',
    '$shortcut.Arguments = "`"$vbsPath`""',
    '$shortcut.WorkingDirectory = $workDir',
    '$shortcut.Description = "Start crew local workbench service silently at login"',
    'if ($iconPath -and (Test-Path -LiteralPath $iconPath)) { $shortcut.IconLocation = "$iconPath,0" }',
    '$shortcut.Save()',
  ].join('\n');

  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const res = await execute(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    {
      cwd: CREW_ROOT,
      timeoutMs: 20_000,
      env: {
        ...process.env,
        CREW_AUTOSTART_LNK: shortcutPath,
        CREW_AUTOSTART_TARGET: wscriptExe,
        CREW_AUTOSTART_VBS: options.vbsPath ?? SERVICE_VBS,
        CREW_AUTOSTART_CWD: CREW_ROOT,
        CREW_AUTOSTART_ICON: ICON_PATH,
      },
    },
  );
  if (res.exitCode !== 0) {
    throw new Error(`Could not configure automatic startup. ${res.stderr.trim() || res.error || 'Unknown error'}`);
  }
  return getAutoStartStatus({ shortcutPath });
}
