import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { embedMarkyIconAndVersion } from './embed-icon.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const defaultInstallDir = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'Programs',
  'Marky'
);
const outDirArgIdx = process.argv.indexOf('--out-dir');
const targetDir = path.resolve(
  (outDirArgIdx >= 0 && process.argv[outDirArgIdx + 1]) ||
    process.env.MARKY_INSTALL_DIR ||
    defaultInstallDir
);
const stagingDir = `${targetDir}.staging-${process.pid}`;
const backupDir = `${targetDir}.backup-${process.pid}`;

const electronVer = String(rootPkg.devDependencies?.electron || '35.1.5').replace(/^[^\d]*/, '');
const zipPath = path.join(rootDir, '.electron-cache', `electron-v${electronVer}-win32-x64.zip`);
const runtimeArgIdx = process.argv.indexOf('--runtime-dir');
const runtimeCandidates = [
  runtimeArgIdx >= 0 ? process.argv[runtimeArgIdx + 1] : null,
  process.env.MARKY_RUNTIME_DIR || null,
  path.join(rootDir, 'node_modules', 'electron', 'dist'),
  targetDir
].filter(Boolean);

function validateTargetDir(dir) {
  const parsed = path.parse(dir);
  if (!dir || dir === parsed.root) {
    throw new Error(`Refusing to package into filesystem root: ${dir}`);
  }
  const normDir = dir.toLowerCase();
  const normRoot = rootDir.toLowerCase();
  if (normDir === normRoot || normRoot.startsWith(normDir + path.sep) || normDir.startsWith(normRoot + path.sep)) {
    throw new Error(`Refusing to package inside or overlapping project directory: ${dir}`);
  }
  if (path.basename(dir).toLowerCase() !== 'marky') {
    throw new Error(`Install directory basename must be "Marky" for safety (got: ${dir})`);
  }
  if (fs.existsSync(dir)) {
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing to replace symlink or non-directory target: ${dir}`);
    }
    const entries = fs.readdirSync(dir);
    if (entries.length > 0) {
      const hasMarkyExe = fs.existsSync(path.join(dir, 'Marky.exe'));
      let hasMarkyManifest = false;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'resources', 'app', 'package.json'), 'utf8'));
        hasMarkyManifest = pkg?.name === 'marky';
      } catch {}
      if (!hasMarkyExe || !hasMarkyManifest) {
        throw new Error(`Refusing to overwrite unrelated non-empty directory (must contain both Marky.exe and marky manifest): ${dir}`);
      }
    }
  }
}

function findRuntimeBaseDir() {
  for (const dir of runtimeCandidates) {
    if (!fs.existsSync(dir)) continue;
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) continue;
    } catch { continue; }
    const hasCore = fs.existsSync(path.join(dir, 'icudtl.dat')) &&
      fs.existsSync(path.join(dir, 'v8_context_snapshot.bin')) &&
      fs.existsSync(path.join(dir, 'resources.pak'));
    const exeName = ['Marky.exe', 'Markora.exe', 'electron.exe'].find((n) => fs.existsSync(path.join(dir, n)));
    if (hasCore && exeName) {
      return { dir, exeName };
    }
  }
  return null;
}

function copyRuntimeFromDir(srcDir, exeName, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const skipResources = new Set(['app', 'app.asar', 'app.asar.unpacked', 'default_app.asar']);
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name === 'resources') {
      const srcRes = path.join(srcDir, 'resources');
      const dstRes = path.join(dstDir, 'resources');
      fs.mkdirSync(dstRes, { recursive: true });
      for (const rEntry of fs.readdirSync(srcRes, { withFileTypes: true })) {
        if (rEntry.isSymbolicLink() || skipResources.has(rEntry.name.toLowerCase())) continue;
        fs.cpSync(path.join(srcRes, rEntry.name), path.join(dstRes, rEntry.name), { recursive: true });
      }
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstName = entry.name === exeName ? 'Marky.exe' : entry.name;
    fs.cpSync(srcPath, path.join(dstDir, dstName), { recursive: true });
  }
}

function stageBuild() {
  validateTargetDir(targetDir);
  if (!fs.existsSync(path.join(rootDir, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing. Run "npm run build:renderer" first.');
  }

  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });

  console.log('1. Staging Electron runtime into:', stagingDir);
  if (fs.existsSync(zipPath)) {
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${stagingDir.replace(/'/g, "''")}' -Force`
    ], { stdio: 'inherit' });
    const electronExe = path.join(stagingDir, 'electron.exe');
    if (fs.existsSync(electronExe)) {
      fs.renameSync(electronExe, path.join(stagingDir, 'Marky.exe'));
    }
    for (const obsolete of ['default_app.asar', 'app.asar', 'app.asar.unpacked']) {
      fs.rmSync(path.join(stagingDir, 'resources', obsolete), { recursive: true, force: true });
    }
  } else {
    const base = findRuntimeBaseDir();
    if (!base) {
      throw new Error(`Missing Electron runtime zip (${zipPath}) and no existing Electron runtime directory found.`);
    }
    console.log(`   Reusing local Electron runtime from ${base.dir} (${base.exeName})`);
    copyRuntimeFromDir(base.dir, base.exeName, stagingDir);
  }

  console.log('2. Copying Marky application payload...');
  const appDir = path.join(stagingDir, 'resources', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.cpSync(path.join(rootDir, 'dist'), path.join(appDir, 'dist'), { recursive: true });
  fs.cpSync(path.join(rootDir, 'electron'), path.join(appDir, 'electron'), { recursive: true });
  fs.cpSync(path.join(rootDir, 'assets'), path.join(appDir, 'assets'), { recursive: true });
  if (fs.existsSync(path.join(rootDir, 'docs'))) {
    fs.cpSync(path.join(rootDir, 'docs'), path.join(appDir, 'docs'), { recursive: true });
  }

  const prodPkg = {
    name: 'marky',
    productName: 'Marky',
    version: rootPkg.version || '1.0.0',
    description: rootPkg.description || 'Typora-style local multi-window WYSIWYG Markdown editor',
    main: 'electron/main.cjs'
  };
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(prodPkg, null, 2), 'utf8');

  const stagedExe = path.join(stagingDir, 'Marky.exe');
  console.log('3. Embedding Marky icon and PE version metadata...');
  embedMarkyIconAndVersion(stagedExe, path.join(rootDir, 'assets', 'icon.ico'));

  // Validate staged build before touching targetDir
  for (const required of [
    stagedExe,
    path.join(appDir, 'dist', 'index.html'),
    path.join(appDir, 'electron', 'main.cjs'),
    path.join(appDir, 'electron', 'preload.cjs'),
    path.join(appDir, 'electron', 'appMeta.cjs'),
    path.join(appDir, 'electron', 'migration.cjs'),
    path.join(appDir, 'assets', 'icon.ico'),
    path.join(appDir, 'docs', 'Marky使用说明.md')
  ]) {
    if (!fs.existsSync(required)) {
      throw new Error(`Staged build verification failed, missing: ${required}`);
    }
  }

  console.log('4. Installing staged Marky build into:', targetDir);
  let movedOldToBackup = false;
  try {
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupDir);
      movedOldToBackup = true;
    }
    fs.renameSync(stagingDir, targetDir);
    if (movedOldToBackup) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch (cleanupErr) {
        console.warn('Warning: could not remove backup directory:', backupDir, cleanupErr.message);
      }
    }
  } catch (err) {
    if (movedOldToBackup && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      try { fs.renameSync(backupDir, targetDir); } catch (rbErr) {
        console.error('Rollback warning:', rbErr.message);
      }
    }
    throw err;
  }

  console.log('Done! Packaged Marky cleanly at:', path.join(targetDir, 'Marky.exe'));
}

try {
  stageBuild();
} catch (err) {
  try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
  console.error('Marky packaging failed:', err.message);
  process.exit(1);
}
