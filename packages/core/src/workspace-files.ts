import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FileEntry, ReadFileResponse } from '@sapcode/contracts';
import { assertPathWithinRoot, PathSecurityError, redactSecrets } from '@sapcode/security';

export class WorkspaceFileError extends Error {
  readonly code: 'NOT_A_DIRECTORY' | 'NOT_A_FILE' | 'NOT_FOUND';

  constructor(code: 'NOT_A_DIRECTORY' | 'NOT_A_FILE' | 'NOT_FOUND', message: string) {
    super(message);
    this.name = 'WorkspaceFileError';
    this.code = code;
  }
}

export async function listWorkspaceEntries(
  rootPath: string,
  relativeDir = '.',
): Promise<FileEntry[]> {
  const canonicalDir = assertPathWithinRoot(rootPath, relativeDir);
  let dirStat: fs.Stats;
  try {
    dirStat = await fs.promises.stat(canonicalDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new WorkspaceFileError('NOT_FOUND', `Directory not found: ${relativeDir}`);
    }
    throw err;
  }
  if (!dirStat.isDirectory()) {
    throw new WorkspaceFileError('NOT_A_DIRECTORY', `Not a directory: ${relativeDir}`);
  }

  const dirents = await fs.promises.readdir(canonicalDir, { withFileTypes: true });
  const normalizedBase =
    relativeDir === '.' || relativeDir === ''
      ? ''
      : relativeDir.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '');

  const entries: FileEntry[] = [];
  for (const dirent of dirents) {
    if (dirent.name === '.git') {
      continue;
    }
    const relPath = normalizedBase ? `${normalizedBase}/${dirent.name}` : dirent.name;
    try {
      const resolvedChild = assertPathWithinRoot(rootPath, relPath);
      const childStat = await fs.promises.stat(resolvedChild);
      const kind = childStat.isDirectory() ? 'directory' : 'file';
      entries.push({
        name: dirent.name,
        relativePath: relPath,
        kind,
        size: kind === 'file' ? childStat.size : 0,
      });
    } catch (err) {
      if (err instanceof PathSecurityError) {
        continue;
      }
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ELOOP') {
        continue;
      }
      throw err;
    }
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'directory' ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  return entries;
}

export async function readWorkspaceFile(
  rootPath: string,
  relativePath: string,
  maxBytes = 512 * 1024,
): Promise<ReadFileResponse> {
  const canonicalFile = assertPathWithinRoot(rootPath, relativePath);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(canonicalFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new WorkspaceFileError('NOT_FOUND', `File not found: ${relativePath}`);
    }
    throw err;
  }
  if (!stat.isFile()) {
    throw new WorkspaceFileError('NOT_A_FILE', `Not a file: ${relativePath}`);
  }

  const bytesToRead = Math.min(stat.size, maxBytes);
  const buffer = Buffer.allocUnsafe(bytesToRead);
  const handle = await fs.promises.open(canonicalFile, 'r');
  let bytesRead = 0;
  try {
    while (bytesRead < bytesToRead) {
      const result = await handle.read(buffer, bytesRead, bytesToRead - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
  } finally {
    await handle.close();
  }

  const slice = buffer.subarray(0, bytesRead);
  const isBinary = slice.includes(0);
  const truncated = stat.size > maxBytes;
  const normalizedRel = relativePath.replace(/\\/gu, '/').replace(/^\/+/u, '');

  return {
    relativePath: normalizedRel,
    content: isBinary ? '' : slice.toString('utf8'),
    size: stat.size,
    truncated,
    isBinary,
  };
}

export async function writeWorkspaceFile(
  rootPath: string,
  relativePath: string,
  content: string,
): Promise<{ readonly relativePath: string; readonly bytes: number }> {
  const targetPath = assertPathWithinRoot(rootPath, relativePath);
  const parentDir = path.dirname(targetPath);
  await fs.promises.mkdir(parentDir, { recursive: true });
  const verifiedTarget = assertPathWithinRoot(rootPath, relativePath);

  const tmpPath = path.join(parentDir, `.sapcode-tmp-${process.pid}-${crypto.randomUUID()}`);
  try {
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    await fs.promises.rename(tmpPath, verifiedTarget);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }

  return {
    relativePath: relativePath.replace(/\\/gu, '/').replace(/^\/+/u, ''),
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

const SKIPPED_INDEX_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'target',
  '.turbo',
  '.next',
]);

export async function listWorkspaceFileIndex(
  rootPath: string,
  maxFiles = 2000,
): Promise<string[]> {
  const canonicalRoot = assertPathWithinRoot(rootPath, '.');
  const queue: string[] = [''];
  const collected: string[] = [];

  while (queue.length > 0 && collected.length < maxFiles) {
    const relDir = queue.shift()!;
    const absDir = relDir ? assertPathWithinRoot(canonicalRoot, relDir) : canonicalRoot;
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      if (SKIPPED_INDEX_DIRS.has(dirent.name)) {
        continue;
      }
      const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name;
      try {
        const resolved = assertPathWithinRoot(canonicalRoot, relPath);
        const stat = await fs.promises.stat(resolved);
        if (stat.isDirectory()) {
          queue.push(relPath);
        } else if (stat.isFile()) {
          collected.push(relPath.replace(/\\/gu, '/'));
          if (collected.length >= maxFiles) break;
        }
      } catch {
        continue;
      }
    }
  }

  collected.sort((a, b) => a.localeCompare(b));
  return collected;
}

