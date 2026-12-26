import { describe, expect, it } from 'vitest';
import { authStorageKey } from '@/auth/storageKey';

describe('authStorageKey', () => {
  it('differs between projects and between sites on the same origin', () => {
    const keys = [
      authStorageKey('https://one.supabase.co', '/mi-plan/'),
      authStorageKey('https://two.supabase.co', '/mi-plan/'),
      authStorageKey('https://one.supabase.co', '/other/'),
    ];
    expect(new Set(keys).size).toBe(3);
    expect(keys[0]).toBe('mis-planes-auth:one:/mi-plan/');
  });
});
