const { Pool } = require('pg');

function database(client) {
  function query(sql, params = []) {
    let index = 0;
    return client.query(sql.replace(/\?/g, () => `$${++index}`), params);
  }

  return {
    dialect: 'postgres',
    exec: (sql) => client.query(sql),
    all: async (sql, params) => (await query(sql, params)).rows,
    get: async (sql, params) => (await query(sql, params)).rows[0],
    run: async (sql, params) => ({ changes: (await query(sql, params)).rowCount })
  };
}

function openPostgres(connectionString) {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  pool.on('error', (err) => console.error('[PostgreSQL]', err.message));
  return {
    db: database(pool),
    close: () => pool.end(),
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(database(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }
  };
}

module.exports = { openPostgres };
