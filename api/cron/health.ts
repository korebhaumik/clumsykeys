import { io } from 'socket.io-client';

const timeout = 12_000;

async function probe(url: string, valid: (body: Record<string, unknown>) => boolean, headers = {}) {
  try {
    const response = await fetch(url, {
      headers, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout),
    });
    return response.status === 200 && valid(await response.json());
  } catch {
    return false;
  }
}

function connect(origin: string): Promise<boolean> {
  if (!origin) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    const socket = io(origin, {
      transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false,
    });
    const timer = setTimeout(() => finish(false), timeout);
    function finish(ok: boolean) {
      clearTimeout(timer);
      socket.disconnect();
      resolve(ok);
    }
    socket.once('connect', () => finish(true));
    socket.once('connect_error', () => finish(false));
    socket.connect();
  }).catch(() => false);
}

export default {
  async fetch(request: Request) {
    const headers = { 'Cache-Control': 'no-store' };
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET' } });
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
      return new Response(null, { status: 401, headers });
    }

    const server = process.env.VITE_SERVER_URL?.replace(/\/$/, '') ?? '';
    const supabase = process.env.VITE_SUPABASE_URL?.replace(/\/$/, '');
    const apikey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    const [backend, database, auth, multiplayer] = await Promise.all([
      probe(`${server}/health`, body => body.ok === true),
      probe(`${server}/api/health/database`, body => body.ok === true),
      !!supabase && !!apikey && probe(`${supabase}/auth/v1/settings`, body => typeof body.disable_signup === 'boolean', { apikey }),
      connect(server),
    ]);
    const checks = { backend, database, auth, multiplayer };
    const result = { ok: Object.values(checks).every(Boolean), checkedAt: new Date().toISOString(), checks };
    console.log('Daily health check', result);
    return Response.json(result, { status: result.ok ? 200 : 503, headers });
  },
};
