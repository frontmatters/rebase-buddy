// Pure and testable: git-rebase-todo text ↔ TodoEntry model.
// Comments/blanks are semantically meaningless to git; we collect them in
// a trailer that returns at the bottom on serialization. This keeps reordering
// unambiguous, without ambiguous comment positions.

import type { ActionEntry, TodoAction, TodoEntry } from './shared/messages';

const ACTION_ALIASES: Record<string, TodoAction> = {
  p: 'pick', pick: 'pick',
  r: 'reword', reword: 'reword',
  e: 'edit', edit: 'edit',
  s: 'squash', squash: 'squash',
  f: 'fixup', fixup: 'fixup',
  d: 'drop', drop: 'drop',
};

// Lines git knows but that we only pass through (read-only in the UI).
const RAW_COMMANDS = new Set([
  'x', 'exec', 'b', 'break', 'l', 'label', 't', 'reset', 'm', 'merge',
  'u', 'update-ref', 'noop',
]);

export interface ParsedTodo {
  entries: TodoEntry[];
  trailer: string;
}

export function parseTodo(text: string): ParsedTodo {
  const entries: TodoEntry[] = [];
  const trailerLines: string[] = [];

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      trailerLines.push(line);
      continue;
    }

    const entry = parseActionLine(trimmed);
    if (entry) {
      entries.push(entry);
    } else {
      entries.push({ kind: 'raw', text: trimmed });
    }
  }

  // Trailing blank lines add nothing; normalize for a stable round-trip.
  while (trailerLines.length > 0 && trailerLines[trailerLines.length - 1].trim() === '') {
    trailerLines.pop();
  }
  while (trailerLines.length > 0 && trailerLines[0].trim() === '') {
    trailerLines.shift();
  }

  return { entries, trailer: trailerLines.join('\n') };
}

function parseActionLine(line: string): ActionEntry | null {
  const tokens = line.split(/\s+/);
  const action = ACTION_ALIASES[tokens[0]];
  if (!action || RAW_COMMANDS.has(tokens[0])) return null;

  let i = 1;
  let flag: string | undefined;
  if (action === 'fixup' && (tokens[i] === '-C' || tokens[i] === '-c')) {
    flag = tokens[i];
    i += 1;
  }
  const sha = tokens[i];
  if (!sha) return null;

  const entry: ActionEntry = { kind: 'action', action, sha, subject: tokens.slice(i + 1).join(' ') };
  if (flag) entry.flag = flag;
  return entry;
}

/** File names for message edits: strictly hex sha + occurrence counter,
 * so the path in the exec line is shell-safe by construction. */
const MSG_FILENAME_RE = /^rb-msg-[0-9a-f]{4,40}-\d+$/;

/** Todo line for a message edit. `--git-path` also resolves in linked
 * worktrees (where `.git` is a file); git runs these lines via
 * `sh -c` with cwd = worktree root, so the substitution happens at the
 * right moment in the right place. */
export function buildExecLine(filename: string): string {
  if (!MSG_FILENAME_RE.test(filename)) {
    throw new Error(`unsafe message filename: ${filename}`);
  }
  return `exec git commit --amend -F "$(git rev-parse --git-path 'rebase-merge/${filename}')"`;
}

const OWN_EXEC_RE = /^exec git commit --amend -F "\$\(git rev-parse --git-path 'rebase-merge\/(rb-msg-[0-9a-f]{4,40}-\d+)'\)"$/;

/** Folds amend lines injected by us back into the preceding
 * action entry (as editedMessage flag). `isKnown` decides whether the host
 * actually manages the message file; unknown lines stay raw,
 * so hand-made lookalikes are never treated as ours. */
export function foldOwnExecLines(
  entries: TodoEntry[],
  isKnown: (filename: string) => boolean,
): TodoEntry[] {
  const out: TodoEntry[] = [];
  for (const entry of entries) {
    const match = entry.kind === 'raw' ? OWN_EXEC_RE.exec(entry.text) : null;
    const prev = out[out.length - 1];
    if (match && isKnown(match[1]) && prev?.kind === 'action' && prev.editedMessage === undefined) {
      prev.editedMessage = '';
      continue;
    }
    out.push(entry);
  }
  return out;
}

export function serializeTodo(
  entries: TodoEntry[],
  trailer: string,
  execFor?: (entry: TodoEntry, index: number) => string | undefined,
): string {
  // Newlines in fields would inject extra todo lines that git executes;
  // flatten to spaces, whatever comes in.
  const flatten = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  const lines: string[] = [];
  entries.forEach((e, i) => {
    if (e.kind === 'raw') {
      lines.push(flatten(e.text));
    } else {
      const flag = e.flag ? `${e.flag} ` : '';
      lines.push(`${e.action} ${flag}${e.sha} ${flatten(e.subject)}`.trimEnd());
    }
    const filename = execFor?.(e, i);
    if (filename) lines.push(buildExecLine(filename));
  });

  let out = lines.join('\n') + '\n';
  if (trailer !== '') out += '\n' + trailer + '\n';
  return out;
}

/** Comment everything out: git sees an empty todo and aborts the rebase. */
export function abortTodo(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('#')) return line;
      return `# ${line}`;
    })
    .join('\n');
}
