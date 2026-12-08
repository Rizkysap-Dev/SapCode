import type { ContextEntry } from '@sapcode/contracts';

const CONTEXT_OPEN_TAG = '<sapcode_project_context>\n';
const CONTEXT_CLOSE_TAG = '\n</sapcode_project_context>';

export interface BuiltProjectContext {
  readonly text: string;
  readonly includedCount: number;
}

/**
 * Formats durable project facts, architectural decisions, conventions, and session summaries
 * into a bounded prompt preamble with pinned entries prioritized first.
 */
export function buildProjectContextBlock(
  entries: readonly ContextEntry[],
  maxChars = 8_000,
): BuiltProjectContext {
  if (entries.length === 0 || maxChars <= CONTEXT_OPEN_TAG.length + CONTEXT_CLOSE_TAG.length) {
    return { text: '', includedCount: 0 };
  }

  const ordered = [
    ...entries.filter((entry) => entry.pinned),
    ...entries.filter((entry) => !entry.pinned),
  ];

  const budget = maxChars - CONTEXT_OPEN_TAG.length - CONTEXT_CLOSE_TAG.length;
  const lines: string[] = [];
  let used = 0;

  for (const entry of ordered) {
    const pinTag = entry.pinned ? ' [PINNED]' : '';
    const line = `- [${entry.kind}]${pinTag} ${entry.title}: ${entry.content}`;
    const separatorCost = lines.length > 0 ? 1 : 0;

    if (used + separatorCost + line.length <= budget) {
      lines.push(line);
      used += separatorCost + line.length;
      continue;
    }

    // If nothing has been included yet and space allows a meaningful snippet, truncate cleanly
    const remaining = budget - used - separatorCost;
    if (lines.length === 0 && remaining >= 24) {
      lines.push(`${line.slice(0, remaining - 3)}...`);
    }
    break;
  }

  if (lines.length === 0) {
    return { text: '', includedCount: 0 };
  }

  return {
    text: `${CONTEXT_OPEN_TAG}${lines.join('\n')}${CONTEXT_CLOSE_TAG}`,
    includedCount: lines.length,
  };
}
