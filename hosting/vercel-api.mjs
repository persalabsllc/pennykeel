import {timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';
import {api} from '../src/api.mjs';
import {protect} from '../src/http.mjs';
import {runScheduled} from '../src/schedule.mjs';

const routeParam = '__pennykeel_route';
const requestLimit = 96 * 1024;
const serverSettings = [
  'PENNYKEEL_IDENTITY_KEY',
  'OPENAI_API_KEY', 'OPENAI_MODEL',
  'PLAID_CLIENT_ID', 'PLAID_SANDBOX_SECRET', 'PLAID_TOKEN_KEY',
  'STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_PRICE_ID', 'STRIPE_TEST_WEBHOOK_SECRET',
  'REQUIRE_TEST_SUBSCRIPTION', 'BILLING_APP_ORIGIN'
];

async function openStorage(settings) {
  if (settings.PENNYKEEL_GATEWAY_URL || settings.PENNYKEEL_GATEWAY_KEY || settings.PENNYKEEL_GATEWAY_SERVICE_TOKEN) {
    const {createGatewayDatabase} = await import('./d1-client.mjs');
    return createGatewayDatabase(settings);
  }
  if (settings.TURSO_DATABASE_URL && settings.TURSO_AUTH_TOKEN) {
    const {openLibsqlDatabase} = await import('./libsql-database.mjs');
    return openLibsqlDatabase({url: settings.TURSO_DATABASE_URL, authToken: settings.TURSO_AUTH_TOKEN});
  }
  throw new Error('Planner storage is unconfigured');
}

function cronAuthorized(header, secret) {
  if (!secret || !header) return false;
  const supplied = Buffer.from(header);
  const expected = Buffer.from('Bearer ' + secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function message(status, error) {
  return protect(Response.json({error}, {status}));
}

function publicRoute(request) {
  const url = new URL(request.url);
  if (url.pathname === '/api/handler') {
    const path = url.searchParams.get(routeParam);
    if (!path || !/^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(path)) return null;
    url.pathname = '/api/' + path;
  }
  url.searchParams.delete(routeParam);
  return url.pathname.startsWith('/api/') ? url : null;
}

async function boundedBody(request) {
  if (Number(request.headers.get('content-length')) > requestLimit) return false;
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > requestLimit) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, length);
  } finally {
    reader.releaseLock();
  }
}

export function createVercelHandler({settings = process.env, database = openStorage} = {}) {
  return async function handle(request) {
    let db;
    try {
      const url = publicRoute(request);
      if (!url) return message(404, 'Route not found.');
      const cron = url.pathname === '/api/cron/refresh';
      if (cron && request.method !== 'GET') return message(405, 'Method unavailable.');
      if (cron && !cronAuthorized(request.headers.get('authorization'), settings.CRON_SECRET)) {
        return message(401, 'Schedule authorization required.');
      }
      const headers = new Headers(request.headers);
      headers.delete('cf-connecting-ip');
      const ip = (headers.get('x-vercel-forwarded-for') || '').split(',')[0].trim();
      if (isIP(ip)) headers.set('cf-connecting-ip', ip);
      const body = await boundedBody(request);
      if (body === false) return message(413, 'Request too large.');
      const input = new Request(url, {method: request.method, headers, body});
      db = await database(settings);
      const env = {DB: db};
      for (const name of serverSettings) {
        if (settings[name]) env[name] = settings[name];
      }
      // Private production enrollment is deliberately separate from the public sandbox.
      if(settings.VERCEL_ENV==='production') {
        for(const key of ['PENNYKEEL_LIVE_MEMBER_ID','PENNYKEEL_LIVE_KEY','PENNYKEEL_LIVE_ORIGIN',
          'PLAID_PRODUCTION_CLIENT_ID','PLAID_PRODUCTION_SECRET']) if(settings[key]) env[key]=settings[key];
      }
      const response = cron ? Response.json(await runScheduled(env)) : await api(input, env);
      return protect(response);
    } catch {
      return message(503, 'The planner is temporarily unavailable. Please try again.');
    } finally {
      db?.close?.();
    }
  };
}

export const handleVercelRequest = createVercelHandler();
