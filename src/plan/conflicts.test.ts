import { describe, expect, it } from 'vitest';
import { findClashes, type Rated } from '@/plan/conflicts';
import type { Frequency } from '@/plan/types';

const daily: Frequency = { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] };
const times = (n: number): Frequency => ({ mode: 'times', times: n });
const habit = (id: string, title = id, frequency: Frequency = daily, minutes: number | null = null): Rated => ({
  id,
  kind: 'habit',
  title,
  frequency,
  minutes,
});
const objective = (title: string): Rated => ({ id: title, kind: 'objective', title, frequency: null, minutes: null });
const types = (items: Rated[]) => findClashes(items, []).map((c) => c.type);

describe("the person's 15 actions", () => {
  it('give no warning among themselves', () => {
    const items = [
      habit('Agradecer tres cosas del día'),
      habit('Caminar 30 minutos', undefined, times(3), 30),
      habit('Cocinar en casa', undefined, times(3)),
      habit('Comer 5 porciones de fruta y verdura'),
      objective('Comparar mi cambio durante el año'),
      objective('Completar 12 semanas de entrenamiento'),
      objective('Correr 5 kilómetros'),
      habit('Desconectar el celular al dormir'),
      habit('Dormir 7 horas'),
      habit('Entrenar fuerza', undefined, times(3), 45),
      habit('Estirar 10 minutos', undefined, times(5), 10),
      objective('Hacerme un chequeo médico'),
      objective('Medir mi punto de partida'),
      habit('Planear mis entrenamientos de la semana', undefined, times(1)),
      habit('Tomar agua en vez de refrescos'),
    ];
    expect(findClashes(items, [])).toEqual([]);
  });
});

describe('repeated', () => {
  it.each([
    ['Caminar 30 minutos', 'Caminar 45 min'],
    ['Leer 20 minutos', 'Leer 10 páginas'],
    ['Meditar', 'Meditar 10 minutos cada día'],
    ['Revisar mis gastos', 'Revisar el gasto'],
    ['Correr', 'Trotar 2 km'],
  ])('%s and %s', (a, b) => {
    expect(types([habit('a', a), habit('b', b)])).toEqual(['repeated']);
  });

  it.each([
    ['Dormir 7 horas', 'Desconectar el celular al dormir'],
    ['Caminar 30 minutos', 'Correr 5 kilómetros'],
    ['Comer fruta', 'No comer fruta de noche'],
    ['Ver series', 'No ver series'],
    ['Llamar a mi mamá', 'Llamar a mi papá'],
    ['Entrenar fuerza', 'Planear mis entrenamientos de la semana'],
    ['Tomar 8 vasos', 'Tomar 2 litros'],
    ['30 minutos', '40 minutos'],
  ])('not %s and %s', (a, b) => {
    expect(types([habit('a', a), habit('b', b)])).toEqual([]);
  });

  it('is only about habits', () => {
    expect(types([habit('a', 'Correr'), objective('Correr')])).toEqual([]);
  });
});

describe('opposite themes', () => {
  it.each([
    ['Dormir temprano', 'Trabajar de noche'],
    ['Dormir 8 horas', 'Trabajar de noche en encargos'],
    ['Acostarme antes de las 10', 'Ver series hasta tarde'],
    ['Madrugar', 'Salir de fiesta'],
    ['Ahorrar', 'Salir a comer'],
    ['Reunir RD$50,000', 'Ir de compras'],
    ['Apartar dinero para ahorrar', 'Pedir comida a domicilio'],
    ['Cocinar en casa', 'Cenar fuera'],
    ['Comer sano', 'Comer comida rápida'],
    ['Desconectar el celular al dormir', 'Ver videos en la cama'],
    ['Bajar 10 libras', 'Ganar peso'],
    ['No tomar alcohol', 'Tomar una cerveza'],
    ['Dejar de fumar', 'Fumar solo uno'],
    ['Pasar una semana sin redes sociales', 'Publicar en Instagram'],
    ['Dejar el café', 'Salir a tomar un café'],
    ['Tomar agua en vez de refrescos', 'Tomar un refresco'],
  ])('%s against %s', (a, b) => {
    expect(types([habit('a', a), habit('b', b)])).toEqual(['opposite']);
    expect(types([habit('b', b), habit('a', a)])).toEqual(['opposite']);
  });

  it('includes objectives, and explains itself', () => {
    const [clash] = findClashes([objective('Ahorrar para un carro'), habit('Salir a cenar')], []);
    expect(clash).toMatchObject({ type: 'opposite', reason: 'Uno te pide guardar dinero y el otro lo gasta.' });
  });

  it.each([
    ['Ahorrar agua', 'Salir a comer'],
    ['Ahorrar', 'No salir a comer'],
    ['Ahorrar', 'Dejar de pedir comida a domicilio'],
    ['Ahorrar para viajar', 'Hacer un viaje en familia'],
    ['Dormir temprano', 'No trabajar de noche'],
    ['Dormir 7 horas', 'Salir de fiesta'],
    ['Dejar de fumar', 'No fumar'],
    ['Juntar a mis amigos', 'Salir a comer'],
    ['Dejar de beber refrescos', 'Tomar una cerveza'],
  ])('not %s and %s', (a, b) => {
    expect(types([habit('a', a), habit('b', b)])).toEqual([]);
  });
});

