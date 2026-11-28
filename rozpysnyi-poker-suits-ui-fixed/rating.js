/**
 * Рейтинг без SQL — JSON-файл data/ratings.json
 * (на Render free дані можуть зникати після redeploy, якщо немає persistent disk)
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.RATING_DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'ratings.json');

let ready = false;
let store = { all: {}, monthly: {} }; // all[name_key], monthly[month][name_key]
let saveTimer = null;
let initPromise = null;

function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 32);
}

function currentMonthKey(d = new Date()) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function monthLabel(key) {
  const [y, m] = String(key).split('-');
  const names = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
  const mi = parseInt(m, 10) - 1;
  return `${names[mi] || m} ${y}`;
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
        all: raw.all && typeof raw.all === 'object' ? raw.all : {},
        monthly: raw.monthly && typeof raw.monthly === 'object' ? raw.monthly : {}
      };
      return true;
    }
  } catch (e) {
    console.warn('[rating] load failed', e.message);
  }
  store = { all: {}, monthly: {} };
  return false;
}

function persistNow() {
  try {
    ensureDir();
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 0), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.warn('[rating] save failed', e.message);
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistNow();
  }, 250);
}

async function initRatingDb() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      ensureDir();
      loadStore();
      ready = true;
      console.log('[rating] JSON store ready', DATA_FILE, 'players=', Object.keys(store.all).length);
      return true;
    } catch (e) {
      console.warn('[rating] init failed:', e.message);
      ready = false;
      return false;
    }
  })();
  return initPromise;
}

function emptyRow(display, userId) {
  return {
    display_name: display,
    user_id: userId || null,
    rating: 1000,
    games: 0,
    wins: 0,
    total_score: 0,
    jokers: 0,
    updated_at: new Date().toISOString()
  };
}

function upsertInMap(map, key, display, delta, isWin, score, jokersAdd, userId) {
  if (!map[key]) map[key] = emptyRow(display, userId);
  const row = map[key];
  row.display_name = display || row.display_name;
  if (userId != null) row.user_id = userId;
  if (row.games === 0) row.rating = 1000 + (delta || 0);
  else row.rating = (row.rating || 1000) + (delta || 0);
  row.games = (row.games || 0) + 1;
  row.wins = (row.wins || 0) + (isWin ? 1 : 0);
  row.total_score = (row.total_score || 0) + (score || 0);
  row.jokers = (row.jokers || 0) + Math.max(0, parseInt(jokersAdd, 10) || 0);
  row.updated_at = new Date().toISOString();
  return row;
}

/** placement deltas: 1st +40, 2nd +20, 3rd +5, 4th -15; 1 player +10 */
function computeDeltas(humans) {
  const sorted = [...humans].sort((a, b) => (b.score || 0) - (a.score || 0));
  const n = sorted.length;
  const ranks = sorted.map((_, i) => i);
  const deltas = sorted.map((_, i) => {
    if (n === 1) return 10;
    if (i === 0) return 40;
    if (i === 1) return 20;
    if (i === 2) return 5;
    return -15;
  });
  // tie-share: same score → average delta of tied places
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && (sorted[j + 1].score || 0) === (sorted[i].score || 0)) j++;
    if (j > i) {
      let sum = 0;
      for (let k = i; k <= j; k++) sum += deltas[k];
      const avg = Math.round(sum / (j - i + 1));
      for (let k = i; k <= j; k++) deltas[k] = avg;
    }
    i = j + 1;
  }
  return { sorted, ranks, deltas };
}

async function resolveRegisteredPlayers(players) {
  const list = (players || []).filter((p) => p && !p.bot && p.name);
  if (!list.length) return [];
  // без SQL: лише ті, у кого вже є userId / registered, або збіг з auth-файлом
  let authUsers = null;
  try {
    const auth = require('./auth');
    if (typeof auth.findUserIdByName === 'function') {
      authUsers = true;
    }
  } catch (e) {}

  const out = [];
  for (const p of list) {
    let userId = p.userId || null;
    let registered = !!(p.userId || p.registered);
    if (!userId && authUsers) {
      try {
        const auth = require('./auth');
        const id = await auth.findUserIdByName(p.name);
        if (id) {
          userId = id;
          registered = true;
        }
      } catch (e) {}
    }
    if (registered && userId) out.push({ ...p, userId, registered: true });
  }
  return out;
}

