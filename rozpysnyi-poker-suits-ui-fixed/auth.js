/**
 * Акаунти без SQL — JSON-файл data/users.json
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.AUTH_DATA_DIR || process.env.RATING_DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'users.json');

let ready = false;
let store = { users: {}, tokens: {}, nextId: 1 };
let saveTimer = null;
let initPromise = null;

function normalizeUsername(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
}
function usernameKey(name) {
  return normalizeUsername(name).toLowerCase();
}

function hashPassword(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key.toString('hex'));
    });
  });
}

function ensureDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {}
}

function loadStore() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      store = {
        users: raw.users || {},
        tokens: raw.tokens || {},
        nextId: raw.nextId || 1
      };
      return true;
    }
  } catch (e) {
    console.warn('[auth] load failed', e.message);
  }
  store = { users: {}, tokens: {}, nextId: 1 };
  return false;
}

function persistNow() {
  try {
    ensureDir();
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.warn('[auth] save failed', e.message);
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistNow();
  }, 200);
}

async function initAuthDb() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      ensureDir();
      loadStore();
      ready = true;
      console.log('[auth] JSON store ready', DATA_FILE, 'users=', Object.keys(store.users).length);
      return true;
    } catch (e) {
      console.warn('[auth] init failed', e.message);
      ready = false;
      return false;
    }
  })();
  return initPromise;
}

async function register(username, password) {
  await initAuthDb();
  if (!ready) return { ok: false, error: 'Реєстрація тимчасово недоступна' };
  const display = normalizeUsername(username);
  const key = usernameKey(username);
  if (!key || key.length < 2) return { ok: false, error: 'Імʼя занадто коротке' };
  if (key === 'superadmin') return { ok: false, error: 'Це імʼя зарезервоване' };
  if (!password || String(password).length < 4) return { ok: false, error: 'Пароль мінімум 4 символи' };
  if (store.users[key]) return { ok: false, error: 'Таке імʼя вже зайняте' };

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await hashPassword(password, salt);
  const id = store.nextId++;
  store.users[key] = {
    id,
    username_key: key,
    display_name: display,
    salt,
    password_hash: hash,
    created_at: new Date().toISOString()
  };
  const token = crypto.randomBytes(24).toString('hex');
  store.tokens[token] = { userId: id, username_key: key, created: Date.now() };
  scheduleSave();
  return { ok: true, token, user: { id, name: display } };
}

async function login(username, password) {
  await initAuthDb();
  if (!ready) return { ok: false, error: 'Вхід тимчасово недоступний' };
  const key = usernameKey(username);
  const u = store.users[key];
  if (!u) return { ok: false, error: 'Невірне імʼя або пароль' };
  const hash = await hashPassword(password, u.salt);
  if (hash !== u.password_hash) return { ok: false, error: 'Невірне імʼя або пароль' };
  const token = crypto.randomBytes(24).toString('hex');
  store.tokens[token] = { userId: u.id, username_key: key, created: Date.now() };
  scheduleSave();
  return { ok: true, token, user: { id: u.id, name: u.display_name } };
}

async function getUserByToken(token) {
  await initAuthDb();
  if (!ready || !token) return null;
  const t = store.tokens[String(token)];
  if (!t) return null;
  // токен живе 90 днів
  if (Date.now() - (t.created || 0) > 90 * 24 * 3600 * 1000) {
    delete store.tokens[String(token)];
    scheduleSave();
    return null;
  }
  const u = store.users[t.username_key];
  if (!u) return null;
  return { id: u.id, name: u.display_name };
}

async function logout(token) {
  await initAuthDb();
  if (token && store.tokens[String(token)]) {
    delete store.tokens[String(token)];
    scheduleSave();
  }
  return true;
}

async function findUserIdByName(name) {
  await initAuthDb();
  if (!ready) return null;
  const key = usernameKey(name);
  const u = store.users[key];
  return u ? u.id : null;
}

module.exports = {
  initAuthDb,
  register,
  login,
  getUserByToken,
  logout,
  findUserIdByName
};
