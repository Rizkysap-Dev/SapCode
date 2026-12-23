import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.error('package-mac.mjs can only build .app/.dmg bundles on macOS (darwin).');
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const pkgJson = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'));
const version = typeof pkgJson.version === 'string' && pkgJson.version.length > 0 ? pkgJson.version : '0.2.1';
const arch = process.arch;
const signingIdentity = process.env.APPLE_SIGNING_IDENTITY?.trim() || '';
const keychainProfile = process.env.APPLE_KEYCHAIN_PROFILE?.trim() || '';
const appleId = process.env.APPLE_ID?.trim() || '';
const appleAppPassword = process.env.APPLE_APP_PASSWORD?.trim() || '';
const appleTeamId = process.env.APPLE_TEAM_ID?.trim() || '';
const entitlementsPath = path.join(desktopRoot, 'assets', 'entitlements.mac.plist');

const electronApp = path.join(desktopRoot, 'node_modules/electron/dist/Electron.app');
const distDir = path.join(desktopRoot, 'dist');
const assetsDir = path.join(desktopRoot, 'assets');
const icnsPath = path.join(assetsDir, 'icon.icns');
const pngPath = path.join(assetsDir, 'icon.png');
const coreDaemonDist = path.join(repoRoot, 'packages/core/dist/daemon.js');
const ptyHostBin = path.join(repoRoot, 'native/pty-host/target/release/sapcode-pty-host');

for (const required of [electronApp, path.join(distDir, 'main/index.js'), path.join(distDir, 'preload/index.js'), path.join(distDir, 'renderer/index.html'), coreDaemonDist, ptyHostBin]) {
  if (!fs.existsSync(required)) {
    console.error(`Missing required build artifact: ${required}\nRun \`pnpm build && pnpm build:rust\` before packaging.`);
    process.exit(1);
  }
}

if (!fs.existsSync(icnsPath)) {
  execFileSync(process.execPath, [path.join(__dirname, 'generate-icon.mjs')], { stdio: 'inherit' });
}

const releaseDir = path.join(desktopRoot, 'release');
const appOutPath = path.join(releaseDir, 'SapCode.app');
const dmgOutPath = path.join(releaseDir, `SapCode-${version}-${arch}.dmg`);
const dmgStageDir = path.join(releaseDir, '.dmg-stage');
const checksumsPath = path.join(releaseDir, 'SHA256SUMS.txt');

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

console.log('1/6 Copying Electron.app shell...');
execFileSync('cp', ['-R', electronApp, appOutPath]);

const contentsDir = path.join(appOutPath, 'Contents');
const resourcesDir = path.join(contentsDir, 'Resources');
const macOsDir = path.join(contentsDir, 'MacOS');

fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });
fs.rmSync(path.join(resourcesDir, 'electron.icns'), { force: true });
fs.copyFileSync(icnsPath, path.join(resourcesDir, 'icon.icns'));

console.log('2/6 Staging SapCode desktop app bundle...');
const appBundleDir = path.join(resourcesDir, 'app');
fs.mkdirSync(path.join(appBundleDir, 'assets'), { recursive: true });
fs.writeFileSync(
  path.join(appBundleDir, 'package.json'),
  JSON.stringify(
    {
      name: '@sapcode/desktop',
      version,
      private: true,
      type: 'module',
      license: 'Apache-2.0',
      main: './dist/main/index.js',
    },
    null,
    2,
  ) + '\n',
  'utf8',
);
execFileSync('cp', ['-R', distDir, path.join(appBundleDir, 'dist')]);
fs.copyFileSync(pngPath, path.join(appBundleDir, 'assets/icon.png'));

