import { describe, expect, it } from 'vitest';
import { ICON_NAMES, type IconName } from '@/ui/icons';
import { AREA_EXAMPLES, REWARD_EXAMPLES } from './examples';
import type { Frequency } from './types';

const MAX_TITLE = 40;
const FORBIDDEN = [
  'alcohol', 'cerveza', 'vino', 'licor', 'whisky', 'tequila', 'borrachera',
  'dieta', 'adelgaz', 'peso', 'calorias', 'ayuno', 'keto',
];

const normalized = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** First letter capital, the rest lowercase, as in "Dormir 7 horas". */
function isSentenceCase(text: string): boolean {
  const [first = '', ...rest] = [...text];
  return first === first.toUpperCase() && first !== first.toLowerCase() &&
    rest.join('') === rest.join('').toLowerCase();
}

function allTitles(): { where: string; text: string }[] {
  return AREA_EXAMPLES.flatMap((area) => [
    { where: `${area.name} (área)`, text: area.name },
    ...area.habits.map((h) => ({ where: `${area.name} hábito`, text: h.title })),
    ...area.objectives.map((o) => ({ where: `${area.name} objetivo`, text: o.title })),
  ]);
}

function expectValidFrequency(frequency: Frequency): void {
  if (frequency.mode === 'days') {
    const { weekdays } = frequency;
    expect(weekdays.length).toBeGreaterThan(0);
    for (const day of weekdays) {
      expect(Number.isInteger(day)).toBe(true);
      expect(day).toBeGreaterThanOrEqual(1);
      expect(day).toBeLessThanOrEqual(7);
    }
    expect([...weekdays].sort((a, b) => a - b)).toEqual(weekdays);
    expect(new Set(weekdays).size).toBe(weekdays.length);
  } else {
    expect(Number.isInteger(frequency.times)).toBe(true);
    expect(frequency.times).toBeGreaterThanOrEqual(1);
    expect(frequency.times).toBeLessThanOrEqual(6);
  }
}

describe('AREA_EXAMPLES', () => {
  it('tiene las 8 áreas del plan, en orden', () => {
    expect(AREA_EXAMPLES.map((a) => a.name)).toEqual([
      'Salud', 'Finanzas', 'Trabajo', 'Aprendizaje', 'Relaciones', 'Hogar', 'Mente', 'Diversión',
    ]);
  });

  it.each(AREA_EXAMPLES.map((a) => [a.name, a] as const))('%s tiene 4 hábitos y 2 objetivos', (_name, area) => {
    expect(area.habits).toHaveLength(4);
    expect(area.objectives).toHaveLength(2);
  });

  it('usa solo iconos existentes y nunca de navegación', () => {
    const names = new Set<string>(ICON_NAMES);
    const icons: IconName[] = [
      ...AREA_EXAMPLES.map((a) => a.icon),
      ...AREA_EXAMPLES.flatMap((a) => [
        ...a.habits.map((h) => h.icon),
        ...a.objectives.map((o) => o.icon),
      ]),
      ...REWARD_EXAMPLES.map((r) => r.icon),
    ];
    for (const icon of icons) {
      expect(names.has(icon)).toBe(true);
      expect(icon.startsWith('nav')).toBe(false);
    }
  });

  it('frecuencias válidas: días de 1 a 7 ordenados y sin repetir; veces de 1 a 6', () => {
    for (const area of AREA_EXAMPLES) {
      for (const habit of area.habits) expectValidFrequency(habit.frequency);
    }
  });

  it('objetivos con tamaño válido', () => {
    const sizes = new Set(['small', 'medium', 'large']);
    for (const area of AREA_EXAMPLES) {
      for (const objective of area.objectives) expect(sizes.has(objective.size)).toBe(true);
    }
  });
});

describe('textos de ejemplo', () => {
  it('títulos de 40 caracteres como máximo, sin vacíos ni espacios sobrantes', () => {
    for (const { where, text } of allTitles()) {
      expect(text, where).toBe(text.trim());
      expect(text.length, where).toBeGreaterThan(0);
      expect([...text].length, where).toBeLessThanOrEqual(MAX_TITLE);
    }
  });

  it('en mayúscula inicial, el resto en minúsculas', () => {
    for (const { where, text } of allTitles()) {
      expect(isSentenceCase(text), `${where}: "${text}"`).toBe(true);
    }
  });

  it('no repite títulos, ni siquiera entre áreas', () => {
    const titles = [
      ...allTitles().map((t) => t.text),
      ...REWARD_EXAMPLES.map((r) => r.name),
    ];
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('no menciona alcohol, dieta ni bajar de peso', () => {
    const texts = [
      ...allTitles().map((t) => t.text),
      ...REWARD_EXAMPLES.map((r) => r.name),
    ];
    for (const text of texts) {
      const plain = normalized(text);
      for (const word of FORBIDDEN) {
        expect(plain.includes(word), `"${text}" contiene "${word}"`).toBe(false);
      }
    }
  });
});

describe('REWARD_EXAMPLES', () => {
  it('tiene 6 premios con costo de la guía', () => {
    expect(REWARD_EXAMPLES).toHaveLength(6);
    for (const reward of REWARD_EXAMPLES) {
      expect([300, 1500, 6000]).toContain(reward.cost);
      expect(reward.name.trim()).toBe(reward.name);
      expect(reward.name.length).toBeGreaterThan(0);
    }
  });
});
