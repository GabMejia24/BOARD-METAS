import { describe, expect, it } from 'vitest';
import { suggestIcon } from './suggestIcon';

describe('suggestIcon', () => {
  it.each([
    ['Dormir 7 horas', 'luna'],
    ['Correr', 'zapatilla'],
    ['Leer 20 minutos', 'libro'],
    ['Pagar una deuda', 'tarjeta'],
    ['Pintar el cuarto', 'rodillo'],
  ])('sugiere el icono de "%s"', (text, icon) => {
    expect(suggestIcon(text)).toBe(icon);
  });

  it.each([
    ['asdf'],
    [''],
    ['   '],
    ['Ver el atardecer'],
  ])('devuelve null sin palabra clave: "%s"', (text) => {
    expect(suggestIcon(text)).toBeNull();
  });

  it('ignora mayúsculas y tildes', () => {
    expect(suggestIcon('DÓRMIR temprano')).toBe('luna');
    expect(suggestIcon('Médico de cabecera')).toBe('cruz');
    expect(suggestIcon('ahórrar para el viaje')).toBe('cartera');
    expect(suggestIcon('ESCRIBIR un correo')).toBe('documento');
  });

  it('ignora los signos de puntuación alrededor de la palabra', () => {
    expect(suggestIcon('¡Correr más rápido!')).toBe('zapatilla');
    expect(suggestIcon('(leer)')).toBe('libro');
  });

  it('no confunde palabras que solo contienen una clave', () => {
    expect(suggestIcon('casado')).toBeNull();
    expect(suggestIcon('Casarme este año')).toBeNull();
    expect(suggestIcon('par')).toBeNull();
    expect(suggestIcon('parque')).toBeNull();
    expect(suggestIcon('correa')).toBeNull();
    expect(suggestIcon('lector')).toBeNull();
  });

  it('comprar sugiere la cartera, no nada por "par"', () => {
    expect(suggestIcon('Comprar')).toBe('cartera');
  });

  it('gana la palabra que aparece primero en el texto', () => {
    expect(suggestIcon('Cocinar y limpiar')).toBe('olla');
    expect(suggestIcon('Limpiar y cocinar')).toBe('brillo');
    expect(suggestIcon('Pagar la factura de la luz')).toBe('tarjeta');
  });

  it('busca en todo el texto aunque la primera palabra no coincida', () => {
    expect(suggestIcon('Hoy voy a correr')).toBe('zapatilla');
  });

  it('nunca devuelve un icono de navegación', () => {
    const texts = ['Hoy', 'Mapa', 'Revisión', 'Mandala', 'Premios', 'Hoy y mandala'];
    for (const text of texts) {
      expect(suggestIcon(text)?.startsWith('nav') ?? false).toBe(false);
    }
  });
});
