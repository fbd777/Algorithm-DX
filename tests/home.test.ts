import test from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../package.json' with { type: 'json' };
import { openDatabase, Repository } from '../src/db/database.ts';
import { submission } from '../src/fetchers/common.ts';
import { PROBLEM_RATINGS_CACHE_KEY } from '../src/fetchers/codeforces-sync.ts';
import { handleApi, type ApiContext } from '../src/server/api.ts';
import { checkForUpdates } from '../src/server/updates.ts';

test('home only shows the player, counts unrated AC once, and restores a timer', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const repo = new Repository(db);
  const ctx = { db, openWrite: () => db } as ApiContext;
  const home = async () => {
    const { status, body } = await handleApi(ctx, { method: 'GET', pathname: '/api/home', params: new URLSearchParams('tz=480') });
    assert.equal(status, 200);
    return body as any;
  };
  const friend = repo.createUser('Friend', false);
  const other = repo.addAccount(friend, 'codeforces', 'friend');
  const now = Math.floor(Date.now() / 1000);
  const solve = (problem_id: string, submission_id: string) => submission('codeforces', {
    problem_id, submission_id, status: 'AC', submitted_at: now,
  });
  repo.saveSubmissions(other, [solve('500:A', '1')]);
  const empty = await home();
  assert.equal(empty.version, pkg.version);
  assert.equal(empty.player, null);
  const userId = repo.createUser('Me', true);
  const account = repo.addAccount(userId, 'codeforces', 'Player');
  repo.saveSubmissions(account, [solve('501:B', '2'), solve('501:B', '3')]);
  const data = await home();
  assert.equal(data.player.handle, 'Player');
  assert.equal(data.player.rating, 0);
  assert.equal(data.week.length, 7);
  assert.deepEqual(data.week[6], { date: data.today, solved: 1 });
  assert.equal(data.streak, 1);
  assert.equal(data.solved, 1);
  assert.equal(data.active, null);
  const timer = await handleApi(ctx, { method: 'POST', pathname: '/api/dx/timer/start', params: new URLSearchParams(),
    body: { userId, problemId: '502:C', practiceKind: 'first', requestId: 'home-start' } });
  assert.equal(timer.status, 200);
  const { active } = await home();
  assert.equal(active.mode, 'timer');
  assert.equal(active.problem, '502:C');
  repo.set(PROBLEM_RATINGS_CACHE_KEY, [{ contestId: 503, index: 'A', rating: 1000 }], 3600);
  const post = (pathname: string, body: object) => handleApi(ctx, { method: 'POST', pathname, params: new URLSearchParams(), body: { userId, ...body } });
  const run = () => post('/api/dan/start', { kind: 'single', tier: 'beginner' });
  assert.equal((await run()).status, 409);
  assert.equal((await post('/api/dx/timer/cancel', { id: 'home-start' })).status, 200);
  assert.equal((await run()).status, 200);
  assert.deepEqual((await home()).active, { mode: 'single', stage: 1 });
  const conflict = await post('/api/dx/timer/start', { problemId: '600:C', practiceKind: 'first', requestId: 'home-conflict' });
  assert.equal(conflict.status, 409);
});

test('update check compares numbers, accepts a v prefix and only links to this repository', async () => {
  const check = (tag_name: string) => checkForUpdates(async url => {
    assert.equal(url, 'https://api.github.com/repos/fbd777/Algorithm-DX/releases/latest');
    return Response.json({ tag_name, html_url: 'https://example.org/' });
  });
  const release = await check('v0.10.0');
  assert.equal(release.status, 'update');
  assert.equal(release.url, 'https://github.com/fbd777/Algorithm-DX/releases/tag/v0.10.0');
  assert.equal((await check(pkg.version)).status, 'current');
  assert.equal((await check('v0.2.2')).status, 'ahead');
  assert.equal((await check('v1.0.0-rc.1')).status, 'invalid');
  assert.equal((await check('v2.0.0?x')).status, 'invalid');
});

test('update check handles offline, rate limits, missing releases and malformed responses', async () => {
  const status = async (code: number) => (await checkForUpdates(async () => new Response('', {status: code}))).status;
  assert.equal(await status(403), 'limited');
  assert.equal(await status(429), 'limited');
  assert.equal(await status(404), 'missing');
  assert.equal(await status(500), 'unavailable');
  assert.equal(await status(200), 'unavailable');
  assert.equal((await checkForUpdates(async () => { throw new Error('offline'); })).status, 'unavailable');
  assert.equal((await checkForUpdates(async () => Response.json({ tag_name: 'v2.0.0', prerelease: true }))).status, 'invalid');
});
