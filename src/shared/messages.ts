// Shared protocol between extension host and webview.
// The todo file stays the single source of truth: after every mutation the
// webview sends the full entry list (`setEntries`); the host serializes it
// back to text. Coarse-grained but race-free.

export type TodoAction = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';

export interface ActionEntry {
  kind: 'action';
  action: TodoAction;
  /** SHA as it appears in the todo file (usually abbreviated). */
  sha: string;
  subject: string;
  /** Optional fixup flag: -C or -c (use the message from this commit). */
  flag?: string;
  /** New commit message (full, subject+body), display only;
   * the host is authoritative and ignores this value in setEntries. */
  editedMessage?: string;
}

/** Line we do not edit but do show in place: exec, break, label, … */
export interface RawEntry {
  kind: 'raw';
  text: string;
}

export type TodoEntry = ActionEntry | RawEntry;

export interface FileChange {
  path: string;
  oldPath?: string;
  /** Git status letter: A, M, D, R, C, T, … */
  status: string;
  /** null for binary files. */
  added: number | null;
  deleted: number | null;
}

export interface CommitDetails {
  sha: string;
  shortSha: string;
  author: string;
  email: string;
  /** ISO-8601 author date. */
  date: string;
  subject: string;
  body: string;
  parents: string[];
  files: FileChange[];
}

export interface RepoInfo {
  /** Branch being rebased, without refs/heads/ prefix. */
  branch?: string;
  /** Abbreviated SHA of the onto commit. */
  onto?: string;
  ontoSubject?: string;
  root: string;
  /** Web URL prefix for commits on the remote (…/commit/), if derivable. */
  commitUrlBase?: string;
}

export interface UserPrefs {
  defaultOrder: 'oldest-first' | 'newest-first';
  detailsWidth: number;
  confirmAbort: boolean;
  showBaseCommit: boolean;
  showActionHints: boolean;
}

export type ToWebview =
  | { type: 'init'; entries: TodoEntry[]; repo: RepoInfo; prefs: UserPrefs }
  | { type: 'entries'; entries: TodoEntry[] }
  | { type: 'details'; sha: string; details: CommitDetails | null; error?: string };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'setEntries'; entries: TodoEntry[] }
  | { type: 'requestDetails'; sha: string }
  | { type: 'openDiff'; sha: string; file: FileChange }
  | { type: 'copySha'; sha: string }
  | { type: 'openCommit'; sha: string }
  | { type: 'editMessage'; index: number; message: string }
  | { type: 'revertMessage'; index: number }
  | { type: 'start' }
  | { type: 'abort' };
