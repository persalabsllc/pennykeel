import {readFile, readdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createRemoteClient, verifyForeignKeys} from './libsql-database.mjs';

export async function migrateLibsql(client, directory = new URL('../migrations/', import.meta.url)) {
  await verifyForeignKeys(client);
  await client.execute('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)');
  const names = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  const applied = [];
  for (const name of names) {
    const sql = await readFile(new URL(name, directory), 'utf8');
    const transaction = await client.transaction('write');
    try {
      const existing = await transaction.execute({sql: 'SELECT name FROM local_migrations WHERE name = ?', args: [name]});
      if (!existing.rows.length) {
        // Pass the whole migration to SQLite so trigger bodies retain their internal semicolons.
        await transaction.executeMultiple(sql);
        await transaction.execute({sql: 'INSERT INTO local_migrations (name) VALUES (?)', args: [name]});
      }
      await transaction.commit();
      if (!existing.rows.length) applied.push(name);
    } finally {
      transaction.close(); // Rolls back any uncommitted transaction, including its migration marker.
    }
  }
  return applied;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const client = createRemoteClient({url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN});
  try {
    const applied = await migrateLibsql(client);
    console.log(applied.length ? 'Applied migrations: ' + applied.join(', ') : 'Database is up to date.');
  } catch (error) {
    // Provider messages may contain SQL or account details. Keep the operator output bounded.
    console.error('Migration failed. Check the database, foreign-key enforcement and schema. Error code:', error.code ?? 'MIGRATION_FAILED');
    process.exitCode = 1;
  } finally {
    client.close();
  }
}
