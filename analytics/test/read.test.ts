import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dayOf, startOfDay } from '../src/days';
import worker from '../src/index';
import { freshDatabase, insertHistory, insertVisit } from './helpers';

beforeEach(freshDatabase);

const api = (path: string, token: string | null = 'test-token') =>
  exports.default.fetch(`https://analytics.danielcorin.com/api/${path}`, {
    headers: token === null ? {} : { Authorization: `Bearer ${token}` },
  });
const read = async (path: string) =>
  (await api(path)).json<Record<string, unknown>>();

const JANUARY = 'from=2026-01-01&to=2026-01-31';

describe('days', () => {
  it.each([
    ['2027-01-02', '2027-01-02T05:00:00Z'],
    ['2027-07-02', '2027-07-02T04:00:00Z'],
    ['2027-03-14', '2027-03-14T05:00:00Z'], // clocks go forward
    ['2027-03-15', '2027-03-15T04:00:00Z'],
    ['2027-11-07', '2027-11-07T04:00:00Z'], // clocks go back
    ['2027-11-08', '2027-11-08T05:00:00Z'],
  ])('%s starts at %s in New York', (day, start) => {
    expect(startOfDay(day)).toBe(start);
    expect(dayOf(start)).toBe(day);
  });
});

describe('API', () => {
  it.each([null, '', 'wrong', 'test-token2'])(
    'refuses the token %j',
    async (token) => {
      for (const path of ['visits', 'summary', 'pages', 'nothing'])
        expect((await api(`${path}?${JANUARY}`, token)).status).toBe(401);
    }
  );

  it('refuses everyone when no token is set', async () => {
    const response = await worker.fetch(
      new Request(`https://analytics.danielcorin.com/api/visits?${JANUARY}`, {
        headers: { Authorization: 'Bearer ' },
      }) as Parameters<typeof worker.fetch>[0],
      { ...env, API_TOKEN: '' },
      createExecutionContext()
    );
    expect(response.status).toBe(401);
  });

  it.each([
    'visits?from=2026-01-01',
    'visits?from=2026-02-30&to=2026-03-01',
    'visits?from=2026-01-02&to=2026-01-01',
    'visits?from=2999-01-01&to=2999-01-02',
    `visits?${JANUARY}&days=7`,
    `visits?${JANUARY}&source=other`,
    'visits?days=0',
    'visits?days=1.5',
    'visits?days=99999',
    'pages?limit=0',
  ])('refuses %s', async (path) => {
    expect((await api(path)).status).toBe(400);
  });

  it('gives visits per path per New York day', async () => {
    await insertVisit({ at: '2026-01-01T04:59:59Z', path: '/a/' }); // Dec 31
    await insertVisit({
      at: '2026-01-01T05:00:00Z',
      path: '/a/',
      title: 'Old',
    });
    await insertVisit({
      at: '2026-01-02T04:00:00Z',
      path: '/a/',
      title: 'New',
    });
    await insertVisit({
      at: '2026-01-02T12:00:00Z',
      path: '/a/',
      bot: 'hosting',
    });
    await insertVisit({ at: '2026-02-01T04:59:59Z', path: '/b/' });
    await insertVisit({ at: '2026-02-01T05:00:00Z', path: '/b/' }); // Feb 1
    await insertVisit({
      at: '2026-01-05T12:00:00Z',
      path: '/c/',
      site: 'other',
    });
    expect(await read(`visits?${JANUARY}`)).toMatchObject({
      site: 'danielcorin.com',
      source: 'visits',
      from: '2026-01-01',
      to: '2026-01-31',
      timeZone: 'America/New_York',
      paths: [
        {
          path: '/a/',
          title: 'New',
          missing: false,
          days: { '2026-01-01': 2 },
          flagged: { '2026-01-02': 1 },
        },
        { path: '/b/', days: { '2026-01-31': 1 }, flagged: {} },
      ],
    });
  });

  it('uses the counter that covers more of the range', async () => {
    await insertHistory('2026-01-03T12:00:00Z', '/a/', 'Google', 3);
    await insertHistory('2026-01-20T12:00:00Z', '/a/', '', 2);
    await insertVisit({ at: '2026-01-25T12:00:00Z', path: '/a/' });
    const total = async (more: string) => {
      const { source, visits } = await read(`summary?${more}`);
      return [source, visits];
    };
    expect(await total(JANUARY)).toEqual(['goatcounter', 5]);
    expect(await total(`${JANUARY}&source=visits`)).toEqual(['visits', 1]);
    expect(await total('from=2026-01-19&to=2026-01-31')).toEqual(['visits', 1]);
  });

  it('narrows every report to a page or a referrer', async () => {
    const at = '2026-01-05T12:00:00Z';
    await insertVisit({ at, path: '/a/', title: 'A', ref_host: 'google.com' });
    await insertVisit({ at, path: '/b/', title: 'B', ref_host: 'google.com' });
    await insertVisit({
      at,
      path: '/b/',
      ref_host: 'google.com',
      bot: 'crawler',
    });
    await insertVisit({ at, path: '/b/', country: 'CA' });
    await insertVisit({ at, path: '/gone', missing: 1 });
    expect((await read(`referrers?${JANUARY}`)).referrers).toEqual([
      { ref: 'google.com', visits: 2, flagged: 1 },
      { ref: '', visits: 2, flagged: 0 },
    ]);
    expect(await read(`pages?${JANUARY}&ref=google.com`)).toMatchObject({
      total: 2,
      pages: [
        { path: '/b/', visits: 1, flagged: 1 },
        { path: '/a/', title: 'A', visits: 1, flagged: 0 },
      ],
    });
    // People leave the last slash off.
    for (const path of ['/b', '/b/'])
      expect(await read(`summary?${JANUARY}&path=${path}`)).toMatchObject({
        visits: 2,
        flagged: 1,
      });
    expect(await read(`summary?${JANUARY}&path=/gone`)).toMatchObject({
      visits: 1,
    });
    expect(await read(`summary?${JANUARY}&path=/b/&ref=`)).toMatchObject({
      visits: 1,
    });
    expect((await read(`countries?${JANUARY}&path=/b/`)).countries).toEqual([
      { country: '', visits: 1, flagged: 1 },
      { country: 'CA', visits: 1, flagged: 0 },
    ]);
  });

  it('says when a limit cut the list short', async () => {
    for (const path of ['/a/', '/b/', '/c/'])
      await insertVisit({ at: '2026-01-05T12:00:00Z', path });
    const { total, pages } = await read(`pages?${JANUARY}&limit=2`);
    expect([total, (pages as unknown[]).length]).toEqual([3, 2]);
  });

  it('has no countries for GoatCounter', async () => {
    await insertHistory('2026-01-03T12:00:00Z', '/a/', '', 1);
    const { countries } = await read(`countries?${JANUARY}&source=goatcounter`);
    expect(countries).toBeNull();
  });

  it('compares with the days before only when they were all counted', async () => {
    await insertVisit({ at: '2026-01-05T17:00:00Z', path: '/a/' });
    await insertVisit({ at: '2026-01-11T17:00:00Z', path: '/a/' });
    await insertVisit({ at: '2026-01-12T17:00:00Z', path: '/a/' });
    await insertVisit({ at: '2026-01-13T17:00:00Z', path: '/a/' });
    const previous = async (range: string) =>
      (await read(`summary?${range}`)).previous;
    expect(await previous('from=2026-01-12&to=2026-01-13')).toBe(1);
    expect(await previous('from=2026-01-08&to=2026-01-13')).toBeNull();
  });

  it('gives missing pages with what linked to them', async () => {
    const own = { ref_host: 'danielcorin.com', ref_path: '/logs/' };
    await insertVisit({
      at: '2026-01-05T12:00:00Z',
      path: '/x',
      missing: 1,
      ...own,
    });
    await insertVisit({ at: '2026-01-06T12:00:00Z', path: '/x', missing: 1 });
    await insertVisit({ at: '2026-01-06T12:00:00Z', path: '/fine/' });
    expect((await read(`missing?${JANUARY}`)).missing).toEqual([
      {
        path: '/x',
        last: '2026-01-06T12:00:00Z',
        visits: 2,
        flagged: 0,
        referrers: [
          { ref: '', visits: 1, flagged: 0 },
          { ref: 'danielcorin.com/logs/', visits: 1, flagged: 0 },
        ],
      },
    ]);
  });
});

