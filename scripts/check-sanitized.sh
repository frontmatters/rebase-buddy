#!/usr/bin/env bash
# Public-release gate: nothing private may reach a public remote.
#   1. No personal paths, private addresses, personal mail domains or key shapes
#   2. No term from the private denylist, which lives outside this repo
#   3. English only in markdown
# Findings name the file, line and rule, never the matched text: a leaked key
# should not be printed a second time.
#
# Usage:
#   bash scripts/check-sanitized.sh                     # tracked files in the work tree
#   bash scripts/check-sanitized.sh --tree REV          # the files as they are in REV
#   bash scripts/check-sanitized.sh --dir DIR           # every file under DIR, such as an
#                                                       # unpacked release archive
#   bash scripts/check-sanitized.sh --commits REV...    # also each commit: added lines,
#                                                       # message, author and committer
# The pre-push hook (.githooks/pre-push) passes the commits about to be pushed.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

SELF=scripts/check-sanitized.sh
tree=""; dir=""; commits=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --tree) tree="${2:?--tree needs a revision}"; shift 2 ;;
    --dir) dir="${2:?--dir needs a directory}"; [[ -d "$dir" ]] || { echo "No directory: $dir" >&2; exit 2; }; shift 2 ;;
    --commits) shift; commits=("$@"); break ;;
    *) echo "Usage: $SELF [--tree REV | --dir DIR] [--commits REV...]" >&2; exit 2 ;;
  esac
done

# The names to keep out are private, so their lists are not in the repo:
# SANITIZE_DENYLIST (files separated by ':'), or one or more
# `git config --add sanitize.denylist <file>`. One grep -E pattern per line,
# # starts a comment. Without a readable list holding a pattern, the gate fails.
if [[ -n "${SANITIZE_DENYLIST:-}" ]]; then
  IFS=: read -r -a lists <<<"$SANITIZE_DENYLIST"
else
  lists=(); while IFS= read -r l; do lists+=("$l"); done < <(git config --get-all sanitize.denylist || true)
fi
deny=""
for l in "${lists[@]+"${lists[@]}"}"; do
  l="${l/#\~/$HOME}"
  [[ -r "$l" ]] || { echo "FAIL [denylist]   a configured denylist cannot be read." >&2; exit 1; }
  deny+="${deny:+|}$(grep -vE '^[[:space:]]*(#|$)' "$l" | paste -sd'|' - || true)"
done
deny="${deny%|}"
if [[ -z "$deny" ]]; then
  echo "FAIL [denylist]   no private denylist found." >&2
  echo "  Point to one with: git config --add sanitize.denylist /path/to/denylist.txt" >&2
  exit 1
fi

# A home path counts only at the start of a path (not $WORK/home/...) and with a
# letter after the slash: an API path like /users/$id interpolates a variable.
generic='((^|[^A-Za-z0-9_/.$-])/(Users|home)/[A-Za-z]|192\.168\.|10\.[0-9]+\.[0-9]+\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+|[A-Za-z0-9_-]\.local\b|\.ts\.net\b|@(gmail|icloud|outlook|hotmail|me)\.com|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,}|sk-ant-|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{10,}|[0-9]{8,10}:AA[A-Za-z0-9_-]{30,})'
dutch='\b(het|een|niet|wordt|worden|geen|deze|ook|naar|dus|omdat|zodat|tijdens|wijzig|gebruiker|bestand)\b'

fail=0
report() { echo "FAIL [$1] $2"; fail=1; }

# scan RULE PATTERN LABEL: reads text on stdin (a here-string, so report runs in
# this shell and its fail=1 sticks), reports each matching line number.
scan() {
  local n
  [[ -n "$2" ]] || return 0
  while IFS=: read -r n _; do report "$1" "$3:$n"; done < <(grep -inE "$2" | cut -d: -f1 || true)
}

