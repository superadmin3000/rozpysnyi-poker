/**
 * Одноразова міграція з PostgreSQL (Render) → JSON-файли data/
 *
 * Запуск:
 *   DATABASE_URL="postgresql://..." node migrate-from-pg.js
 *
 * Або на Render Shell:
 *   node migrate-from-pg.js
 *   (якщо DATABASE_URL уже є в env)
 *
 * Після успіху можна прибрати DATABASE_URL і pg.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.RATING_DATA_DIR || process.env.AUTH_DATA_DIR || path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function writeJson(file, obj) {
  ensureDir();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 0), 'utf8');
  fs.renameSync(tmp, file);
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Немає DATABASE_URL. Скопіюйте Internal Database URL з Render → Postgres → Connections.');
    process.exit(1);
  }

  let Pool;
  try {
    Pool = require('pg').Pool;
  } catch (e) {
    console.error('Пакет pg не встановлено. Виконайте: npm install pg');
    process.exit(1);
  }

  const pool = new Pool({
    connectionString: url,
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false }
  });

  try {
    const client = await pool.connect();
    console.log('Підключено до PostgreSQL…');

    // ---- USERS ----
    let usersRows = [];
    try {
      const r = await client.query(
        `SELECT id, username_key, display_name, salt, password_hash, created_at
         FROM users ORDER BY id`
      );
      usersRows = r.rows;
    } catch (e) {
      console.warn('Таблиця users:', e.message);
    }

    const usersStore = { users: {}, tokens: {}, nextId: 1 };
    let maxId = 0;
    for (const u of usersRows) {
      const key = String(u.username_key || '').toLowerCase();
      if (!key) continue;
      const id = parseInt(u.id, 10) || ++maxId;
      if (id > maxId) maxId = id;
      usersStore.users[key] = {
        id,
        username_key: key,
        display_name: u.display_name || key,
        salt: u.salt,
        password_hash: u.password_hash,
        created_at: u.created_at ? new Date(u.created_at).toISOString() : new Date().toISOString()
      };
    }
    usersStore.nextId = maxId + 1;
    writeJson(USERS_FILE, usersStore);
    console.log('users.json:', Object.keys(usersStore.users).length, 'акаунтів →', USERS_FILE);

    // ---- RATINGS ALL ----
    let allRows = [];
    try {
      const r = await client.query(
        `SELECT name_key, display_name, user_id, rating, games, wins, total_score,
                COALESCE(jokers,0) AS jokers, updated_at
         FROM player_ratings`
      );
      allRows = r.rows;
    } catch (e) {
      console.warn('Таблиця player_ratings:', e.message);
    }

    // ---- RATINGS MONTHLY ----
    let monRows = [];
    try {
      const r = await client.query(
        `SELECT name_key, month_key, display_name, user_id, rating, games, wins, total_score,
                COALESCE(jokers,0) AS jokers, updated_at
         FROM player_ratings_monthly`
      );
      monRows = r.rows;
    } catch (e) {
      console.warn('Таблиця player_ratings_monthly:', e.message);
    }

    const ratingsStore = { all: {}, monthly: {} };
    for (const row of allRows) {
      const key = String(row.name_key || '').toLowerCase();
      if (!key) continue;
      ratingsStore.all[key] = {
        display_name: row.display_name || key,
        user_id: row.user_id != null ? row.user_id : null,
        rating: row.rating || 1000,
        games: row.games || 0,
        wins: row.wins || 0,
        total_score: row.total_score || 0,
        jokers: row.jokers || 0,
        updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString()
      };
    }
    for (const row of monRows) {
      const key = String(row.name_key || '').toLowerCase();
      const mk = String(row.month_key || '');
      if (!key || !mk) continue;
      if (!ratingsStore.monthly[mk]) ratingsStore.monthly[mk] = {};
      ratingsStore.monthly[mk][key] = {
        display_name: row.display_name || key,
        user_id: row.user_id != null ? row.user_id : null,
        rating: row.rating || 1000,
        games: row.games || 0,
        wins: row.wins || 0,
        total_score: row.total_score || 0,
        jokers: row.jokers || 0,
        updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString()
      };
    }
    writeJson(RATINGS_FILE, ratingsStore);
    console.log(
      'ratings.json: all=',
      Object.keys(ratingsStore.all).length,
      'months=',
      Object.keys(ratingsStore.monthly).length,
      '→',
      RATINGS_FILE
    );

    client.release();
    console.log('Готово. Перезапустіть сервіс гри. Старі паролі працюють як раніше.');
  } catch (e) {
    console.error('Помилка міграції:', e.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
