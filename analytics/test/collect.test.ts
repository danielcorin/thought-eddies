import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { botReason } from '../src/bots';
import worker from '../src/index';
import { freshDatabase, IP, send, USER_AGENT, visits } from './helpers';

beforeEach(freshDatabase);
afterEach(() => vi.useRealTimers());

const seen = async () =>
  (await env.DB.prepare('SELECT * FROM seen').all<{ day: string }>()).results;

describe('counting', () => {
  it('records a visit', async () => {
    const response = await send({
      path: '/posts/2026/why-write/?utm_source=x#top',
      title: 'Why Write | Thought Eddies',
      referrer: 'https://www.google.com/search?q=private',
    });
    expect(response.status).toBe(204);
    const [visit] = await visits();
    expect(visit).toMatchObject({
      site: 'danielcorin.com',
      path: '/posts/2026/why-write/',
      title: 'Why Write | Thought Eddies',
      missing: 0,
      ref_host: 'google.com',
      ref_path: null,
      country: 'US',
      bot: null,
      asn: null,
    });
    expect(visit!.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  });

  it('counts a person once per page per day', async () => {
    // KV refuses an expiry in the past, so these days are ahead of the clock.
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T12:00:00Z`) });
    await send({ path: '/a/' });
    await send({ path: '/a/?again' });
    expect(await visits()).toHaveLength(1);
    await send({ path: '/b/' });
    expect(await visits()).toHaveLength(2);
    await send({ path: '/a/' }, { headers: { 'CF-Connecting-IP': '::1' } });
    expect(await visits()).toHaveLength(3);
    vi.setSystemTime(Date.now() + 86_400_000);
    await send({ path: '/a/' });
    expect(await visits()).toHaveLength(4);
  });

  it('counts one of two simultaneous loads', async () => {
    await send({ path: '/warm-up/' });
    await Promise.all([send({ path: '/a/' }), send({ path: '/a/' })]);
    expect(await visits()).toHaveLength(2);
  });

  it('stores neither the IP address nor the user agent', async () => {
    await send({ path: '/a/' }, { cf: { country: 'US', asn: 16509 } });
    const stored = JSON.stringify([await visits(), await seen()]);
    expect(stored).not.toContain(IP);
    expect(stored).not.toContain('Mozilla');
    expect(stored).not.toContain('Safari');
    const keys = await env.SALTS.list();
    expect(JSON.stringify(keys)).not.toContain(IP);
  });

  it('records a missing page under the path the reader asked for', async () => {
    await send({
      path: '/logs/2026/11/4',
      title: '404: Not Found | Thought Eddies',
      missing: true,
      referrer: 'https://www.danielcorin.com/logs/?page=2',
    });
    expect((await visits())[0]).toMatchObject({
      path: '/logs/2026/11/4',
      missing: 1,
      ref_host: 'danielcorin.com',
      ref_path: '/logs/',
    });
  });

  it.each([
    ['', null],
    ['not a url', null],
    ['android-app://com.slack/', 'com.slack'],
  ])('reads the referrer %j as %j', async (referrer, host) => {
    await send({ path: '/a/', referrer });
    expect((await visits())[0]!.ref_host).toBe(host);
  });
});

describe('refusing', () => {
  const big = 'x'.repeat(9000);
  it.each([
    [
      'another origin',
      {},
      { headers: { Origin: 'https://evil.example' } },
      403,
    ],
    ['an opaque origin', {}, { headers: { Origin: 'null' } }, 403],
    ['a GET', {}, { method: 'GET' }, 405],
    ['an oversized body', { title: big }, {}, 413],
    ['a body that is not JSON', {}, { body: '{' }, 400],
    ['a body that is not an object', {}, { body: 'null' }, 400],
    ['a path that is not text', { path: 7 }, {}, 400],
    ['a path without a slash', { path: 'a' }, {}, 400],
    ['a very long path', { path: '/' + 'x'.repeat(2000) }, {}, 400],
  ])('refuses %s', async (_, visit, options, status) => {
    const response = await send({ path: '/a/', ...visit }, options);
    expect(response.status).toBe(status);
    expect(await visits()).toEqual([]);
    expect(await seen()).toEqual([]);
  });

  it('refuses a flood from one address', async () => {
    const headers = { 'CF-Connecting-IP': '198.51.100.9' };
    const statuses = [];
    for (let i = 0; i < 70; i++)
      statuses.push((await send({ path: `/${i}/` }, { headers })).status);
    expect(statuses[0]).toBe(204);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('bots', () => {
  it('keeps flagged visits with the reason and network', async () => {
    await send({ path: '/a/', webdriver: true });
    await send({ path: '/b/' }, { cf: { asn: 14061 } });
    await send(
      { path: '/c/' },
      { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } }
    );
    expect(
      (await visits()).map(({ path, bot, asn }) => [path, bot, asn])
    ).toEqual([
      ['/a/', 'webdriver', 7922],
      ['/b/', 'hosting', 14061],
      ['/c/', 'crawler', 7922],
    ]);
  });

  it.each([
    [USER_AGENT, null],
    ['Mozilla/5.0 (Linux; Android 14; CUBOT X70) Chrome/140 Mobile', null],
    ['Mozilla/5.0 AppleWebKit/537.36 (compatible; GPTBot/1.3)', 'crawler'],
    ['Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/140', 'crawler'],
    ['', 'crawler'],
  ])('reads %j as %j', (userAgent, reason) => {
    expect(botReason({ webdriver: false, userAgent, asn: 7922 })).toBe(reason);
  });
});

it('clears old hashes each night and prepares the next salt', async () => {
  await env.DB.prepare(
    "INSERT INTO seen (hash, day) VALUES ('old', '2020-01-01')"
  ).run();
  await send({ path: '/a/' });
  const now = new Date();
  await worker.scheduled(
    createScheduledController({ scheduledTime: now }),
    env
  );
  const today = now.toISOString().slice(0, 10);
  expect((await seen()).map(({ day }) => day)).toEqual([today]);
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const { keys } = await env.SALTS.list();
  const salt = keys.find(
    ({ name }) => name === `salt:${tomorrow.toISOString().slice(0, 10)}`
  );
  // An hour after that day ends.
  expect(salt?.expiration).toBe(
    Date.parse(`${today}T00:00:00Z`) / 1000 + 49 * 3600
  );
});
