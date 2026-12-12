import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, mkdtemp, mkdir, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createClient} from '@libsql/client';
import {createRemoteClient, libsqlBinding} from '../hosting/libsql-database.mjs';
import {migrateLibsql} from '../hosting/migrate-libsql.mjs';

async function tempDatabase(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pennykeel-libsql-'));
  const client = createClient({url: pathToFileURL(join(dir, 'database.sqlite')).href});
  t.after(async () => { client.close(); await rm(dir, {recursive:true, force:true}); });
  await client.execute('PRAGMA foreign_keys=ON');
  return {client, dir};
}

test('libSQL applies PennyKeel migrations once, preserving trigger bodies, rows, and transactional batches', async t => {
  const {client} = await tempDatabase(t);
  assert.deepEqual((await migrateLibsql(client)).slice(-2), ['0008_mfa.sql','0009_contact_profile.sql']);
  const db = libsqlBinding(client);
  const add = db.prepare('INSERT INTO members(id,email,password_salt,password_hash,created_at) VALUES(?,?,?,?,?)');
  const member = await add.bind('member-1', 'a@example.test', 'salt', 'hash', 10).run();
  assert.equal(member.meta.changes, 1);
  await assert.rejects(db.batch([
    add.bind('member-2','b@example.test','s','h',11),
    add.bind('duplicate','a@example.test','s','h',12),
  ]), /UNIQUE/i);
  assert.equal(await db.prepare('SELECT id FROM members WHERE id=?').bind('member-2').first(), null);
  const snapshot = JSON.stringify({planning:{confirmed:true, source:'sample'},connection:{enabled:true}});
  await db.prepare('INSERT INTO households(member_id,revision,snapshot) VALUES(?,0,?)').bind('member-1',snapshot).run();
  assert.equal(await db.prepare('SELECT member_id FROM agent_schedule').first('member_id'), 'member-1');
  const rows = await db.prepare('SELECT id,email FROM members').all();
  assert.deepEqual(rows.results,[{id:'member-1', email:'a@example.test'}]);
  const [change] = await db.batch([db.prepare('DELETE FROM members WHERE id=?').bind('member-1')]);
  assert.equal(change.meta.changes,1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM households').first('n'),0);
  assert.deepEqual(await migrateLibsql(client),[]);
});

test('account-security upgrade preserves existing users and sessions with MFA initially optional', async t => {
  const {client,dir} = await tempDatabase(t);
  const all = new URL('../migrations/', import.meta.url);
  const legacy = pathToFileURL(join(dir, 'legacy') + '/');
  await mkdir(legacy);
  const oldNames = (await readdir(all)).filter(name => name.endsWith('.sql') && name < '0008').sort();
  for (const name of oldNames) await copyFile(new URL(name, all), new URL(name, legacy));
  await migrateLibsql(client, legacy);

  await client.execute("INSERT INTO members VALUES ('existing','test@example.test','salt','hash',1)");
  await client.execute("INSERT INTO sessions VALUES ('existing-session','existing',4000000000000)");
  await client.execute("INSERT INTO households(member_id,snapshot) VALUES ('existing','{}')");

  assert.deepEqual(await migrateLibsql(client), ['0008_mfa.sql','0009_contact_profile.sql']);
  const db = libsqlBinding(client);
  assert.equal(await db.prepare('SELECT member_id FROM sessions WHERE token_hash=?').bind('existing-session').first('member_id'), 'existing');
  assert.equal(await db.prepare('SELECT snapshot FROM households WHERE member_id=?').bind('existing').first('snapshot'), '{}');
  assert.equal(await db.prepare('SELECT member_id FROM mfa_factors WHERE member_id=?').bind('existing').first(), null);
  assert.equal(await db.prepare('SELECT member_id FROM contact_profiles WHERE member_id=?').bind('existing').first(), null);
});

test('a failed SQL migration rolls back its DDL and can be safely retried', async t => {
  const {client,dir} = await tempDatabase(t);
  const folder = join(dir,'migrations');
  await mkdir(folder);
  const root = pathToFileURL(folder + '/');
  const migration = new URL('0001.sql', root);
  await writeFile(migration, 'CREATE TABLE records (value TEXT); INSERT INTO missing_table VALUES (1);');
  await assert.rejects(migrateLibsql(client, root));
  assert.equal((await client.execute("SELECT name FROM sqlite_schema WHERE name='records'")).rows.length,0);
  assert.equal((await client.execute('SELECT name FROM local_migrations')).rows.length,0);
  await writeFile(migration, 'CREATE TABLE records (value TEXT);');
  assert.deepEqual(await migrateLibsql(client,root), ['0001.sql']);
});

test('remote access requires TLS and separate server credentials', () => {
  for (const url of ['http://example.test', 'file:local.db','libsql://example.test?auth=a', 'https://demo:secret@example.test']) {
    assert.throws(()=>createRemoteClient({url,authToken:'test'}));
  }
  assert.throws(()=>createRemoteClient({url:'libsql://example.test', authToken:''}));
});
