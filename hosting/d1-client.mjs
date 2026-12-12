// Transport for server-authored, parameterized SQL against one dedicated gateway.
export function createGatewayDatabase(env, fetcher = fetch) {
  const url = new URL(env.PENNYKEEL_GATEWAY_URL);
  if (url.protocol !== 'https:' || url.pathname !== '/query' || url.username || url.password || url.search || url.hash ||
      typeof env.PENNYKEEL_GATEWAY_KEY !== 'string' || env.PENNYKEEL_GATEWAY_KEY.length < 32) {
    throw new Error('The database gateway is not configured.');
  }
  const headers = {'content-type':'application/json', 'X-PennyKeel-Gateway-Key':env.PENNYKEEL_GATEWAY_KEY};
  if (env.PENNYKEEL_GATEWAY_SERVICE_TOKEN) headers['OAI-Sites-Authorization'] = 'Bearer '+env.PENNYKEEL_GATEWAY_SERVICE_TOKEN;

  async function send(method, statements, column) {
    let response, data;
    try {
      response = await fetcher(url, {method:'POST', headers, cache:'no-store', redirect:'error',
        body:JSON.stringify({method,statements,column})});
      data = await response.json();
    } catch { throw Error('The database is temporarily unavailable.'); }
    if (response.status === 409 && data?.error === 'unique_constraint') throw Error('Unique constraint.');
    if (!response.ok || !data || !Object.hasOwn(data,'result')) throw Error('The database is temporarily unavailable.');
    return data.result;
  }

  class Statement {
    constructor(sql, params=[]) { this.query = {sql,params}; }
    bind(...params) { return new Statement(this.query.sql, params); }
    first(column) { return send('first',[this.query],column); }
    all() { return send('all',[this.query]); }
    run() { return send('run',[this.query]); }
  }
  return {
    prepare(sql) { return new Statement(sql); },
    batch(statements) {
      if (!statements.every(s=>s instanceof Statement)) throw Error('Batch requires statements from this database.');
      return statements.length ? send('batch',statements.map(s=>s.query)) : Promise.resolve([]);
    }
  };
}
