import { beforeAll, describe, expect, it, vi } from 'vitest';
import { APP_NAME, CURRENT_YEAR, LAST_YEAR, SHORT_NAME } from '@/lib/edition';

type Fs = {
  readFileSync: (path: string, encoding?: 'utf8') => string & { readUInt32BE: (at: number) => number };
  readdirSync: (path: string, options: { recursive: true }) => string[];
};
let fs: Fs;

beforeAll(async () => {
  fs = await vi.importActual<Fs>('node:fs');
});

describe('edition', () => {
  it('derives the name from the year', () => {
    expect(APP_NAME).toBe(`Mi plan ${CURRENT_YEAR}`);
    expect(SHORT_NAME).toBe('Mi plan');
    expect(LAST_YEAR).toBeGreaterThan(CURRENT_YEAR);
  });

  it('is the only place where the year is written', () => {
    const sources = fs
      .readdirSync('src', { recursive: true })
      .map((file) => `src/${file.replaceAll('\\', '/')}`)
      .filter((file) => /\.(tsx?|css)$/.test(file))
      .filter((file) => !/\.test\.|^src\/test\//.test(file) && file !== 'src/lib/edition.ts');
    expect(sources.length).toBeGreaterThan(10);
    const offenders = [...sources, 'index.html', 'vite.config.ts'].filter((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return [CURRENT_YEAR, LAST_YEAR].some((year) => text.includes(String(year)));
    });
    expect(offenders).toEqual([]);
  });

  it.each([
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-maskable-512.png', 512],
    ['apple-touch-icon.png', 180],
  ])('ships %s at %i px', (file, size) => {
    // Width sits at byte 16 of a PNG.
    expect(fs.readFileSync(`public/${file}`).readUInt32BE(16)).toBe(size);
  });
});
