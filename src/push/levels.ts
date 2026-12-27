export type ReminderLevel = 'soft' | 'hard' | 'merciless';

/** The one used while nothing has been chosen. */
export const DEFAULT_LEVEL: ReminderLevel = 'hard';

/** Each example only says what a reminder could truthfully say. */
export const LEVELS: { value: ReminderLevel; label: string; example: string }[] = [
  { value: 'soft', label: 'Suave', example: 'Hoy falta marcar «Leer 10 páginas». Todavía hay tiempo.' },
  { value: 'hard', label: 'Duro', example: 'Dijiste que lo harías. «Leer 10 páginas» sigue sin marcar.' },
  {
    value: 'merciless',
    label: 'Sin piedad',
    example: '«Leer 10 páginas» está en tu plan y hoy no tiene marca. La excusa puede esperar.',
  },
];
