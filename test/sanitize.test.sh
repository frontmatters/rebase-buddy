#!/usr/bin/env bash
# sanitize.test.sh — the sanitization gate stops private data in files, in
# history and in commit identities, never prints what it found, fails closed
# without a denylist, and the pre-push hook blocks a push that carries a leak.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ROOT=$PWD
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
nope() { FAIL=$((FAIL+1)); printf '  FAIL %s\n     %s\n' "$1" "${2:-}"; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT

# Leaks are assembled at run time, so this file itself stays clean.
TERM_PRIVATE="acmeprivate"
HOME_PATH="/Us""ers/alice/notes.txt"
TOKEN="gh""p_$(printf 'a%.0s' {1..36})"
MAIL="someone@gm""ail.com"
printf '# private names\n%s\n' "$TERM_PRIVATE" > "$WORK/denylist.txt"

# fresh REPO: a clean repo with the gate, one commit, identity from example.com.
fresh() {
  rm -rf "$WORK/repo"; mkdir -p "$WORK/repo/scripts" "$WORK/repo/.githooks"
  cp "$ROOT/scripts/check-sanitized.sh" "$WORK/repo/scripts/"
  cp "$ROOT/.githooks/pre-push" "$WORK/repo/.githooks/"
  ( cd "$WORK/repo" && git init -q -b main && git config user.name Dev && git config user.email dev@example.com \
    && git config sanitize.denylist "$WORK/denylist.txt" \
    && echo "A tool that keeps secrets out of plain files." > README.md \
    && echo 'printf "%s\n" "$WORK/home/x"' > run.sh \
    && git add -A && git commit -qm "initial" )
}
# The gate reads what git tracks (a push publishes nothing else), so new files are added first.
gate() { ( cd "$WORK/repo" && bash scripts/check-sanitized.sh "$@" 2>&1 ); }
commit() { ( cd "$WORK/repo" && git add -A && git commit -qm "${1:-change}" ); }

fresh
out=$(gate); rc=$?
[[ $rc -eq 0 ]] && ok "a clean repo passes (a \$WORK/home path is not a home directory)" || nope "clean repo" "$out"

out=$( cd "$WORK/repo" && git config --unset sanitize.denylist && bash scripts/check-sanitized.sh 2>&1 ); rc=$?
[[ $rc -ne 0 && "$out" == *"no private denylist"* ]] && ok "without a denylist it fails closed" || nope "fail closed" "$out"

fresh; echo "contact $TERM_PRIVATE support" > "$WORK/repo/notes.md"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"denylist"*"notes.md:1"* ]] && ok "a denylisted name in a file fails, with file and line" || nope "denylisted name" "$out"
[[ "$out" != *"$TERM_PRIVATE"* ]] && ok "the finding does not repeat the name" || nope "name repeated" "$out"

fresh; echo "cat $HOME_PATH" > "$WORK/repo/run.sh"
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"private"*"run.sh:1"* ]] && ok "a home directory path fails" || nope "home path" "$out"

fresh; echo "token=$TOKEN" > "$WORK/repo/conf.sh"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" != *"$TOKEN"* ]] && ok "a key-shaped value fails and is not printed" || nope "token" "$out"

fresh; echo "user $TERM_PRIVATE" > "$WORK/repo/fixture.sh"; commit "add fixture"
echo "user otheruser" > "$WORK/repo/fixture.sh"; commit "neutral fixture"
out=$(gate); rc=$?
[[ $rc -eq 0 ]] && ok "a leak removed again is gone from the files" || nope "tree after removal" "$out"
out=$(gate --tree HEAD --commits $(cd "$WORK/repo" && git rev-list HEAD~2..HEAD)); rc=$?
[[ $rc -ne 0 && "$out" == *"adds it to fixture.sh"* ]] && ok "but the commit that added it still fails" || nope "history leak" "$out"