export async function deleteWorkspaceEntry(
  rootPath: string,
  relativePath: string,
): Promise<{ readonly deleted: true; readonly relativePath: string }> {
  const normalized = relativePath.replace(/\\/gu, '/').replace(/^\/+/u, '');
  if (!normalized || normalized === '.') {
    throw new PathSecurityError('PATH_TRAVERSAL_BLOCKED', 'Refusing to delete workspace root');
  }
  const canonicalTarget = assertPathWithinRoot(rootPath, normalized, { allowGitMetadata: false });
  if (!fs.existsSync(canonicalTarget)) {
    throw new WorkspaceFileError('NOT_FOUND', `Path not found: ${normalized}`);
  }
  await fs.promises.rm(canonicalTarget, { recursive: true, force: false });
  return { deleted: true, relativePath: normalized };
}

export async function renameWorkspaceEntry(
  rootPath: string,
  fromPath: string,
  toPath: string,
): Promise<{ readonly fromPath: string; readonly toPath: string }> {
  const normFrom = fromPath.replace(/\\/gu, '/').replace(/^\/+/u, '');
  const normTo = toPath.replace(/\\/gu, '/').replace(/^\/+/u, '');
  if (!normFrom || normFrom === '.' || !normTo || normTo === '.') {
    throw new PathSecurityError('PATH_TRAVERSAL_BLOCKED', 'Invalid source or destination path');
  }
  const absFrom = assertPathWithinRoot(rootPath, normFrom, { allowGitMetadata: false });
  if (!fs.existsSync(absFrom)) {
    throw new WorkspaceFileError('NOT_FOUND', `Source path not found: ${normFrom}`);
  }
  const absTo = assertPathWithinRoot(rootPath, normTo, { allowGitMetadata: false });
  await fs.promises.mkdir(path.dirname(absTo), { recursive: true });
  await fs.promises.rename(absFrom, absTo);
  return { fromPath: normFrom, toPath: normTo };
}

export interface WorkspaceSearchMatch {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly text: string;
}

export async function searchWorkspaceText(
  rootPath: string,
  query: string,
  options: { readonly maxMatches?: number } = {},
): Promise<WorkspaceSearchMatch[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const needle = trimmed.toLowerCase();
  const maxMatches = Math.max(1, Math.min(200, options.maxMatches ?? 80));
  const files = await listWorkspaceFileIndex(rootPath, 2000);
  const matches: WorkspaceSearchMatch[] = [];

  for (const relPath of files) {
    if (matches.length >= maxMatches) break;
    try {
      const absPath = assertPathWithinRoot(rootPath, relPath, { allowGitMetadata: false });
      const stat = await fs.promises.stat(absPath);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const buf = await fs.promises.readFile(absPath);
      if (buf.includes(0)) continue;
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const lineText = lines[i] ?? '';
        const col = lineText.toLowerCase().indexOf(needle);
        if (col !== -1) {
          matches.push({
            file: relPath,
            line: i + 1,
            column: col + 1,
            text: redactSecrets(lineText.trim().slice(0, 240)),
          });
          if (matches.length >= maxMatches) break;
        }
      }
    } catch {
      continue;
    }
  }

  return matches;
}
