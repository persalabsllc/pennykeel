// Dedicated to a single PennyKeel deployment. The Vercel application owns household authorization.
const encoder = new TextEncoder();
const maxRequest = 2 * 1024 * 1024;
const maxStatements = 1000;

function json(body, status = 200) {
  return Response.json(body, {status, headers:{'cache-control':'no-store', 'x-content-type-options':'nosniff'}});
}

async function authorized(expected, supplied) {
  if (typeof expected !== 'string' || expected.length < 32 || !supplied || supplied.length > 512) return false;
  // verify() uses a timing-safe MAC comparison independent of the number of matching key bytes.
  const key = await crypto.subtle.importKey('raw', encoder.encode(expected), {name:'HMAC', hash:'SHA-256'}, false, ['sign','verify']);
  const expectedMac = await crypto.subtle.sign('HMAC', key, encoder.encode(expected));
  return crypto.subtle.verify('HMAC', key, expectedMac, encoder.encode(supplied));
}

async function payload(request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxRequest) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return JSON.parse(await new Blob(chunks).text());
  } catch { return null; }
}

function validStatement(entry) {
  return entry && typeof entry.sql === 'string' && entry.sql.length <= 100_000 &&
    /^\s*(SELECT|UPDATE|DELETE|INSERT)\b/i.test(entry.sql) && !entry.sql.includes(';') &&
    Array.isArray(entry.params) && entry.params.length <= 100 &&
    entry.params.every(v => v === null || typeof v === 'string' || Number.isFinite(v));
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/query' || request.method !== 'POST') return json({error:'Not found.'}, 404);
    if (!await authorized(env.PENNYKEEL_GATEWAY_KEY, request.headers.get('X-PennyKeel-Gateway-Key'))) return json({error:'Unauthorized.'}, 401);

    const data = await payload(request);
    if (!data || !['first','all','run','batch'].includes(data.method) || !Array.isArray(data.statements) ||
        !data.statements.length || data.statements.length > maxStatements ||
        (data.method !== 'batch' && data.statements.length !== 1) ||
        (data.column !== undefined && (data.method !== 'first' || typeof data.column !== 'string' || data.column.length > 128)) ||
        !data.statements.every(validStatement)) return json({error:'Invalid database request.'},400);

    try {
      // Do not read an arbitrarily stale replica immediately after another request committed.
      const db = env.DB.withSession ? env.DB.withSession('first-primary') : env.DB;
      const statements = data.statements.map(({sql,params}) => {
        const prepared = db.prepare(sql);
        return params.length ? prepared.bind(...params) : prepared;
      });
      let result;
      if (data.method === 'batch') result = await db.batch(statements);
      else if (data.method === 'first') result = await statements[0].first(data.column);
      else result = await statements[0][data.method]();
      return json({result});
    } catch (error) {
      if (/unique constraint/i.test(String(error?.message)+' '+String(error?.cause))) {
        return json({error:'unique_constraint'},409);
      }
      return json({error:'Database request failed.'},503);
    }
  }
};
