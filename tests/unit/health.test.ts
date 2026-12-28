import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { test } from 'node:test';
import { parseFilters } from '../../src/lib/features/leaderboards/leaderboard';
import health from '../../api/cron/health';
import { createApplication } from '../../backend/src/server';
import { createSupabasePersistence } from '../../backend/src/persistence';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

test('daily check authenticates before probing and isolates upstream failures', async t => {
  const reads: URL[] = [];
  let rows: unknown = [{ handle: 'private-fixture' }];
  const filters = parseFilters('');
  const score = { ...filters, rank: 1, wpm: 78, username: 'private-fixture' };
  const page = { page: 1, pages: 1, total: 1, rows: [score], currentUser: null };
  let board: unknown = page;
  const requests: unknown[] = [];
  const upstream = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/auth/v1/settings' && req.headers.apikey === 'public-test') {
      return res.end(JSON.stringify({ disable_signup: false }));
    }
    if (url.pathname === '/rest/v1/rpc/read_solo_leaderboard' && req.method === 'POST') {
      let payload = '';
      for await (const chunk of req) payload += chunk;
      requests.push(JSON.parse(payload));
      if (board === null) {
        res.statusCode = 503;
        return res.end(JSON.stringify({ message: 'Leaderboard unavailable' }));
      }
      return res.end(JSON.stringify(board));
    }
    if (url.pathname === '/rest/v1/profiles' && req.method === 'GET') {
      reads.push(url);
      if (!rows) res.statusCode = 503;
      return res.end(JSON.stringify(rows));
    }
    res.writeHead(404).end();
  });
  const url = await listen(upstream);
  t.after(() => upstream.close());
  const app = createApplication({ persistence: createSupabasePersistence({ url, secret: 'sb_secret_test' }) });
  process.env.VITE_SERVER_URL = await listen(app.httpServer);
  t.after(() => app.io.close());
  process.env.VITE_SUPABASE_URL = url;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'public-test';
  const run = (token = 'test', method = 'GET') => health.fetch(new Request('https://example.org/api/cron/health', {
    method, headers: { authorization: 'Bearer ' + token },
  }));
  delete process.env.CRON_SECRET;
  assert.equal((await run('undefined')).status, 401);
  process.env.CRON_SECRET = 'test';
  assert.equal((await run('wrong')).status, 401);
  assert.equal((await run('test', 'POST')).status, 405);
  assert.equal(reads.length, 0);
  assert.equal(requests.length, 0);

  const healthy = await run();
  assert.equal(healthy.status, 200);
  assert.equal(healthy.headers.get('cache-control'), 'no-store');
  const report = await healthy.json();
  const passing = { backend: true, database: true, auth: true, multiplayer: true, leaderboardReachable: true, leaderboard: true };
  assert.deepEqual(report.checks, passing);
  assert.deepEqual(requests, [{ p_filters: filters }]);
  assert.ok(!JSON.stringify(report).includes('private-fixture'));
  assert.equal(reads.length, 1);
  assert.equal(reads[0].searchParams.get('limit'), '1');
  assert.equal(reads[0].searchParams.get('select'), 'handle');

  rows = [];
  assert.equal((await run()).status, 200);
  rows = null;
  const failed = await run();
  assert.equal(failed.status, 503);
  assert.deepEqual((await failed.json()).checks, { ...passing, database: false });
  assert.equal(reads.length, 3);
  rows = [{}];
  assert.deepEqual(await (await fetch(process.env.VITE_SERVER_URL + '/api/health/database')).json(), { ok: false });
  rows = [];
  for (board of [
    { ...page, total: 0, rows: [] },
    { ...page, rows: [{ ...score, wpm: '78' }] },
    { ...page, rows: [{ ...score, length: 60 }] },
    { ...page, rows: [{}] },
    null,
  ]) {
    const response = await run();
    assert.equal(response.status, 503);
    const result = await response.json();
    assert.equal(result.ok, false);
    assert.deepEqual(result.checks, { ...passing, leaderboardReachable: board !== null, leaderboard: false });
  }
  board = page;
  delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  assert.equal((await (await run()).json()).checks.auth, false);
});

test('guest servers keep liveness when database checks are unavailable', async t => {
  const app = createApplication();
  const origin = await listen(app.httpServer);
  t.after(() => app.io.close());
  assert.equal((await fetch(origin + '/health')).status, 200);
  const response = await fetch(origin + '/api/health/database');
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false });
});
