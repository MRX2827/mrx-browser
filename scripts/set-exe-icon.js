#!/usr/bin/env node
/**
 * Вшивает иконку и сведения о программе в Electron.exe (без wine — через resedit).
 *   node scripts/set-exe-icon.js dist/win-unpacked/Electron.exe build/electron.ico 1.3.1
 */
const fs = require('fs');
(async () => {
  const ResEdit = await import('resedit');
  const PELibrary = await import('pe-library');
  const [exePath, icoPath, version = '1.0.0'] = process.argv.slice(2);
  const exe = PELibrary.NtExecutable.from(fs.readFileSync(exePath));
  const res = PELibrary.NtExecutableResource.from(exe);
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));

  // заменить главную группу иконок (id берём из существующей, обычно 1)
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const gid = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries, gid, lang, iconFile.icons.map((i) => i.data));

  // сведения о файле (видны в «Свойствах» и Диспетчере задач)
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (vi) {
    const [a, b, c] = version.split('.').map(Number);
    vi.setFileVersion(a, b, c, 0, 1033);
    vi.setProductVersion(a, b, c, 0, 1033);
    vi.setStringValues({ lang: 1033, codepage: 1200 }, {
      ProductName: 'MRX Browser', FileDescription: 'MRX Browser',
      CompanyName: 'MRX', OriginalFilename: 'MRX.exe', InternalName: 'MRX'
    });
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`✔ Иконка вшита в ${exePath} (группа ${gid})`);
})().catch((e) => { console.error('✖', e.message); process.exit(1); });
