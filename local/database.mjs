import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';

class BoundStatement {
  constructor(db, sql, values = []) {
    this.db = db;
    this.sql = sql;
    this.values = values;
  }
  bind(...values) { return new BoundStatement(this.db, this.sql, values); }
  execute(method) {
    const statement = this.db.prepare(this.sql);
    return statement[method](...this.values);
  }
  async first(column) {
    const row = this.execute('get');
    return column ? row?.[column] ?? null : row ?? null;
  }
  async all() { return {success: true, results: this.execute('all')}; }
  async run() {
    const result = this.execute('run');
    return {success: true, results: [], meta: {changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid)}};
  }
}

export function openDatabase(path, migrations = new URL('../migrations/', import.meta.url)) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL;');
  db.exec('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(migrations).filter(x => x.endsWith('.sql')).sort()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare('SELECT name FROM local_migrations WHERE name=?').get(name)) {
        db.exec(readFileSync(new URL(name, migrations), 'utf8'));
        db.prepare('INSERT INTO local_migrations(name) VALUES (?)').run(name);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    prepare(sql) { return new BoundStatement(db, sql); },
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map(s => {
          if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(s.sql)) {
            return {success:true,results:s.execute('all'),meta:{changes:0}};
          }
          const result = s.execute('run');
          return {success:true,results:[],meta:{changes:Number(result.changes), last_row_id:Number(result.lastInsertRowid)}};
        });
        db.exec('COMMIT');
        return out;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { db.close(); },
  };
}
