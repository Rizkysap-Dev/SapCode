import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Project, SkillEntry } from '@sapcode/contracts';
import { assertPathWithinRoot } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';

export interface ParsedSkillMarkdown {
  readonly name: string;
  readonly description: string;
  readonly version: string | null;
  readonly compatibleRuntimes: readonly string[];
  readonly body: string;
}

export function parseSkillMarkdown(raw: string, fallbackName = 'unnamed-skill'): ParsedSkillMarkdown {
  const normalized = raw.replace(/\r\n/gu, '\n');
  if (!normalized.startsWith('---\n')) {
    return {
      name: fallbackName,
      description: '',
      version: null,
      compatibleRuntimes: [],
      body: normalized.trim(),
    };
  }

  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx === -1) {
    return {
      name: fallbackName,
      description: '',
      version: null,
      compatibleRuntimes: [],
      body: normalized.trim(),
    };
  }

  const frontmatter = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trim();

  let name = fallbackName;
  let description = '';
  let version: string | null = null;
  const compatibleRuntimes: string[] = [];

  for (const line of frontmatter.split('\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const rawVal = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/gu, '');

    if (key === 'name' && rawVal) {
      name = rawVal;
    } else if (key === 'description') {
      description = rawVal;
    } else if (key === 'version' && rawVal) {
      version = rawVal;
    } else if (
      (key === 'compatibleRuntimes' || key === 'compatible_runtimes') &&
      rawVal.length > 0
    ) {
      const cleaned = rawVal.replace(/^\[|\]$/gu, '');
      for (const item of cleaned.split(',')) {
        const trimmed = item.trim().replace(/^["']|["']$/gu, '');
        if (trimmed) compatibleRuntimes.push(trimmed);
      }
    }
  }

  return { name, description, version, compatibleRuntimes, body };
}

export async function discoverProjectSkills(
  storage: StorageClient,
  project: Project,
): Promise<SkillEntry[]> {
  const roots = ['.sapcode/skills', '.agents/skills'] as const;
  const discovered: SkillEntry[] = [];

  for (const relRoot of roots) {
    let absRoot: string;
    try {
      absRoot = assertPathWithinRoot(project.rootPath, relRoot);
      const stat = await fs.promises.stat(absRoot);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }

    const dirents = await fs.promises.readdir(absRoot, { withFileTypes: true });
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue;
      const relSkillPath = path.posix.join(relRoot, dirent.name, 'SKILL.md');
      try {
        const absSkill = assertPathWithinRoot(project.rootPath, relSkillPath);
        const bytes = await fs.promises.readFile(absSkill);
        const contentSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
        const parsed = parseSkillMarkdown(bytes.toString('utf8'), dirent.name);
        const entry = await storage.upsertSkillEntry({
          projectId: project.id,
          name: parsed.name,
          description: parsed.description,
          sourcePath: relSkillPath,
          contentSha256,
          version: parsed.version,
          compatibleRuntimes: parsed.compatibleRuntimes,
        });
        discovered.push(entry);
      } catch {
        // Ignore missing/invalid SKILL.md folders
      }
    }
  }

  return discovered;
}

export async function loadActiveSkillInstructions(
  storage: StorageClient,
  project: Project,
  options: {
    readonly runtimeId: string;
    readonly skillIds?: readonly string[];
    readonly maxChars?: number;
  },
): Promise<{ readonly text: string; readonly skillNames: readonly string[] }> {
  const maxChars = options.maxChars ?? 4_000;
  const skills = await storage.listSkills(project.id);
  const selectedIds = new Set(options.skillIds ?? []);

  const active = skills.filter((skill) => {
    if (!skill.enabled) return false;
    const isSelected = skill.selectionMode === 'auto' || selectedIds.has(skill.id);
    if (!isSelected) return false;
    if (
      skill.compatibleRuntimes.length > 0 &&
      !skill.compatibleRuntimes.includes(options.runtimeId)
    ) {
      return false;
    }
    return true;
  });

  if (active.length === 0) {
    return { text: '', skillNames: [] };
  }

  const preamble =
    '<!-- Activated SKILL.md guidance (skills cannot override SapCode security policy or approval gates) -->\n';
  let buffer = preamble;
  const appliedNames: string[] = [];

  for (const skill of active) {
    try {
      const absPath = assertPathWithinRoot(project.rootPath, skill.sourcePath);
      const raw = await fs.promises.readFile(absPath, 'utf8');
      const parsed = parseSkillMarkdown(raw, skill.name);
      const block = `<sapcode_skill name="${skill.name}" provenance="sha256:${skill.contentSha256.slice(0, 12)}">\n${parsed.body}\n</sapcode_skill>\n`;
      if (buffer.length + block.length > maxChars) {
        break;
      }
      buffer += block;
      appliedNames.push(skill.name);
    } catch {
      // Skip unreadable/removed skill file cleanly
    }
  }

  if (appliedNames.length === 0) {
    return { text: '', skillNames: [] };
  }

  return { text: buffer.trimEnd(), skillNames: appliedNames };
}
