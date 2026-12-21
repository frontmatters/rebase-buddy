// Integration tests for the module-level git helpers: real git in a
// throwaway repo. The GitService class itself stays out of scope (it depends
// on a running rebase); the helpers are purely repo in, data out.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitService, activeRebaseTodoPath, listRebaseCandidates, workingTreeDirty } from '../src/gitService';

function git(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
}

let repo: string;

beforeAll(() => {
  // realpath: git returns resolved paths (/var → /private/var on macOS).
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'rb-gitservice-')));
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.name', 'Fixture User'], repo);
  git(['config', 'user.email', 'fixture@example.com'], repo);
  for (const [n, msg] of [['one', 'first'], ['two', 'second'], ['three', 'third']] as const) {
    writeFileSync(path.join(repo, 'a.txt'), `${n}\n`);
    git(['add', '.'], repo);
    git(['commit', '-qm', msg], repo);
  }
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('listRebaseCandidates', () => {
  it('falls back to the recent history when origin has no default branch', async () => {
    const records = await listRebaseCandidates(repo);
    expect(records.map((r) => r.subject)).toEqual(['third', 'second', 'first']);
    // The root commit is recognizable by its lack of parents (→ --root).
    expect(records[2].parents).toEqual([]);
    expect(records[0].parents).toHaveLength(1);
  });

  it('limits the range to the merge-base with the origin default branch', async () => {
    const firstSha = git(['rev-list', '--max-parents=0', 'HEAD'], repo).trim();
    git(['update-ref', 'refs/remotes/origin/main', firstSha], repo);
    git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repo);

    const records = await listRebaseCandidates(repo);
    expect(records.map((r) => r.subject)).toEqual(['third', 'second']);
  });
});

describe('workingTreeDirty', () => {
  it('is false for a clean tree and ignores untracked files', async () => {
    expect(await workingTreeDirty(repo)).toBe(false);
    writeFileSync(path.join(repo, 'untracked.txt'), 'x\n');
    expect(await workingTreeDirty(repo)).toBe(false);
  });

  it('is true when a tracked file changed', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'dirty\n');
    expect(await workingTreeDirty(repo)).toBe(true);
    git(['checkout', '--', '.'], repo);
    expect(await workingTreeDirty(repo)).toBe(false);
  });
});

describe('activeRebaseTodoPath', () => {
  it('is undefined without a rebase and finds the todo of a running one', async () => {
    expect(await activeRebaseTodoPath(repo)).toBeUndefined();

    const rebaseDir = path.join(repo, '.git', 'rebase-merge');
    mkdirSync(rebaseDir);
    writeFileSync(path.join(rebaseDir, 'git-rebase-todo'), 'pick abc123 test\n');
    expect(await activeRebaseTodoPath(repo)).toBe(path.join(rebaseDir, 'git-rebase-todo'));

    rmSync(rebaseDir, { recursive: true });
  });
});

describe('GitService.fromTodoPath', () => {
  // A rebase todo as git writes it, inside the given git dir.
  function fakeRebase(gitDir: string): string {
    const rebaseDir = path.join(gitDir, 'rebase-merge');
    mkdirSync(rebaseDir, { recursive: true });
    writeFileSync(path.join(rebaseDir, 'git-rebase-todo'), 'pick abc123 test\n');
    return path.join(rebaseDir, 'git-rebase-todo');
  }

  it('finds the root of a plain repository', async () => {
    const todo = fakeRebase(path.join(repo, '.git'));
    expect((await GitService.fromTodoPath(todo)).repoRoot).toBe(repo);
    rmSync(path.dirname(todo), { recursive: true });
  });

  it('finds the root of a linked worktree', async () => {
    const wt = path.join(path.dirname(repo), `${path.basename(repo)}-wt`);
    git(['worktree', 'add', '-q', wt, '-b', 'wt-branch'], repo);
    const todo = fakeRebase(path.join(repo, '.git', 'worktrees', path.basename(wt)));
    expect((await GitService.fromTodoPath(todo)).repoRoot).toBe(wt);
    git(['worktree', 'remove', '--force', wt], repo);
  });

  it('finds the root of a submodule', async () => {
    const sub = realpathSync(mkdtempSync(path.join(tmpdir(), 'rb-sub-')));
    git(['init', '-q', '-b', 'main'], sub);
    git(['-c', 'user.name=Fixture User', '-c', 'user.email=fixture@example.com', 'commit', '-q', '--allow-empty', '-m', 'sub'], sub);
    git(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'mod'], repo);
    const todo = fakeRebase(path.join(repo, '.git', 'modules', 'mod'));
    expect((await GitService.fromTodoPath(todo)).repoRoot).toBe(path.join(repo, 'mod'));
    git(['rm', '-q', '-f', 'mod'], repo);
    rmSync(path.join(repo, '.git', 'modules'), { recursive: true, force: true });
    rmSync(sub, { recursive: true, force: true });
  });

  it('finds a repository whose git dir lives elsewhere, given its workspace folder', async () => {
    const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'rb-sep-')));
    const store = realpathSync(mkdtempSync(path.join(tmpdir(), 'rb-sep-store-')));
    git(['init', '-q', '-b', 'main', '--separate-git-dir', path.join(store, 'g'), work], tmpdir());
    const todo = fakeRebase(path.join(store, 'g'));
    await expect(GitService.fromTodoPath(todo)).rejects.toThrow();
    expect((await GitService.fromTodoPath(todo, [work])).repoRoot).toBe(work);
    rmSync(work, { recursive: true, force: true });
    rmSync(store, { recursive: true, force: true });
  });

  it('does not take a workspace folder for a different repository', async () => {
    const other = realpathSync(mkdtempSync(path.join(tmpdir(), 'rb-ws-')));
    git(['init', '-q', '-b', 'main'], other);
    const evil = path.join(repo, 'evil2');
    for (const d of ['objects', 'refs']) mkdirSync(path.join(evil, d), { recursive: true });
    writeFileSync(path.join(evil, 'HEAD'), 'ref: refs/heads/main\n');
    const todo = fakeRebase(evil);
    await expect(GitService.fromTodoPath(todo, [other, repo])).rejects.toThrow();
    rmSync(evil, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });

  it('refuses a fake git dir that a cloned repository tracks', async () => {
    // The "other" repository the fake folder points at: it must never be read.
    const other = realpathSync(mkdtempSync(path.join(tmpdir(), 'rb-other-')));
    git(['init', '-q', '-b', 'main'], other);
    const evil = path.join(repo, 'evil');
    for (const d of ['objects', 'refs']) mkdirSync(path.join(evil, d), { recursive: true });
    writeFileSync(path.join(evil, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(path.join(evil, 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${other}\n`);
    writeFileSync(path.join(evil, 'gitdir'), `${path.join(other, '.git')}\n`);
    const todo = fakeRebase(evil);
    await expect(GitService.fromTodoPath(todo)).rejects.toThrow();

    // A pointer back into the fake folder itself must not make it count as a repository.
    writeFileSync(path.join(evil, 'gitdir'), `${path.join(evil, 'HEAD')}\n`);
    await expect(GitService.fromTodoPath(todo)).rejects.toThrow();
    rmSync(evil, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
});