describe('qualifiers that take the sting out', () => {
  it.each([
    ['Dejar el alcohol', 'Tomar cerveza sin alcohol'],
    ['Dejar el alcohol', 'Tomar cerveza 0,0'],
    ['Dejar el alcohol', 'Tomar una cerveza cero'],
    ['Dejar el alcohol', 'Tomar una copa de agua'],
    ['Dejar el alcohol', 'Tomar vinagre de manzana'],
    ['Dejar el café', 'Tomar café descafeinado'],
    ['Dejar el café', 'Tomar un café sin cafeína'],
    ['Sin azúcar', 'Tomar un refresco sin azúcar'],
    ['Sin azúcar', 'Tomar refrescos light'],
    ['Sin azúcar', 'Comer un postre saludable'],
    ['Comer sano', 'Comer comida rápida saludable'],
    ['Comer verduras', 'Comer frituras en freidora de aire'],
    ['Dejar de fumar', 'Fumar sin nicotina'],
  ])('%s and %s', (a, b) => {
    expect(types([habit('a', a), habit('b', b)])).toEqual([]);
  });
});

describe('finished objectives', () => {
  const done = { ...objective('Ahorrar'), done: true };

  it('raise no warning on their own, but keep what was marked by hand', () => {
    expect(types([done, habit('b', 'Salir a comer')])).toEqual([]);
    expect(findClashes([done, habit('b', 'Leer')], [{ a: done.id, b: 'b', kind: 'clash' }])).toMatchObject([
      { type: 'manual' },
    ]);
  });
});

describe('what the person said', () => {
  const items = [habit('a', 'Ahorrar'), habit('b', 'Salir a comer'), habit('c', 'Leer')];

  it('silences a dismissed pair, whatever the order', () => {
    expect(findClashes(items, [{ a: 'b', b: 'a', kind: 'ok' }])).toEqual([]);
  });

  it('adds a pair marked by hand, once', () => {
    const clashes = findClashes(items, [
      { a: 'a', b: 'b', kind: 'clash' },
      { a: 'a', b: 'c', kind: 'clash' },
    ]);
    expect(clashes.map((c) => c.type)).toEqual(['manual', 'manual']);
  });
});

describe('too much in a day', () => {
  const several = (count: number, frequency: Frequency = daily, minutes: number | null = null) =>
    Array.from({ length: count }, (_, i) => habit(`h${i}`, `Cosa${'x'.repeat(i)}`, frequency, minutes));

  it('takes 10 habits and 180 minutes as fine', () => {
    expect(findClashes(several(10, daily, 18), [])).toEqual([]);
  });

  it('warns at 11 habits', () => {
    const [clash] = findClashes(several(11), []);
    expect(clash).toMatchObject({ type: 'overload', reason: 'Todos los días juntan más de 10 hábitos.' });
  });

  it('names the days that pass 3 hours', () => {
    const items = [
      habit('a', 'Estudiar', { mode: 'days', weekdays: [1, 6] }, 120),
      habit('b', 'Entrenar', { mode: 'days', weekdays: [1, 6] }, 61),
    ];
    expect(findClashes(items, [])).toEqual([
      { type: 'overload', ids: ['a', 'b'], reason: 'Los lunes y los sábados juntan más de 3 horas de hábitos.' },
    ]);
  });

  it('spreads N times a week over the days', () => {
    // 600 minutes 3 times a week is 257 a day; twice a week is 171.
    expect(types([habit('a', 'Estudiar', times(3), 600)])).toEqual(['overload']);
    expect(types([habit('a', 'Estudiar', times(2), 600)])).toEqual([]);
    expect(findClashes(several(14, times(5)), [])).toEqual([]);
    expect(findClashes(several(15, times(5)), [])).toHaveLength(1);
  });

  it('counts habits without minutes only for the number', () => {
    expect(findClashes([habit('a', 'Estudiar', daily, 180), habit('b', 'Leer')], [])).toEqual([]);
  });
});
