# Rebase Buddy

Interactive rebase editor with commit details for VS Code — free and minimal.

![Rebase Buddy in dark mode](docs/media/screenshot-dark.png)

Registers a custom editor for git's `git-rebase-todo` file: run `git rebase -i`
and reorder commits with drag & drop, change actions inline (pick, reword,
edit, squash, fixup, drop), and inspect every commit's changed files with
one-click native diffs. Git stays the executor; this is a smart editor for
git's own todo file, nothing more.

## Demo

![Rebase Buddy demo: changing an action and editing a commit message inline](docs/media/demo.gif)

## Install

Install **Rebase Buddy** from the Extensions view (`⇧⌘X`, search for
"Rebase Buddy"), or via the command line:

```sh
code --install-extension frontmatters.rebase-buddy
```

## Getting started

1. Open the command palette (`⇧⌘P`) and run **Rebase Buddy: Enable as Git
   rebase editor**. This points `git config --global sequence.editor` at
   VS Code, remembering any previous value.
2. Run `git rebase -i <ref>` from any terminal. The editor opens
   automatically.
3. Reorder commits, pick actions, inspect changes, then **Start rebase** —
   or **Abort** to leave your branch untouched.

**Rebase Buddy: Disable** restores your previous `sequence.editor` at any
time.

### No terminal needed

**Rebase Buddy: Interactive rebase from here…** (command palette) lists the
commits on your branch; pick the oldest one you want to rewrite and the
editor opens directly — the IntelliJ workflow. This works per invocation
and does not require Enable.

### Keyboard

`↑↓` select · `⌥↑↓` move · `P R E S F D` set the action of the selected
commit (pick, reword, edit, squash, fixup, drop).

### Settings

| Setting | Default | Purpose |
|---|---|---|
| `rebaseBuddy.defaultOrder` | `newest-first` | Initial display order of the commit list |
| `rebaseBuddy.detailsWidth` | `340` | Initial width of the details panel (px) |
| `rebaseBuddy.confirmAbort` | `true` | Require a second click to confirm Abort |
| `rebaseBuddy.showBaseCommit` | `true` | Show the base commit, greyed out and read-only |
| `rebaseBuddy.showActionHints` | `true` | Show action descriptions in the action menu; off gives a compact menu |

## Building from source

```sh
npm install
npm run build
npm run package        # produces rebase-buddy-<version>.vsix
code --install-extension rebase-buddy-*.vsix
```

For development: `npm run watch`, `npm test` (parser unit tests),
`scripts/fixture-repo.sh` (prints the path to a throwaway repo with eight
commits), and F5 in VS Code for an Extension Development Host.

### The sanitization gate

Every push, and every `npm run package`, runs `scripts/check-sanitized.sh`. It stops a push
when a tracked file, a file name, or a commit that is new to the remote (its added lines,
message, author or committer) contains a home directory path, a private network address, a
personal mail address, something shaped like a key, or a name from your private denylist.
`npm run package` also checks every file inside the built `.vsix`. A finding names the file
and line, never the matched text.

The denylists hold names you do not want to publish, so they live outside the repo. Point the
gate to them and turn the hook on, once per clone:

```sh
git config --add sanitize.denylist /path/to/denylist.txt   # one grep -E pattern per line
git config core.hooksPath .githooks
```

Without a denylist the gate fails. `npm run test:sanitize` runs its own tests.

## Design

See `docs/specs/2026-07-09-rebase-buddy-design.md`.

---

© 2026 [Frontmatters](https://frontmatters.dev) · MIT
