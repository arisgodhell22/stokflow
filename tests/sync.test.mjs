import test from 'node:test';
import assert from 'node:assert/strict';

import { createInventoryStore } from '../assets/js/store.js';
import { internalBarcode, internalBarcodeSeq, isInternalBarcode } from '../assets/js/barcode.js';
import {
  stableStringify, normalizeSupabaseUrl, cleanAnonKey,
  localSnapshot, mergeSnapshots, canonicalSnapshot,
  createSyncMetaStore, createSyncController, SYNC_META_KEY, SyncError,
} from '../assets/js/sync.js';

/* ---------------- Helper ---------------- */

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function makeDevice(storage = memoryStorage()) {
  const meta = createSyncMetaStore(storage);
  const store = createInventoryStore(storage, { tracker: meta });
  return { storage, meta, store };
}

// Perangkat baru dengan data contoh bawaan (12 barang, 4 supplier, 49 transaksi).
function seedDevice() {
  return makeDevice();
}

// Perangkat baru yang disamakan dulu dengan state perangkat lain (seperti setelah sinkron).
function cloneDeviceFrom(dev) {
  const copy = makeDevice();
  copy.store.replaceState(JSON.parse(JSON.stringify(dev.store.getState())));
  copy.meta.mergeTombstones(dev.meta.getTombstones());
  return copy;
}

function addItem(store, overrides = {}, initialStock = 0) {
  return store.addItem({
    code: 'TST-001',
    name: 'Barang Uji',
    category: 'Pengujian',
    unit: 'pcs',
    purchaseYear: new Date().getFullYear(),
    minStock: 2,
    cost: 1000,
    price: 1500,
    location: 'Rak 1',
    notes: '',
    ...overrides,
  }, initialStock);
}

const snap = (dev) => localSnapshot(dev.store.getState(), dev.meta.getTombstones());
const EMPTY_REMOTE = {
  settings: null, items: [], suppliers: [], transactions: [],
  tombstones: { items: {}, suppliers: {}, transactions: {} }, barcodeSeq: 0,
};

function remoteFromMerge(result) {
  // Mensimulasikan isi tabel server setelah rencana kirim dijalankan.
  const remote = { settings: null, items: [], suppliers: [], transactions: [], tombstones: result.tombstones, barcodeSeq: 0 };
  for (const it of result.state.items) remote.items.push(it);
  for (const s of result.state.suppliers) remote.suppliers.push(s);
  for (const t of result.state.transactions) remote.transactions.push(t);
  remote.settings = result.state.settings;
  remote.barcodeSeq = result.state.barcodeSeq;
  return remote;
}

/* ---------------- Validasi konfigurasi ---------------- */

test('URL & kunci anon Supabase divalidasi', () => {
  assert.equal(normalizeSupabaseUrl('abcdefgh.supabase.co'), 'https://abcdefgh.supabase.co');
  assert.equal(normalizeSupabaseUrl(' https://abc.supabase.co/rest/v1/ '), 'https://abc.supabase.co');
  assert.equal(normalizeSupabaseUrl('http://127.0.0.1:54321/'), 'http://127.0.0.1:54321');
  assert.equal(normalizeSupabaseUrl('http://localhost:54321'), 'http://localhost:54321');
  assert.throws(() => normalizeSupabaseUrl(''), /wajib diisi/i);
  assert.throws(() => normalizeSupabaseUrl('http://contoh.com'), /https/i);
  assert.throws(() => normalizeSupabaseUrl('ftp://contoh.com'), /https/i);
  assert.throws(() => normalizeSupabaseUrl('https://user:pass@abc.supabase.co'), /nama pengguna/i);
  assert.throws(() => normalizeSupabaseUrl('bukan url'), /tidak valid/i);

  assert.equal(cleanAnonKey('  "sb_publishable_abcdefghijklmnop"  '), 'sb_publishable_abcdefghijklmnop');
  assert.throws(() => cleanAnonKey(''), /wajib diisi/i);
  assert.throws(() => cleanAnonKey('kunci pendek'), /tidak lengkap|spasi/i);
  assert.throws(() => cleanAnonKey('sb_publishable_abcdefghijklmnop qrstuvwxyz'), /spasi/i);
});

test('stableStringify tidak bergantung urutan kunci', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
  assert.notEqual(stableStringify({ a: 1 }), stableStringify({ a: 2 }));
});

/* ---------------- Penggabungan murni ---------------- */

test('dua perangkat dengan snapshot sama tidak menghasilkan perubahan apa pun', () => {
  const dev = seedDevice();
  const s = snap(dev);
  const res = mergeSnapshots(s, s);
  assert.equal(res.stats.pushes, 0);
  assert.equal(res.stats.conflicts, 0);
  assert.equal(canonicalSnapshot(res.snapshot), canonicalSnapshot(s));
});

