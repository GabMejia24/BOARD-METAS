import { describe, expect, it } from 'vitest';
import { normalizeBase } from '@/lib/basePath';

describe('normalizeBase', () => {
  it.each([
    [undefined, '/'],
    ['', '/'],
    ['/', '/'],
    ['mi-plan', '/mi-plan/'],
    ['/mi-plan', '/mi-plan/'],
    ['mi-plan/', '/mi-plan/'],
    ['//mi-plan//', '/mi-plan/'],
    [' /mi-plan/ ', '/mi-plan/'],
  ])('turns %j into %s', (value, base) => {
    expect(normalizeBase(value)).toBe(base);
  });
});
