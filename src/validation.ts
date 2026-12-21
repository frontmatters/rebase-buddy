// Checks for values that reach git arguments from the webview or from a
// diff address. No vscode import, so they are tested on their own.

/** A commit sha from the webview: hex only, so it can never be read as an
 * option (defense in depth next to --end-of-options in GitService). */
export function isValidSha(sha: unknown): sha is string {
  return typeof sha === 'string' && /^[0-9a-f]{4,40}$/i.test(sha);
}

/** A revision in a diff address: a sha, or a sha followed by one `^` for its
 * parent. The diff editor builds nothing else. */
export function isValidRevision(rev: unknown): rev is string {
  return typeof rev === 'string' && /^[0-9a-f]{4,40}\^?$/i.test(rev);
}

/** A file path in a diff address: relative and inside the tree. A leading
 * `-` is a legal file name: git gets `<rev>:<path>` after --end-of-options. */
export function isSafeTreePath(file: unknown): file is string {
  if (typeof file !== 'string' || file === '' || file.includes('\0')) return false;
  if (file.startsWith('/')) return false;
  return !file.split('/').includes('..');
}
