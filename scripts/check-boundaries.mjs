import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const errors = [];

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'target' || entry.name === '.git') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (!exts || exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

// 1. Ensure no private workspace or confidential baseline leaks into public repo
const forbiddenPrivatePatterns = [
  /\.private\//,
  /SapCode-PRD-v1\.0/,
  /SapCode-AI-Agent-Kickoff/,
  /SapCode-private/,
];
const publicDocsAndCode = [
  ...['README.md', 'AGENTS.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'NOTICE', 'TRADEMARK.md']
    .map((f) => path.join(repoRoot, f))
    .filter((f) => fs.existsSync(f)),
  ...walkFiles(path.join(repoRoot, 'docs'), ['.md']),
  ...walkFiles(path.join(repoRoot, 'packages'), ['.ts', '.tsx', '.json', '.md']),
  ...walkFiles(path.join(repoRoot, 'apps'), ['.ts', '.tsx', '.json', '.html', '.md']),
  ...walkFiles(path.join(repoRoot, 'native'), ['.rs', '.toml', '.md']),
];

for (const file of publicDocsAndCode) {
  const content = fs.readFileSync(file, 'utf8');
  for (const pat of forbiddenPrivatePatterns) {
    if (pat.test(content)) {
      errors.push(`Private reference (${pat}) leaked in public file: ${path.relative(repoRoot, file)}`);
    }
  }
}

// 2. Ensure packages/* never import electron
const packageTsFiles = walkFiles(path.join(repoRoot, 'packages'), ['.ts', '.tsx']);
for (const file of packageTsFiles) {
  const content = fs.readFileSync(file, 'utf8');
  if (/(?:from\s+['"]electron['"]|require\(['"]electron['"]\))/.test(content)) {
    errors.push(`Boundary violation: packages/* must not import electron (${path.relative(repoRoot, file)})`);
  }
}

// 3. Ensure packages/contracts stays free of runtime I/O or DB imports
const contractFiles = walkFiles(path.join(repoRoot, 'packages', 'contracts'), ['.ts']);
for (const file of contractFiles) {
  const content = fs.readFileSync(file, 'utf8');
  if (/['"](?:node:sqlite|node:fs|node:child_process|fastify|@fastify\/websocket)['"]/.test(content)) {
    errors.push(`Boundary violation: packages/contracts must not import runtime I/O/DB (${path.relative(repoRoot, file)})`);
  }
}

// 4. Enforce zero explicit `any` across production TypeScript sources
const allSrcFiles = [
  ...walkFiles(path.join(repoRoot, 'packages'), ['.ts', '.tsx']),
  ...walkFiles(path.join(repoRoot, 'apps'), ['.ts', '.tsx']),
].filter((f) => !f.includes(`${path.sep}__tests__${path.sep}`));

for (const file of allSrcFiles) {
  const content = fs.readFileSync(file, 'utf8');
  if (/(?::\s*any\b|\bas\s+any\b|<any>)/.test(content)) {
    errors.push(`Strict TS violation: explicit 'any' found in ${path.relative(repoRoot, file)}`);
  }
}

if (errors.length > 0) {
  console.error('Boundary checks FAILED:\n' + errors.map((e) => ` - ${e}`).join('\n'));
  process.exit(1);
}

console.log(`Boundary checks PASSED (${publicDocsAndCode.length} public files, ${allSrcFiles.length} TS source files checked).`);