# NUL-separated and unquoted: git quotes a non-ASCII name by default, and a
# quoted name cannot be read back, so that file would be skipped unseen.
files() {
  if [[ -n "$dir" ]]; then
    (cd "$dir" && find . -type f -print0 | while IFS= read -r -d '' p; do printf '%s\0' "${p#./}"; done)
  elif [[ -n "$tree" ]]; then git ls-tree -r -z --name-only "$tree"
  else git ls-files -z; fi
}
show() {
  if [[ -n "$dir" ]]; then cat "$dir/$1"
  elif [[ -n "$tree" ]]; then git show "$tree:$1"
  else cat "$1"; fi
}

# 1 + 2. Every tracked text file. This gate holds the generic patterns, so it is
# exempt from those, never from the denylist.
while IFS= read -r -d '' f; do
  show "$f" >/dev/null 2>&1 || { report "unread  " "$f (could not be read)"; continue; }
  show "$f" 2>/dev/null | grep -qI . || continue   # binary or empty: skip before reading it in
  content=$(show "$f" 2>/dev/null)
  [[ "$f" == "$SELF" ]] || scan "private " "$generic" "$f" <<<"$content"
  scan "denylist" "$deny" "$f" <<<"$content"
done < <(files)

# A file's name can leak as much as its content.
names=$(files | tr '\0' '\n')
while IFS= read -r f; do report "denylist" "a file name: $f"; done < <(grep -iE "$deny" <<<"$names" || true)

# 3. Dutch in any text file (docs, code comments, UI strings); five stopwords
# filter out a stray identifier. This gate lists the words, so it is exempt.
while IFS= read -r -d '' f; do
  [[ "$f" == "$SELF" ]] && continue
  show "$f" 2>/dev/null | grep -qI . || continue
  hits=$(show "$f" 2>/dev/null | grep -oiE "$dutch" | wc -l | tr -d ' ' || true)
  [[ "$hits" -ge 5 ]] && report "dutch   " "$f ($hits Dutch stopwords)"
done < <(files)

# The commits: what they add, what they say, and who they say made them.
for c in "${commits[@]+"${commits[@]}"}"; do
  short=$(git rev-parse --short "$c")
  if [[ "$(git cat-file -t "$c")" == tag ]]; then
    body=$(git cat-file -p "$c")
    scan "private " "$generic" "tag $short" <<<"$body"
    scan "denylist" "$deny" "tag $short" <<<"$body"
    continue
  fi
  meta=$(git show -s --format='%an <%ae>%n%cn <%ce>%n%B' "$c")
  scan "private " "$generic" "commit $short message/identity" <<<"$meta"
  scan "denylist" "$deny" "commit $short message/identity" <<<"$meta"
  words=$(git show -s --format=%B "$c" | grep -oiE "$dutch" | wc -l | tr -d ' ' || true)
  [[ "$words" -ge 3 ]] && report "dutch   " "commit $short message ($words Dutch stopwords)"
  # One "file<TAB>added line" per line, so a finding can name the file. The
  # prefix settings are pinned: a user's diff.noprefix would break the parse.
  added=$(git -c diff.noprefix=false -c diff.mnemonicPrefix=false -c core.quotePath=false \
      show --format= --no-color --unified=0 "$c" -- . \
    | awk '/^\+\+\+ /{ f = substr($0, 7); next } /^\+/{ print f "\t" substr($0, 2) }')
  while IFS= read -r f; do report "denylist" "commit $short adds a file named $f"; done \
    < <(git show -z --format= --name-only --diff-filter=ACR "$c" | tr '\0' '\n' | grep -iE "$deny" || true)
  for rule in generic deny; do
    pat=${!rule}
    while IFS= read -r f; do
      [[ $rule == generic && "$f" == "$SELF" ]] && continue
      report "$([[ $rule == generic ]] && echo 'private ' || echo denylist)" "commit $short adds it to $f"
    done < <(printf '%s\n' "$added" | grep -iE "$pat" | cut -f1 | sort -u || true)
  done
done

if [[ "$fail" -ne 0 ]]; then
  echo
  echo "Sanitization gate failed: fix the findings above before pushing."
  exit 1
fi
echo "Sanitization gate passed."
