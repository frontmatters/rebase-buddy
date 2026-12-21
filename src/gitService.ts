// Alle git-toegang: execFile (geen shell), NUL-gescheiden formaten, en een
// per-SHA cache voor commit details. Geen vscode-import zodat dit los
// testbaar blijft.

import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import {
  COMMIT_FORMAT, mergeFileChanges, parseCommitRecords, parseNameStatusZ, parseNumstatZ,
} from './gitParsers';
import type { CommitRecord } from './gitParsers';
import type { CommitDetails, RepoInfo } from './shared/messages';

function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout);
    });
  });
}

/** Where the working tree of a git dir may be, read from plain files so git
 * never runs with a config from a folder that is not trusted yet. Every
 * candidate is verified by the caller. */
async function rootCandidates(gitDir: string): Promise<string[]> {
  const candidates = [path.dirname(gitDir)];
  try {
    // A linked worktree: `gitdir` holds the path of the worktree's `.git` file.
    candidates.push(path.dirname((await readFile(path.join(gitDir, 'gitdir'), 'utf8')).trim()));
  } catch { /* not a linked worktree */ }
  try {
    // A submodule: `core.worktree` in its config, relative to the git dir.
    const config = await readFile(path.join(gitDir, 'config'), 'utf8');
    const worktree = /^\s*worktree\s*=\s*(.+?)\s*$/im.exec(config)?.[1];
    if (worktree) candidates.push(path.resolve(gitDir, worktree));
  } catch { /* no config */ }
  const resolved: string[] = [];
  for (const c of candidates) {
    try { resolved.push(await realpath(c)); } catch { /* does not exist */ }
  }
  return resolved;
}

/** Kandidaat-startpunten voor `rebase -i`: de huidige branch tot aan de
 * merge-base met origin's default branch (de natuurlijke rebase-scope),
 * met de laatste `limit` commits als fallback wanneer die niet bepaalbaar
 * of leeg is (geen remote, of we staan óp de default branch). */
export async function listRebaseCandidates(root: string, limit = 50): Promise<CommitRecord[]> {
  let range = 'HEAD';
  try {
    const def = (await git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], root)).trim();
    if (def && (await git(['rev-list', '--count', `${def}..HEAD`], root)).trim() !== '0') {
      range = `${def}..HEAD`;
    }
  } catch { /* geen remote default branch: val terug op de limiet */ }
  return parseCommitRecords(await git(['log', `--format=${COMMIT_FORMAT}`, '-n', String(limit), range], root));
}

/** Absoluut pad naar de todo van een al lopende interactive rebase, anders undefined. */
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

/** True bij staged of unstaged wijzigingen. Untracked files blokkeren een
 * rebase niet en tellen dus niet mee (-uno). */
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
  static async fromTodoPath(todoPath: string): Promise<GitService> {
    const rebaseDir = path.dirname(todoPath);
    const gitDir = await realpath(path.dirname(rebaseDir));

    for (const candidate of await rootCandidates(gitDir)) {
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

  /** Branch + onto uit de rebase-merge state-bestanden die naast de todo liggen. */
  async repoInfo(): Promise<RepoInfo> {
    const info: RepoInfo = { root: this.repoRoot };
    try {
      const headName = (await readFile(path.join(this.rebaseDir, 'head-name'), 'utf8')).trim();
      info.branch = headName.replace(/^refs\/heads\//, '');
    } catch { /* detached of ontbrekend state-bestand: geen branchnaam tonen */ }
    info.commitUrlBase = await this.commitUrlBase();
    try {
      const onto = (await readFile(path.join(this.rebaseDir, 'onto'), 'utf8')).trim();
      const record = parseCommitRecords(await git(
        ['show', '--no-patch', `--format=${COMMIT_FORMAT}`, onto], this.repoRoot,
      ))[0];
      info.onto = record.shortSha;
      info.ontoSubject = record.subject;
    } catch { /* onto is puur informatief */ }
    return info;
  }

  /** Absoluut pad voor een message-edit-bestand in de rebase-merge map.
   * Die map leeft precies zo lang als de rebase (git ruimt 'm op bij
   * afronden én abort) en overleeft conflict-pauzes. */
  messageFilePath(filename: string): string {
    if (!/^rb-msg-[0-9a-f]{4,40}-\d+$/.test(filename)) {
      throw new Error(`unsafe message filename: ${filename}`);
    }
    return path.join(this.rebaseDir, filename);
  }

  /** Batch: metadata voor alle sha's in één git-aanroep (zonder file stats). */
  async commitMeta(shas: string[]): Promise<Map<string, CommitDetails>> {
    const out = new Map<string, CommitDetails>();
    if (shas.length === 0) return out;

    try {
      const records = parseCommitRecords(await git(
        ['show', '--no-patch', `--format=${COMMIT_FORMAT}`, '--end-of-options', ...shas], this.repoRoot,
      ));
      for (let i = 0; i < records.length; i++) {
        // Map op de sha zoals die in de todo staat (meestal verkort).
        out.set(shas[i] ?? records[i].sha, { ...records[i], files: [] });
      }
    } catch {
      // Eén onvindbare sha laat de batch falen; val terug op per-sha zodat de
      // rest van de lijst gewoon metadata krijgt.
      for (const sha of shas) {
        try {
          const record = parseCommitRecords(await git(
            ['show', '--no-patch', `--format=${COMMIT_FORMAT}`, '--end-of-options', sha], this.repoRoot,
          ))[0];
          if (record) out.set(sha, { ...record, files: [] });
        } catch { /* rij toont dan alleen de todo-regel */ }
      }
    }
    return out;
  }

  /** Volledige details inclusief file changes; gecachet per sha. */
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

  /** Web-URL-prefix voor commit-pagina's op origin (GitHub/Gitea/GitLab
   * delen het /commit/-pad). Undefined zonder bruikbare remote. */
  private async commitUrlBase(): Promise<string | undefined> {
    try {
      const remote = (await git(['remote', 'get-url', 'origin'], this.repoRoot)).trim();
      const ssh = /^(?:ssh:\/\/)?(?:[\w.-]+@)?([\w.-]+(?::\d+)?)[:/](.+?)(?:\.git)?$/;
      if (remote.startsWith('http://') || remote.startsWith('https://')) {
        return `${remote.replace(/\.git$/, '')}/commit/`;
      }
      const match = ssh.exec(remote);
      if (match) return `https://${match[1].replace(/:\d+$/, '')}/${match[2]}/commit/`;
    } catch { /* geen remote: link verbergen */ }
    return undefined;
  }

  /** Bestandsinhoud op een bepaalde revisie; lege string voor niet-bestaande
   * kanten (added files, root commits). */
  async fileAt(rev: string, filePath: string): Promise<string> {
    try {
      return await git(['show', '--end-of-options', `${rev}:${filePath}`], this.repoRoot);
    } catch {
      return '';
    }
  }
}
