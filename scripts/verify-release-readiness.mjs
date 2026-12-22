import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const errors = [];

const requiredDocs = [
  'LICENSE',
  'NOTICE',
  'TRADEMARK.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'CHANGELOG.md',
  'README.md',
  'AGENTS.md',
  'docs/OPERATIONS_AND_RECOVERY.md',
];

for (const rel of requiredDocs) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    errors.push(`Missing required governance/operations file: ${rel}`);
  }
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const expectedVersion = typeof rootPkg.version === 'string' && rootPkg.version.length > 0 ? rootPkg.version : null;
if (!expectedVersion) {
  errors.push('Root package.json must define a non-empty string version');
}

function verifyPackageLicense(relPkgPath) {
  const full = path.join(repoRoot, relPkgPath);
  if (!fs.existsSync(full)) {
    errors.push(`Missing package manifest: ${relPkgPath}`);
    return;
  }
  const pkg = JSON.parse(fs.readFileSync(full, 'utf8'));
  if (pkg.license !== 'Apache-2.0') {
    errors.push(`Expected license "Apache-2.0" in ${relPkgPath}, found "${pkg.license ?? 'unset'}"`);
  }
  if (expectedVersion && pkg.version !== expectedVersion) {
    errors.push(`Expected version "${expectedVersion}" in ${relPkgPath}, found "${pkg.version ?? 'unset'}"`);
  }
}

verifyPackageLicense('package.json');

for (const group of ['packages', 'apps']) {
  const groupDir = path.join(repoRoot, group);
  if (!fs.existsSync(groupDir)) continue;
  for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      verifyPackageLicense(path.join(group, entry.name, 'package.json'));
    }
  }
}

const cargoTomlPath = path.join(repoRoot, 'native', 'pty-host', 'Cargo.toml');
if (!fs.existsSync(cargoTomlPath)) {
  errors.push('Missing native/pty-host/Cargo.toml');
} else {
  const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
  if (!/^license\s*=\s*"Apache-2\.0"/mu.test(cargoToml)) {
    errors.push('native/pty-host/Cargo.toml must specify license = "Apache-2.0"');
  }
  if (expectedVersion && !new RegExp(`^version\\s*=\\s*"${expectedVersion.replaceAll('.', '\\.')}"`, 'mu').test(cargoToml)) {
    errors.push(`native/pty-host/Cargo.toml version must match root version "${expectedVersion}"`);
  }
}

const binaryName = process.platform === 'win32' ? 'sapcode-pty-host.exe' : 'sapcode-pty-host';
const expectedArtifacts = [
  'packages/contracts/dist/index.js',
  'packages/security/dist/index.js',
  'packages/storage/dist/index.js',
  'packages/git/dist/index.js',
  'packages/agent-core/dist/index.js',
  'packages/agent-adapters/dist/index.js',
  'packages/core/dist/index.js',
  'apps/desktop/dist/main/index.js',
  'apps/desktop/dist/preload/index.js',
  'apps/desktop/dist/renderer/index.html',
  `native/pty-host/target/release/${binaryName}`,
];

const checksums = [];
for (const rel of expectedArtifacts) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    errors.push(`Missing compiled release artifact: ${rel} (run pnpm build && pnpm build:rust first)`);
    continue;
  }
  const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  checksums.push({ rel, sha256: digest });
}

if (errors.length > 0) {
  console.error('Release readiness checks FAILED:\n' + errors.map((e) => ` - ${e}`).join('\n'));
  process.exit(1);
}

console.log(
  `Release readiness PASSED (${requiredDocs.length} governance/ops docs, Apache-2.0 metadata & v${expectedVersion ?? 'unknown'} version sync verified, ${checksums.length} release artifacts SHA-256 checksummed):`,
);
for (const item of checksums) {
  console.log(`  ${item.sha256.slice(0, 16)}  ${item.rel}`);
}