describe('trend', () => {
  it('gives each day, with zero for a quiet one and null before counting', async () => {
    await insertVisit({ at: '2026-01-03T17:00:00Z', path: '/a/' });
    await insertVisit({ at: '2026-01-05T17:00:00Z', path: '/a/' });
    await insertVisit({
      at: '2026-01-05T17:00:00Z',
      path: '/a/',
      bot: 'crawler',
    });
    await insertHistory('2026-01-01T12:00:00Z', '/a/', '', 4);
    await insertHistory('2026-01-04T12:00:00Z', '/a/', '', 9); // a partial day
    const { unit, points } = await read('trend?from=2026-01-02&to=2026-01-05');
    expect(unit).toBe('day');
    expect(
      (points as Record<string, unknown>[]).map((p) => [
        p.from,
        p.visits,
        p.goatcounter,
      ])
    ).toEqual([
      ['2026-01-02', null, 0],
      ['2026-01-03', 1, 0],
      ['2026-01-04', 0, null],
      ['2026-01-05', 1, null],
    ]);
  });

  it('leaves out the other counter when narrowed to a referrer', async () => {
    const at = '2026-01-03T17:00:00Z';
    await insertVisit({ at, path: '/a/', ref_host: 'google.com' });
    await insertHistory('2026-01-01T12:00:00Z', '/a/', 'Google', 4);
    await insertHistory('2026-01-05T12:00:00Z', '/a/', 'Google', 4);
    const { points } = await read(
      'trend?from=2026-01-03&to=2026-01-03&source=visits&ref=google.com'
    );
    expect(points).toMatchObject([{ visits: 1, goatcounter: null }]);
  });

  it('gives the median day of each week over a longer range', async () => {
    await insertVisit({ at: '2025-12-01T17:00:00Z', path: '/a/' });
    for (let day = 25; day <= 31; day++)
      await insertVisit({ at: `2026-03-${day}T17:00:00Z`, path: '/a/' });
    for (let i = 0; i < 50; i++)
      // a crawler's day
      await insertVisit({ at: '2026-03-28T18:00:00Z', path: `/${i}/` });
    const { unit, points } = await read('trend?from=2026-01-01&to=2026-03-31');
    expect(unit).toBe('week');
    const weeks = points as Record<string, unknown>[];
    expect(weeks).toHaveLength(13);
    expect(weeks.at(-1)).toEqual({
      from: '2026-03-25',
      to: '2026-03-31',
      visits: 1,
      goatcounter: null,
    });
    expect(weeks.at(-2)).toMatchObject({ visits: 0 });
  });
});

