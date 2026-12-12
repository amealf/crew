import path from 'node:path';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { projectPath } from './paths.js';

export const MAX_ATTACHMENTS = 12;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const RASTER_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const RASTER_IMAGE_MIMES = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/bmp', '.bmp'],
]);

const SAFE_PREVIEW_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
};

export function inferMimeFromName(fileName, fallback = 'application/octet-stream') {
  const ext = path.extname(String(fileName ?? '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.md') return 'text/markdown';
  if (ext === '.txt' || ext === '.log') return 'text/plain';
  if (ext === '.json') return 'application/json';
  if (ext === '.yaml' || ext === '.yml') return 'application/yaml';
  if (ext === '.csv') return 'text/csv';
  return fallback || 'application/octet-stream';
}

export function safeServeMime(fileName) {
  const ext = path.extname(String(fileName ?? '')).toLowerCase();
  return SAFE_PREVIEW_MIMES[ext] ?? 'application/octet-stream';
}

export function isRasterImage({ name = '', mime = '', filePath = '' } = {}) {
  const ext = path.extname(String(name || filePath)).toLowerCase();
  if (RASTER_IMAGE_EXTS.has(ext)) return true;
  const normalizedMime = String(mime ?? '').split(';')[0].trim().toLowerCase();
  return RASTER_IMAGE_MIMES.has(normalizedMime);
}

export function formatBytes(bytes) {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function sanitizeFileName(rawName, index, mime) {
  const base = path.basename(String(rawName ?? '').replaceAll('\\', '/')).trim();
  const normalizedMime = String(mime ?? '').split(';')[0].trim().toLowerCase();
  const fallbackExt = RASTER_IMAGE_MIMES.get(normalizedMime) ?? '';
  let ext = path.extname(base).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 16);
  let stem = (ext ? base.slice(0, -ext.length) : base)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/^\.+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (!ext && fallbackExt) ext = fallbackExt;
  if (!stem) stem = fallbackExt ? `image-${index + 1}` : `file-${index + 1}`;
  return `${stem}${ext}`;
}

function decodeBase64Payload(raw) {
  if (typeof raw !== 'string') throw new Error('Attachment data must be a base64 string.');
  const trimmed = raw.trim();
  const commaIdx = trimmed.startsWith('data:') ? trimmed.indexOf(',') : -1;
  const payload = commaIdx >= 0 ? trimmed.slice(commaIdx + 1) : trimmed;
  return Buffer.from(payload, 'base64');
}

export function normalizeAttachmentInputs(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('The attachments field must be an array.');
  if (raw.length > MAX_ATTACHMENTS) {
    throw new Error(`Attach up to ${MAX_ATTACHMENTS} files or images at a time.`);
  }
  return raw.map((item, idx) => {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) throw new Error(`Enter a file path for attachment ${idx + 1}.`);
      return { path: trimmed };
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Attachment ${idx + 1} has an invalid format.`);
    }
    if (typeof item.dataBase64 === 'string') {
      return {
        name: typeof item.name === 'string' ? item.name.trim() : '',
        mime: typeof item.mime === 'string' ? item.mime.trim() : '',
        dataBase64: item.dataBase64,
      };
    }
    if (typeof item.path === 'string' && item.path.trim()) {
      return {
        path: item.path.trim(),
        ...(typeof item.name === 'string' && item.name.trim() ? { name: item.name.trim() } : {}),
      };
    }
    throw new Error(`Provide a local file path or file contents for attachment ${idx + 1}.`);
  });
}

/**
 * Persist uploaded payloads or local file paths into `<baseDir>/<relSubdir>/`.
 * External local paths (e.g. files downloaded from Google Drive) are copied in
 * so every sandboxed CLI can read them safely without polluting git status.
 */
export async function materializeAttachments({ inputs, cwd, baseDir, relSubdir }) {
  const normalized = normalizeAttachmentInputs(inputs);
  if (!normalized.length) return [];

  const targetDir = await projectPath(baseDir, relSubdir);
  await mkdir(targetDir, { recursive: true });
  const usedNames = new Set();
  const records = [];

  for (let idx = 0; idx < normalized.length; idx += 1) {
    const item = normalized[idx];
    const prefix = String(idx + 1).padStart(2, '0');

    if (item.dataBase64 !== undefined) {
      const buf = decodeBase64Payload(item.dataBase64);
      if (buf.length > MAX_ATTACHMENT_BYTES) {
        throw new Error(`${item.name || `Attachment ${idx + 1}`} exceeds the ${formatBytes(MAX_ATTACHMENT_BYTES)} file size limit.`);
      }
      const cleanName = sanitizeFileName(item.name, idx, item.mime);
      let storedName = `${prefix}-${cleanName}`;
      for (let n = 2; usedNames.has(storedName.toLowerCase()); n += 1) {
        const ext = path.extname(cleanName);
        const stem = ext ? cleanName.slice(0, -ext.length) : cleanName;
        storedName = `${prefix}-${stem}-${n}${ext}`;
      }
      usedNames.add(storedName.toLowerCase());
      const dest = await projectPath(baseDir, path.join(relSubdir, storedName));
      await writeFile(dest, buf);
      const mime = item.mime || inferMimeFromName(cleanName);
      const kind = isRasterImage({ name: cleanName, mime }) ? 'image' : 'file';
      records.push({
        name: cleanName,
        storedName,
        path: path.posix.join(relSubdir.replaceAll('\\', '/'), storedName),
        kind,
        mime,
        size: buf.length,
      });
      continue;
    }

    const resolvedSource = path.isAbsolute(item.path) ? path.resolve(item.path) : path.resolve(cwd, item.path);
    let info;
    try {
      info = await stat(resolvedSource);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Attachment not found: ${item.path}`);
      throw new Error(`Could not read attachment ${item.path}: ${error.message}`);
    }
    if (!info.isFile()) {
      throw new Error(`Choose a file to attach. This path does not point to a file: ${item.path}`);
    }
    if (info.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`${path.basename(resolvedSource)} exceeds the ${formatBytes(MAX_ATTACHMENT_BYTES)} file size limit.`);
    }

    const cleanName = sanitizeFileName(item.name || path.basename(resolvedSource), idx, '');
    let storedName = `${prefix}-${cleanName}`;
    for (let n = 2; usedNames.has(storedName.toLowerCase()); n += 1) {
      const ext = path.extname(cleanName);
      const stem = ext ? cleanName.slice(0, -ext.length) : cleanName;
      storedName = `${prefix}-${stem}-${n}${ext}`;
    }
    usedNames.add(storedName.toLowerCase());
    const dest = await projectPath(baseDir, path.join(relSubdir, storedName));
    await copyFile(resolvedSource, dest);
    const mime = inferMimeFromName(cleanName);
    const kind = isRasterImage({ name: cleanName, mime, filePath: resolvedSource }) ? 'image' : 'file';
    records.push({
      name: cleanName,
      storedName,
      path: path.posix.join(relSubdir.replaceAll('\\', '/'), storedName),
      kind,
      mime,
      size: info.size,
      sourcePath: resolvedSource,
    });
  }

  return records;
}

export function formatAttachmentsForPrompt(records, resolveDisplayPath) {
  if (!Array.isArray(records) || !records.length) return '';
  return records
    .map(item => {
      const displayPath = resolveDisplayPath ? resolveDisplayPath(item) : item.path;
      const tag = item.kind === 'image' ? 'Image' : 'File';
      return `- [${tag}] ${item.name} (${formatBytes(item.size)}) \`${displayPath}\``;
    })
    .join('\n');
}

export function collectImagePaths(records, resolveAbsPath) {
  if (!Array.isArray(records) || !records.length) return [];
  return records
    .filter(item => item.kind === 'image')
    .map(item => (resolveAbsPath ? resolveAbsPath(item) : item.path))
    .filter(Boolean);
}
