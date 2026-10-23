import { describe, expect, test } from 'bun:test';
import { resolveBasePathFromPathname } from '../src/utils/connection';

describe('resolveBasePathFromPathname', () => {
  test('root hosting yields empty base path', () => {
    expect(resolveBasePathFromPathname('/management.html')).toBe('');
    expect(resolveBasePathFromPathname('/')).toBe('');
    expect(resolveBasePathFromPathname('')).toBe('');
  });

  test('sub-path hosting keeps prefix', () => {
    expect(resolveBasePathFromPathname('/cpa001/management.html')).toBe('/cpa001');
    expect(resolveBasePathFromPathname('/cpa001/')).toBe('/cpa001');
    expect(resolveBasePathFromPathname('/a/b/management.html')).toBe('/a/b');
  });
});
