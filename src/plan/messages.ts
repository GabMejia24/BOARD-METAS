import type { ApiError } from '@/plan/api';

export const NEEDS_CONNECTION = 'Necesitas conexión para guardar cambios.';
export const LOAD_FAILED = 'No se pudo cargar tu plan. Revisa tu conexión y vuelve a intentarlo.';
export const NOT_SAVED_ON_DEVICE =
  'Este dispositivo no deja guardar. Si cierras la app antes de que se envíe, la marca se pierde.';
export const REFRESHED = 'Actualizamos tu plan. Revísalo y vuelve a guardar.';
const UNKNOWN = 'No se pudo guardar. Inténtalo de nuevo en un momento.';

const MESSAGES: Record<string, string> = {
  not_found: 'Eso ya no está. Revisa la pantalla e inténtalo otra vez.',
  plan_closed: 'Este año está cerrado y ya no se puede cambiar.',
  invalid_week: 'Esa semana no se puede ver. Elige otra.',
  close_too_early: 'Todavía no se puede cerrar el año. Podrás desde el 2 de enero.',
  balance_changed: 'Tus puntos cambiaron. Revisa el saldo y confirma otra vez.',
  other_year_open: 'Tienes otro año sin cerrar. Ciérralo antes de preparar este.',
  year_not_available: 'Todavía no puedes preparar ese año. Vuelve más adelante.',
  plan_incomplete: 'Faltan cosas: escribe tu meta, añade una acción y un premio.',
  day_one_not_available: 'Solo puedes contar desde el 1 de enero durante enero. Quita esa opción.',
  year_over: 'Ese año ya terminó, así que esto ya no se puede cambiar.',
  plan_already_active: 'Tu año ya está activo. No hace falta activarlo otra vez.',
  action_archived: 'Esta acción está archivada. Recupérala para cambiarla.',
  action_not_archived: 'Esta acción ya está en tu mandala. No hace falta recuperarla.',
  area_archived: 'Esta área está archivada. Elige otra.',
  objective_completed: 'Este objetivo ya está cumplido, así que sus pasos no se cambian.',
  plan_not_active: 'Podrás marcar cuando actives tu año.',
  year_not_started: 'Tu año todavía no empieza. Podrás hacerlo desde el 1 de enero.',
  points_spent:
    'Este cambio te quitaría puntos que ya gastaste. Si es de esta semana, inténtalo desde el lunes.',
  habit_paused: 'Este hábito está en pausa ese día. Reanúdalo para marcarlo.',
  day_not_scheduled: 'Ese día no toca este hábito.',
  day_not_open: 'Ese día ya no se puede marcar. Solo hoy y ayer.',
  already_paused: 'Este hábito ya tiene una pausa. Reanúdalo para poner otra.',
  invalid_pause_end: 'Esa fecha no sirve para la pausa. Elige una desde que empieza y dentro del año.',
  points_changed: 'El tamaño de este objetivo cambió. Revisa los puntos y confirma otra vez.',
  not_enough_points: 'Ya no te alcanzan los puntos para este premio.',
  cost_changed: 'El costo de este premio cambió. Revísalo y confirma otra vez.',
  reward_archived: 'Este premio está archivado.',
  reward_not_archived: 'Este premio ya está en tu lista. No hace falta recuperarlo.',
  reward_has_history: 'Este premio ya se canjeó, así que no se borra. Puedes archivarlo.',
  undo_too_late: 'Un canje solo se deshace el mismo día.',
  not_paused: 'Este hábito ya no está en pausa.',
  frequency_change_too_late: 'Ya no queda ningún lunes este año para cambiar la frecuencia.',
  steps_changed: 'Los pasos cambiaron mientras tanto. Revísalos y vuelve a ordenarlos.',
  square_taken: 'Esa casilla ya está ocupada. Elige otra.',
  invalid_timezone: 'No reconocemos la zona horaria de tu dispositivo. Revísala en sus ajustes.',
  wrong_action_kind: 'Eso no se puede hacer con este tipo de acción.',
  due_on_outside_plan_year: 'La fecha límite debe caer dentro del año. Elige otra.',
  due_on_before_starts_on: 'La fecha límite no puede ser anterior al día en que empieza. Elige otra.',
  starts_on_too_early: 'Esa fecha de inicio es demasiado antigua. Elige otra.',
  date_changed: 'La fecha desde la que vale cambió. Mira la nueva y confirma otra vez.',
  place_changed: 'Ese lugar cambió mientras tanto. Revísalo y vuelve a intentarlo.',
  area_not_archived: 'Esta área ya está en tu mandala. No hace falta recuperarla.',
  mandala_limit: 'Ya tienes 4 mandalas. Archiva uno para añadir otro.',
  last_mandala: 'Es tu único mandala, así que no se puede archivar.',
  mandala_archived: 'Ese mandala está archivado. Elige otro.',
  mandala_not_archived: 'Ese mandala ya está activo. No hace falta recuperarlo.',
  invalid_device: 'Este dispositivo no se pudo registrar para las notificaciones.',
  device_limit: 'Ya hay 10 dispositivos con notificaciones. Apágalas en uno para encenderlas aquí.',
  mark_too_old: 'Pasaron más de 14 días, así que ya no se puede guardar.',
  invalid_moment: 'La hora de este dispositivo no cuadra. Revísala y vuelve a marcar.',
  op_reused: UNKNOWN,
  invalid_request: UNKNOWN,
  action_has_history: 'Esta acción ya tiene registros, así que no se borra. Puedes archivarla.',
};

export function isConnectionError(error: unknown) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const message = (error as Partial<ApiError> | null)?.message ?? '';
  return /fetch|network|load failed/i.test(message);
}

/** Why the server refused a mark, whenever it is read. */
export const refusalMessage = (reason: string | undefined) =>
  reason && Object.hasOwn(MESSAGES, reason) ? MESSAGES[reason]! : UNKNOWN;

export function errorMessage(error: unknown): string {
  if (isConnectionError(error)) return NEEDS_CONNECTION;
  const { code, message } = (error ?? {}) as Partial<ApiError>;
  if (message && Object.hasOwn(MESSAGES, message)) return MESSAGES[message]!;
  // Two places taken at once, usually because another device got there first.
  if (code === '23P01' || code === '23505') return 'Ese lugar ya está ocupado. Elige otro.';
  return UNKNOWN;
}