fresh; ( cd "$WORK/repo" && echo x >> README.md && git add -A && git -c user.email="$MAIL" commit -qm "edit" )
out=$(gate --commits HEAD); rc=$?
[[ $rc -ne 0 && "$out" == *"message/identity"* && "$out" != *"$MAIL"* ]] && ok "a personal mail address as author fails" || nope "author mail" "$out"

DUTCH="Dit is e""en test en h""et wo""rdt ni""et na""ar de""ze map gestuurd."
fresh; printf '%s\n' "$DUTCH" > "$WORK/repo/docs.md"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"dutch"*"docs.md"* ]] && ok "Dutch prose in markdown fails" || nope "dutch" "$out"
fresh; printf '// %s\n' "$DUTCH" > "$WORK/repo/main.ts"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"dutch"*"main.ts"* ]] && ok "a Dutch code comment fails too" || nope "dutch code" "$out"
fresh; echo x >> "$WORK/repo/README.md"; commit "$DUTCH"
out=$(gate --commits HEAD); rc=$?
[[ $rc -ne 0 && "$out" == *"commit"*"message"*"Dutch"* ]] && ok "a Dutch commit message fails" || nope "dutch message" "$out"

fresh; printf 'PNG\0\0\1binary' > "$WORK/repo/logo.png"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -eq 0 && "$out" != *"null byte"* ]] && ok "a binary file is skipped quietly" || nope "binary file" "$out"

fresh; printf '# only a comment\n\n' > "$WORK/empty.txt"
out=$( cd "$WORK/repo" && git config sanitize.denylist "$WORK/empty.txt" && bash scripts/check-sanitized.sh 2>&1 ); rc=$?
[[ $rc -ne 0 && "$out" == *"no private denylist"* ]] && ok "a denylist with only comments fails closed" || nope "empty denylist" "$out"

fresh; printf 'toolname-x\n' > "$WORK/tools.txt"
( cd "$WORK/repo" && git config --add sanitize.denylist "$WORK/tools.txt" ); echo "built with toolname-x" > "$WORK/repo/notes.md"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"notes.md:1"* ]] && ok "a second denylist file is read too" || nope "second list" "$out"
echo "made for $TERM_PRIVATE" > "$WORK/repo/credits.md"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"credits.md:1"* ]] && ok "and the first one still counts" || nope "first list" "$out"
out=$( cd "$WORK/repo" && SANITIZE_DENYLIST="$WORK/denylist.txt:$WORK/tools.txt" bash scripts/check-sanitized.sh 2>&1 ); rc=$?
[[ $rc -ne 0 && "$out" == *"notes.md:1"* ]] && ok "SANITIZE_DENYLIST takes several files" || nope "env lists" "$out"

fresh; printf '# %s\n' "$TERM_PRIVATE" >> "$WORK/repo/scripts/check-sanitized.sh"; commit "gate edit"
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"denylist"*"scripts/check-sanitized.sh"* ]] && ok "the gate's own file is not exempt from the denylist" || nope "self tree" "$out"
out=$(gate --tree HEAD~1 --commits HEAD); rc=$?
[[ $rc -ne 0 && "$out" == *"adds it to scripts/check-sanitized.sh"* ]] && ok "nor is a commit that edits it" || nope "self commit" "$out"

fresh; echo "user $TERM_PRIVATE" > "$WORK/repo/fixture.sh"; commit "fixture"
git -C "$WORK/repo" config diff.noprefix true
out=$(gate --tree HEAD~1 --commits HEAD); rc=$?
[[ $rc -ne 0 && "$out" == *"adds it to fixture.sh"* ]] && ok "a user's diff.noprefix does not break the file names" || nope "noprefix" "$out"

fresh; mkdir -p "$WORK/repo/docs/$TERM_PRIVATE"; echo "plain" > "$WORK/repo/docs/$TERM_PRIVATE/plan.md"; commit "plan"
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"a file name"* ]] && ok "a denylisted name in a file path fails" || nope "file name" "$out"
( cd "$WORK/repo" && git rm -rq docs && git commit -qm "drop plan" )
out=$(gate --tree HEAD --commits $(cd "$WORK/repo" && git rev-list HEAD~2..HEAD)); rc=$?
[[ $rc -ne 0 && "$out" == *"adds a file named"* ]] && ok "and so does a commit that once added that path" || nope "file name in history" "$out"

