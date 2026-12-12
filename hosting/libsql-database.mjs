import {createClient} from '@libsql/client/web';

// The app's D1 calls require read-your-writes behavior; query the primary database URL.
export function createRemoteClient({url, authToken}) {
  if (typeof authToken !== 'string' || !authToken.trim()) throw Error('A Turso database token is required.');
  let endpoint;
  try { endpoint = new URL(url); } catch { throw Error('A Turso database URL is required.'); }
  if (!['https:', 'libsql:'].includes(endpoint.protocol) || !endpoint.host ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw Error('Use a TLS database URL without embedded credentials or query parameters.');
  }
  return createClient({url: 'https://' + endpoint.host + endpoint.pathname, authToken, intMode: 'number'});
}

export async function verifyForeignKeys(client) {
  const result = await client.execute('PRAGMA foreign_keys');
  if (result.rows[0]?.foreign_keys !== 1) {
    throw Error('This database must enforce foreign keys for each connection.');
  }
}

function asResult(result) {
  return {
    success: true,
    results: result.rows.map(row => Object.fromEntries(result.columns.map(name => [name, row[name]]))),
    meta: {changes: result.rowsAffected, last_row_id: Number(result.lastInsertRowid ?? 0)},
  };
}

class BoundStatement {
  constructor(client, sql, args = []) {
    this.client = client;
    this.statement = {sql, args};
  }
  bind(...args) { return new BoundStatement(this.client, this.statement.sql, args); }
  async all() { return asResult(await this.client.execute(this.statement)); }
  async run() { return this.all(); }
  async first(column) {
    const [row] = (await this.all()).results;
    return column === undefined ? row ?? null : row?.[column] ?? null;
  }
}

export function libsqlBinding(client) {
  return {
    prepare(sql) { return new BoundStatement(client, sql); },
    async batch(statements) {
      const queries = statements.map(statement => {
        if (!(statement instanceof BoundStatement) || statement.client !== client) {
          throw Error('All batch statements must belong to this database.');
        }
        return statement.statement;
      });
      if (!queries.length) return [];
      // The write mode reserves the writer before reads used as concurrency guards.
      return (await client.batch(queries, 'write')).map(asResult);
    },
    close() { client.close(); },
  };
}

export async function openLibsqlDatabase(options) {
  const client = createRemoteClient(options);
  try {
    await verifyForeignKeys(client);
    const {rows} = await client.execute({
      sql: 'SELECT name FROM local_migrations WHERE name = ?',
      args: ['0009_contact_profile.sql'],
    });
    if (!rows.length) throw Error('Apply the PennyKeel database migrations before serving traffic.');
    return libsqlBinding(client);
  } catch (error) {
    client.close();
    throw error;
  }
}
