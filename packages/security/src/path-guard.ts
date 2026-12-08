import fs from 'node:fs';
import path from 'node:path';

export class PathSecurityError extends Error {
  readonly code: 'INVALID_ROOT' | 'PATH_TRAVERSAL_BLOCKED' | 'SYMLINK_ESCAPE_BLOCKED' | 'GIT_METADATA_BLOCKED';

  constructor(
    code: 'INVALID_ROOT' | 'PATH_TRAVERSAL_BLOCKED' | 'SYMLINK_ESCAPE_BLOCKED' | 'GIT_METADATA_BLOCKED',
    message: string,
  ) {
    super(message);
    this.name = 'PathSecurityError';
    this.code = code;
  }
}

function isGitMetadataSegment(segment: string): boolean {
  const cleaned = segment
    .split(':')[0]
    ?.replace(/[. ]+$/g, '')
    .toLowerCase();
  return cleaned === '.git' || cleaned === 'git~1';
}

function resolveCanonicalWithNonExistentLeaf(candidateAbs: string): {
  readonly resolved: string;
  readonly followedSymlink: boolean;
} {
  let cursor = candidateAbs;
  const trailingSegments: string[] = [];

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return { resolved: candidateAbs, followedSymlink: false };
    }
    trailingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  const realExisting = fs.realpathSync(cursor);
  const resolved = trailingSegments.length > 0 ? path.join(realExisting, ...trailingSegments) : realExisting;
  return {
    resolved,
    followedSymlink: realExisting !== cursor,
  };
}

/**
 * Canonicalizes `rootPath` and `candidatePath` via `realpathSync`, preventing `../` traversal,
 * symlink escapes outside `rootPath`, and writes into `.git` metadata directories.
 */
export function assertPathWithinRoot(
  rootPath: string,
  candidatePath: string,
  options: { readonly allowGitMetadata?: boolean } = {},
): string {
  if (!rootPath || !fs.existsSync(rootPath)) {
    throw new PathSecurityError('INVALID_ROOT', `Workspace root does not exist: ${rootPath}`);
  }

  const canonicalRoot = fs.realpathSync(rootPath);
  const candidateAbs = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(canonicalRoot, candidatePath);

  const { resolved: canonicalTarget, followedSymlink } = resolveCanonicalWithNonExistentLeaf(candidateAbs);
  const rel = path.relative(canonicalRoot, canonicalTarget);

  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new PathSecurityError(
      followedSymlink ? 'SYMLINK_ESCAPE_BLOCKED' : 'PATH_TRAVERSAL_BLOCKED',
      `Path escapes canonical workspace root: ${candidatePath}`,
    );
  }

  if (!options.allowGitMetadata) {
    const segments = rel.split(path.sep).filter(Boolean);
    if (segments.some(isGitMetadataSegment)) {
      throw new PathSecurityError(
        'GIT_METADATA_BLOCKED',
        `Access to .git metadata path is blocked: ${candidatePath}`,
      );
    }
  }

  return canonicalTarget;
}