console.log('3/6 Deploying standalone Core daemon & workspace packages...');
const coreRuntimeDir = path.join(resourcesDir, 'core-runtime');
try {
  execFileSync('pnpm', ['--filter', '@sapcode/core', 'deploy', '--prod', '--legacy', coreRuntimeDir], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
} catch {
  execFileSync('pnpm', ['--filter', '@sapcode/core', 'deploy', '--prod', coreRuntimeDir], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
}

for (const checkFile of [
  path.join(coreRuntimeDir, 'dist/daemon.js'),
  path.join(coreRuntimeDir, 'node_modules/@sapcode/storage/dist/worker.js'),
]) {
  if (!fs.existsSync(checkFile)) {
    console.error(`Deployed core-runtime is missing required file: ${checkFile}`);
    process.exit(1);
  }
}

console.log('4/6 Bundling native Rust pty-host binary...');
const binDir = path.join(resourcesDir, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const packagedPtyBin = path.join(binDir, 'sapcode-pty-host');
fs.copyFileSync(ptyHostBin, packagedPtyBin);
fs.chmodSync(packagedPtyBin, 0o755);

console.log('5/6 Patching macOS bundle metadata & ad-hoc signing...');
const oldExec = path.join(macOsDir, 'Electron');
const newExec = path.join(macOsDir, 'SapCode');
if (fs.existsSync(oldExec)) {
  fs.renameSync(oldExec, newExec);
}

const infoPlistPath = path.join(contentsDir, 'Info.plist');
function plist(cmd) {
  execFileSync('/usr/libexec/PlistBuddy', ['-c', cmd, infoPlistPath], { stdio: 'ignore' });
}

for (const cmd of [
  'Set :CFBundleName SapCode',
  'Set :CFBundleDisplayName SapCode',
  'Set :CFBundleExecutable SapCode',
  'Set :CFBundleIdentifier io.sapcode.desktop',
  `Set :CFBundleShortVersionString ${version}`,
  `Set :CFBundleVersion ${version}`,
  'Set :CFBundleIconFile icon.icns',
]) {
  plist(cmd);
}
try {
  plist('Set :LSMinimumSystemVersion 13.0');
} catch {
  plist('Add :LSMinimumSystemVersion string 13.0');
}
try {
  plist('Delete :ElectronAsarIntegrity');
} catch {
  // Optional key
}

execFileSync('xattr', ['-cr', appOutPath]);
if (signingIdentity) {
  console.log(`Signing with Developer ID identity (hardened runtime + entitlements)...`);
  const signArgs = ['--force', '--deep', '--options', 'runtime', '--timestamp'];
  if (fs.existsSync(entitlementsPath)) {
    signArgs.push('--entitlements', entitlementsPath);
  }
  signArgs.push('--sign', signingIdentity, appOutPath);
  execFileSync('codesign', signArgs, { stdio: 'inherit' });
} else {
  console.log('No APPLE_SIGNING_IDENTITY set; applying ad-hoc signature for local distribution...');
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appOutPath], { stdio: 'inherit' });
}
execFileSync('codesign', ['--verify', '--deep', '--strict', appOutPath], { stdio: 'inherit' });

console.log('6/6 Creating compressed .dmg installer...');
fs.mkdirSync(dmgStageDir, { recursive: true });
execFileSync('cp', ['-R', appOutPath, path.join(dmgStageDir, 'SapCode.app')]);
fs.symlinkSync('/Applications', path.join(dmgStageDir, 'Applications'));

execFileSync(
  'hdiutil',
  [
    'create',
    '-volname',
    `SapCode ${version}`,
    '-srcfolder',
    dmgStageDir,
    '-ov',
    '-format',
    'UDZO',
    dmgOutPath,
  ],
  { stdio: 'inherit' },
);
fs.rmSync(dmgStageDir, { recursive: true, force: true });
execFileSync('hdiutil', ['verify', dmgOutPath], { stdio: 'inherit' });

const canNotarizeWithProfile = Boolean(signingIdentity && keychainProfile);
const canNotarizeWithAppleId = Boolean(signingIdentity && appleId && appleAppPassword && appleTeamId);
if (canNotarizeWithProfile || canNotarizeWithAppleId) {
  console.log('Submitting .dmg for Apple notarization and stapling ticket...');
  const notaryArgs = ['notarytool', 'submit', dmgOutPath, '--wait'];
  if (canNotarizeWithProfile) {
    notaryArgs.push('--keychain-profile', keychainProfile);
  } else {
    notaryArgs.push('--apple-id', appleId, '--password', appleAppPassword, '--team-id', appleTeamId);
  }
  execFileSync('xcrun', notaryArgs, { stdio: 'inherit' });
  execFileSync('xcrun', ['stapler', 'staple', dmgOutPath], { stdio: 'inherit' });
  execFileSync('xcrun', ['stapler', 'validate', dmgOutPath], { stdio: 'inherit' });
} else {
  console.log('Skipping notarization (set APPLE_SIGNING_IDENTITY plus APPLE_KEYCHAIN_PROFILE or APPLE_ID/APPLE_APP_PASSWORD/APPLE_TEAM_ID to enable).');
}

const dmgBytes = fs.statSync(dmgOutPath).size;
const dmgSha = crypto.createHash('sha256').update(fs.readFileSync(dmgOutPath)).digest('hex');
fs.writeFileSync(checksumsPath, `${dmgSha}  ${path.basename(dmgOutPath)}\n`, 'utf8');

console.log(
  `PACKAGING PASS: app=${appOutPath}, dmg=${dmgOutPath} (${(dmgBytes / (1024 * 1024)).toFixed(1)} MiB), sha256=${dmgSha}`,
);
