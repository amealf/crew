import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createStateStore } from '../src/ui/state-store.js';

const crewRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const crewBin = path.join(crewRoot, 'bin', 'crew.js');
const distIndex = path.join(crewRoot, '..', 'crew-web', 'dist', 'index.html');
const cliArgs = new Set(process.argv.slice(2));
const noOpen =
  process.env.CREW_LAUNCHER_NO_OPEN === '1' ||
  cliArgs.has('--no-open') ||
  cliArgs.has('--service');
const isServiceMode = cliArgs.has('--service');
const newTask = cliArgs.has('--new-task') && !isServiceMode;
const supportedTools = new Set(['claude', 'codex', 'agy', 'grok']);

async function isHealthy(info) {
  if (!info || !Number.isInteger(info.port) || !Number.isInteger(info.pid)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), newTask ? 2000 : 400);
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/api/health`, { signal: controller.signal, redirect: 'error' });
    if (!res.ok) return false;
    const data = await res.json();
    return data?.ok === true && data?.app === 'crew-ui' && data?.pid === info.pid;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function cleanOriginUrl(info) {
  return `http://127.0.0.1:${info.port}/`;
}

async function detectInstalledTools(info) {
  // Send the local token only to the loopback service verified by isHealthy.
  const origin = cleanOriginUrl(info);
  try {
    const stored = new URL(info.url);
    const token = stored.searchParams.get('token');
    if (!token || stored.origin !== new URL(origin).origin) throw new Error();
    const res = await fetch(new URL('/api/env?refresh=1', origin), {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error();
    const { tools } = await res.json();
    if (!Array.isArray(tools)) throw new Error();
    return [...new Set(tools.filter(t => t?.installed === true && supportedTools.has(t.tool)).map(t => t.tool))];
  } catch {
    throw new Error('Crew started but could not check installed tools. Restart the workbench and run setup again.');
  }
}

async function openBrowser(url) {
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], { detached: true, stdio: 'ignore', windowsHide: true });
  await once(child, 'spawn');
  child.unref();
}

async function finishLaunch(info, reused) {
  if (isServiceMode) return;
  const { pid, port } = info;
  const origin = cleanOriginUrl(info);
  if (newTask) {
    const installed = await detectInstalledTools(info);
    const url = origin + (installed.length ? '?new=meeting' : '?setup=agents');
    console.log(JSON.stringify({ url, pid, port, reused, installed, signIn: 'unverified' }));
    if (!noOpen) await openBrowser(url);
  } else if (noOpen) {
    console.log(JSON.stringify({ reused, pid, port, url: origin }));
  } else {
    await openBrowser(origin);
  }
}

async function showPopup(title, message) {
  if (noOpen || process.platform !== 'win32') return;
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    `$title = [Environment]::GetEnvironmentVariable('CREW_POPUP_TITLE')`,
    `$msg = [Environment]::GetEnvironmentVariable('CREW_POPUP_MSG')`,
    '[System.Windows.Forms.MessageBox]::Show($msg, $title, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  await new Promise(resolve => {
    const p = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-EncodedCommand', encoded], {
      env: { ...process.env, CREW_POPUP_TITLE: title, CREW_POPUP_MSG: message },
      stdio: 'ignore',
      windowsHide: true,
    });
    p.once('close', resolve);
    p.once('error', resolve);
  });
}

async function main() {
  const store = createStateStore();
  try {
    const existing = await store.readInstance();
    if (existing && await isHealthy(existing)) {
      await finishLaunch(existing, true);
      return;
    }
    if (existing) {
      await store.clearInstance(existing.pid).catch(() => {});
    }

    try {
      await access(distIndex);
    } catch {
      throw new Error('The workspace build is missing. Run Install Crew.bat in the co-work folder.');
    }

    const child = spawn(process.execPath, [crewBin, 'ui', '--launcher', '--no-open'], {
      cwd: crewRoot,
      env: process.env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    await once(child, 'spawn');
    child.unref();

    const deadline = Date.now() + 12_000;
    let started = null;
    while (Date.now() < deadline) {
      const candidate = await store.readInstance();
      if (candidate && candidate.pid === child.pid && await isHealthy(candidate)) {
        started = candidate;
        break;
      }
      await delay(60);
    }

    if (!started) {
      throw new Error('Crew timed out while starting. Run node crew/bin/crew.js ui --launcher --no-open from the co-work folder for details.');
    }

    await finishLaunch(started, false);
  } catch (error) {
    await mkdir(store.stateDir, { recursive: true }).catch(() => {});
    await appendFile(
      path.join(store.stateDir, 'ui-launcher.log'),
      `[${new Date().toISOString()}] ${error?.stack || error?.message || error}\n`,
      'utf8',
    ).catch(() => {});
    if (noOpen || newTask) {
      console.error(error?.message || error);
    } else {
      await showPopup('Could not start Crew', error?.message || String(error));
    }
    process.exitCode = 1;
  }
}

await main();
