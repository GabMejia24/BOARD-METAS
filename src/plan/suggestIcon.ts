import type { IconName } from '@/ui/icons';

/** Navigation icons belong to the menu and are never suggested for a plan item. */
export type SuggestableIcon = Exclude<IconName, `nav${string}`>;

/**
 * Words that suggest each icon, without accents or capitals. A word matches only
 * as a whole word (so "casado" is not "casa" and "comprar" is not "par"); the
 * inflected forms are listed on purpose.
 */
const KEYWORDS: Partial<Record<SuggestableIcon, readonly string[]>> = {
  zapatilla: [
    'correr', 'corro', 'corres', 'corre', 'corremos', 'corren', 'trotar',
    'caminar', 'camino', 'caminata', 'gimnasio', 'gym', 'entrenar', 'entreno',
    'entrenamiento', 'ejercicio', 'ejercicios', 'nadar', 'nado', 'bicicleta',
    'bici', 'deporte', 'deportes', 'yoga',
  ],
  luna: [
    'dormir', 'duermo', 'duerme', 'dormi', 'sueno', 'descansar', 'descanso',
    'descansa', 'acostarme', 'acostarse', 'siesta', 'siestas',
  ],
  cruz: [
    'salud', 'medico', 'medica', 'medicos', 'doctor', 'doctora', 'chequeo',
    'chequeos', 'dentista', 'medicina', 'medicamento', 'vacuna', 'vacunas',
  ],
  corazon: [
    'amor', 'pareja', 'novia', 'novio', 'novios', 'esposa', 'esposo',
    'matrimonio',
  ],
  personas: [
    'amigo', 'amigos', 'amiga', 'amigas', 'familia', 'familiar', 'familiares',
    'hijo', 'hijos', 'hija', 'padre', 'padres', 'madre', 'mama', 'papa',
    'hermano', 'hermana', 'hermanos', 'abuelo', 'abuela', 'abuelos', 'vecinos',
  ],
  telefono: ['llamar', 'llamo', 'llame', 'llamada', 'llamadas', 'telefono'],
  casa: ['casa', 'casas', 'hogar', 'mudanza', 'mudarme', 'mudarse', 'vivienda'],
  rodillo: [
    'pintar', 'pinto', 'pintura', 'reformar', 'reforma', 'remodelar',
    'remodelacion',
  ],
  brillo: [
    'limpiar', 'limpio', 'limpia', 'limpieza', 'lavar', 'lavo', 'aseo',
    'planchar', 'plancha',
  ],
  caja: [
    'ordenar', 'ordeno', 'orden', 'organizar', 'organizo', 'organiza',
    'armario', 'armarios', 'desorden',
  ],
  olla: [
    'cocinar', 'cocino', 'cocina', 'cocinas', 'receta', 'recetas', 'hornear',
    'horneo',
  ],
  cubiertos: [
    'comer', 'comida', 'comidas', 'desayunar', 'desayuno', 'almorzar',
    'almuerzo', 'cenar', 'cena', 'cenas',
  ],
  maleta: [
    'viajar', 'viajo', 'viaje', 'viajes', 'vacaciones', 'vacacion', 'turismo',
    'equipaje',
  ],
  maletin: [
    'trabajo', 'trabajar', 'empleo', 'oficina', 'laboral', 'negocio',
    'negocios', 'proyecto', 'proyectos', 'jefe', 'ascenso', 'profesional',
    'carrera',
  ],
  portatil: [
    'programar', 'programo', 'programacion', 'codigo', 'computadora',
    'computadoras', 'ordenador', 'portatil', 'laptop', 'software', 'informatica',
  ],
  cartera: [
    'ahorrar', 'ahorro', 'ahorros', 'ahorre', 'presupuesto', 'presupuestar',
    'comprar', 'compras', 'compra', 'billetera', 'cartera',
  ],
  moneda: [
    'dinero', 'sueldo', 'salario', 'ingreso', 'ingresos', 'moneda', 'monedas',
    'euros', 'dolares', 'cobrar', 'cobro',
  ],
  tarjeta: [
    'deuda', 'deudas', 'pagar', 'pago', 'pagos', 'tarjeta', 'tarjetas',
    'credito', 'creditos', 'cuota', 'cuotas', 'prestamo', 'prestamos',
    'hipoteca', 'saldar',
  ],
  recibo: [
    'gasto', 'gastos', 'factura', 'facturas', 'recibo', 'recibos', 'servicios',
  ],
  banco: [
    'banco', 'bancos', 'bancaria', 'bancario', 'cuenta', 'cuentas', 'inversion',
    'inversiones', 'invertir', 'invierto',
  ],
  calendario: [
    'calendario', 'agenda', 'planear', 'planeo', 'planificar', 'planifico',
    'planificacion', 'fecha', 'fechas', 'horario',
  ],
  documento: [
    'escribir', 'escribo', 'escritura', 'documento', 'documentos', 'tramite',
    'tramites', 'papeles', 'redactar', 'correo', 'correos', 'curriculum', 'cv',
  ],
  subida: ['subir', 'subo', 'sube', 'aumentar', 'aumento'],
  birrete: [
    'estudiar', 'estudio', 'estudios', 'examen', 'examenes', 'clase', 'clases',
    'curso', 'cursos', 'universidad', 'idioma', 'idiomas', 'aprender',
    'aprendo', 'certificado', 'titulo', 'diploma', 'formacion',
  ],
  libro: [
    'leer', 'leo', 'lee', 'lectura', 'libro', 'novela', 'novelas', 'poema',
    'poesia',
  ],
  libros: ['biblioteca', 'bibliotecas', 'literatura'],
  charla: [
    'hablar', 'hablo', 'conversar', 'conversacion', 'conversaciones', 'charlar',
    'charla', 'entrevista',
  ],
  musica: [
    'musica', 'cancion', 'canciones', 'cantar', 'canto', 'guitarra', 'piano',
    'instrumento', 'instrumentos',
  ],
  cine: ['cine', 'pelicula', 'peliculas', 'serie', 'series', 'film'],
  cafe: ['cafe', 'cafes', 'cafeteria'],
  entrada: [
    'concierto', 'conciertos', 'evento', 'eventos', 'teatro', 'entrada',
    'entradas', 'partido', 'festival', 'museo', 'exposicion',
  ],
  estrella: ['logro', 'logros', 'reconocimiento', 'estrella', 'estrellas'],
  medalla: [
    'competir', 'competencia', 'competencias', 'torneo', 'concurso', 'medalla',
    'campeonato',
  ],
  sinmovil: [
    'desconectar', 'desconecto', 'celular', 'movil', 'moviles', 'redes',
    'pantalla', 'pantallas',
  ],
  meditar: [
    'meditar', 'meditacion', 'meditaciones', 'mente', 'mental', 'mindfulness',
    'calma', 'respirar', 'respiracion', 'reflexionar', 'reflexion', 'gratitud',
  ],
  sonrisa: ['reir', 'sonreir', 'alegria', 'feliz', 'felicidad', 'humor'],
  hoja: [
    'naturaleza', 'planta', 'plantas', 'plantar', 'jardin', 'jardineria',
    'huerta', 'arbol', 'arboles', 'reciclar', 'reciclaje', 'ecologia',
    'ecologico',
  ],
};

/** Lowercase, no accents: "Médico" and "medico" are the same word. */
function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const WORD_TO_ICON = new Map<string, SuggestableIcon>();
for (const icon of Object.keys(KEYWORDS) as SuggestableIcon[]) {
  for (const keyword of KEYWORDS[icon] ?? []) {
    const word = normalize(keyword);
    const owner = WORD_TO_ICON.get(word);
    if (owner !== undefined && owner !== icon) {
      throw new Error(`La palabra "${word}" está en ${owner} y en ${icon}.`);
    }
    WORD_TO_ICON.set(word, icon);
  }
}

/**
 * Suggests an icon from the words of a habit, objective or area name.
 * The earliest matching word in the text wins. Returns null if none matches.
 */
export function suggestIcon(text: string): IconName | null {
  for (const word of normalize(text).split(/[^a-z0-9]+/)) {
    const icon = WORD_TO_ICON.get(word);
    if (icon !== undefined) return icon;
  }
  return null;
}
