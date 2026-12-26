import type { IconName } from '@/ui/icons';
import type { Frequency, ObjectiveSize } from './types';

export type HabitExample = { title: string; icon: IconName; frequency: Frequency };
export type ObjectiveExample = { title: string; icon: IconName; size: ObjectiveSize };

export type AreaExample = {
  name: string;
  icon: IconName;
  habits: readonly [HabitExample, HabitExample, HabitExample, HabitExample];
  objectives: readonly [ObjectiveExample, ObjectiveExample];
};

export type RewardExample = { name: string; icon: IconName; cost: number };

export const AREA_EXAMPLES: readonly AreaExample[] = [
  {
    name: 'Salud',
    icon: 'cruz',
    habits: [
      { title: 'Caminar 30 minutos', icon: 'zapatilla', frequency: { mode: 'days', weekdays: [1, 3, 5] } },
      { title: 'Dormir 7 horas', icon: 'luna', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
      { title: 'Estirar 10 minutos', icon: 'zapatilla', frequency: { mode: 'times', times: 5 } },
      { title: 'Cocinar en casa', icon: 'olla', frequency: { mode: 'times', times: 3 } },
    ],
    objectives: [
      { title: 'Correr 5 kilómetros', icon: 'zapatilla', size: 'medium' },
      { title: 'Hacerme un chequeo médico', icon: 'cruz', size: 'small' },
    ],
  },
  {
    name: 'Finanzas',
    icon: 'moneda',
    habits: [
      { title: 'Revisar mis gastos', icon: 'recibo', frequency: { mode: 'times', times: 1 } },
      { title: 'Apartar dinero para ahorrar', icon: 'moneda', frequency: { mode: 'days', weekdays: [1] } },
      { title: 'Pagar la tarjeta completa', icon: 'tarjeta', frequency: { mode: 'days', weekdays: [5] } },
      { title: 'Revisar mi cuenta bancaria', icon: 'banco', frequency: { mode: 'times', times: 2 } },
    ],
    objectives: [
      { title: 'Crear un fondo de emergencia', icon: 'cartera', size: 'large' },
      { title: 'Saldar una deuda pequeña', icon: 'tarjeta', size: 'medium' },
    ],
  },
  {
    name: 'Trabajo',
    icon: 'maletin',
    habits: [
      { title: 'Planear mi semana', icon: 'calendario', frequency: { mode: 'days', weekdays: [1] } },
      { title: 'Responder correos importantes', icon: 'documento', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5] } },
      { title: 'Terminar la jornada a tiempo', icon: 'maletin', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5] } },
      { title: 'Ordenar mi escritorio', icon: 'caja', frequency: { mode: 'times', times: 1 } },
    ],
    objectives: [
      { title: 'Terminar un proyecto pendiente', icon: 'maletin', size: 'medium' },
      { title: 'Actualizar mi currículum', icon: 'documento', size: 'small' },
    ],
  },
  {
    name: 'Aprendizaje',
    icon: 'birrete',
    habits: [
      { title: 'Leer 20 minutos', icon: 'libro', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
      { title: 'Estudiar un idioma', icon: 'birrete', frequency: { mode: 'days', weekdays: [1, 3, 5] } },
      { title: 'Escuchar un podcast educativo', icon: 'musica', frequency: { mode: 'times', times: 3 } },
      { title: 'Practicar la escritura', icon: 'documento', frequency: { mode: 'times', times: 2 } },
    ],
    objectives: [
      { title: 'Completar un curso en línea', icon: 'birrete', size: 'medium' },
      { title: 'Leer doce libros este año', icon: 'libro', size: 'large' },
    ],
  },
  {
    name: 'Relaciones',
    icon: 'corazon',
    habits: [
      { title: 'Llamar a un familiar', icon: 'telefono', frequency: { mode: 'times', times: 2 } },
      { title: 'Cenar en familia', icon: 'cubiertos', frequency: { mode: 'days', weekdays: [7] } },
      { title: 'Quedar con un amigo', icon: 'personas', frequency: { mode: 'times', times: 1 } },
      { title: 'Decir algo bonito a alguien', icon: 'corazon', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
    ],
    objectives: [
      { title: 'Organizar una salida con amigos', icon: 'personas', size: 'small' },
      { title: 'Hacer un viaje en familia', icon: 'maleta', size: 'medium' },
    ],
  },
  {
    name: 'Hogar',
    icon: 'casa',
    habits: [
      { title: 'Hacer la cama', icon: 'casa', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
      { title: 'Ordenar una zona de la casa', icon: 'caja', frequency: { mode: 'times', times: 2 } },
      { title: 'Limpiar la cocina', icon: 'brillo', frequency: { mode: 'days', weekdays: [6] } },
      { title: 'Regar las plantas', icon: 'hoja', frequency: { mode: 'days', weekdays: [1, 4] } },
    ],
    objectives: [
      { title: 'Pintar una habitación', icon: 'rodillo', size: 'medium' },
      { title: 'Organizar el armario', icon: 'caja', size: 'small' },
    ],
  },
  {
    name: 'Mente',
    icon: 'meditar',
    habits: [
      { title: 'Meditar 10 minutos', icon: 'meditar', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
      { title: 'Escribir un diario', icon: 'documento', frequency: { mode: 'times', times: 3 } },
      { title: 'Desconectar el celular al dormir', icon: 'sinmovil', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
      { title: 'Agradecer tres cosas del día', icon: 'sonrisa', frequency: { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
    ],
    objectives: [
      { title: 'Hacer un curso de meditación', icon: 'meditar', size: 'medium' },
      { title: 'Pasar una semana sin redes sociales', icon: 'sinmovil', size: 'small' },
    ],
  },
  {
    name: 'Diversión',
    icon: 'sonrisa',
    habits: [
      { title: 'Ver una película', icon: 'cine', frequency: { mode: 'times', times: 1 } },
      { title: 'Tocar un instrumento', icon: 'musica', frequency: { mode: 'days', weekdays: [2, 4, 6] } },
      { title: 'Salir a tomar un café', icon: 'cafe', frequency: { mode: 'times', times: 1 } },
      { title: 'Pasear sin prisa', icon: 'zapatilla', frequency: { mode: 'times', times: 2 } },
    ],
    objectives: [
      { title: 'Ir a un concierto este año', icon: 'entrada', size: 'small' },
      { title: 'Aprender una canción completa', icon: 'musica', size: 'medium' },
    ],
  },
];

export const REWARD_EXAMPLES: readonly RewardExample[] = [
  { name: 'Un café favorito', icon: 'cafe', cost: 300 },
  { name: 'Un libro nuevo', icon: 'libro', cost: 300 },
  { name: 'Entrada al cine', icon: 'cine', cost: 1500 },
  { name: 'Cena especial fuera', icon: 'cubiertos', cost: 1500 },
  { name: 'Un fin de semana de viaje', icon: 'maleta', cost: 6000 },
  { name: 'Unos audífonos nuevos', icon: 'musica', cost: 6000 },
];