test('last-write-wins: edit lebih baru menang, seri diputus secara deterministik', () => {
  const base = { id: 'itm_1', code: 'A-1', barcode: internalBarcode(1), name: 'Lama', updatedAt: '2026-01-01T10:00:00.000Z' };
  const newer = { ...base, name: 'Baru', updatedAt: '2026-01-01T10:00:05.000Z' };
  const wrap = (items) => ({ settings: null, items, suppliers: [], transactions: [], barcodeSeq: 1 });
  const a = mergeSnapshots(wrap([base]), wrap([newer]));
  const b = mergeSnapshots(wrap([newer]), wrap([base]));
  assert.equal(a.state.items[0].name, 'Baru');
  assert.equal(canonicalSnapshot(a.snapshot), canonicalSnapshot(b.snapshot));
  assert.equal(a.push.upserts.items.length, 1);
  assert.equal(b.push.upserts.items.length, 1); // server masih menyimpan versi lama, jadi versi baru ikut dikirim
  assert.equal(b.push.upserts.items[0].name, 'Baru');

  // Waktu sama tetapi isi berbeda: hasil harus sama di kedua arah.
  const x = { ...base, name: 'Versi X' };
  const y = { ...base, name: 'Versi Y' };
  const c = mergeSnapshots(wrap([x]), wrap([y]));
  const d = mergeSnapshots(wrap([y]), wrap([x]));
  assert.equal(c.state.items[0].name, d.state.items[0].name);
  assert.ok(['Versi X', 'Versi Y'].includes(c.state.items[0].name));

  // Waktu sama: penghapusan mengalahkan perubahan.
  const del = mergeSnapshots(wrap([newer]), { ...wrap([]), tombstones: { items: { itm_1: '2026-01-01T10:00:05.000Z' }, suppliers: {}, transactions: {} } });
  assert.equal(del.state.items.length, 0);
  assert.equal(del.tombstones.items.itm_1, '2026-01-01T10:00:05.000Z');
  assert.equal(del.push.upserts.items.length, 0);

  // Penghapusan yang lebih lama kalah oleh edit yang lebih baru.
  const alive = mergeSnapshots(wrap([newer]), { ...wrap([]), tombstones: { items: { itm_1: '2026-01-01T09:00:00.000Z' }, suppliers: {}, transactions: {} } });
  assert.equal(alive.state.items.length, 1);
  assert.equal(alive.push.upserts.items.length, 1);
  assert.equal(alive.push.deletes.items.length, 0);
});