fresh; printf 'user %s\n' "$TERM_PRIVATE" > "$WORK/repo/caf$(printf '\303\251').md"; git -C "$WORK/repo" add -A
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"denylist"* ]] && ok "a file with a non-ASCII name is checked, not skipped" || nope "non-ascii name" "$out"
out=$(gate --tree "$(git -C "$WORK/repo" write-tree)"); rc=$?
[[ $rc -ne 0 && "$out" == *"denylist"* ]] && ok "also when read from a tree" || nope "non-ascii name in tree" "$out"

fresh; mv "$WORK/repo/README.md" "$WORK/README.moved"   # tracked, but gone from the work tree
out=$(gate); rc=$?
[[ $rc -ne 0 && "$out" == *"README.md (could not be read)"* ]] && ok "a file that cannot be read fails instead of being skipped" || nope "unreadable" "$out"

# An unpacked release archive: every file counts, also ones git never saw.
mkdir -p "$WORK/pkg/extension/dist"; echo "ok" > "$WORK/pkg/extension/README.md"
fresh; out=$(gate --dir "$WORK/pkg"); rc=$?
[[ $rc -eq 0 ]] && ok "a clean unpacked package passes" || nope "clean dir" "$out"
echo "var home='$HOME_PATH'" > "$WORK/pkg/extension/dist/extension.js"
out=$(gate --dir "$WORK/pkg"); rc=$?
[[ $rc -ne 0 && "$out" == *"extension/dist/extension.js:1"* ]] && ok "a leak inside an unpacked package fails" || nope "dir leak" "$out"

# The hook: a bare remote, a leak in a commit, then a clean push.
fresh; git init -q --bare "$WORK/remote.git"
( cd "$WORK/repo" && git config core.hooksPath .githooks && git remote add pub "$WORK/remote.git" )
echo "user $TERM_PRIVATE" > "$WORK/repo/fixture.sh"; commit "fixture"
out=$( cd "$WORK/repo" && git push -q pub main 2>&1 ); rc=$?
[[ $rc -ne 0 && -z "$(git -C "$WORK/remote.git" for-each-ref)" ]] && ok "pre-push blocks a push that carries a leak" || nope "hook blocks" "$out"
( cd "$WORK/repo" && git reset -q --hard HEAD~1 )
out=$( cd "$WORK/repo" && git push -q pub main 2>&1 ); rc=$?
[[ $rc -eq 0 ]] && ok "pre-push lets a clean push through" || nope "hook allows" "$out"
( cd "$WORK/repo" && git tag -a v1 -m "release for $TERM_PRIVATE" )
out=$( cd "$WORK/repo" && git push -q pub v1 2>&1 ); rc=$?
[[ $rc -ne 0 ]] && ok "pre-push blocks a tag whose message leaks" || nope "tag message" "$out"

# A commit already on another remote is still new to the public one: a new
# branch, first pushed to a private mirror, then to the public remote.
git init -q --bare "$WORK/mirror.git"
( cd "$WORK/repo" && git remote add mirror "$WORK/mirror.git" && git checkout -q -b topic )
echo "user $TERM_PRIVATE" > "$WORK/repo/fixture.sh"; commit "fixture again"
echo "user otheruser" > "$WORK/repo/fixture.sh"; commit "neutral again"   # clean files, leak only in history
( cd "$WORK/repo" && git -c core.hooksPath=/dev/null push -q mirror topic )
out=$( cd "$WORK/repo" && git push -q pub topic 2>&1 ); rc=$?
[[ $rc -ne 0 && "$out" == *"adds it to fixture.sh"* ]] && ok "a commit on a private mirror is still checked for the public remote" || nope "per remote" "$out"

echo
echo "sanitize: $PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
