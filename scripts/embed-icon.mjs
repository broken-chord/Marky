import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const defaultExePath = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'Programs',
  'Marky',
  'Marky.exe'
);
const require = createRequire(import.meta.url);
const ResEdit = require('resedit');
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const versionTuple = String(rootPkg.version || '1.0.0')
  .split('.')
  .map((n) => Number.parseInt(n, 10) || 0)
  .concat([0, 0, 0, 0])
  .slice(0, 4);
const versionString = versionTuple.join('.');

export function embedMarkyIconAndVersion(
  exePath = defaultExePath,
  icoPath = path.join(rootDir, 'assets', 'icon.ico')
) {
  if (!fs.existsSync(exePath)) {
    throw new Error(`Executable not found: ${exePath}`);
  }
  if (!fs.existsSync(icoPath)) {
    throw new Error(`Icon file not found: ${icoPath}`);
  }

  const data = fs.readFileSync(exePath);
  const exe = ResEdit.NtExecutable.from(data);
  const res = ResEdit.NtExecutableResource.from(exe);

  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    1,
    1033,
    iconFile.icons.map((item) => item.data)
  );

  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (viList.length === 0) {
    throw new Error('VersionInfo resource missing in executable');
  }
  const vi = viList[0];
  vi.setFileVersion(versionTuple[0], versionTuple[1], versionTuple[2], versionTuple[3], 1033);
  vi.setProductVersion(versionTuple[0], versionTuple[1], versionTuple[2], versionTuple[3], 1033);
  vi.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      ProductName: 'Marky',
      FileDescription: 'Marky',
      CompanyName: 'Marky',
      OriginalFilename: 'Marky.exe',
      InternalName: 'Marky',
      FileVersion: versionString,
      ProductVersion: versionString
    }
  );
  vi.outputToResourceEntries(res.entries);

  res.outputResource(exe);
  const newBinary = Buffer.from(exe.generate());
  const tmpExe = `${exePath}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmpExe, newBinary);
    fs.renameSync(tmpExe, exePath);
  } catch (err) {
    try { fs.rmSync(tmpExe, { force: true }); } catch {}
    throw err;
  }
  return exePath;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targetExe = process.argv[2] || defaultExePath;
  embedMarkyIconAndVersion(targetExe);
  console.log('Embedded Marky icon & PE version metadata into:', targetExe);
}
