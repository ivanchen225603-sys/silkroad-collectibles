const { DatabaseSync } = require('node:sqlite');

function normalizeParams(params = []) {
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return Number(value);
    return value;
  });
}

function plainRow(row) {
  return row ? { ...row } : undefined;
}

async function openSqlite(filename) {
  const conn = new DatabaseSync(filename);
  conn.exec('PRAGMA busy_timeout = 5000');
  let closed = false;

  return {
    dialect: 'sqlite',
    async exec(sql) {
      conn.exec(sql);
    },
    async all(sql, params = []) {
      return conn.prepare(sql).all(...normalizeParams(params)).map((row) => ({ ...row }));
    },
    async get(sql, params = []) {
      return plainRow(conn.prepare(sql).get(...normalizeParams(params)));
    },
    async run(sql, params = []) {
      const res = conn.prepare(sql).run(...normalizeParams(params));
      return { changes: Number(res.changes), lastID: Number(res.lastInsertRowid) };
    },
    async close() {
      if (closed) return;
      closed = true;
      conn.close();
    }
  };
}

module.exports = { openSqlite };
