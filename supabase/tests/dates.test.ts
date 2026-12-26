import { describe, expect, it } from 'vitest';
import { fails, run, seedAccounts, useDb, USER_A } from './helpers';

const context = useDb(seedAccounts);
const user = { user: USER_A };

async function value(expression: string): Promise<unknown> {
  const { rows } = await run<{ v: unknown }>(context().db, user, `select ${expression} as v`);
  return rows[0]?.v;
}

describe('local_date', () => {
  it('keeps the local day late at night west of UTC', async () => {
    expect(await value("public.local_date('2027-01-05T02:30Z', 'America/Santo_Domingo')::text")).toBe(
      '2027-01-04',
    );
  });

  it('moves to the next day east of UTC', async () => {
    expect(await value("public.local_date('2027-01-04T23:30Z', 'Europe/Madrid')::text")).toBe('2027-01-05');
  });
});

describe('can_mark', () => {
  // Santo Domingo is UTC-4 all year.
  const canMark = (marked: string, received = marked) =>
    value(`public.can_mark('2027-03-10', '${marked}', '${received}', 'America/Santo_Domingo')`);

  it.each([
    ['same day', '2027-03-10T12:00-04', true],
    ['next day at 23:59', '2027-03-11T23:59-04', true],
    ['two days later', '2027-03-12T00:00-04', false],
    ['a day that has not arrived', '2027-03-09T23:59-04', false],
  ])('%s', async (_, marked, expected) => {
    expect(await canMark(marked)).toBe(expected);
  });

  it.each([
    ['sent 14 days later', '2027-03-24T12:00-04', true],
    ['sent 15 days later', '2027-03-25T12:00-04', false],
    ['device clock 5 minutes ahead', '2027-03-10T11:55-04', true],
    ['device clock 1 hour ahead', '2027-03-10T11:00-04', false],
  ])('%s', async (_, received, expected) => {
    expect(await canMark('2027-03-10T12:00-04', received)).toBe(expected);
  });

  it('counts 14 days as elapsed time, whatever the session time zone does with DST', async () => {
    await context().db.exec("set local timezone = 'Europe/Madrid'");
    expect(await canMark('2027-03-10T12:00-04', '2027-03-24T12:00-04')).toBe(true);
    expect(
      await value(
        "public.can_mark('2027-03-20', '2027-03-20T12:00Z', '2027-04-03T12:00Z', 'America/Santo_Domingo')",
      ),
    ).toBe(true);
  });

  it('is false, never null, when a value is missing', async () => {
    expect(await value("public.can_mark('2027-03-10', null, now(), 'America/Santo_Domingo')")).toBe(false);
  });
});

describe('week_quota', () => {
  it.each([
    [5, 7, 5],
    [5, 4, 3],
    [6, 3, 3],
    [1, 2, 1],
    [3, 0, 0],
    [5, 2, 1],
    [6, 1, 1],
  ])('(%i times, %i days) = %i', async (times, days, expected) => {
    expect(await value(`public.week_quota(${times}, ${days})`)).toBe(expected);
  });
});

describe('week_start', () => {
  it.each([
    ['2027-01-01', '2026-12-28'],
    ['2027-01-04', '2027-01-04'],
    ['2027-01-10', '2027-01-04'],
  ])('%s -> %s', async (date, monday) => {
    expect(await value(`public.week_start('${date}')::text`)).toBe(monday);
  });
});

describe('access', () => {
  it.each([
    "public.local_date(now(), 'UTC')",
    "public.can_mark('2027-01-01', now(), now(), 'UTC')",
    'public.week_quota(1, 1)',
    "public.week_start('2027-01-01')",
  ])('anon cannot call %s', async (call) => {
    await fails(context().db, 'anon', `select ${call}`, [], '42501', 'permission denied for function');
  });
});
