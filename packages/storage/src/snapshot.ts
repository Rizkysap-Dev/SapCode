import fs from 'node:fs';
import path from 'node:path';

export interface SnapshotManifest {
  readonly snapshotDir: string;
  readonly files: readonly { readonly src: string; readonly backup: string }[];
}

const SQLITE_SUFFIXES = ['', '-wal', '-shm'] as const;

export function createDatabaseSnapshot(dbPath: string, tag = 'pre-migration'): SnapshotManifest | null {
  if (dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    return null;
  }

  const snapshotDir = `${dbPath}.snapshots/${tag}-${Date.now()}`;
  fs.mkdirSync(snapshotDir, { recursive: true });
  const copied: { src: string; backup: string }[] = [];

  for (const suffix of SQLITE_SUFFIXES) {
    const src = `${dbPath}${suffix}`;
    if (!fs.existsSync(src)) continue;
    const backup = path.join(snapshotDir, path.basename(src));
    fs.copyFileSync(src, backup);
    copied.push({ src, backup });
  }

  return { snapshotDir, files: copied };
}

export function restoreDatabaseSnapshot(dbPath: string, manifest: SnapshotManifest): void {
  for (const suffix of SQLITE_SUFFIXES) {
    const target = `${dbPath}${suffix}`;
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
    }
  }
  for (const item of manifest.files) {
    if (fs.existsSync(item.backup)) {
      fs.copyFileSync(item.backup, item.src);
    }
  }
}