describe('page', () => {
  const open = (aud?: string, over: Partial<typeof env> = {}, search = '') => {
    const ctx = createExecutionContext();
    if (aud !== undefined)
      Object.defineProperty(ctx, 'access', { value: { aud } });
    return worker.fetch(
      new Request(`https://analytics.danielcorin.com/${search}`, {
        // A caller can send this header; only Cloudflare sets ctx.access.
        headers: { 'Cf-Access-Jwt-Assertion': 'forged' },
      }) as Parameters<typeof worker.fetch>[0],
      { ...env, ...over },
      ctx
    );
  };

  it('refuses a request Access did not sign in', async () => {
    expect((await open()).status).toBe(403);
    expect((await open('another-application')).status).toBe(403);
    expect((await open('', { ACCESS_AUD: '' })).status).toBe(403);
    expect((await open('test-audience')).status).toBe(200);
  });

  it('escapes what visitors send', async () => {
    const attack = '<script>alert(1)</script>';
    const at = new Date().toISOString().slice(0, 19) + 'Z';
    await insertVisit({ at, path: '/a/', title: attack, ref_host: attack });
    await insertVisit({ at, path: `/"${attack}`, missing: 1 });
    const body = await (await open('test-audience')).text();
    expect(body).toContain('&lt;script&gt;alert(1)');
    expect(body).not.toContain(attack);
  });

  it('keeps the other filters in each link, and escapes them', async () => {
    const at = new Date().toISOString().slice(0, 19) + 'Z';
    await insertVisit({ at, path: '/a/', title: 'A', ref_host: 'x.com' });
    const search = '?days=7&source=visits&ref=x.com';
    const body = await (await open('test-audience', {}, search)).text();
    expect(body).toContain('/?days=90&amp;source=visits&amp;ref=x.com"');
    expect(body).toContain('ref=x.com&amp;path=%2Fa%2F"');
    const attack = await open('test-audience', {}, '?path=/"><u>x&ref="><u>x');
    expect(await attack.text()).not.toContain('<u>x');
  });

  it('explains a filter it cannot use', async () => {
    const response = await open('test-audience', {}, '?days=soon');
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('days must be a whole number');
  });

  it('draws GoatCounter and this counter as separate lines', async () => {
    const today = dayOf(new Date());
    for (let i = 1; i <= 28; i++) {
      const noon = `${addDays(today, -i)}T17:00:00Z`;
      if (i <= 15) await insertVisit({ at: noon, path: '/a/' });
      if (i >= 8) await insertHistory(noon, '/a/', '', 20);
    }
    const body = await (await open('test-audience')).text();
    expect(body).toMatch(/<path class="goatcounter" d="M/);
    expect(body).toMatch(/<path class="visits" d="M/);
    expect(body).toContain('class="switch"');
  });
});

it('answers nothing else', async () => {
  const response = await exports.default.fetch(
    'https://analytics.danielcorin.com/other'
  );
  expect(response.status).toBe(404);
});
