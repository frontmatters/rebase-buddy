import { describe, expect, it } from 'vitest';
import { isSafeTreePath, isValidRevision, isValidSha } from '../src/validation';

describe('isValidSha', () => {
  it('accepts 4 to 40 hex characters only', () => {
    expect(isValidSha('abc1')).toBe(true);
    expect(isValidSha('a'.repeat(40))).toBe(true);
    expect(isValidSha('abc')).toBe(false);
    expect(isValidSha('--output=x')).toBe(false);
    expect(isValidSha(42)).toBe(false);
  });
});

describe('isValidRevision', () => {
  it('accepts a sha, optionally with one ^ for its parent', () => {
    expect(isValidRevision('abc123')).toBe(true);
    expect(isValidRevision('abc123^')).toBe(true);
  });
  it('refuses anything else a crafted diff address could carry', () => {
    for (const rev of ['', 'HEAD', 'main', 'abc123^^', 'abc123~1', '-p', 'abc123:x', '@{-1}']) {
      expect(isValidRevision(rev)).toBe(false);
    }
  });
});

describe('isSafeTreePath', () => {
  it('accepts a relative path inside the tree', () => {
    expect(isSafeTreePath('src/a.ts')).toBe(true);
    expect(isSafeTreePath('docs/naïve file.md')).toBe(true);
    expect(isSafeTreePath('-notes.md')).toBe(true);
  });
  it('refuses absolute, escaping or NUL paths', () => {
    for (const p of ['', '/etc/passwd', '../x', 'a/../../x', 'a\0b', 42]) {
      expect(isSafeTreePath(p)).toBe(false);
    }
  });
});
