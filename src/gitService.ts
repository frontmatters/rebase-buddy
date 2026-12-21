// All git access: execFile (no shell), NUL-separated formats, and a
// per-SHA cache for commit details. No vscode import, so this stays
// testable on its own.

import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import {
  COMMIT_FORMAT, mergeFileChanges, parseCommitRecords, parseNameStatusZ, parseNumstatZ,
} from './gitParsers';
import type { CommitRecord } from './gitParsers';
import type { CommitDetails, RepoInfo } from './shared/messages';

// Git finds the repository from cwd; a GIT_DIR or similar left in the
// environment would point every call at one fixed repository instead.
const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_CEILING_DIRECTORIES'].includes(k)));

function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env: GIT_ENV, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout);
    });
  });
}

/** Where the working tree of a git dir may be, read from plain files so git
 * never runs with a config from a folder that is not trusted yet. Every
 * candidate is verified by the caller. */
async function rootCandidates(gitDir: string, trustedRoots: string[]): Promise<string[]> {
  const fromFiles: string[] = [];
  try {
    // A linked worktree: `gitdir` holds the path of the worktree's `.git` file.
    fromFiles.push(path.dirname((await readFile(path.join(gitDir, 'gitdir'), 'utf8')).trim()));
  } catch { /* not a linked worktree */ }
  try {
    // A submodule: `core.worktree` in its config, relative to the git dir.
    const config = await readFile(path.join(gitDir, 'config'), 'utf8');
    const worktree = /^\s*worktree\s*=\s*(.+?)\s*$/im.exec(config)?.[1];
    if (worktree) fromFiles.push(path.resolve(gitDir, worktree));
  } catch { /* no config */ }
  // These paths come from files that may be fake: never touch a network mount
  // they name (macOS mounts /net/<host> on first access).
  const local = fromFiles.filter((c) => !/^\/(net|Network)(\/|$)/.test(c));
  // The workspace folders the user opened: they cover a repository whose git dir
  // lives elsewhere (`git init --separate-git-dir`). Verified like the others.
  const candidates = [path.dirname(gitDir), ...local, ...trustedRoots];
  const resolved: string[] = [];
  for (const c of candidates) {
    try { resolved.push(await realpath(c)); } catch { /* does not exist */ }
  }
  return resolved;
}

/** Candidate starting points for `rebase -i`: the current branch down to the
 * merge-base with origin's default branch (the natural rebase scope),
 * falling back to the last `limit` commits when that cannot be determined
 * or is empty (no remote, or we are on the default branch). */
export async function listRebaseCandidates(root: string, limit = 50): Promise<CommitRecord[]> {
  let range = 'HEAD';
  try {
    const def = (await git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], root)).trim();
    if (def && (await git(['rev-list', '--count', `${def}..HEAD`], root)).trim() !== '0') {
      range = `${def}..HEAD`;
    }
  } catch { /* no remote default branch: fall back to the limit */ }
  return parseCommitRecords(await git(['log', `--format=${COMMIT_FORMAT}`, '-n', String(limit), range], root));
}

/** Absolute path to the todo of an already running interactive rebase, otherwise undefined. */
export async function activeRebaseTodoPath(root: string): Promise<string | undefined> {
  const gitDir = (await git(['rev-parse', '--absolute-git-dir'], root)).trim();
  const todo = path.join(gitDir, 'rebase-merge', 'git-rebase-todo');
  try {
    await readFile(todo);
    return todo;
  } catch {
    return undefined;
  }
}

/** True for staged or unstaged changes. Untracked files do not block a
 * rebase, so they do not count (-uno). */
export async function workingTreeDirty(root: string): Promise<boolean> {
  return (await git(['status', '--porcelain', '-uno'], root)).trim() !== '';
}

export class GitService {
  private detailsCache = new Map<string, CommitDetails>();

  private constructor(
    readonly repoRoot: string,
    private readonly rebaseDir: string,
  ) {}

  /** Resolve the repository root from the todo path. The folder around the
   * todo is not trusted: a cloned repository can track a fake `rebase-merge/`
   * with its own HEAD, config or `gitdir` pointer, so git is never pointed at
   * it with `--git-dir`. Each candidate root is accepted only when git,
   * finding the repository from that root on its own, reports this very git
   * dir. Candidates: the parent of a plain `.git`, the `gitdir` pointer of a
   * linked worktree, and the `core.worktree` of a submodule. */
  static async fromTodoPath(todoPath: string, trustedRoots: string[] = []): Promise<GitService> {
    const rebaseDir = path.dirname(todoPath);
    const gitDir = await realpath(path.dirname(rebaseDir));

    for (const candidate of await rootCandidates(gitDir, trustedRoots)) {
      // Inside the git dir itself, git would take the folder for a bare repository.
      if (candidate === gitDir || candidate.startsWith(gitDir + path.sep)) continue;
      try {
        const [found, root] = (await git(
          ['-c', 'safe.bareRepository=explicit', 'rev-parse', '--absolute-git-dir', '--show-toplevel'], candidate,
        )).split('\n').map((l) => l.trim());
        if (root && (await realpath(found)) === gitDir) return new GitService(root, rebaseDir);
      } catch { /* not a repository, or not this one: try the next candidate */ }
    }
    throw new Error(`${rebaseDir} does not belong to a repository on this machine; not opening it.`);
  }