async function recordGameResults(players) {
  await initRatingDb();
  if (!ready) return null;
  const humans = await resolveRegisteredPlayers(players);
  if (humans.length < 1) {
    console.warn(
      '[rating] no registered humans in',
      (players || []).map((p) => ({ name: p && p.name, bot: p && p.bot, userId: p && p.userId }))
    );
    return null;
  }

  const { sorted, ranks, deltas } = computeDeltas(humans);
  const monthKey = currentMonthKey();
  if (!store.monthly[monthKey]) store.monthly[monthKey] = {};

  const applied = [];
  for (let idx = 0; idx < sorted.length; idx++) {
    const pl = sorted[idx];
    const key = normalizeName(pl.name);
    if (!key || key === 'superadmin') continue;
    const delta = deltas[idx];
    const isWin = ranks[idx] <= 0.01 ? 1 : 0;
    const score = pl.score || 0;
    const display = String(pl.name).trim().slice(0, 32);
    const uid = pl.userId || null;
    const jokers = pl.jokers || 0;

    const all = upsertInMap(store.all, key, display, delta, isWin, score, jokers, uid);
    const mon = upsertInMap(store.monthly[monthKey], key, display, delta, isWin, score, jokers, uid);

    applied.push({
      name: all.display_name,
      rating: all.rating,
      monthRating: mon ? mon.rating : null,
      games: all.games,
      wins: all.wins,
      jokers: all.jokers,
      delta,
      month: monthKey
    });
  }
  scheduleSave();
  return applied;
}

function rowToPublic(row) {
  return {
    name: row.display_name,
    rating: row.rating,
    games: row.games,
    wins: row.wins,
    total_score: row.total_score,
    jokers: row.jokers || 0
  };
}

async function getLeaderboard(limit = 20, period = 'all', monthKey = null) {
  await initRatingDb();
  if (!ready) return { ok: false, disabled: true, rows: [], period: 'all' };
  const lim = Math.min(50, Math.max(1, limit | 0));
  try {
    if (period === 'month') {
      let mk = monthKey || currentMonthKey();
      if (!/^[0-9]{4}-[0-9]{2}$/.test(String(mk))) mk = currentMonthKey();
      const map = store.monthly[mk] || {};
      const rows = Object.values(map)
        .filter((r) => (r.games || 0) > 0)
        .sort((a, b) => b.rating - a.rating || b.wins - a.wins || b.total_score - a.total_score)
        .slice(0, lim)
        .map(rowToPublic);
      return { ok: true, period: 'month', month: mk, monthLabel: monthLabel(mk), rows };
    }
    const rows = Object.values(store.all)
      .filter((r) => (r.games || 0) > 0)
      .sort((a, b) => b.rating - a.rating || b.wins - a.wins || b.total_score - a.total_score)
      .slice(0, lim)
      .map(rowToPublic);
    return { ok: true, period: 'all', rows };
  } catch (e) {
    console.warn('[rating] leaderboard:', e.message);
    return { ok: false, error: e.message, rows: [], period };
  }
}

async function listMonths() {
  await initRatingDb();
  if (!ready) return [];
  try {
    const keys = Object.keys(store.monthly || {}).sort().reverse().slice(0, 36);
    return keys.map((month) => {
      const map = store.monthly[month] || {};
      const vals = Object.values(map).filter((r) => (r.games || 0) > 0);
      return {
        month,
        label: monthLabel(month),
        players: vals.length,
        games: vals.reduce((s, r) => s + (r.games || 0), 0)
      };
    }).filter((x) => x.players > 0 || x.month === currentMonthKey());
  } catch (e) {
    return [];
  }
}

async function getPlayerRating(name) {
  await initRatingDb();
  if (!ready) return null;
  const key = normalizeName(name);
  if (!key) return null;
  const mk = currentMonthKey();
  const all = store.all[key];
  if (!all) return null;
  const mon = (store.monthly[mk] || {})[key] || null;
  return {
    name: all.display_name,
    rating: all.rating,
    games: all.games,
    wins: all.wins,
    total_score: all.total_score,
    jokers: all.jokers || 0,
    month: mk,
    monthLabel: monthLabel(mk),
    monthRating: mon
      ? { rating: mon.rating, games: mon.games, wins: mon.wins, total_score: mon.total_score }
      : null
  };
}

module.exports = {
  listMonths,
  currentMonthKey,
  initRatingDb,
  recordGameResults,
  getLeaderboard,
  getPlayerRating,
  monthLabel
};
