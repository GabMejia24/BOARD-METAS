import { activeActions } from '@/plan/logic';
import type { Action, ActionLink, Frequency, PlanData } from '@/plan/types';

/**
 * Warnings about actions that get in each other's way. They only inform, so every
 * rule here would rather stay silent than warn about something that is fine.
 */

export type Rated = {
  id: string;
  kind: Action['kind'];
  title: string;
  /** Null for objectives. */
  frequency: Frequency | null;
  minutes: number | null;
  /** A finished objective: it only keeps the pairs marked by hand. */
  done?: boolean;
};

export type Clash =
  | { type: 'repeated' | 'opposite' | 'manual'; ids: [string, string]; reason: string }
  | { type: 'overload'; ids: string[]; reason: string };

export const MAX_MINUTES_A_DAY = 180;
export const MAX_HABITS_A_DAY = 10;

/** Lowercase, without accents or punctuation; every number reads as "#". */
function normalize(title: string) {
  return title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\$/g, ' dinero ')
    // As in "cerveza 0,0", which would otherwise read as any other number.
    .replace(/\b0[.,]0\b/g, ' cero ')
    .replace(/\d+([.,:]\d+)*/g, ' # ')
    .replace(/[^a-z#]+/g, ' ')
    .trim();
}

// -- Repeated ------------------------------------------------------------------

const words = (text: string) => new Set(text.split(' '));

const IGNORED = words(
  // Empty words, then units, then numbers. "no" and "sin" stay: they turn the meaning round.
  '# de del la el los las un una unos unas y o a al en con por para mi mis me su sus que cada todo toda todos todas este esta diario diaria diariamente ' +
    'minuto minutos min hora horas h segundo segundos dia dias semana semanas mes meses ano anos vez veces kilometro kilometros km metro metros ' +
    'porcion porciones vaso vasos litro litros pagina paginas kilo kilos kg libra libras pesos dolar dolares euro euros ' +
    'uno dos tres cuatro cinco seis siete ocho nueve diez once doce quince veinte treinta cuarenta cincuenta cien mil medio media',
);
const NEGATIONS = words('no sin dejar evitar menos');
/** On their own they say nothing about what is done. */
const LIGHT = words('hacer tomar dar ir tener estar');
const SAME: Record<string, string> = { trotar: 'correr', gym: 'gimnasio', movil: 'celular', telefono: 'celular' };

const singular = (word: string) =>
  word.endsWith('iones') ? word.slice(0, -2) : word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;

function keyWords(title: string) {
  return new Set(
    normalize(title)
      .split(' ')
      .filter((word) => word && !IGNORED.has(word))
      .map(singular)
      .map((word) => SAME[word] ?? word),
  );
}

function sayTheSame(a: Set<string>, b: Set<string>) {
  if (![...a].some((word) => !LIGHT.has(word))) return false;
  const all = new Set([...a, ...b]);
  const shared = [...a].filter((word) => b.has(word)).length;
  // Three words out of four is "almost the same"; a negation in only one of them never is.
  if (shared / all.size < 0.75) return false;
  return [...all].every((word) => !NEGATIONS.has(word) || (a.has(word) && b.has(word)));
}

// -- Opposite themes -----------------------------------------------------------

/**
 * Every pattern is tied to the start of the title, so "No salir a comer" or
 * "Dejar de fumar" are not read as doing the thing.
 */
const THEMES = {
  sleepEarly: /^(dormir|dormirme|acostarme|acostarse|irme a dormir|irme a la cama) (mas )?(temprano|antes de (las #|la medianoche|medianoche))/,
  sleepHours: /^dormir (al menos |minimo )?# horas/,
  nightWork: /^((trabajar|estudiar) (de noche|por las? noches?|de madrugada|hasta (muy )?tarde|hasta la madrugada)|(hacer )?turnos? (de noche|nocturnos?))/,
  nightOut: /^(salir (de noche|de fiesta|de rumba)|ir(me)? de (fiesta|rumba)|trasnochar|acostarme tarde|desvelarme)/,
  lateScreens: /^(ver (series?|peliculas?|tv|television|videos)|jugar( videojuegos| play)?) (hasta (muy )?tarde|hasta la madrugada|de madrugada|toda la noche)/,
  wakeEarly: /^(madrugar|(levantarme|levantarse|despertar|despertarme) (mas )?temprano)/,
  saving: /^(ahorrar(?! (agua|energia|luz|electricidad|tiempo|espacio))|(apartar|juntar|reunir|guardar)\b.*\b(dinero|plata|pesos|dolares|euros|ahorrar|ahorro)\b|(crear|hacer|armar) (un |mi )?fondo\b|gastar menos\b)/,
  eatingOut: /^(salir a (comer|cenar|almorzar|desayunar)|(comer|cenar|almorzar|desayunar) (a?fuera|en la calle|en (un )?restaurantes?))/,
  delivery: /^(pedir (comida|a domicilio|delivery)|comer delivery)/,
  shopping: /^(ir(me)? de compras|comprar(me)? (ropa|zapatos|tenis|por internet))/,
  frequentTravel: /^viajar (cada (mes|semana|fin de semana)|todos los (meses|fines de semana))/,
  cookHome: /^(cocinar (en casa|mi comida|mis comidas)|comer (en casa|comida casera)|llevar (mi )?(comida|almuerzo) al trabajo)/,
  healthyFood: /^(comer (mas )?(sano|saludable|frutas?|verduras?|vegetales)|comer # porciones de (frutas?|verduras?|vegetales)|llevar una dieta (sana|saludable))/,
  junkFood: /^comer (comida (rapida|chatarra)|chatarra|frituras)/,
  phoneAway: /^(desconectar (el |mi )?(celular|movil|telefono)|(dejar|apagar) (el |mi )?(celular|movil|telefono)\b.*\b(dormir|noche|cama)|no (usar|ver) (el |las )?(celular|movil|telefono|pantallas?|redes)\b.*\b(dormir|cama|noche)|sin pantallas antes de dormir)/,
  phoneInBed: /^((usar|revisar|mirar) (el |mi )?(celular|movil|telefono)|ver (videos|tiktok|redes|instagram|reels))\b.*\b(antes de dormir|en la cama|al acostarme)/,
  loseWeight: /^(adelgazar|(bajar|perder) (de )?(# )?(de )?(peso|kilos?|libras?|kg|lb))/,
  gainWeight: /^(subir|ganar|aumentar) (de )?(# )?(de )?(peso|kilos?|libras?|kg|lb)\b/,
  noAlcohol: /^((no|dejar de) (tomar|beber) (alcohol|cerveza)|dejar de beber$|dejar (el alcohol|la cerveza)|(un mes )?sin alcohol)/,
  drinking: /^(salir a (beber|tomar (tragos|cerveza|unas? (cervezas?|copas?|tragos?)))|(tomar|beber) (una? )?(cervezas?|vino|tragos?|copas?|alcohol)\b)/,
  noSweets: /^((no|dejar de|evitar) (comer|tomar|beber) (azucar|dulces?|refrescos?|postres?|gaseosas?)|dejar (el azucar|los dulces|los refrescos|las gaseosas)|sin (azucar|dulces|refrescos)|tomar agua en (vez|lugar) de refrescos?)/,
  sweets: /^(comer (un )?(dulces?|postres?|helado|chocolate)|(tomar|beber) (un )?(refrescos?|gaseosas?))/,
  noSmoking: /^(dejar (de fumar|el cigarro|los cigarrillos)|no fumar)/,
  smoking: /^fumar\b/,
  lessSocial: /^(pasar (un dia|una semana|un mes) sin redes|dejar las redes|no usar (las )?redes|usar menos (las )?redes)/,
  posting: /^(publicar|subir|crear contenido)\b.*\b(redes|instagram|tiktok|youtube|facebook|reels)\b/,
  noCoffee: /^(dejar (el cafe|de tomar cafe)|no tomar cafe|(un mes )?sin cafe)/,
  coffee: /^(salir a )?tomar (un |una taza de )?cafe\b/,
} satisfies Record<string, RegExp>;

type Theme = keyof typeof THEMES;

/** Words that take the sting out of a theme: a beer without alcohol breaks no promise. */
const HARMLESS: Partial<Record<Theme, RegExp>> = {
  drinking: /\b(sin alcohol|cero alcohol|(cervezas?|vinos?|cocteles?) (sin|cero)|desalcoholizad[oa]s?|de jengibre|(copas?|tragos?) de (agua|leche|jugo|zumo|te|helado))\b/,
  coffee: /\b(descafeinado|sin cafeina|de cebada|de achicoria)\b/,
  sweets: /\b(sin azucar(es)?|light|zero|cero|diet|dietetic[oa]s?|saludables?)\b/,
  junkFood: /\b(saludables?|san[oa]s?|caser[oa]s?|light|al horno|freidora de aire)\b/,
  smoking: /\bsin nicotina\b/,
};

const SLEEP = 'Lo que te quita el sueño de noche compite con acostarte temprano.';
const SPENDING = 'Uno te pide guardar dinero y el otro lo gasta.';
const COOKING = 'Uno es comer lo de casa y el otro, comer de fuera.';

const OPPOSITES: [Theme, Theme, string][] = [
  ['sleepEarly', 'nightWork', SLEEP],
  ['sleepHours', 'nightWork', 'Trabajar de noche le quita horas al sueño.'],
  ['sleepEarly', 'nightOut', SLEEP],
  ['sleepEarly', 'lateScreens', SLEEP],
  ['wakeEarly', 'nightOut', 'Trasnochar hace muy difícil levantarse temprano.'],
  ['wakeEarly', 'lateScreens', 'Trasnochar hace muy difícil levantarse temprano.'],
  ['saving', 'eatingOut', SPENDING],
  ['saving', 'delivery', SPENDING],
  ['saving', 'shopping', SPENDING],
  ['saving', 'frequentTravel', SPENDING],
  ['cookHome', 'eatingOut', COOKING],
  ['cookHome', 'delivery', COOKING],
  ['healthyFood', 'junkFood', 'La comida rápida desplaza a la que quieres comer.'],
  ['phoneAway', 'phoneInBed', 'Uno aleja el celular a la hora de dormir y el otro lo acerca.'],
  ['loseWeight', 'gainWeight', 'No se puede bajar y subir de peso a la vez.'],
  ['noAlcohol', 'drinking', 'Uno deja el alcohol y el otro lo incluye.'],
  ['noSweets', 'sweets', 'Uno quita el azúcar y el otro la incluye.'],
  ['noSmoking', 'smoking', 'Uno deja el cigarro y el otro lo incluye.'],
  ['lessSocial', 'posting', 'Para publicar tienes que estar en las redes.'],
  ['noCoffee', 'coffee', 'Uno deja el café y el otro lo incluye.'],
];

function themesOf(title: string) {
  const text = normalize(title).replace(/^(quiero |voy a |intentar |tratar de |empezar a )/, '');
  return new Set(
    (Object.keys(THEMES) as Theme[]).filter((theme) => THEMES[theme].test(text) && !HARMLESS[theme]?.test(text)),
  );
}

// -- Too much in a day ---------------------------------------------------------

const DAY_NAMES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];

function dayWords(days: number[]) {
  if (days.length === 7) return 'Todos los días';
  const text = new Intl.ListFormat('es').format(days.map((day) => `los ${DAY_NAMES[day - 1]!}`));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function overloads(items: Rated[]): Clash[] {
  const habits = items.filter((item) => item.kind === 'habit' && item.frequency);
  // Counted in sevenths of a day, so N times a week adds up without fractions.
  const share = (habit: Rated, day: number) => {
    const frequency = habit.frequency!;
    if (frequency.mode === 'times') return frequency.times;
    return frequency.weekdays.includes(day) ? 7 : 0;
  };

  const over = (weight: (habit: Rated) => number, limit: number, what: string): Clash[] => {
    const counted = habits.filter((habit) => weight(habit) > 0);
    const days = [1, 2, 3, 4, 5, 6, 7].filter(
      (day) => counted.reduce((sum, habit) => sum + share(habit, day) * weight(habit), 0) > limit * 7,
    );
    if (days.length === 0) return [];
    const ids = counted.filter((habit) => days.some((day) => share(habit, day) > 0)).map((habit) => habit.id);
    return [{ type: 'overload', ids, reason: `${dayWords(days)} juntan más de ${what}.` }];
  };

  return [
    ...over((habit) => habit.minutes ?? 0, MAX_MINUTES_A_DAY, '3 horas de hábitos'),
    ...over(() => 1, MAX_HABITS_A_DAY, `${MAX_HABITS_A_DAY} hábitos`),
  ];
}

// -- All together --------------------------------------------------------------

export const pairKey = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);

/** Every clash among these actions, one per pair at most. */
export function findClashes(items: Rated[], links: ActionLink[]): Clash[] {
  const said = new Map(links.map((link) => [pairKey(link.a, link.b), link.kind]));
  const read = items.map((item) => ({ ...item, words: keyWords(item.title), themes: themesOf(item.title) }));
  const clashes: Clash[] = [];

  read.forEach((a, i) => {
    for (const b of read.slice(i + 1)) {
      const kind = said.get(pairKey(a.id, b.id));
      if (kind === 'ok') continue;
      const ids: [string, string] = [a.id, b.id];
      if (kind === 'clash') {
        clashes.push({ type: 'manual', ids, reason: 'Tú marcaste que chocan.' });
      } else if (a.done || b.done) {
        continue;
      } else if (a.kind === 'habit' && b.kind === 'habit' && sayTheSame(a.words, b.words)) {
        clashes.push({ type: 'repeated', ids, reason: 'Parecen el mismo hábito.' });
      } else {
        const opposite = OPPOSITES.find(
          ([x, y]) => (a.themes.has(x) && b.themes.has(y)) || (a.themes.has(y) && b.themes.has(x)),
        );
        if (opposite) clashes.push({ type: 'opposite', ids, reason: opposite[2] });
      }
    }
  });

  return [...clashes, ...overloads(items)];
}

/** The actions not archived, each habit with the frequency it is heading to. */
export function ratedActions(data: PlanData): Rated[] {
  return activeActions(data)
    .map((action) => {
      const latest = data.schedules
        .filter((s) => s.actionId === action.id)
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
        .at(-1);
      return {
        id: action.id,
        kind: action.kind,
        title: action.title,
        frequency: action.kind === 'habit' ? (latest?.frequency ?? null) : null,
        minutes: action.minutes,
        done: action.completedOn !== null,
      };
    });
}

/** What would clash for one action if it were saved like this; `draft` replaces or joins it. */
export function clashesWith(data: PlanData, draft: Rated): Clash[] {
  const items = [...ratedActions(data).filter((item) => item.id !== draft.id), draft];
  return findClashes(items, data.links).filter((clash) => clash.ids.includes(draft.id));
}