  /** Branch + onto from the rebase-merge state files next to the todo. */
  async repoInfo(): Promise<RepoInfo> {
    const info: RepoInfo = { root: this.repoRoot };
    try {
      const headName = (await readFile(path.join(this.rebaseDir, 'head-name'), 'utf8')).trim();
      info.branch = headName.replace(/^refs\/heads\//, '');
    } catch { /* detached or missing state file: show no branch name */ }
    info.commitUrlBase = await this.commitUrlBase();
    try {
      const onto = (await readFile(path.join(this.rebaseDir, 'onto'), 'utf8')).trim();
      const record = parseCommitRecords(await git(
        ['show', '--no-patch', `--format=${COMMIT_FORMAT}`, onto], this.repoRoot,
      ))[0];
      info.onto = record.shortSha;
      info.ontoSubject = record.subject;
    } catch { /* onto is purely informational */ }
    return info;
  }

  /** Absolute path for a message-edit file in the rebase-merge folder.
   * That folder lives exactly as long as the rebase (git removes it on
   * finish and on abort) and survives conflict pauses. */
  messageFilePath(filename: string): string {
    if (!/^rb-msg-[0-9a-f]{4,40}-\d+$/.test(filename)) {
      throw new Error(`unsafe message filename: ${filename}`);
    }
    return path.join(this.rebaseDir, filename);
  }

  /** Batch: metadata for all shas in one git call (without file stats). */
  async commitMeta(shas: string[]): Promise<Map<string, CommitDetails>> {
    const out = new Map<string, CommitDetails>();
    if (shas.length === 0) return out;

    try {
      const records = parseCommitRecords(await git(
        ['show', '--no-patch', `--format=${COMMIT_FORMAT}`, '--end-of-options', ...shas], this.repoRoot,
      ));
      for (let i = 0; i < records.length; i++) {
        // Map on the sha as it appears in the todo (usually abbreviated).
        out.set(shas[i] ?? records[i].sha, { ...records[i], files: [] });
      }
    } catch {
      // One unfindable sha makes the batch fail; fall back to per-sha so the
      // rest of the list still gets metadata.
      for (const sha of shas) {
        try {
          const record = parseCommitRecords(await git(
            ['show', '--no-patch', `--format=${COMMIT_FORMAT}`, '--end-of-options', sha], this.repoRoot,
          ))[0];
          if (record) out.set(sha, { ...record, files: [] });
        } catch { /* the row then shows only the todo line */ }
      }
    }
    return out;
  }

  /** Full details including file changes; cached per sha. */
  async commitDetails(sha: string): Promise<CommitDetails> {
    const cached = this.detailsCache.get(sha);
    if (cached) return cached;

    const [meta, numstatOut, nameStatusOut] = await Promise.all([
      this.commitMeta([sha]),
      git(['show', '--format=', '--numstat', '-z', '-M', '--end-of-options', sha], this.repoRoot),
      git(['show', '--format=', '--name-status', '-z', '-M', '--end-of-options', sha], this.repoRoot),
    ]);
    const details = meta.get(sha);
    if (!details) throw new Error(`commit ${sha} not found`);

    details.files = mergeFileChanges(parseNumstatZ(numstatOut), parseNameStatusZ(nameStatusOut));
    this.detailsCache.set(sha, details);
    return details;
  }

  /** Web URL prefix for commit pages on origin (GitHub/Gitea/GitLab
   * share the /commit/ path). Undefined without a usable remote. */
  private async commitUrlBase(): Promise<string | undefined> {
    try {
      const remote = (await git(['remote', 'get-url', 'origin'], this.repoRoot)).trim();
      const ssh = /^(?:ssh:\/\/)?(?:[\w.-]+@)?([\w.-]+(?::\d+)?)[:/](.+?)(?:\.git)?$/;
      if (remote.startsWith('http://') || remote.startsWith('https://')) {
        return `${remote.replace(/\.git$/, '')}/commit/`;
      }
      const match = ssh.exec(remote);
      if (match) return `https://${match[1].replace(/:\d+$/, '')}/${match[2]}/commit/`;
    } catch { /* no remote: hide the link */ }
    return undefined;
  }

  /** File content at a given revision; empty string for non-existent
   * sides (added files, root commits). */
  async fileAt(rev: string, filePath: string): Promise<string> {
    try {
      return await git(['show', '--end-of-options', `${rev}:${filePath}`], this.repoRoot);
    } catch {
      return '';
    }
  }
}
