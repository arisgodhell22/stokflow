/**
 * StokFlow — sinkronisasi cloud opsional ke Supabase (tanpa dependensi).
 *
 * Prinsip:
 * - Aplikasi tetap lokal-first: semua data tersimpan di perangkat (localStorage)
 *   dan tetap bisa dipakai penuh saat offline.
 * - Saat online & sudah masuk akun, data digabung dengan server:
 *   * tiap record memakai stempel waktu `updatedAt` (last-write-wins);
 *   * penghapusan memakai tombstone agar ikut terhapus di perangkat lain;
 *   * stok barang selalu dihitung ulang dari buku besar transaksi, sehingga
 *     transaksi dari beberapa perangkat dijumlahkan dengan benar;
 *   * kode barang / barcode yang bentrok karena dibuat offline diselesaikan
 *     secara deterministik (yang dibuat lebih dulu mempertahankan nilainya).
 * - Semua akun yang masuk ke proyek Supabase yang sama berbagi satu kumpulan data.
 */
import { replayItemStock } from './store.js';
import { internalBarcode, internalBarcodeSeq } from './barcode.js';
import { uid } from './utils.js';

export const SYNC_META_KEY = 'stokflow_sync_v1';
export const SYNC_ENTITIES = ['items', 'suppliers', 'transactions'];
export const SYNC_TABLES = { items: 'sf_items', suppliers: 'sf_suppliers', transactions: 'sf_transactions' };
const SETTINGS_TABLE = 'sf_settings';
const META_TABLE = 'sf_meta';
const META_ROW_ID = 'state';
const EPOCH = '1970-01-01T00:00:00.000Z';

export class SyncError extends Error {
  constructor(message, code = 'unknown', status = 0) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.status = status;
  }
}

/* ------------------------------------------------------------------ */
/* Validasi konfigurasi                                                */
/* ------------------------------------------------------------------ */

