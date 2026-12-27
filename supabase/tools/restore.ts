// Writes the SQL that rebuilds one account from a backup of the app, to be run by
// hand on an empty database that already has the migrations and the user. It
// connects to nothing.
//
//   node supabase/tools/restore.ts <copia.json> <id of the user> <salida.sql>
import { readFileSync, writeFileSync } from 'node:fs';

/** The tables of a backup, each after the ones it points at. */
export const BACKUP_TABLES = [
  'vision',
  'year_plans',
  'mandalas',
  'areas',
  'actions',
  'action_links',
  'action_archives',
  'habit_schedules',
  'habit_pauses',
  'habit_logs',
  'habit_mark_changes',
  'habit_seals',
  'objective_steps',
  'rewards',
  'redemptions',
  'weekly_reviews',
  'reminder_settings',
  'account_backups',
];

/** One row for each account: a new account may already have written it. */
const ONE_PER_ACCOUNT = ['vision', 'reminder_settings', 'account_backups'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMN = /^[a-z_][a-z0-9_]*$/;

type Row = Record<string, unknown>;

const isObject = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** With standard_conforming_strings on, the quote is the only character to escape. */
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** The rows are data for jsonb_populate_recordset: only their column names become SQL. */
function insertInto(table: string, rows: unknown, user: string): string | null {
  if (!Array.isArray(rows) || !rows.every(isObject)) throw new Error(`${table}: se esperaba una lista de filas`);
  if (rows.length === 0) return null;
  const columns = Object.keys(rows[0]!);
  const shape = [...columns].sort().join();
  if (!columns.includes('user_id') || !columns.every((column) => COLUMN.test(column))) {
    throw new Error(`${table}: columnas no válidas`);
  }
  if (rows.some((row) => Object.keys(row).sort().join() !== shape)) {
    throw new Error(`${table}: las filas no tienen las mismas columnas`);
  }
  const names = columns.map((column) => `"${column}"`).join(', ');
  const json = JSON.stringify(rows.map((row) => ({ ...row, user_id: user })));
  const conflict = ONE_PER_ACCOUNT.includes(table)
    ? `\non conflict (user_id) do update set (${names}) = row(${columns.map((c) => `excluded."${c}"`).join(', ')})`
    : '';
  return `insert into public.${table} (${names})
select ${names} from jsonb_populate_recordset(null::public.${table}, ${literal(json)}::jsonb)${conflict};`;
}

export function restoreSql(backup: unknown, userId: string): string {
  if (!UUID.test(userId)) throw new Error('El identificador del usuario no es un UUID');
  const user = userId.toLowerCase();
  if (!isObject(backup) || backup.format !== 'mi-plan') throw new Error('El archivo no es una copia de Mi plan');
  if (backup.version !== 1) throw new Error(`Versión de copia no admitida: ${String(backup.version)}`);
  const tables = backup.tables;
  if (!isObject(tables)) throw new Error('La copia no tiene tablas');
  const unknown = Object.keys(tables).filter((table) => !BACKUP_TABLES.includes(table));
  if (unknown.length) throw new Error(`Tablas desconocidas: ${unknown.join(', ')}`);
  const missing = BACKUP_TABLES.filter((table) => !Object.hasOwn(tables, table));
  if (missing.length) throw new Error(`Faltan tablas: ${missing.join(', ')}`);

  const inserts = BACKUP_TABLES.map((table) => insertInto(table, tables[table], user)).filter((sql) => sql !== null);
  // The triggers guard the use of the app (a closed year, a first mandala for each
  // plan, moments stamped on update): off while the rows go back as they were.
  // Constraints and foreign keys stay on. All in one transaction.
  const triggers = (action: 'disable' | 'enable') =>
    BACKUP_TABLES.map((table) => `alter table public.${table} ${action} trigger user;`);
  return [
    'begin;',
    'set local standard_conforming_strings = on;',
    `do $$
begin
  if exists (select 1 from public.year_plans where user_id = ${literal(user)}) then
    raise exception 'user_has_plans';
  end if;
end
$$;`,
    ...triggers('disable'),
    ...inserts,
    ...triggers('enable'),
    'commit;',
    '',
  ].join('\n');
}

if (import.meta.main) {
  const [input, user, output] = process.argv.slice(2);
  if (!input || !user || !output) {
    console.error('Uso: node supabase/tools/restore.ts <copia.json> <id del usuario> <salida.sql>');
    process.exit(1);
  }
  const text = readFileSync(input, 'utf8').replace(/^\uFEFF/, '');
  writeFileSync(output, restoreSql(JSON.parse(text), user), 'utf8');
}