test('tombstone barang menghapus transaksinya dan transaksi yatim ikut dibuang', () => {
  const local = {
    settings: null, suppliers: [], items: [],
    transactions: [
      { id: 'trx_1', itemId: 'itm_hapus', type: 'out', qty: 1, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
      { id: 'trx_2', itemId: 'itm_asing', type: 'in', qty: 2, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
    ],
    barcodeSeq: 0,
  };
  const remote = {
    settings: null, suppliers: [], items: [],
    transactions: [
      { id: 'trx_1', itemId: 'itm_hapus', type: 'out', qty: 1, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
    ],
    tombstones: { items: { itm_hapus: '2026-01-03T00:00:00.000Z' }, suppliers: {}, transactions: {} },
    barcodeSeq: 0,
  };
  const res = mergeSnapshots(local, remote);
  assert.equal(res.state.transactions.length, 0);
  assert.equal(res.state.items.length, 0);
  // trx_1 milik barang yang dihapus: tombstone-nya memakai waktu barang dihapus.
  assert.equal(res.tombstones.transactions.trx_1, '2026-01-03T00:00:00.000Z');
  assert.equal(res.tombstones.transactions.trx_2, '2026-01-02T00:00:00.000Z');
  assert.equal(res.push.deletes.transactions.length, 1);
  assert.equal(res.push.deletes.transactions[0].id, 'trx_1');
  assert.equal(res.push.deletes.transactions[0].updatedAt, '2026-01-03T00:00:00.000Z');
});

test('transaksi bersamaan dari dua perangkat dijumlahkan lewat hitung ulang buku besar', () => {
  const a = seedDevice();
  const item = addItem(a.store, { code: 'BRG-001' }, 10);
  const remote0 = remoteFromMerge(mergeSnapshots(snap(a), EMPTY_REMOTE));

  // Perangkat B mulai dari data yang sama dengan A (sync pertama).
  const b = seedDevice();
  b.store.replaceState(JSON.parse(JSON.stringify(a.store.getState())));
  b.meta.mergeTombstones(a.meta.getTombstones());

  const today = new Date().toISOString().slice(0, 10);
  const txA = a.store.recordTransaction({ type: 'out', itemId: item.id, qty: 3, date: today, party: 'Pembeli A' });
  const txB = b.store.recordTransaction({ type: 'out', itemId: item.id, qty: 4, date: today, party: 'Pembeli B' });

  const stockOf = (snapshot, id) => snapshot.state.items.find((it) => it.id === id).stock;

  // A mengirim lebih dulu.
  const first = mergeSnapshots(snap(a), remote0);
  assert.equal(stockOf(first, item.id), 7);
  const remote1 = remoteFromMerge(first);

  // B menyinkronkan: mendapat transaksi A, sekaligus menyumbang transaksi B.
  const second = mergeSnapshots(snap(b), remote1);
  assert.equal(stockOf(second, item.id), 3);
  assert.equal(second.state.transactions.length, 52); // 49 transaksi contoh + saldo awal + 2 penjualan
  assert.ok(second.state.transactions.some((t) => t.id === txA.id));
  assert.ok(second.state.transactions.some((t) => t.id === txB.id));
  assert.equal(second.stats.conflicts, 0, 'stok hasil hitung ulang tidak dianggap konflik');
  const remote2 = remoteFromMerge(second);

  // A menarik lagi: hasil akhirnya identik dengan B.
  const third = mergeSnapshots(snap(a), remote2);
  assert.equal(stockOf(third, item.id), 3);
  assert.equal(canonicalSnapshot(third.snapshot), canonicalSnapshot(second.snapshot));
  assert.equal(third.stats.pushes, 0);
});

test('pembatalan transaksi dan stok dihitung sama di semua perangkat', () => {
  const a = seedDevice();
  const item = addItem(a.store, { code: 'BT-001' }, 10);
  const today = new Date().toISOString().slice(0, 10);
  const tx1 = a.store.recordTransaction({ type: 'out', itemId: item.id, qty: 4, date: today });
  a.store.recordTransaction({ type: 'in', itemId: item.id, qty: 2, date: today });
  a.store.voidTransaction(tx1.id);
  const res = mergeSnapshots(snap(a), EMPTY_REMOTE);
  assert.equal(res.state.items.find((it) => it.id === item.id).stock, 12);
  assert.equal(res.state.transactions.find((t) => t.id === tx1.id).voided, true);
  assert.ok(res.state.transactions.find((t) => t.id === tx1.id).updatedAt >= tx1.voidedAt);
});

test('kode barang kembar akibat buat offline dirapikan deterministik', () => {
  const a = seedDevice();
  const baseState = JSON.parse(JSON.stringify(a.store.getState()));
  const early = addItem(a.store, { code: 'BRG-001', name: 'Dibuat A' });
  a.store.getState().items.find((it) => it.id === early.id).updatedAt = '2026-01-01T08:00:00.000Z';
  const remote = remoteFromMerge(mergeSnapshots(snap(a), EMPTY_REMOTE));

  // Perangkat B mulai dari data awal yang sama (sebelum barang A dibuat).
  const b = makeDevice();
  b.store.replaceState(JSON.parse(JSON.stringify(baseState)));
  const late = addItem(b.store, { code: 'brg-001', name: 'Dibuat B' });
  b.store.getState().items.find((it) => it.id === late.id).updatedAt = '2026-01-01T09:00:00.000Z';

  const res = mergeSnapshots(snap(b), remote);
  const byId = new Map(res.state.items.map((it) => [it.id, it]));
  assert.equal(byId.get(early.id).code, 'BRG-001');
  assert.equal(byId.get(late.id).code, 'BRG-001-2');
  // Barcode internal yang kebetulan sama juga dibereskan (nomor urut berikutnya).
  assert.equal(byId.get(early.id).barcode, internalBarcode(13));
  assert.equal(byId.get(late.id).barcode, internalBarcode(14));
  assert.equal(res.state.barcodeSeq, 14);
  assert.equal(res.stats.duplicates, 2);
  assert.equal(res.stats.conflicts, 0);
  // Stempel waktu barang yang diganti kodenya dinaikkan agar menang di server.
  assert.equal(byId.get(late.id).updatedAt, '2026-01-01T09:00:00.001Z');
  // Hanya barang yang diubah kode/barcode-nya yang perlu dikirim.
  assert.deepEqual(res.push.upserts.items.map((it) => it.id), [late.id]);
  assert.equal(res.push.upserts.meta.barcodeSeq, 14);

  // Perangkat A menarik hasil B: konvergen ke keadaan yang sama tanpa perubahan lagi.
  const remote2 = remoteFromMerge(res);
  const back = mergeSnapshots(snap(a), remote2);
  assert.equal(canonicalSnapshot(back.snapshot), canonicalSnapshot(res.snapshot));
  assert.equal(back.stats.pushes, 0);

  // Bila keduanya bertemu langsung, hasilnya sama.
  const direct = mergeSnapshots(snap(b), snap(a));
  assert.equal(canonicalSnapshot(direct.snapshot), canonicalSnapshot(res.snapshot));
});

test('barcode kembar diselesaikan dengan EAN-13 internal baru & nomor urut naik', () => {
  const a = seedDevice();
  const baseState = JSON.parse(JSON.stringify(a.store.getState()));
  const first = addItem(a.store, { code: 'A-1', barcode: '8991234567890' });
  a.store.getState().items.find((it) => it.id === first.id).updatedAt = '2026-01-01T08:00:00.000Z';
  const b = makeDevice();
  b.store.replaceState(JSON.parse(JSON.stringify(baseState)));
  const second = addItem(b.store, { code: 'B-1', barcode: '8991234567890' });
  b.store.getState().items.find((it) => it.id === second.id).updatedAt = '2026-01-01T09:00:00.000Z';

  const res = mergeSnapshots(snap(b), snap(a));
  const byId = new Map(res.state.items.map((it) => [it.id, it]));
  assert.equal(byId.get(first.id).barcode, '8991234567890');
  const fixed = byId.get(second.id);
  assert.ok(isInternalBarcode(fixed.barcode));
  assert.notEqual(fixed.barcode, '8991234567890');
  assert.equal(internalBarcodeSeq(fixed.barcode), res.state.barcodeSeq);
  assert.equal(internalBarcodeSeq(fixed.barcode), 13);
  assert.equal(res.push.upserts.meta.barcodeSeq, res.state.barcodeSeq);
  assert.equal(res.stats.duplicates, 1);

  // Urutan sebaliknya (A sebagai lokal) tetap memberi hasil sama.
  const res2 = mergeSnapshots(snap(a), snap(b));
  assert.equal(canonicalSnapshot(res2.snapshot), canonicalSnapshot(res.snapshot));
});

test('pengaturan usaha memakai last-write-wins', () => {
  const oldS = { businessName: 'Toko Lama', updatedAt: '2026-01-01T08:00:00.000Z' };
  const newS = { businessName: 'Toko Baru', updatedAt: '2026-01-02T08:00:00.000Z' };
  const base = { items: [], suppliers: [], transactions: [], barcodeSeq: 0 };
  const r1 = mergeSnapshots({ ...base, settings: oldS }, { ...base, settings: newS });
  assert.equal(r1.state.settings.businessName, 'Toko Baru');
  assert.equal(r1.push.upserts.settings, null); // server sudah punya versi terbaru
  const r2 = mergeSnapshots({ ...base, settings: newS }, { ...base, settings: oldS });
  assert.equal(r2.state.settings.businessName, 'Toko Baru');
  assert.equal(r2.push.upserts.settings.businessName, 'Toko Baru');
});

test('kosongkan data & pulihkan backup ikut terhapus di perangkat lain', () => {
  const a = seedDevice();
  const remote0 = remoteFromMerge(mergeSnapshots(snap(a), EMPTY_REMOTE));
  const countItems = remote0.items.length;
  assert.ok(countItems > 0);

  // A mengosongkan semua data.
  a.store.clearAll();
  const clearRes = mergeSnapshots(snap(a), remote0);
  assert.equal(clearRes.state.items.length, 0);
  assert.equal(clearRes.state.transactions.length, 0);
  assert.equal(clearRes.push.deletes.items.length, countItems);
  assert.equal(clearRes.push.deletes.transactions.length, remote0.transactions.length);
  const remoteCleared = { settings: clearRes.state.settings, items: [], suppliers: [], transactions: [], tombstones: clearRes.tombstones, barcodeSeq: 0 };

  // B (masih punya data lama) menarik: semua barang & transaksinya terhapus.
  const b = seedDevice();
  b.store.replaceState(JSON.parse(JSON.stringify(remote0.items.length ? {
    version: 1, barcodeSeq: remote0.barcodeSeq, settings: remote0.settings, suppliers: remote0.suppliers,
    items: remote0.items, transactions: remote0.transactions,
  } : {})));
  const pull = mergeSnapshots(snap(b), remoteCleared);
  assert.equal(pull.state.items.length, 0);
  assert.equal(pull.state.transactions.length, 0);
  assert.equal(pull.push.upserts.items.length, 0);
  assert.equal(pull.push.deletes.items.length, 0);

  // A memulihkan data contoh: data baru menimpa cloud dan stempel waktunya naik.
  a.store.resetDemo();
  const restored = mergeSnapshots(snap(a), remoteCleared);
  assert.equal(restored.state.items.length, 12);
  assert.equal(restored.state.transactions.length, 49);
  assert.ok(restored.push.upserts.items.length > 0);
  const restoredStamps = new Set(restored.state.items.map((it) => it.updatedAt));
  assert.equal(restoredStamps.size, 1);
  assert.ok([...restoredStamps][0] > '2026-01-01');
});

/* ---------------- Metadata sinkronisasi ---------------- */

test('meta store menyimpan konfigurasi, tombstone, dan mereset saat proyek berganti', () => {
  const storage = memoryStorage();
  const meta = createSyncMetaStore(storage);
  assert.equal(meta.get().url, '');
  assert.ok(meta.get().deviceId);

  meta.recordDeletes('items', ['a', 'b'], '2026-01-01T00:00:00.000Z');
  meta.recordDeletes('items', ['a'], '2025-12-31T00:00:00.000Z'); // lebih lama: tidak menimpa
  assert.equal(meta.getTombstones().items.a, '2026-01-01T00:00:00.000Z');
  assert.equal(meta.getTombstones().items.b, '2026-01-01T00:00:00.000Z');

  meta.setConfig('https://satu.supabase.co', 'sb_publishable_aaaaaaaaaaaaaaaa');
  meta.setSession({ accessToken: 'tok', refreshToken: 'ref', expiresAt: 1, email: 'a@b.c' });
  assert.equal(meta.get().session.email, 'a@b.c');

  // Dimuat ulang dari penyimpanan yang sama.
  const meta2 = createSyncMetaStore(storage);
  assert.equal(meta2.get().url, 'https://satu.supabase.co');
  assert.equal(meta2.getTombstones().items.a, '2026-01-01T00:00:00.000Z');

  // Ganti proyek: sesi & tombstone proyek lama dibuang.
  meta2.setConfig('https://dua.supabase.co', 'sb_publishable_bbbbbbbbbbbbbbbb');
  assert.equal(meta2.get().session, null);
  assert.deepEqual(meta2.getTombstones().items, {});

  meta2.resetConfig();
  assert.equal(meta2.get().url, '');
  assert.ok(JSON.parse(storage.getItem(SYNC_META_KEY)).deviceId);
});

test('store memanggil pelacak penghapusan untuk barang, transaksi, dan supplier', () => {
  const storage = memoryStorage();
  const meta = createSyncMetaStore(storage);
  const store = createInventoryStore(storage, { tracker: meta });
  const item = addItem(store, { code: 'HPS-001' }, 5);
  const sup = store.addSupplier({ name: 'PT Uji' });
  store.recordTransaction({ type: 'in', itemId: item.id, qty: 2, date: new Date().toISOString().slice(0, 10), supplierId: sup.id });

  store.deleteItem(item.id);
  assert.ok(meta.getTombstones().items[item.id]);
  const txIds = Object.keys(meta.getTombstones().transactions);
  assert.equal(txIds.length, 2);

  store.deleteSupplier(sup.id);
  assert.ok(meta.getTombstones().suppliers[sup.id]);
});

/* ---------------- Server Supabase palsu (in-memory) ---------------- */

function fakeSupabase({ requireConfirmation = false } = {}) {
  const users = new Map(); // email -> { id, email, password, confirmed }
  const tokens = new Map(); // access token -> email
  const refreshTokens = new Map(); // refresh token -> email
  const tables = { sf_items: new Map(), sf_suppliers: new Map(), sf_transactions: new Map(), sf_settings: new Map(), sf_meta: new Map([['state', { id: 'state', data: { barcodeSeq: 0 }, updated_at: new Date(0).toISOString(), deleted_at: null }]]) };
  let counter = 0;
  const calls = [];
  let failNextWrite = null; // { status, body }
  let offline = false;

  const json = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    async text() { return body === undefined ? '' : JSON.stringify(body); },
  });

  function makeSession(email) {
    counter += 1;
    const token = `tok_${counter}`;
    const refresh = `ref_${counter}`;
    tokens.set(token, email);
    refreshTokens.set(refresh, email);
    return { access_token: token, refresh_token: refresh, expires_in: 3600, user: { id: `usr_${email}`, email } };
  }

  async function handle(url, init = {}) {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: u.pathname, search: u.search, body });
    if (offline) throw new TypeError('Failed to fetch');

    if (u.pathname.startsWith('/auth/v1/')) {
      const action = u.pathname.slice('/auth/v1/'.length);
      if (action === 'signup') {
        const email = String(body.email || '').toLowerCase();
        if (users.has(email)) return json(422, { code: 'user_already_exists', msg: 'User already registered' });
        users.set(email, { id: `usr_${email}`, email, password: body.password, confirmed: !requireConfirmation });
        if (requireConfirmation) return json(200, { id: `usr_${email}`, email });
        return json(200, makeSession(email));
      }
      if (action === 'token') {
        const grant = u.searchParams.get('grant_type');
        if (grant === 'password') {
          const email = String(body.email || '').toLowerCase();
          const user = users.get(email);
          if (!user || user.password !== body.password) return json(400, { error_description: 'Invalid login credentials', error: 'invalid_grant' });
          if (!user.confirmed) return json(400, { error_description: 'Email not confirmed', error: 'invalid_grant' });
          return json(200, makeSession(email));
        }
        if (grant === 'refresh_token') {
          const email = refreshTokens.get(body.refresh_token);
          if (!email) return json(400, { error_description: 'Invalid Refresh Token', error: 'invalid_grant' });
          return json(200, makeSession(email));
        }
        return json(400, { error: 'unsupported_grant' });
      }
      if (action === 'logout') {
        return json(204, undefined);
      }
      return json(404, { msg: 'not found' });
    }

    // REST
    const auth = String(headers.Authorization || headers.authorization || '');
    const token = auth.replace(/^Bearer\s+/i, '');
    if (!tokens.has(token)) return json(401, { message: 'JWT expired', code: 'PGRST301' });
    const table = u.pathname.replace('/rest/v1/', '');
    const store = tables[table];
    if (!store) return json(404, { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` });
    const rows = [...store.values()];

    if (method === 'GET') {
      let out = rows;
      for (const [k, v] of u.searchParams.entries()) {
        if (k === 'id' && v.startsWith('eq.')) out = out.filter((r) => String(r.id) === v.slice(3));
      }
      out = out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const offset = Number(u.searchParams.get('offset') || 0);
      const limit = Number(u.searchParams.get('limit') || 1000);
      out = out.slice(offset, offset + limit).map((r) => ({ id: r.id, data: r.data, updated_at: r.updated_at, deleted_at: r.deleted_at ?? null }));
      return json(200, out);
    }

    if (method === 'POST') {
      if (failNextWrite) {
        const f = failNextWrite;
        failNextWrite = null;
        return json(f.status, f.body);
      }
      const incoming = Array.isArray(body) ? body : [body];
      for (const row of incoming) {
        if (table === 'sf_items' && !row.deleted_at) {
          const code = String(row.data?.code || '').toLowerCase();
          const barcode = String(row.data?.barcode || '').toLowerCase();
          for (const existing of store.values()) {
            if (existing.id === row.id || existing.deleted_at) continue;
            if (code && String(existing.data?.code || '').toLowerCase() === code) {
              return json(409, { code: '23505', message: 'duplicate key value violates unique constraint "sf_items_code_unique"' });
            }
            if (barcode && String(existing.data?.barcode || '').toLowerCase() === barcode) {
              return json(409, { code: '23505', message: 'duplicate key value violates unique constraint "sf_items_barcode_unique"' });
            }
          }
        }
      }
      for (const row of incoming) {
        store.set(row.id, { id: row.id, data: row.data ?? {}, updated_at: row.updated_at, deleted_at: row.deleted_at ?? null });
      }
      return json(201, undefined);
    }
    return json(405, { message: 'method not allowed' });
  }

  return {
    handle, tables, calls,
    setOffline(v) { offline = v; },
    failNextWrite(f) { failNextWrite = f; },
    invalidateTokens() { tokens.clear(); },
    requireConfirmationFlag(v) { /* opsional untuk pengujian */ requireConfirmation = v; },
    rowCount(table) { return tables[table].size; },
  };
}

const TEST_URL = 'https://contoh.supabase.co';
const TEST_KEY = 'sb_publishable_abcdefghijklmnopqrstuvwxyz';

function makeController(dev, server, extra = {}) {
  return createSyncController({
    store: dev.store,
    meta: dev.meta,
    fetcher: server.handle,
    debounceMs: 5,
    ...extra,
  });
}

/* ---------------- Pengontrol sinkronisasi ---------------- */

test('daftar, masuk, sinkron otomatis, dan perangkat kedua menarik data yang sama', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrlA = makeController(a, server);
  assert.equal(ctrlA.getStatus().state, 'local');
  await ctrlA.configure(TEST_URL, TEST_KEY);
  assert.equal(ctrlA.getStatus().state, 'signed-out');

  const signup = await ctrlA.signUp('pemilik@toko.id', 'rahasia123');
  assert.equal(signup.signedIn, true);
  assert.equal(ctrlA.getStatus().state, 'ok');
  assert.equal(ctrlA.getStatus().email, 'pemilik@toko.id');
  assert.equal(server.rowCount('sf_items'), 12);
  assert.equal(server.rowCount('sf_transactions'), 49);
  assert.equal(server.rowCount('sf_suppliers'), 4);
  assert.ok(server.tables.sf_settings.get(1));
  assert.ok(server.tables.sf_meta.get('state').data.barcodeSeq >= 12);
  const summary = ctrlA.getStatus().lastSummary;
  assert.ok(summary.pushed > 0);
  assert.equal(a.meta.get().lastError, null);

  // Perangkat B: kosong, masuk dengan akun yang sama, lalu mendapat seluruh data A.
  const b = seedDevice();
  const ctrlB = makeController(b, server);
  await ctrlB.configure(TEST_URL, TEST_KEY);
  await ctrlB.signIn('pemilik@toko.id', 'rahasia123');
  assert.equal(ctrlB.getStatus().state, 'ok');
  assert.equal(b.store.getState().items.length, 12);
  assert.equal(b.store.getState().transactions.length, 49);
  assert.equal(b.store.getState().settings.businessName, 'Toko Sumber Rejeki');
  assert.equal(ctrlB.getStatus().lastError, null);
  // A menarik lagi agar stempel waktu yang lebih baru dari B ikut turun ke A.
  const resA = await ctrlA.syncNow();
  assert.equal(resA.ok, true, resA.error?.message);
  assert.equal(canonicalSnapshot(snap(b)), canonicalSnapshot(snap(a)));
  assert.equal(canonicalSnapshot(serverSnapshot(server)), canonicalSnapshot(snap(a)));
});

test('perubahan dari perangkat B terbawa ke A lewat sinkron manual', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrlA = makeController(a, server);
  await ctrlA.configure(TEST_URL, TEST_KEY);
  await ctrlA.signUp('staf@toko.id', 'rahasia123');

  const b = seedDevice();
  const ctrlB = makeController(b, server);
  await ctrlB.configure(TEST_URL, TEST_KEY);
  await ctrlB.signIn('staf@toko.id', 'rahasia123');

  // B menambah barang, mencatat transaksi, dan mengubah profil usaha.
  const bItem = addItem(b.store, { code: 'BARU-01', name: 'Barang dari B' }, 7);
  await ctrlB.syncNow();
  assert.equal(ctrlB.getStatus().lastError, null);
  assert.equal(ctrlB.getStatus().lastSummary.pushed > 0, true);

  b.store.updateSettings({ businessName: 'Toko Bersama', ownerName: 'Sari' });
  b.store.updateItem(bItem.id, { ...bItem, name: 'Barang dari B (revisi)', price: 2000 });
  await ctrlB.syncNow();

  // A menarik pembaruan.
  const before = a.store.getState().settings.updatedAt;
  const res = await ctrlA.syncNow({ reason: 'manual' });
  assert.equal(res.ok, true);
  assert.equal(a.store.getState().settings.businessName, 'Toko Bersama');
  assert.equal(a.store.getState().settings.updatedAt > before, true);
  const got = a.store.getState().items.find((it) => it.id === bItem.id);
  assert.equal(got.name, 'Barang dari B (revisi)');
  assert.equal(got.stock, 7);
  assert.equal(ctrlA.getStatus().lastError, null);
});

test('dua perangkat membuat kode sama saat offline: server tidak menolak dan keduanya konvergen', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrlA = makeController(a, server);
  await ctrlA.configure(TEST_URL, TEST_KEY);
  await ctrlA.signUp('admin@toko.id', 'rahasia123');

  const b = seedDevice();
  const ctrlB = makeController(b, server);
  await ctrlB.configure(TEST_URL, TEST_KEY);
  await ctrlB.signIn('admin@toko.id', 'rahasia123');

  // Keduanya "offline" lalu membuat barang dengan kode sama.
  server.setOffline(true);
  const itemA = addItem(a.store, { code: 'KEMBAR-1', name: 'Buatan A' });
  const itemB = addItem(b.store, { code: 'KEMBAR-1', name: 'Buatan B' });
  // Waktu dibuat dibuat eksplisit agar pemenangnya pasti (A lebih dulu).
  a.store.getState().items.find((it) => it.id === itemA.id).updatedAt = '2026-02-01T08:00:00.000Z';
  b.store.getState().items.find((it) => it.id === itemB.id).updatedAt = '2026-02-01T09:00:00.000Z';

  server.setOffline(false);
  const resA = await ctrlA.syncNow();
  assert.equal(resA.ok, true, resA.error?.message);
  const resB = await ctrlB.syncNow();
  assert.equal(resB.ok, true, resB.error?.message);
  assert.equal(resB.summary.duplicates, 2); // kode sama + barcode internal sama
  assert.equal(resB.summary.conflicts, 0);

  // A menarik lagi: kode barangnya ikut dirapikan.
  const resA2 = await ctrlA.syncNow();
  assert.equal(resA2.ok, true, resA2.error?.message);
  assert.ok(resA2.summary.changed);
  const codes = Object.fromEntries(a.store.getState().items.filter((it) => [itemA.id, itemB.id].includes(it.id)).map((it) => [it.id, it.code]));
  assert.equal(codes[itemA.id], 'KEMBAR-1');
  assert.equal(codes[itemB.id], 'KEMBAR-1-2');
  assert.equal(canonicalSnapshot(snap(a)), canonicalSnapshot(snap(b)));
  assert.equal(canonicalSnapshot(snap(a)), canonicalSnapshot(snap(b)));
  assert.equal(canonicalSnapshot(snap(a)), canonicalSnapshot(serverSnapshot(server)));
});

function serverSnapshot(server) {
  const s = {
    settings: null, items: [], suppliers: [], transactions: [],
    tombstones: { items: {}, suppliers: {}, transactions: {} }, barcodeSeq: 0,
  };
  const map = [['items', 'sf_items'], ['suppliers', 'sf_suppliers'], ['transactions', 'sf_transactions']];
  for (const [entity, table] of map) {
    for (const row of server.tables[table].values()) {
      if (row.deleted_at) s.tombstones[entity][row.id] = row.updated_at;
      else s[entity].push({ ...row.data, id: row.id, updatedAt: row.updated_at });
    }
  }
  const st = server.tables.sf_settings.get(1);
  if (st) s.settings = { ...st.data, updatedAt: st.updated_at };
  s.barcodeSeq = Number(server.tables.sf_meta.get('state')?.data?.barcodeSeq) || 0;
  return s;
}

test('bentrok unik di server (409) memicu tarik ulang lalu berhasil', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrl = makeController(a, server);
  await ctrl.configure(TEST_URL, TEST_KEY);
  await ctrl.signUp('admin@toko.id', 'rahasia123');

  addItem(a.store, { code: 'RETRY-01', name: 'Perlu diulang' }, 2);
  server.failNextWrite({ status: 409, body: { code: '23505', message: 'duplicate key value violates unique constraint' } });
  const res = await ctrl.syncNow();
  assert.equal(res.ok, true, res.error?.message);
  assert.equal(ctrl.getStatus().state, 'ok');
  assert.ok(server.tables.sf_items.size > 12);
});

test('gagal jaringan & galat autentikasi ditangani dengan pesan yang jelas', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrl = makeController(a, server);
  await ctrl.configure(TEST_URL, TEST_KEY);

  // Kredensial salah.
  await assert.rejects(() => ctrl.signIn('admin@toko.id', 'rahasia123'), /Email atau kata sandi salah/);
  await ctrl.signUp('admin@toko.id', 'rahasia123');

  // Offline: status jadi offline, data lokal aman.
  server.setOffline(true);
  const offlineRes = await ctrl.syncNow();
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.error.code, 'network');
  assert.match(offlineRes.error.message, /terhubung ke supabase/i);
  assert.equal(a.meta.get().session.email, 'admin@toko.id');

  server.setOffline(false);
  // Perubahan lokal tetap bisa dikirim setelah online.
  const countBefore = server.tables.sf_items.size;
  addItem(a.store, { code: 'OFF-01', name: 'Dibuat saat offline' }, 1);
  const res = await ctrl.syncNow();
  assert.equal(res.ok, true, res.error?.message);
  assert.equal(server.tables.sf_items.size, countBefore + 1);

  // Token tidak valid & refresh gagal: sesi dihapus, pengguna diminta masuk lagi.
  server.invalidateTokens();
  a.meta.setSession({ ...a.meta.get().session, expiresAt: Date.now() - 1000, refreshToken: 'ref_tidak_ada' });
  const expired = await ctrl.syncNow();
  assert.equal(expired.ok, false);
  assert.equal(expired.error.code, 'auth');
  assert.equal(a.meta.get().session, null);
  assert.equal(ctrl.getStatus().state, 'signed-out');
});

test('token yang hampir kedaluwarsa diperbarui otomatis sebelum sinkron', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrl = makeController(a, server);
  await ctrl.configure(TEST_URL, TEST_KEY);
  await ctrl.signUp('admin@toko.id', 'rahasia123');
  const oldToken = a.meta.get().session.accessToken;
  a.meta.setSession({ ...a.meta.get().session, expiresAt: Date.now() + 5000 });

  const res = await ctrl.syncNow();
  assert.equal(res.ok, true, res.error?.message);
  assert.notEqual(a.meta.get().session.accessToken, oldToken);
  assert.ok(a.meta.get().session.expiresAt > Date.now() + 60000);
  assert.ok(server.calls.some((c) => c.path === '/auth/v1/token' && c.search.includes('refresh_token')));
});

test('tabel belum dibuat di Supabase memberi petunjuk menjalankan schema.sql', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrl = makeController(a, server);
  await ctrl.configure(TEST_URL, TEST_KEY);
  // Daftar dulu dengan tabel dimatikan sementara.
  const saved = { ...server.tables };
  for (const key of ['sf_items', 'sf_suppliers', 'sf_transactions', 'sf_settings', 'sf_meta']) delete server.tables[key];
  await ctrl.signUp('admin@toko.id', 'rahasia123');
  const st = ctrl.getStatus();
  assert.equal(st.signedIn, true);
  assert.equal(st.state, 'error');
  assert.match(st.lastError, /schema\.sql/);
  // Data lokal tetap utuh.
  assert.equal(a.store.getState().items.length, 12);
  Object.assign(server.tables, saved);
});

test('sesi tersimpan di perangkat dan dipakai lagi setelah aplikasi dibuka ulang', async () => {
  const storage = memoryStorage();
  const server = fakeSupabase();
  const dev1 = makeDevice(storage);
  const ctrl1 = makeController(dev1, server);
  await ctrl1.configure(TEST_URL, TEST_KEY);
  await ctrl1.signUp('admin@toko.id', 'rahasia123');

  // "Buka ulang aplikasi": instance baru dengan localStorage yang sama.
  const meta2 = createSyncMetaStore(storage);
  const store2 = createInventoryStore(storage, { tracker: meta2 });
  const ctrl2 = createSyncController({ store: store2, meta: meta2, fetcher: server.handle });
  const st = ctrl2.getStatus();
  assert.equal(st.configured, true);
  assert.equal(st.signedIn, true);
  assert.equal(st.email, 'admin@toko.id');
  assert.equal(st.state, 'ok');
  assert.equal(st.deviceId, dev1.meta.get().deviceId);
});

test('keluar akun mengirim perubahan terakhir lalu menghapus sesi', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrl = makeController(a, server);
  await ctrl.configure(TEST_URL, TEST_KEY);
  await ctrl.signUp('admin@toko.id', 'rahasia123');

  addItem(a.store, { code: 'LOGOUT-01', name: 'Terakhir' }, 1);
  // Tanpa sinkron manual: signOut mengirim dulu.
  await ctrl.signOut();
  assert.equal(ctrl.getStatus().state, 'signed-out');
  assert.equal(a.meta.get().session, null);
  assert.ok([...server.tables.sf_items.values()].some((r) => r.data?.code === 'LOGOUT-01'));
  assert.ok(server.calls.some((c) => c.path === '/auth/v1/logout'));

  // Data lokal tetap ada setelah keluar.
  assert.ok(a.store.getState().items.some((it) => it.code === 'LOGOUT-01'));
});

test('notifyLocalChange mengirim otomatis (debounce) dan resetConfig memutus koneksi', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrl = makeController(a, server, { debounceMs: 15 });
  await ctrl.configure(TEST_URL, TEST_KEY);
  await ctrl.signUp('admin@toko.id', 'rahasia123');
  const before = server.tables.sf_items.size;
  addItem(a.store, { code: 'AUTO-01', name: 'Otomatis' }, 1);
  ctrl.notifyLocalChange();
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(server.tables.sf_items.size, before + 1);

  // Saat offline, notifikasi tidak menandai error dan tidak mengirim apa pun.
  server.setOffline(true);
  ctrl.setOnline(false);
  addItem(a.store, { code: 'OFF-NOTIF', name: 'Saat offline' }, 1);
  ctrl.notifyLocalChange();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(ctrl.getStatus().lastError, null);
  assert.equal(ctrl.getStatus().state, 'offline');
  // Begitu online kembali, perubahan langsung dikirim.
  server.setOffline(false);
  ctrl.setOnline(true);
  for (let i = 0; i < 40 && ![...server.tables.sf_items.values()].some((r) => r.data?.code === 'OFF-NOTIF'); i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok([...server.tables.sf_items.values()].some((r) => r.data?.code === 'OFF-NOTIF'));

  ctrl.resetConfig();
  assert.equal(ctrl.getStatus().configured, false);
  assert.equal(ctrl.getStatus().state, 'local');
  ctrl.stopAutoSync();
});

test('perangkat baru bergabung ke data cloud tanpa menimpa data contoh', async () => {
  const server = fakeSupabase();
  const a = seedDevice();
  const ctrlA = makeController(a, server);
  await ctrlA.configure(TEST_URL, TEST_KEY);
  await ctrlA.signUp('pemilik@toko.id', 'rahasia123');

  // Toko sudah dipakai: profil & barang contoh diubah, satu barang dihapus.
  a.store.updateSettings({ businessName: 'Toko Sudah Jalan', ownerName: 'Pak Joko' });
  const seedItem = a.store.getState().items.find((it) => it.code === 'KOPI-001');
  a.store.updateItem(seedItem.id, { ...seedItem, name: 'Kopi Gayo Spesial', price: 40000 });
  const removed = a.store.getState().items.find((it) => it.code === 'TEH-002');
  a.store.deleteItem(removed.id);
  await ctrlA.syncNow();
  assert.equal(ctrlA.getStatus().lastError, null);

  // Perangkat B baru (data contoh bawaan, belum disentuh) masuk dengan akun yang sama.
  const b = seedDevice();
  const ctrlB = makeController(b, server);
  await ctrlB.configure(TEST_URL, TEST_KEY);
  await ctrlB.signIn('pemilik@toko.id', 'rahasia123');
  assert.equal(ctrlB.getStatus().lastError, null);
  assert.equal(ctrlB.getStatus().lastSummary.pushed, 0);
  assert.equal(b.store.getState().settings.businessName, 'Toko Sudah Jalan');
  const kopi = b.store.getState().items.find((it) => it.id === seedItem.id);
  assert.equal(kopi.name, 'Kopi Gayo Spesial');
  assert.equal(b.store.getState().items.some((it) => it.id === removed.id), false);
  assert.equal(canonicalSnapshot(snap(b)), canonicalSnapshot(snap(a)));

  // Perangkat C baru, tetapi sudah dipakai offline sebelum bergabung: datanya ikut tergabung.
  const c = seedDevice();
  const ctrlC = makeController(c, server);
  await ctrlC.configure(TEST_URL, TEST_KEY);
  const localOnly = addItem(c.store, { code: 'LOKAL-01', name: 'Dibuat Sebelum Gabung' }, 3);
  c.store.getState().items.find((it) => it.id === localOnly.id).updatedAt = '2099-01-01T00:00:00.000Z';
  await ctrlC.signIn('pemilik@toko.id', 'rahasia123');
  assert.equal(ctrlC.getStatus().lastError, null);
  assert.equal(c.store.getState().settings.businessName, 'Toko Sudah Jalan');
  assert.ok(c.store.getState().items.some((it) => it.id === localOnly.id));
  assert.equal(c.store.getState().items.some((it) => it.id === removed.id), false);
  // Perangkat B menarik lagi: barang dari C ikut terlihat.
  await ctrlB.syncNow();
  assert.ok(b.store.getState().items.some((it) => it.id === localOnly.id));
});

test('signUp dengan konfirmasi email memberi tahu pengguna untuk cek email', async () => {
  const server = fakeSupabase({ requireConfirmation: true });
  const a = seedDevice();
  const ctrl = makeController(a, server);
  await ctrl.configure(TEST_URL, TEST_KEY);
  const res = await ctrl.signUp('baru@toko.id', 'rahasia123');
  assert.deepEqual(res, { needsConfirmation: true, signedIn: false });
  assert.equal(ctrl.getStatus().state, 'signed-out');
  await assert.rejects(() => ctrl.signUp('baru@toko.id', 'rahasia123'), /sudah terdaftar/i);
  await assert.rejects(() => ctrl.signIn('baru@toko.id', 'rahasia123'), /belum dikonfirmasi/i);
  await assert.rejects(() => ctrl.signIn('baru@toko.id', '123'), /minimal 6/i);
});
