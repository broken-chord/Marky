// Safe, non-destructive, idempotent user-data migration from legacy Markora -> Marky.
// Copies only app-owned files (preferences.json, draftsRecover/, temp-assets/),
// skips Chromium caches, rejects symlinks/junctions, and keeps the legacy folder intact.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MARKER_FILE = '.migrated-from-markora.json';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isRealDirectory(dirPath) {
  try {
    const st = fs.lstatSync(dirPath);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function isRealFile(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function deduplicatePaths(list, localPathFn, max = 15) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!localPathFn(item)) continue;
    const key = path.resolve(item).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

const MAX_MIGRATE_FILE_BYTES = 25 * 1024 * 1024;

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replacePathVariants(text, fromPath, toPath) {
  if (!fromPath || !toPath || fromPath === toPath) return text;
  const fwdOld = fromPath.replace(/\\/g, '/');
  const fwdNew = toPath.replace(/\\/g, '/');
  const pairs = [
    [fromPath, toPath],
    [fwdOld, fwdNew],
    [encodeURIComponent(fromPath), encodeURIComponent(toPath)],
    [encodeURIComponent(fwdOld), encodeURIComponent(fwdNew)]
  ];
  let out = text.replace(/markora-local:\/\//gi, 'marky-local://');
  for (const [oldStr, newStr] of pairs) {
    if (oldStr && oldStr !== newStr) {
      out = out.replace(new RegExp(escapeRegExp(oldStr), 'gi'), () => newStr);
    }
  }
  return out;
}

function copyDirectoryFilesNonDestructive(
  srcDir,
  dstDir,
  { remapAssetMap = null, remapTempAssetsFrom = null, remapTempAssetsTo = null } = {}
) {
  let copied = 0;
  let skipped = 0;
  let hadError = false;
  const pathMap = new Map();

  if (!fs.existsSync(srcDir)) return { copied, skipped, hadError, pathMap };
  if (!isRealDirectory(srcDir)) return { copied, skipped, hadError: true, pathMap };

  if (fs.existsSync(dstDir) && !isRealDirectory(dstDir)) {
    return { copied, skipped, hadError: true, pathMap };
  }
  fs.mkdirSync(dstDir, { recursive: true });
  if (!isRealDirectory(dstDir)) return { copied, skipped, hadError: true, pathMap };

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const srcFile = path.join(srcDir, entry.name);
    if (!isRealFile(srcFile)) continue;

    try {
      if (fs.lstatSync(srcFile).size > MAX_MIGRATE_FILE_BYTES) {
        skipped++;
        continue;
      }
      let data = fs.readFileSync(srcFile);
      if (entry.name.endsWith('.json') && (remapAssetMap?.size || (remapTempAssetsFrom && remapTempAssetsTo))) {
        try {
          const parsed = JSON.parse(data.toString('utf8'));
          if (parsed && typeof parsed.content === 'string') {
            let nextContent = parsed.content;
            // Remap exact collided/copied asset filenames first so renamed assets resolve accurately
            if (remapAssetMap) {
              for (const [oldAssetPath, newAssetPath] of remapAssetMap.entries()) {
                nextContent = replacePathVariants(nextContent, oldAssetPath, newAssetPath);
              }
            }
            if (remapTempAssetsFrom && remapTempAssetsTo) {
              nextContent = replacePathVariants(nextContent, remapTempAssetsFrom, remapTempAssetsTo);
            }
            if (nextContent !== parsed.content) {
              parsed.content = nextContent;
              data = Buffer.from(JSON.stringify(parsed, null, 2), 'utf8');
            }
          }
        } catch {
          // Leave malformed JSON drafts untouched as raw bytes
        }
      }

      const dataHash = sha256(data);
      let dstFile = path.join(dstDir, entry.name);
      if (fs.existsSync(dstFile)) {
        if (!isRealFile(dstFile)) {
          hadError = true;
          continue;
        }
        if (sha256(fs.readFileSync(dstFile)) === dataHash) {
          pathMap.set(srcFile, dstFile);
          skipped++;
          continue;
        }
        const parsed = path.parse(entry.name);
        const digest = dataHash.slice(0, 8);
        let candidate = path.join(dstDir, `${parsed.name}.from-markora-${digest}${parsed.ext}`);
        let matchedExisting = false;
        for (let attempt = 0; fs.existsSync(candidate); attempt++) {
          if (!isRealFile(candidate)) {
            hadError = true;
            candidate = null;
            break;
          }
          if (sha256(fs.readFileSync(candidate)) === dataHash) {
            pathMap.set(srcFile, candidate);
            skipped++;
            matchedExisting = true;
            break;
          }
          candidate = path.join(dstDir, `${parsed.name}.from-markora-${digest}-${attempt + 2}${parsed.ext}`);
        }
        if (matchedExisting || !candidate) continue;
        dstFile = candidate;
      }
      fs.writeFileSync(dstFile, data, { flag: 'wx' });
      pathMap.set(srcFile, dstFile);
      copied++;
    } catch (err) {
      console.warn(`[Marky migration] Failed copying ${entry.name}:`, err.message);
      hadError = true;
    }
  }
  return { copied, skipped, hadError, pathMap };
}

function migrateLegacyProfile({
  legacyDir,
  targetDir,
  defaultPrefs,
  validPrefs,
  localPath,
  atomicWrite
}) {
  const result = { migrated: false, reason: 'none', prefsMigrated: false, drafts: 0, assets: 0, hadError: false };
  try {
    if (!legacyDir || !targetDir || path.resolve(legacyDir).toLowerCase() === path.resolve(targetDir).toLowerCase()) {
      return result;
    }
    if (!fs.existsSync(legacyDir)) return result;
    if (!isRealDirectory(legacyDir)) {
      result.hadError = true;
      result.reason = 'invalid-legacy-dir';
      return result;
    }

    if (fs.existsSync(targetDir) && !isRealDirectory(targetDir)) {
      result.hadError = true;
      result.reason = 'invalid-target-dir';
      return result;
    }
    fs.mkdirSync(targetDir, { recursive: true });
    if (!isRealDirectory(targetDir)) {
      result.hadError = true;
      result.reason = 'invalid-target-dir';
      return result;
    }

    const markerPath = path.join(targetDir, MARKER_FILE);
    if (isRealFile(markerPath)) {
      result.reason = 'already-migrated';
      return result;
    }

    let hadError = false;

    // 1. Migrate preferences.json (preserving recentFiles & never overwriting existing Marky settings)
    const legacyPrefsPath = path.join(legacyDir, 'preferences.json');
    const targetPrefsPath = path.join(targetDir, 'preferences.json');
    if (fs.existsSync(legacyPrefsPath)) {
      if (!isRealFile(legacyPrefsPath)) {
        hadError = true;
      } else {
        try {
          const legacyRaw = JSON.parse(fs.readFileSync(legacyPrefsPath, 'utf8'));
          if (!legacyRaw || typeof legacyRaw !== 'object' || Array.isArray(legacyRaw)) {
            throw new Error('Legacy preferences root is not an object');
          }
          const legacyValid = validPrefs(legacyRaw);
          const legacyRecent = deduplicatePaths(legacyRaw.recentFiles, localPath, 15);

          if (!fs.existsSync(targetPrefsPath)) {
            const merged = {
              ...defaultPrefs,
              ...legacyValid,
              recentFiles: legacyRecent
            };
            atomicWrite(targetPrefsPath, JSON.stringify(merged, null, 2));
            result.prefsMigrated = true;
          } else if (isRealFile(targetPrefsPath)) {
            const currentRaw = JSON.parse(fs.readFileSync(targetPrefsPath, 'utf8'));
            const mergedRecent = deduplicatePaths(
              [...(Array.isArray(currentRaw?.recentFiles) ? currentRaw.recentFiles : []), ...legacyRecent],
              localPath,
              15
            );
            const merged = {
              ...defaultPrefs,
              ...legacyValid,
              ...validPrefs(currentRaw),
              recentFiles: mergedRecent
            };
            atomicWrite(targetPrefsPath, JSON.stringify(merged, null, 2));
            result.prefsMigrated = true;
          } else {
            hadError = true;
          }
        } catch (err) {
          console.warn('[Marky migration] Legacy preferences unreadable, preserving defaults:', err.message);
          hadError = true;
        }
      }
    }

    // 2. Copy temp-assets non-destructively and capture exact src->dst filename map
    const oldAssetsDir = path.join(legacyDir, 'temp-assets');
    const newAssetsDir = path.join(targetDir, 'temp-assets');
    const assetRes = copyDirectoryFilesNonDestructive(oldAssetsDir, newAssetsDir);
    result.assets = assetRes.copied;
    if (assetRes.hadError) hadError = true;

    // 3. Copy draftsRecover non-destructively (remapping exact collided asset paths + temp-assets dir)
    const oldDraftsDir = path.join(legacyDir, 'draftsRecover');
    const newDraftsDir = path.join(targetDir, 'draftsRecover');
    const draftRes = copyDirectoryFilesNonDestructive(oldDraftsDir, newDraftsDir, {
      remapAssetMap: assetRes.pathMap,
      remapTempAssetsFrom: oldAssetsDir,
      remapTempAssetsTo: newAssetsDir
    });
    result.drafts = draftRes.copied;
    if (draftRes.hadError) hadError = true;

    result.hadError = hadError;
    if (hadError) {
      result.reason = 'partial-failure';
      return result;
    }

    // 4. Write completion marker atomically ONLY when every migration step succeeded cleanly
    atomicWrite(markerPath, JSON.stringify({
      version: 1,
      migratedAt: new Date().toISOString(),
      from: legacyDir,
      prefsMigrated: result.prefsMigrated,
      assetsCopied: result.assets,
      draftsCopied: result.drafts
    }, null, 2));

    result.migrated = true;
    result.reason = 'ok';
  } catch (err) {
    console.warn('[Marky migration] Non-fatal migration error:', err.message);
    result.hadError = true;
    result.reason = err.message;
  }
  return result;
}

module.exports = {
  migrateLegacyProfile,
  MARKER_FILE
};