export function normalizeSupabaseUrl(input) {
  let raw = String(input ?? '').trim();
  if (!raw) throw new SyncError('URL proyek Supabase wajib diisi.', 'config');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SyncError('URL proyek Supabase tidak valid. Contoh: https://abcdefgh.supabase.co', 'config');
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new SyncError('URL proyek Supabase harus diawali https://.', 'config');
  }
  if (parsed.username || parsed.password) {
    throw new SyncError('URL proyek tidak boleh berisi nama pengguna atau kata sandi.', 'config');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export function cleanAnonKey(input) {
  const key = String(input ?? '').trim().replace(/^['"]|['"]$/g, '');
  if (!key) throw new SyncError('Kunci anon (publishable) Supabase wajib diisi.', 'config');
  if (/\s/.test(key)) throw new SyncError('Kunci anon tidak boleh mengandung spasi atau baris baru.', 'config');
  if (key.length < 20) {
    throw new SyncError('Kunci anon terlihat tidak lengkap. Salin ulang dari dashboard Supabase (Project Settings → API).', 'config');
  }
  return key;
}

/* ------------------------------------------------------------------ */
/* Utilitas murni (dipakai penggabungan & pengujian)                   */
/* ------------------------------------------------------------------ */

/** JSON.stringify dengan urutan kunci stabil (untuk membandingkan record). */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function isoOr(value, fallback = '') {
  if (!value) return fallback;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? fallback : new Date(t).toISOString();
}

function maxStamp(...values) {
  let best = '';
  for (const value of values) {
    if (value && value > best) best = value;
  }
  return best || EPOCH;
}

export function recordTimestamp(entity, rec) {
  if (!rec) return EPOCH;
  if (entity === 'transactions') {
    return isoOr(rec.updatedAt, isoOr(rec.voidedAt, isoOr(rec.createdAt, EPOCH)));
  }
  return isoOr(rec.updatedAt, isoOr(rec.createdAt, EPOCH));
}

export function normalizeTombstones(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { items: {}, suppliers: {}, transactions: {} };
  for (const entity of SYNC_ENTITIES) {
    const map = src[entity] && typeof src[entity] === 'object' ? src[entity] : {};
    for (const [id, ts] of Object.entries(map)) {
      if (typeof id === 'string' && id) {
        const normalized = isoOr(ts, '');
        if (normalized) out[entity][id] = normalized;
      }
    }
  }
  return out;
}

export function localSnapshot(state, tombstones = {}) {
  const src = state || {};
  return {
    settings: src.settings ? { ...src.settings, updatedAt: recordTimestamp('settings', src.settings) } : null,
    items: (src.items || []).map((rec) => ({ ...rec, updatedAt: recordTimestamp('items', rec) })),
    suppliers: (src.suppliers || []).map((rec) => ({ ...rec, updatedAt: recordTimestamp('suppliers', rec) })),
    transactions: (src.transactions || []).map((rec) => ({ ...rec, updatedAt: recordTimestamp('transactions', rec) })),
    tombstones: normalizeTombstones(tombstones),
    barcodeSeq: Math.max(0, Math.floor(Number(src.barcodeSeq) || 0)),
  };
}

function normalizeSnapshot(snap) {
  const src = snap || {};
  return {
    settings: src.settings ? { ...src.settings, updatedAt: recordTimestamp('settings', src.settings) } : null,
    items: (src.items || []).map((rec) => ({ ...rec, updatedAt: recordTimestamp('items', rec) })),
    suppliers: (src.suppliers || []).map((rec) => ({ ...rec, updatedAt: recordTimestamp('suppliers', rec) })),
    transactions: (src.transactions || []).map((rec) => ({ ...rec, updatedAt: recordTimestamp('transactions', rec) })),
    tombstones: normalizeTombstones(src.tombstones),
    barcodeSeq: Math.max(0, Math.floor(Number(src.barcodeSeq) || 0)),
  };
}

/** Bentuk kanonik sebuah snapshot untuk membandingkan isi data. */
export function canonicalSnapshot(snap) {
  const s = normalizeSnapshot(snap);
  const byId = (arr) => [...arr].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return stableStringify({
    settings: s.settings,
    items: byId(s.items),
    suppliers: byId(s.suppliers),
    transactions: byId(s.transactions),
    tombstones: s.tombstones,
    barcodeSeq: s.barcodeSeq,
  });
}

function compareCandidates(a, b) {
  if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
  const rank = (c) => (c.kind === 'del' ? 1 : 0);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (a.kind === 'put') {
    const ca = a.canon || '';
    const cb = b.canon || '';
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Penggabungan snapshot lokal & remote                                */
/* ------------------------------------------------------------------ */

/**
 * Menggabungkan snapshot lokal dan remote menjadi satu keadaan yang sama
 * untuk semua perangkat, sekaligus menyusun daftar perubahan yang perlu
 * dikirim ke server.
 */
// Stok barang dihitung ulang dari buku besar, jadi perbedaannya bukan konflik.
function comparableRecord(entity, rec) {
  if (entity !== 'items') return stableStringify(rec);
  const copy = { ...rec };
  delete copy.stock;
  return stableStringify(copy);
}

export function mergeSnapshots(localInput, remoteInput) {
  const local = normalizeSnapshot(localInput);
  const remote = normalizeSnapshot(remoteInput);
  const mergedTomb = normalizeTombstones({});
  const live = { items: new Map(), suppliers: new Map(), transactions: new Map() };
  let conflicts = 0;
  let duplicates = 0;

  for (const entity of SYNC_ENTITIES) {
    const localById = new Map(local[entity].map((rec) => [rec.id, rec]));
    const remoteById = new Map(remote[entity].map((rec) => [rec.id, rec]));
    const ids = new Set([
      ...localById.keys(),
      ...remoteById.keys(),
      ...Object.keys(local.tombstones[entity]),
      ...Object.keys(remote.tombstones[entity]),
    ]);
    for (const id of ids) {
      const candidates = [];
      for (const map of [localById, remoteById]) {
        const rec = map.get(id);
        if (!rec) continue;
        const ts = recordTimestamp(entity, rec);
        const normalized = { ...rec, updatedAt: ts };
        candidates.push({ kind: 'put', ts, rec: normalized, canon: comparableRecord(entity, normalized) });
      }
      if (local.tombstones[entity][id]) candidates.push({ kind: 'del', ts: local.tombstones[entity][id] });
      if (remote.tombstones[entity][id]) candidates.push({ kind: 'del', ts: remote.tombstones[entity][id] });
      if (candidates.length === 0) continue;
      candidates.sort(compareCandidates);
      const winner = candidates[candidates.length - 1];
      const localRec = localById.get(id);
      const remoteRec = remoteById.get(id);
      if (localRec && remoteRec && comparableRecord(entity, localRec) !== comparableRecord(entity, remoteRec)) conflicts += 1;
      if (winner.kind === 'del') mergedTomb[entity][id] = winner.ts;
      else live[entity].set(id, winner.rec);
    }
  }

  // Pengaturan usaha: last-write-wins.
  const settingsCandidates = [];
  for (const rec of [local.settings, remote.settings]) {
    if (!rec) continue;
    const ts = recordTimestamp('settings', rec);
    const normalized = { ...rec, updatedAt: ts };
    settingsCandidates.push({ kind: 'put', ts, rec: normalized, canon: stableStringify(normalized) });
  }
  settingsCandidates.sort(compareCandidates);
  const mergedSettings = settingsCandidates.length ? settingsCandidates[settingsCandidates.length - 1].rec : null;
  if (local.settings && remote.settings && stableStringify(local.settings) !== stableStringify(remote.settings)) conflicts += 1;

  // Barang yang dihapus: transaksi miliknya ikut dihapus (tombstone).
  for (const [txId, tx] of [...live.transactions.entries()]) {
    if (live.items.has(tx.itemId)) continue;
    live.transactions.delete(txId);
    const ts = maxStamp(mergedTomb.items[tx.itemId] || '', recordTimestamp('transactions', tx));
    mergedTomb.transactions[txId] = maxStamp(mergedTomb.transactions[txId] || '', ts);
  }

  const mergedItems = [...live.items.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  let seq = Math.max(local.barcodeSeq, remote.barcodeSeq);
  for (const it of mergedItems) {
    const n = internalBarcodeSeq(it.barcode);
    if (n > seq) seq = n;
  }

  // Simpan waktu asli sebelum ada penggantian kode/barcode, agar penentuan
  // pemenang dan stempel waktu logis selalu dihitung dari data yang sama.
  const origTs = new Map(mergedItems.map((it) => [it.id, recordTimestamp('items', it)]));
  const byAge = (a, b) => origTs.get(a.id).localeCompare(origTs.get(b.id))
    || String(a.id).localeCompare(String(b.id));
  const bumpAfter = (group) => {
    const maxMs = Math.max(0, ...group.map((g) => new Date(origTs.get(g.id)).getTime()));
    return new Date(maxMs + 1).toISOString();
  };

  // Kode barang harus unik (tanpa membedakan huruf besar/kecil).
  const codeGroups = new Map();
  for (const it of mergedItems) {
    const key = String(it.code || '').toUpperCase();
    if (!codeGroups.has(key)) codeGroups.set(key, []);
    codeGroups.get(key).push(it);
  }
  const usedCodes = new Set(codeGroups.keys());
  for (const group of codeGroups.values()) {
    if (group.length < 2) continue;
    group.sort(byAge);
    const bumped = bumpAfter(group);
    for (let i = 1; i < group.length; i += 1) {
      const it = group[i];
      const base = String(it.code || 'BRG').toUpperCase().replace(/[^A-Z0-9._/-]/g, '').slice(0, 24) || 'BRG';
      let n = 2;
      let code = `${base}-${n}`;
      while (usedCodes.has(code.toUpperCase())) {
        n += 1;
        code = `${base}-${n}`.slice(0, 30);
      }
      usedCodes.add(code.toUpperCase());
      it.code = code;
      it.updatedAt = bumped;
      duplicates += 1;
    }
  }

  // Barcode harus unik; yang kalah mendapat EAN-13 internal berikutnya.
  const bcGroups = new Map();
  for (const it of mergedItems) {
    const key = String(it.barcode || '').toLowerCase();
    if (!key) continue;
    if (!bcGroups.has(key)) bcGroups.set(key, []);
    bcGroups.get(key).push(it);
  }
  const usedBarcodes = new Set(bcGroups.keys());
  const allocateCode = () => {
    let code = '';
    do {
      seq += 1;
      if (seq > 999999999) throw new SyncError('Nomor barcode internal sudah habis.', 'merge');
      code = internalBarcode(seq);
    } while (usedBarcodes.has(code.toLowerCase()));
    usedBarcodes.add(code.toLowerCase());
    return code;
  };
  for (const group of bcGroups.values()) {
    if (group.length < 2) continue;
    group.sort(byAge);
    const bumped = bumpAfter(group);
    for (let i = 1; i < group.length; i += 1) {
      group[i].barcode = allocateCode();
      group[i].updatedAt = bumped;
      duplicates += 1;
    }
  }
  for (const it of mergedItems) {
    if (!it.barcode) {
      it.barcode = allocateCode();
      it.updatedAt = bumpAfter([it]);
      duplicates += 1;
    }
  }

  // Stok dihitung ulang dari buku besar transaksi (deterministik di semua perangkat).
  const mergedTx = [...live.transactions.values()].sort(
    (a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      || String(a.id).localeCompare(String(b.id)),
  );
  for (const it of mergedItems) {
    const stock = replayItemStock(it, mergedTx);
    if (stock !== it.stock) it.stock = stock;
  }

  const mergedSuppliers = [...live.suppliers.values()].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))
    || String(a.id).localeCompare(String(b.id)));

  const mergedState = {
    version: 1,
    barcodeSeq: seq,
    settings: mergedSettings,
    suppliers: mergedSuppliers,
    items: mergedItems,
    transactions: mergedTx,
  };

  // Susun rencana kirim: bandingkan hasil gabungan dengan isi server.
  const push = {
    upserts: { items: [], suppliers: [], transactions: [], settings: null, meta: null },
    deletes: { items: [], suppliers: [], transactions: [] },
  };
  for (const entity of SYNC_ENTITIES) {
    const remoteById = new Map(remote[entity].map((rec) => [rec.id, rec]));
    const upserts = [];
    for (const rec of live[entity].values()) {
      const r = remoteById.get(rec.id);
      const remoteDeleted = Boolean(remote.tombstones[entity][rec.id]);
      if (!r || remoteDeleted || stableStringify(r) !== stableStringify(rec)) upserts.push(rec);
    }
    // Baris yang sudah ada di server dikirim lebih dulu (mis. barang yang kode/barcode-nya
    // diubah karena bentrok) sebelum baris baru agar indeks unik di server tidak menolak.
    upserts.sort((a, b) => Number(remoteById.has(b.id)) - Number(remoteById.has(a.id)));
    push.upserts[entity] = upserts;
    for (const [id, ts] of Object.entries(mergedTomb[entity])) {
      const r = remoteById.get(id);
      const rTomb = remote.tombstones[entity][id];
      if (!r && (rTomb === ts || !rTomb)) continue;
      push.deletes[entity].push({ id, updatedAt: ts });
    }
  }
  if (mergedSettings) {
    const r = remote.settings;
    if (!r || stableStringify(r) !== stableStringify(mergedSettings)) push.upserts.settings = mergedSettings;
  }
  if (remote.barcodeSeq !== seq) push.upserts.meta = { barcodeSeq: seq };

  const pushes = push.upserts.items.length + push.upserts.suppliers.length + push.upserts.transactions.length
    + push.deletes.items.length + push.deletes.suppliers.length + push.deletes.transactions.length
    + (push.upserts.settings ? 1 : 0) + (push.upserts.meta ? 1 : 0);

  return {
    state: mergedState,
    tombstones: mergedTomb,
    snapshot: localSnapshot(mergedState, mergedTomb),
    push,
    stats: { pushes, conflicts, duplicates },
  };
}

/* ------------------------------------------------------------------ */
/* Klien REST Supabase (GoTrue + PostgREST)                            */
/* ------------------------------------------------------------------ */

function authError(status, data) {
  const raw = String(data?.error_description || data?.msg || data?.message || data?.error || '');
  const code = String(data?.error_code || data?.code || '');
  if (status === 429 || code === 'over_request_rate_limit' || /rate limit/i.test(raw)) {
    return new SyncError('Terlalu banyak percobaan. Tunggu beberapa saat lalu coba lagi.', 'rate', status);
  }
  if (/invalid login credentials/i.test(raw)) return new SyncError('Email atau kata sandi salah.', 'auth', status);
  if (/email not confirmed/i.test(raw)) {
    return new SyncError('Email belum dikonfirmasi. Buka tautan konfirmasi di kotak masuk email Anda, lalu masuk.', 'auth', status);
  }
  if (/user already registered|already been registered/i.test(raw)) {
    return new SyncError('Email sudah terdaftar. Silakan masuk.', 'auth', status);
  }
  if (/password should be at least|password.*at least.*characters/i.test(raw)) {
    return new SyncError('Kata sandi minimal 6 karakter.', 'auth', status);
  }
  if (/unable to validate email|invalid email/i.test(raw)) return new SyncError('Format email tidak valid.', 'auth', status);
  if (/signups? not allowed|signup is disabled/i.test(raw)) {
    return new SyncError('Pendaftaran akun dinonaktifkan di proyek Supabase ini. Aktifkan di menu Authentication, atau minta admin membuatkan akun.', 'auth', status);
  }
  if (status === 401) return new SyncError('Sesi berakhir. Silakan masuk kembali.', 'auth', status);
  return new SyncError(raw || `Permintaan autentikasi gagal (HTTP ${status}).`, 'auth', status);
}

function restError(status, data) {
  const raw = String(data?.message || data?.error_description || data?.hint || data?.error || '');
  const code = String(data?.code || '');
  if (status === 401) return new SyncError('Sesi berakhir. Silakan masuk kembali.', 'auth', status);
  if (status === 403 || code === '42501') {
    return new SyncError('Akses ditolak oleh aturan keamanan Supabase (RLS). Pastikan berkas supabase/schema.sql sudah dijalankan di proyek Anda.', 'schema', status);
  }
  if (status === 404 || code === 'PGRST205' || code === '42P01' || /could not find the table|does not exist/i.test(raw)) {
    return new SyncError('Tabel sinkronisasi belum ada di Supabase. Jalankan berkas supabase/schema.sql di SQL Editor proyek Anda, lalu coba lagi.', 'schema', status);
  }
  if (status === 409 || code === '23505' || /duplicate key|unique constraint/i.test(raw)) {
    return new SyncError('Terjadi bentrok data bersamaan. Sinkronisasi akan diulang.', 'conflict', status);
  }
  if (status === 429) return new SyncError('Terlalu banyak permintaan ke Supabase. Coba lagi sebentar lagi.', 'rate', status);
  if (status >= 500) return new SyncError('Server Supabase sedang bermasalah. Coba lagi beberapa saat lagi.', 'server', status);
  return new SyncError(raw || `Permintaan data gagal (HTTP ${status}).`, 'server', status);
}

export function createSupabaseClient({ url, anonKey, fetchImpl = globalThis.fetch, timeoutMs = 20000 }) {
  const base = String(url).replace(/\/+$/, '');
  const key = String(anonKey || '');

  async function rawFetch(path, { method = 'GET', headers = {}, body } = {}) {
    const fetchFn = fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== 'function') throw new SyncError('Browser tidak mendukung koneksi jaringan.', 'network');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      return await fetchFn(`${base}${path}`, {
        method, headers, body, signal: controller ? controller.signal : undefined, cache: 'no-store',
      });
    } catch (err) {
      if (err && (err.name === 'AbortError' || /abort/i.test(String(err.message || '')))) {
        throw new SyncError('Server Supabase tidak merespons (waktu habis). Periksa koneksi internet Anda.', 'network');
      }
      throw new SyncError('Tidak dapat terhubung ke Supabase. Periksa koneksi internet dan URL proyek.', 'network');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function readJson(res) {
    try {
      const text = await res.text();
      if (!text) return null;
      try { return JSON.parse(text); } catch { return null; }
    } catch {
      return null;
    }
  }

  function toSession(data, fallbackEmail = '') {
    if (!data || !data.access_token) return null;
    const expiresAt = data.expires_at
      ? Number(data.expires_at) * 1000
      : Date.now() + (Number(data.expires_in) || 3600) * 1000;
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || '',
      expiresAt,
      email: data.user?.email || fallbackEmail,
      userId: data.user?.id || '',
    };
  }

  async function authCall(path, { method = 'POST', body, token = null } = {}) {
    const headers = { apikey: key, 'Content-Type': 'application/json; charset=utf-8' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await rawFetch(`/auth/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await readJson(res);
    if (!res.ok) throw authError(res.status, data);
    return data || {};
  }

  async function restCall(path, { method = 'GET', token, body, prefer } = {}) {
    const headers = { apikey: key, Authorization: `Bearer ${token}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
    if (prefer) headers.Prefer = prefer;
    const res = await rawFetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await readJson(res);
    if (!res.ok) throw restError(res.status, data);
    return data;
  }

  async function selectAll(table, token) {
    const rows = [];
    const pageSize = 1000;
    for (let offset = 0; offset < 200000; offset += pageSize) {
      const page = await restCall(`/rest/v1/${table}?select=id,data,updated_at,deleted_at&order=id.asc&limit=${pageSize}&offset=${offset}`, { token });
      if (!Array.isArray(page)) throw new SyncError(`Format data ${table} dari Supabase tidak dikenali.`, 'server');
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows;
  }

  async function upsertRows(table, rows, token) {
    for (let i = 0; i < rows.length; i += 200) {
      await restCall(`/rest/v1/${table}?on_conflict=id`, {
        method: 'POST',
        token,
        body: rows.slice(i, i + 200),
        prefer: 'resolution=merge-duplicates,return=minimal',
      });
    }
  }

  return {
    async signIn(email, password) {
      const data = await authCall('/token?grant_type=password', { body: { email, password } });
      const session = toSession(data, email);
      if (!session) throw new SyncError('Respons login Supabase tidak dikenali.', 'auth');
      return session;
    },

    async signUp(email, password) {
      const data = await authCall('/signup', { body: { email, password } });
      const session = toSession(data, email);
      if (session) return { session, needsConfirmation: false };
      return { session: null, needsConfirmation: true };
    },

    async refresh(refreshToken) {
      const data = await authCall('/token?grant_type=refresh_token', { body: { refresh_token: refreshToken } });
      const session = toSession(data);
      if (!session) throw new SyncError('Sesi berakhir. Silakan masuk kembali.', 'auth');
      return session;
    },

    async signOut(accessToken) {
      try {
        await authCall('/logout', { method: 'POST', token: accessToken });
      } catch {
        // mengabaikan kegagalan logout di server; sesi lokal tetap dihapus
      }
    },

    async pullAll(token) {
      const [items, suppliers, transactions, settingsRows, metaRows] = await Promise.all([
        selectAll(SYNC_TABLES.items, token),
        selectAll(SYNC_TABLES.suppliers, token),
        selectAll(SYNC_TABLES.transactions, token),
        restCall(`/rest/v1/${SETTINGS_TABLE}?select=id,data,updated_at&id=eq.1`, { token }),
        restCall(`/rest/v1/${META_TABLE}?select=id,data,updated_at&id=eq.${META_ROW_ID}`, { token }),
      ]);
      const snap = {
        settings: null, items: [], suppliers: [], transactions: [],
        tombstones: { items: {}, suppliers: {}, transactions: {} }, barcodeSeq: 0,
      };
      const byEntity = { items, suppliers, transactions };
      for (const entity of SYNC_ENTITIES) {
        for (const row of Array.isArray(byEntity[entity]) ? byEntity[entity] : []) {
          if (!row || typeof row.id !== 'string') continue;
          const ts = isoOr(row.updated_at, isoOr(row.deleted_at, EPOCH));
          if (row.deleted_at) {
            snap.tombstones[entity][row.id] = ts;
            continue;
          }
          const rec = row.data && typeof row.data === 'object' ? { ...row.data } : {};
          snap[entity].push({ ...rec, id: row.id, updatedAt: ts });
        }
      }
      const settingsRow = Array.isArray(settingsRows) ? settingsRows[0] : null;
      if (settingsRow && settingsRow.data && typeof settingsRow.data === 'object') {
        snap.settings = { ...settingsRow.data, updatedAt: isoOr(settingsRow.updated_at, recordTimestamp('settings', settingsRow.data)) };
      }
      const metaRow = Array.isArray(metaRows) ? metaRows[0] : null;
      const seq = Number(metaRow?.data?.barcodeSeq);
      snap.barcodeSeq = Number.isFinite(seq) && seq > 0 ? Math.floor(seq) : 0;
      return snap;
    },

    async push(token, plan) {
      if (!plan) return;
      // 1) Hapus lebih dulu agar kode/barcode yang dibebaskan bisa dipakai baris baru.
      for (const entity of SYNC_ENTITIES) {
        const rows = (plan.deletes?.[entity] || []).map((d) => ({ id: d.id, data: {}, updated_at: d.updatedAt, deleted_at: d.updatedAt }));
        if (rows.length) await upsertRows(SYNC_TABLES[entity], rows, token);
      }
      // 2) Barang & supplier (baris lama lebih dulu, lalu baris baru).
      for (const entity of ['items', 'suppliers']) {
        const rows = (plan.upserts?.[entity] || []).map((rec) => ({ id: rec.id, data: rec, updated_at: recordTimestamp(entity, rec), deleted_at: null }));
        if (rows.length) await upsertRows(SYNC_TABLES[entity], rows, token);
      }
      // 3) Transaksi.
      const txRows = (plan.upserts?.transactions || []).map((rec) => ({ id: rec.id, data: rec, updated_at: recordTimestamp('transactions', rec), deleted_at: null }));
      if (txRows.length) await upsertRows(SYNC_TABLES.transactions, txRows, token);
      // 4) Pengaturan usaha & nomor urut barcode.
      if (plan.upserts?.settings) {
        const s = plan.upserts.settings;
        await upsertRows(SETTINGS_TABLE, [{ id: 1, data: s, updated_at: recordTimestamp('settings', s) }], token);
      }
      if (plan.upserts?.meta) {
        await upsertRows(META_TABLE, [{ id: META_ROW_ID, data: { barcodeSeq: plan.upserts.meta.barcodeSeq }, updated_at: new Date().toISOString() }], token);
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Penyimpanan metadata sinkronisasi (konfigurasi, sesi, tombstone)    */
/* ------------------------------------------------------------------ */

function defaultMeta() {
  return {
    url: '', anonKey: '', session: null, deviceId: uid('dev'),
    lastSyncAt: null, lastSyncSummary: null, lastError: null,
    tombstones: { items: {}, suppliers: {}, transactions: {} },
  };
}

function normalizeMeta(raw) {
  const base = defaultMeta();
  const src = raw && typeof raw === 'object' ? raw : {};
  const session = src.session && typeof src.session === 'object' && src.session.accessToken
    ? {
      accessToken: String(src.session.accessToken),
      refreshToken: String(src.session.refreshToken || ''),
      expiresAt: Number(src.session.expiresAt) || 0,
      email: String(src.session.email || ''),
      userId: String(src.session.userId || ''),
    }
    : null;
  return {
    url: typeof src.url === 'string' ? src.url : '',
    anonKey: typeof src.anonKey === 'string' ? src.anonKey : '',
    session,
    deviceId: typeof src.deviceId === 'string' && src.deviceId ? src.deviceId : base.deviceId,
    lastSyncAt: isoOr(src.lastSyncAt, '') || null,
    lastSyncSummary: src.lastSyncSummary && typeof src.lastSyncSummary === 'object'
      ? {
        pushed: Number(src.lastSyncSummary.pushed) || 0,
        conflicts: Number(src.lastSyncSummary.conflicts) || 0,
        duplicates: Number(src.lastSyncSummary.duplicates) || 0,
        changed: Boolean(src.lastSyncSummary.changed),
      }
      : null,
    lastError: typeof src.lastError === 'string' && src.lastError ? src.lastError : null,
    tombstones: normalizeTombstones(src.tombstones),
  };
}

export function createSyncMetaStore(storage = globalThis.localStorage, key = SYNC_META_KEY) {
  function read() {
    try {
      const raw = storage?.getItem(key);
      return normalizeMeta(raw ? JSON.parse(raw) : null);
    } catch {
      return normalizeMeta(null);
    }
  }
  let meta = read();
  function save() {
    try { storage?.setItem(key, JSON.stringify(meta)); } catch { /* penyimpanan penuh/diblokir: abaikan */ }
  }
  return {
    get: () => ({
      ...meta,
      tombstones: normalizeTombstones(meta.tombstones),
      session: meta.session ? { ...meta.session } : null,
      lastSyncSummary: meta.lastSyncSummary ? { ...meta.lastSyncSummary } : null,
    }),
    reload: () => { meta = read(); return meta; },
    setConfig(url, anonKey) {
      const changed = meta.url !== url || meta.anonKey !== anonKey;
      if (changed) {
        if (meta.url && meta.url !== url) meta.tombstones = normalizeTombstones(null); // proyek berbeda
        meta.url = url;
        meta.anonKey = anonKey;
        meta.session = null;
        meta.lastSyncAt = null;
        meta.lastSyncSummary = null;
        meta.lastError = null;
        save();
      }
      return changed;
    },
    resetConfig() {
      meta.url = '';
      meta.anonKey = '';
      meta.session = null;
      meta.lastSyncAt = null;
      meta.lastSyncSummary = null;
      meta.lastError = null;
      save();
    },
    setSession(session) {
      meta.session = session ? { ...session } : null;
      save();
    },
    setStatus(patch = {}) {
      if ('lastSyncAt' in patch) meta.lastSyncAt = patch.lastSyncAt || null;
      if ('lastSyncSummary' in patch) meta.lastSyncSummary = patch.lastSyncSummary || null;
      if ('lastError' in patch) meta.lastError = patch.lastError || null;
      save();
    },
    recordDeletes(entity, ids, at) {
      if (!SYNC_ENTITIES.includes(entity)) return;
      const ts = isoOr(at, new Date().toISOString());
      for (const id of ids || []) {
        if (!id) continue;
        const prev = meta.tombstones[entity][id];
        if (!prev || prev < ts) meta.tombstones[entity][id] = ts;
      }
      save();
    },
    mergeTombstones(incoming) {
      const inc = normalizeTombstones(incoming);
      for (const entity of SYNC_ENTITIES) {
        for (const [id, ts] of Object.entries(inc[entity])) {
          const prev = meta.tombstones[entity][id];
          if (!prev || prev < ts) meta.tombstones[entity][id] = ts;
        }
      }
      save();
    },
    getTombstones: () => normalizeTombstones(meta.tombstones),
  };
}

/* ------------------------------------------------------------------ */
/* Pengontrol sinkronisasi                                             */
/* ------------------------------------------------------------------ */

export function createSyncController({
  store, meta, onChange = () => {}, onDataApplied = () => {},
  fetcher = globalThis.fetch, now = () => Date.now(), debounceMs = 1200, autoIntervalMs = 60000,
} = {}) {
  let client = null;
  let clientSig = '';
  let syncing = false;
  let inFlight = null;
  let rerunRequested = false;
  let rerunReason = '';
  let debounceTimer = null;
  let autoTimer = null;
  let lastAutoAt = 0;
  let online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;

  function getStatus() {
    const m = meta.get();
    const configured = Boolean(m.url && m.anonKey);
    const signedIn = Boolean(m.session && m.session.accessToken);
    let state = 'local';
    if (configured && signedIn) {
      if (syncing) state = 'syncing';
      else if (!online) state = 'offline';
      else if (m.lastError) state = 'error';
      else if (m.lastSyncAt) state = 'ok';
      else state = 'idle';
    } else if (configured) {
      state = 'signed-out';
    }
    return {
      configured, signedIn, state, online,
      url: m.url,
      email: m.session?.email || '',
      lastSyncAt: m.lastSyncAt,
      lastSummary: m.lastSyncSummary,
      lastError: m.lastError,
      deviceId: m.deviceId,
    };
  }

  function emit() {
    try { onChange(getStatus()); } catch (err) { console.warn('Gagal memperbarui tampilan sinkronisasi:', err); }
  }

  function ensureClient() {
    const m = meta.get();
    if (!m.url || !m.anonKey) throw new SyncError('Sinkronisasi cloud belum dikonfigurasi.', 'config');
    const sig = `${m.url}|${m.anonKey}`;
    if (!client || clientSig !== sig) {
      client = createSupabaseClient({ url: m.url, anonKey: m.anonKey, fetchImpl: fetcher });
      clientSig = sig;
    }
    return client;
  }

  function validateCredentials(emailInput, passwordInput) {
    const email = String(emailInput || '').trim().toLowerCase();
    const password = String(passwordInput || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SyncError('Format email tidak valid.', 'auth');
    if (password.length < 6) throw new SyncError('Kata sandi minimal 6 karakter.', 'auth');
    return { email, password };
  }

  async function ensureFreshSession() {
    const m = meta.get();
    const session = m.session;
    if (!session || !session.accessToken) throw new SyncError('Belum masuk ke akun Supabase.', 'auth');
    if (!session.expiresAt || session.expiresAt - 60000 > now()) return session;
    if (!session.refreshToken) throw new SyncError('Sesi berakhir. Silakan masuk kembali.', 'auth');
    const c = ensureClient();
    try {
      const fresh = await c.refresh(session.refreshToken);
      const next = {
        ...fresh,
        email: fresh.email || session.email,
        userId: fresh.userId || session.userId,
      };
      meta.setSession(next);
      return next;
    } catch (err) {
      if (err instanceof SyncError && err.code === 'network') throw err;
      throw new SyncError('Sesi berakhir. Silakan masuk kembali.', 'auth');
    }
  }

  async function runSync() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const session = await ensureFreshSession();
      const c = ensureClient();
      const remote = await c.pullAll(session.accessToken);
      const localState = store.getState();
      const localTomb = meta.getTombstones();
      const remoteHasData = Boolean(remote.settings || remote.items.length || remote.suppliers.length || remote.transactions.length);
      const noLocalTombstones = SYNC_ENTITIES.every((entity) => Object.keys(localTomb[entity]).length === 0);
      // Perangkat baru yang masih berisi data contoh bawaan (belum pernah dipakai)
      // bergabung ke data cloud yang sudah ada, bukan menimpanya dengan data contoh.
      const joinCloud = remoteHasData && noLocalTombstones
        && typeof store.isPristineSeed === 'function' && store.isPristineSeed();
      const before = joinCloud
        ? { settings: null, items: [], suppliers: [], transactions: [], tombstones: normalizeTombstones(null), barcodeSeq: 0 }
        : localSnapshot(localState, localTomb);
      const merged = mergeSnapshots(before, remote);
      const stateChanged = canonicalSnapshot(localSnapshot(merged.state, {})) !== canonicalSnapshot(localSnapshot(localState, {}));
      if (stateChanged) {
        store.replaceState(merged.state);
        try { onDataApplied(merged.state); } catch (err) { console.warn(err); }
      }
      meta.mergeTombstones(merged.tombstones);
      try {
        await c.push(session.accessToken, merged.push);
      } catch (err) {
        // Bentrok dengan perangkat lain yang mengirim bersamaan: tarik ulang lalu gabung ulang.
        if (err instanceof SyncError && err.code === 'conflict' && attempt < 2) continue;
        throw err;
      }
      const summary = {
        pushed: merged.stats.pushes,
        conflicts: merged.stats.conflicts,
        duplicates: merged.stats.duplicates,
        changed: stateChanged,
      };
      meta.setStatus({ lastSyncAt: new Date(now()).toISOString(), lastSyncSummary: summary, lastError: null });
      return summary;
    }
    return null;
  }

  function syncNow({ reason = 'manual' } = {}) {
    const m = meta.get();
    if (!m.url || !m.anonKey) {
      const error = new SyncError('Sinkronisasi cloud belum dikonfigurasi.', 'config');
      return Promise.resolve({ ok: false, error, status: getStatus(), summary: null });
    }
    if (!m.session || !m.session.accessToken) {
      const error = new SyncError('Belum masuk ke akun Supabase.', 'auth');
      return Promise.resolve({ ok: false, error, status: getStatus(), summary: null });
    }
    if (!online) {
      const error = new SyncError('Sedang offline. Perubahan akan dikirim otomatis saat internet tersambung.', 'network');
      return Promise.resolve({ ok: false, error, status: getStatus(), summary: null });
    }
    if (inFlight) {
      rerunRequested = true;
      rerunReason = reason;
      return inFlight;
    }
    syncing = true;
    emit();
    inFlight = (async () => {
      let error = null;
      let summary = null;
      try {
        summary = await runSync();
      } catch (err) {
        error = err instanceof SyncError ? err : new SyncError(err?.message || 'Sinkronisasi gagal.', 'unknown');
        if (error.code === 'auth') meta.setSession(null);
        meta.setStatus({ lastError: error.message });
      } finally {
        syncing = false;
        inFlight = null;
      }
      const status = getStatus();
      emit();
      const result = { ok: !error, error, status, summary };
      if (rerunRequested) {
        rerunRequested = false;
        const nextReason = rerunReason || 'queued';
        rerunReason = '';
        if (!error || error.code === 'conflict') scheduleSync(150, nextReason);
      }
      return result;
    })();
    return inFlight;
  }

  function scheduleSync(delay = debounceMs, reason = 'local') {
    const m = meta.get();
    if (!m.session || !m.url) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (getStatus().online) syncNow({ reason });
    }, delay);
    if (typeof debounceTimer?.unref === 'function') debounceTimer.unref();
  }

  function notifyLocalChange() {
    scheduleSync(debounceMs, 'local');
  }

  async function configure(urlInput, keyInput) {
    const url = normalizeSupabaseUrl(urlInput);
    const anonKey = cleanAnonKey(keyInput);
    meta.setConfig(url, anonKey);
    client = null;
    clientSig = '';
    emit();
    return getStatus();
  }

  function resetConfig() {
    meta.resetConfig();
    client = null;
    clientSig = '';
    emit();
    return getStatus();
  }

  async function signUp(emailInput, passwordInput) {
    const { email, password } = validateCredentials(emailInput, passwordInput);
    const c = ensureClient();
    const res = await c.signUp(email, password);
    if (res.session) {
      meta.setSession(res.session);
      meta.setStatus({ lastError: null });
      emit();
      await syncNow({ reason: 'signup' });
      return { needsConfirmation: false, signedIn: true };
    }
    return { needsConfirmation: true, signedIn: false };
  }

  async function signIn(emailInput, passwordInput) {
    const { email, password } = validateCredentials(emailInput, passwordInput);
    const c = ensureClient();
    const session = await c.signIn(email, password);
    meta.setSession(session);
    meta.setStatus({ lastError: null });
    emit();
    await syncNow({ reason: 'login' });
    return getStatus();
  }

  async function signOut() {
    if (inFlight) {
      try { await inFlight; } catch { /* diabaikan */ }
    }
    const status = getStatus();
    if (status.configured && status.signedIn && online) {
      // Kirim perubahan terakhir sebelum keluar (bila gagal, data tetap aman di perangkat).
      await syncNow({ reason: 'logout' });
    }
    const m = meta.get();
    if (m.session) {
      try {
        const c = ensureClient();
        await c.signOut(m.session.accessToken);
      } catch { /* diabaikan */ }
    }
    meta.setSession(null);
    meta.setStatus({ lastError: null });
    emit();
    return getStatus();
  }

  function setOnline(value) {
    const next = Boolean(value);
    if (next === online) return;
    online = next;
    emit();
    if (next) {
      const m = meta.get();
      if (m.url && m.session) syncNow({ reason: 'online' });
    }
  }

  function startAutoSync(intervalMs = autoIntervalMs) {
    stopAutoSync();
    autoTimer = setInterval(() => {
      const st = getStatus();
      if (!st.signedIn || !st.online) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (now() - lastAutoAt < 5000) return;
      lastAutoAt = now();
      syncNow({ reason: 'auto' });
    }, intervalMs);
    if (typeof autoTimer?.unref === 'function') autoTimer.unref();
  }

  function stopAutoSync() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
  }

  return {
    getStatus,
    configure,
    resetConfig,
    signUp,
    signIn,
    signOut,
    syncNow,
    notifyLocalChange,
    scheduleSync,
    setOnline,
    startAutoSync,
    stopAutoSync,
  };
}
