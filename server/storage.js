'use strict';
// 存檔後端：
//  - 預設：本機 JSON 檔（在自己電腦上開伺服器時使用）
//  - 有設定 DATABASE_URL 時：Postgres（雲端部署用，例如 Render + Neon，伺服器重啟資料也不會消失）
const fs = require('fs');
const path = require('path');

class FileBackend {
  constructor(file) {
    this.kind = 'file';
    this.sync = true;
    this.file = file;
  }

  loadSync() {
    if (!fs.existsSync(this.file)) return null;
    return JSON.parse(fs.readFileSync(this.file, 'utf8'));
  }

  save(json) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, this.file);
  }

  describe() {
    return `本機檔案 ${this.file}`;
  }

  async close() {}
}

class PgBackend {
  constructor(databaseUrl) {
    this.kind = 'postgres';
    this.sync = false;
    const { Pool } = require('pg');
    const url = new URL(databaseUrl);
    const sslmode = url.searchParams.get('sslmode');
    // SSL 由這裡統一設定；channel_binding 等 libpq 專用參數 node-postgres 用不到，先移除
    for (const k of ['sslmode', 'channel_binding', 'sslrootcert', 'sslcert', 'sslkey']) url.searchParams.delete(k);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.hostname.includes('.');
    const ssl = sslmode === 'disable' || (local && !sslmode) ? false : { rejectUnauthorized: false };
    this.host = url.hostname;
    this.pool = new Pool({
      connectionString: url.toString(),
      ssl,
      max: 2,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
    });
    this.pool.on('error', (e) => console.error('[資料庫]', e.message));
  }

  async load() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS casino_state (
      id INTEGER PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const r = await this.pool.query('SELECT data FROM casino_state WHERE id = 1');
    return r.rows.length ? r.rows[0].data : null;
  }

  async save(json) {
    await this.pool.query(
      `INSERT INTO casino_state (id, data, updated_at) VALUES (1, $1::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [json],
    );
  }

  describe() {
    return `Postgres（${this.host}）`;
  }

  async close() {
    await this.pool.end();
  }
}

function createBackend({ file, databaseUrl }) {
  return databaseUrl ? new PgBackend(databaseUrl) : new FileBackend(file);
}

module.exports = { createBackend, FileBackend, PgBackend };
