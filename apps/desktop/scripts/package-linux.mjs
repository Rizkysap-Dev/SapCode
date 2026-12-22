import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'linux') {
  console.error('package-linux.mjs can only build Linux bundles on Linux.');
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const pkgJson = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'));
const version = typeof pkgJson.version === 'string' && pkgJson.version.length > 0 ? pkgJson.version : '0.2.0';
const arch = process.arch;

const electronDist = path.join(desktopRoot, 'node_modules/electron/dist');
const distDir = path.join(desktopRoot, 'dist');
const assetsDir = path.join(desktopRoot, 'assets');
const pngPath = path.join(assetsDir, 'icon.png');
const coreDaemonDist = path.join(repoRoot, 'packages/core/dist/daemon.js');
const ptyHostBin = path.join(repoRoot, 'native/pty-host/target/release/sapcode-pty-host');

for (const required of [
  electronDist,
  path.join(distDir, 'main/index.js'),
  path.join(distDir, 'preload/index.js'),
  path.join(distDir, 'renderer/index.html'),
  coreDaemonDist,
  ptyHostBin,
]) {
  if (!fs.existsSync(required)) {
    console.error(`Missing required build artifact: ${required}\nRun \`pnpm build && pnpm build:rust\` before packaging.`);
    process.exit(1);
  }
}

const bundleName = `SapCode-${version}-linux-${arch}`;
const releaseDir = path.join(desktopRoot, 'release');
const appOutPath = path.join(releaseDir, bundleName);
const archiveOutPath = path.join(releaseDir, `${bundleName}.tar.gz`);
const checksumsPath = path.join(releaseDir, 'SHA256SUMS.txt');

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

console.log('1/5 Copying Electron Linux runtime...');
fs.cpSync(electronDist, appOutPath, { recursive: true, verbatimSymlinks: true });

const oldExec = path.join(appOutPath, 'electron');
const newExec = path.join(appOutPath, 'sapcode');
if (fs.existsSync(oldExec)) {
  fs.renameSync(oldExec, newExec);
}
fs.chmodSync(newExec, 0o755);

const resourcesDir = path.join(appOutPath, 'resources');
fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });

console.log('2/5 Staging SapCode desktop app bundle...');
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
fs.cpSync(distDir, path.join(appBundleDir, 'dist'), { recursive: true });
if (fs.existsSync(pngPath)) {
  fs.copyFileSync(pngPath, path.join(appBundleDir, 'assets/icon.png'));
  fs.copyFileSync(pngPath, path.join(appOutPath, 'icon.png'));
}

console.log('3/5 Deploying standalone Core daemon & workspace packages...');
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

console.log('4/5 Bundling native Rust pty-host binary and .desktop launcher...');
const binDir = path.join(resourcesDir, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const packagedPtyBin = path.join(binDir, 'sapcode-pty-host');
fs.copyFileSync(ptyHostBin, packagedPtyBin);
fs.chmodSync(packagedPtyBin, 0o755);

fs.writeFileSync(
  path.join(appOutPath, 'sapcode.desktop'),
  [
    '[Desktop Entry]',
    'Type=Application',
    'Name=SapCode',
    'Comment=Local-first, agent-agnostic AI Software Engineering Platform',
    'Exec=./sapcode %U',
    'Icon=icon',
    'Terminal=false',
    'Categories=Development;IDE;',
    `X-SapCode-Version=${version}`,
    '',
  ].join('\n'),
  'utf8',
);

console.log('5/5 Creating compressed .tar.gz archive & SHA-256 checksum...');
execFileSync('tar', ['-czf', archiveOutPath, '-C', releaseDir, bundleName], { stdio: 'inherit' });

const archiveBytes = fs.statSync(archiveOutPath).size;
const archiveSha = crypto.createHash('sha256').update(fs.readFileSync(archiveOutPath)).digest('hex');
fs.writeFileSync(checksumsPath, `${archiveSha}  ${path.basename(archiveOutPath)}\n`, 'utf8');

console.log(
  `PACKAGING PASS: app=${appOutPath}, archive=${archiveOutPath} (${(archiveBytes / (1024 * 1024)).toFixed(1)} MiB), sha256=${archiveSha}`,
);
