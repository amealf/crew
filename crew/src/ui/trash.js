import os from 'node:os';
import path from 'node:path';
import { mkdir, realpath, rename } from 'node:fs/promises';
import { execute } from '../adapters/process.js';

async function moveIntoDir(resolved, trashRoot, name) {
  await mkdir(trashRoot, { recursive: true });
  const dest = path.join(trashRoot, name);
  try {
    await rename(resolved, dest);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    throw new Error('The trash folder must be on the same drive. The original record was kept.');
  }
  return dest;
}

export async function moveToTrash(targetPath) {
  const resolved = await realpath(targetPath).catch(() => path.resolve(targetPath));
  const envTrash = process.env.CREW_TRASH_DIR?.trim();
  if (envTrash) {
    const dest = await moveIntoDir(
      resolved,
      path.resolve(envTrash),
      `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${path.basename(resolved)}`,
    );
    return { method: 'dir', destination: dest };
  }

  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName Microsoft.VisualBasic',
      '$target = [Environment]::GetEnvironmentVariable("CREW_TRASH_TARGET")',
      'if (-not $target) { throw "Missing target path." }',
      '[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($target, "OnlyErrorDialogs", "SendToRecycleBin")',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const res = await execute(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-EncodedCommand', encoded],
      { env: { ...process.env, CREW_TRASH_TARGET: resolved }, timeoutMs: 30_000 },
    );
    if (res.exitCode !== 0) {
      throw new Error(res.stderr.trim() || res.error || 'Could not move the record to the Recycle Bin.');
    }
    return { method: 'recycle-bin' };
  }

  const dest = await moveIntoDir(
    resolved,
    path.join(os.tmpdir(), 'crew-trash'),
    `${Date.now()}-${path.basename(resolved)}`,
  );
  return { method: 'tmpdir', destination: dest };
}
