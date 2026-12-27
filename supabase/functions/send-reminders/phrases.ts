// What the notifications say. Pure data and a pure picker, tested without Deno.
//
// The sting goes at the excuse and at the promise, never at the person: nothing
// about body, weight, worth or food, no threats and no punishments. A phrase
// only asserts what is recorded (marks missing, times planned, the hour chosen):
// nothing about motives, time available or what was done in real life. The
// comeback is calm on every level. The facts come in the {slots}:
//   {habit}  the habit          {streak} "12 días" or "3 semanas"
//   {left}   pending (2 or more) {done}, {total} of today's list
//   {missed} times in a row without marking it (2 or more)
//   {days}   days without marking anything (5 or more)

export type Level = 'soft' | 'hard' | 'merciless';

export type Situation =
  | 'pending'
  | 'closing_one'
  | 'closing_some'
  | 'closing_low'
  | 'streak_risk'
  | 'missed'
  | 'comeback'
  | 'test';

export const PHRASES: Record<Level, Record<Situation, string[]>> = {
  soft: {
    pending: [
      'Es la hora que elegiste. Todavía puedes hacerlo.',
      'Esto sigue sin marcar. Todavía estás a tiempo.',
      'Te lo propusiste. Hoy es buen día para cumplirlo.',
      'Aún está sin marcar. Puedes hacerlo y anotarlo ahora.',
    ],
    closing_one: [
      'Solo falta marcar {habit}. Todavía estás a tiempo.',
      'Te queda uno: {habit}. Vale la pena cerrarlo.',
      'Marca {habit} y aquí terminas.',
      'Queda {habit} sin marcar. Un último paso.',
    ],
    closing_some: [
      'Te faltan {left}. Elige uno y empieza por ahí.',
      'Vas {done} de {total}. Todavía puedes sumar.',
      'Quedan {left} por marcar. Con calma, pero hoy.',
      'Ya llevas {done} de {total}. No lo dejes a medias.',
    ],
    closing_low: [
      'Hoy vas {done} de {total}. Uno más ya cambia el día.',
      'Quedan {left} pendientes. Empieza por el más fácil.',
      'El día no ha terminado. Vas {done} de {total}.',
      'Faltan {left}. Todavía puedes cumplirte hoy.',
    ],
    streak_risk: [
      'Tienes {streak} de racha en {habit}. Cuídala hoy.',
      'Tu racha de {streak} en {habit} depende de hoy.',
      'Has sostenido {habit} por {streak}. Sigue hoy.',
      'Hoy se decide si tus {streak} de racha continúan.',
    ],
    missed: [
      'Van {missed} veces sin marcar {habit}. Hoy puedes retomarlo.',
      'Una marca hoy corta las {missed} veces sin marcar {habit}.',
      '{habit} lleva {missed} veces en blanco. Vuelve hoy.',
      '{habit} quedó sin marcar {missed} veces. Que hoy sí.',
    ],
    comeback: [
      'Llevas {days} días sin marcar. Vuelve con uno solo: {habit}.',
      'No hace falta hacerlo todo. Hoy, solo {habit}.',
      'Son {days} días sin marcas. Retoma con {habit} y nada más.',
      'Para volver basta con uno. Prueba con {habit}.',
    ],
    test: [
      'Listo. Así te voy a recordar lo que te propusiste.',
      'Funciona. Te avisaré a las horas que elijas.',
      'Prueba recibida. Este es el tono suave.',
      'Todo en orden. Aquí llegarán tus recordatorios.',
    ],
  },
  hard: {
    pending: [
      'Elegiste esta hora. La excusa no estaba en el plan.',
      'Lo pusiste en tu plan y sigue sin marca.',
      'Dijiste que sí a esto. Ahora toca demostrarlo.',
      'Más tarde es la forma educada de decir que no.',
      'Si lo dejas para luego, ¿cómo quieres que termine la noche?',
    ],
    closing_one: [
      'Falta {habit}. ¿Mañana te va a gustar haber dejado solo uno?',
      'Solo {habit} te separa de cumplirte aquí.',
      'Dejar {habit} en blanco es darle la razón a la excusa.',
      'Queda {habit}. ¿Cómo lo vas a explicar mañana?',
    ],
    closing_some: [
      'Faltan {left}. Lo prometido no se cumple solo.',
      'Vas {done} de {total}. A medias no era el plan.',
      'Quedan {left}. El tiempo corre y las excusas no suman.',
      'Te faltan {left}. ¿Qué vas a pensar mañana si quedan así?',
    ],
    closing_low: [
      'Marcados {done} de {total}. Te habías propuesto {total}.',
      'Faltan {left}. No dejes que la excusa decida por ti.',
      'El plan decía {total} y van {done} marcados. ¿Lo dejas así?',
      'Quedan {left} sin marcar. ¿Cómo lo vas a ver mañana?',
    ],
    streak_risk: [
      'Tienes {streak} de racha en {habit}. Hoy está en juego.',
      '{streak} cumpliendo {habit}. No rompas la racha por una excusa.',
      'Tu racha de {streak} depende de {habit}, hoy.',
      'Construiste {streak} de racha. Marcar {habit} la sostiene.',
    ],
    missed: [
      '{missed} veces seguidas sin marcar {habit}. ¿Cuántas más?',
      'Van {missed} en blanco con {habit}. ¿Hasta cuándo la excusa?',
      '{habit}: {missed} veces prometido y sin marcar.',
      'Tu plan pedía {habit} y van {missed} veces en blanco.',
    ],
    comeback: [
      'Llevas {days} días sin marcar. Hoy empieza solo con {habit}.',
      'Vuelve con uno solo: {habit}. Lo demás puede esperar.',
      'Son {days} días sin marcas. Tu plan sigue aquí: empieza por {habit}.',
      'Hoy se puede retomar. Basta con un hábito: {habit}.',
    ],
    test: [
      'Funciona. Desde ahora la excusa tiene competencia.',
      'Prueba recibida. Cuando algo quede pendiente, lo sabrás.',
      'Así va a sonar lo que dejes sin marcar.',
      'Listo. Después no digas que se te pasó.',
    ],
  },
  merciless: {
    pending: [
      'Aquí está tu hora. ¿O la promesa era de adorno?',
      'Escribirlo fue fácil. ¿Y la marca?',
      'Cada "ahora voy" le da ventaja a la excusa.',
      'No necesitas ganas. No negocies con la excusa.',
      'Tu plan no acepta intenciones. Solo cuenta lo marcado.',
    ],
    closing_one: [
      'Un solo pendiente: {habit}. ¿De verdad vas a fallar por uno?',
      'Falta {habit}. No hay excusa lo bastante grande para uno.',
      '¿Vas a romper tu palabra justo por {habit}?',
      'Queda {habit}. ¿Qué te vas a decir mañana si sigue en blanco?',
    ],
    closing_some: [
      'Prometiste {total} y van {done} marcados. ¿Y el resto?',
      'Vas {done} de {total}. ¿La otra parte es para la excusa?',
      '{left} pendientes. ¿Mañana vas a decir que se te olvidó?',
      'Te faltan {left}. ¿Con qué pretexto se van a quedar así?',
    ],
    closing_low: [
      '{done} de {total} marcados. ¿Tu "lo voy a hacer" era solo eso?',
      'Faltan {left}. ¿El plan iba en serio?',
      'Vas {done} de {total}. ¿Te vas a acostar así?',
      '{left} sin marca. ¿Te vas a creer el próximo "mañana"?',
    ],
    streak_risk: [
      '{streak} de racha en juego. ¿De verdad la tiras hoy?',
      'Si {habit} queda en blanco, tu racha de {streak} paga la excusa.',
      'Juntaste {streak} de racha. Para perderla basta no hacer nada.',
      'Hoy {habit} decide si tus {streak} iban en serio.',
    ],
    missed: [
      '{missed} veces seguidas en blanco. ¿Qué excusa toca hoy?',
      '{habit} lleva {missed} veces sin marca. ¿Y tu palabra?',
      'Van {missed} en blanco. ¿La excusa va a ser tu respuesta?',
      'Prometiste {habit}. Van {missed} veces sin marca.',
    ],
    comeback: [
      'Van {days} días sin marcas. Está bien, retoma con {habit}.',
      'Hoy no hace falta todo. Solo {habit}.',
      'Tu plan te espera sin cuentas. Vuelve a él con {habit}.',
      'Un paso para volver: {habit}. Nada más por hoy.',
    ],
    test: [
      'Funciona. ¿Todavía vas a decir que se te olvidó?',
      'Prueba recibida. Tus excusas quedan avisadas.',
      'Así se escucha una promesa cuando la dejas pendiente.',
      'Listo. Desde aquí te voy a preguntar por lo que no marques.',
    ],
  },
};

const DAY = 86_400_000;

/** Days since 1970 and a small hash, so that the same subject changes phrase every day. */
export function phraseIndex(date: string, ref: string, count: number): number {
  let hash = 0;
  for (const char of ref) hash = (hash * 31 + char.charCodeAt(0)) % 1009;
  return (Math.floor(Date.parse(date) / DAY) + hash) % count;
}

/** A phrase that differs from the one of the day before for the same ref and situation. */
export function phrase(
  level: Level,
  situation: Situation,
  date: string,
  ref: string,
  slots: Record<string, string | number> = {},
): string {
  const list = PHRASES[level][situation];
  const text = list[phraseIndex(date, ref, list.length)]!;
  return text.replace(/\{(\w+)\}/g, (slot, name: string) => String(slots[name] ?? slot));
}
