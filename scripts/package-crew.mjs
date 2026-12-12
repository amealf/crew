// From any folder, run node <repo>/scripts/package-crew.mjs [--check].
// Only the files and source directories listed here can enter a snapshot.
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const root = path.dirname(path.dirname(script));
const files = [
  '.gitignore', 'README.md', 'AGENTS.md', 'Install Crew.bat', 'scripts/package-crew.mjs',
  'crew/package.json', 'crew/package-lock.json', 'crew/bin/crew.js',
  'crew/launcher/crew-icon.ico', 'crew/launcher/install-desktop.ps1',
  'crew/launcher/launch-crew-ui.vbs', 'crew/launcher/launch-crew-service.vbs', 'crew/launcher/launch-ui.mjs',
  'crew/scripts/verify-live.js', 'crew/scripts/verify-pilot.js', 'crew/scripts/verify-resume.js',
  'crew/test/fixtures/vision.png', 'crew/test/fixtures/worker.cjs',
  'crew-web/package.json', 'crew-web/package-lock.json', 'crew-web/index.html',
  'crew-web/tsconfig.json', 'crew-web/vite.config.ts', 'crew-web/LICENSE', 'crew-web/NOTICE.md',
  'crew-web/public/favicon.ico', 'crew-web/public/favicon.svg',
];

// Do not recurse into unknown directories, even inside src or test.
const sources = [
  ...['crew/src', 'crew/src/adapters', 'crew/src/ui'].map(dir => [dir, /^[\w-]+\.js$/]),
  ['crew/test', /^[\w-]+\.test\.js$/],
  ['crew/prompts', /^[\w-]+\.md$/],
  ...[
    'crew-web/src', 'crew-web/src/i18n', 'crew-web/src/lib', 'crew-web/src/runtime',
    'crew-web/src/shims', 'crew-web/src/types',
    ...['agent', 'common', 'create', 'layout', 'meeting', 'onboarding', 'project', 'relay', 'settings', 'ui']
      .map(name => `crew-web/src/components/${name}`),
  ].map(dir => [dir, /^[\w-]+(?:\.d)?\.(?:tsx?|css)$/]),
];

// Report the file and category only. Never echo credentials into the build log.
const checks = [
  ['local path', /(?:^|[\s"'(=])(?:[a-z]:\/(?!Windows\b|path\/to\/|docs\/spec\.md\b|my-project\b|proj\b)|\/(?:Users|home)\/[^/\s]+\/)/im],
  ['personal email', /\b[\w.%+-]+@(?!(?:example\.com|example\.invalid)\b)[\w.-]+\.[a-z]{2,}\b/i],
  ['private key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['credential', /\b(?:sk-[\w-]{24,}|gh[pousr]_\w{30,}|github_pat_\w{30,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/],
  ['literal secret', /(?:api[_-]?key|access[_-]?token|password|secret)["']?\s*[:=]\s*["'][\w.+/=-]{32,}["']/i],
  ['URL credentials', /https?:\/\/[^\s/@]+:[^\s/@]+@|[?&](?:token|key|secret)=[\w.-]{16,}/i],
];

async function requireDirectory(dir) {
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Expected a regular directory: ${dir}`);
}

async function collect() {
  const paths = [...files];
  const dirs = new Set([...files.map(file => path.posix.dirname(file)), ...sources.map(([dir]) => dir)]);
  // Iterating a Set also visits each added parent, stopping at the repository root.
  for (const dir of dirs) dirs.add(path.posix.dirname(dir));
  for (const dir of [...dirs].sort()) await requireDirectory(path.join(root, dir));
  for (const [dir, pattern] of sources) {
    const names = (await readdir(path.join(root, dir))).filter(name => pattern.test(name));
    if (!names.length) throw new Error(`Missing source files in ${dir}`);
    for (const name of names) paths.push(`${dir}/${name}`);
  }

  // Scan before creating any output, then write exactly the bytes we inspected.
  const snapshot = new Map();
  const issues = [];
  for (const relative of paths.sort()) {
    const source = path.join(root, relative);
    const info = await lstat(source).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!info?.isFile()) {
      issues.push(`${relative} (missing or not a regular file)`);
      continue;
    }
    const data = await readFile(source);
    if (!/\.(?:ico|png)$/i.test(relative)) {
      const text = data.toString('utf8').replace(/\\+/g, '/');
      for (const [label, pattern] of checks) {
        if (pattern.test(text)) issues.push(`${relative} (${label})`);
      }
    }
    snapshot.set(relative, data);
  }
  if (issues.length) throw new Error(`Review before packaging:\n${issues.join('\n')}`);
  return snapshot;
}

async function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== '--check')) {
    throw new Error('Usage: node scripts/package-crew.mjs [--check]');
  }
  const snapshot = await collect();
  if (args[0] === '--check') {
    console.log(`Preflight passed for ${snapshot.size} files.`);
    return;
  }
  const output = path.join(root, 'output');
  await mkdir(output, { recursive: true });
  await requireDirectory(output);
  const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const destination = path.join(output, `crew-source-${timestamp}Z`);
  await mkdir(destination); // An existing snapshot must never be reused.
  for (const [relative, data] of snapshot) {
    const target = path.join(destination, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data, { flag: 'wx' });
  }
  console.log(`Created a source snapshot with ${snapshot.size} files.\n${destination}`);
}

if (process.argv[1] && path.relative(script, process.argv[1]) === '') {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
