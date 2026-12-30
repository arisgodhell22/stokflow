import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  ean13CheckDigit, internalBarcode, internalBarcodeSeq, isInternalBarcode,
  cleanBarcode, code128Bars, code128SVG,
} from '../assets/js/barcode.js';
import {
  createInventoryStore, buildReport, buildProfitReport, buildDeadStock, normaliseBackupPayload,
  txDelta, txParty, TX_LABEL, STORAGE_KEY,
} from '../assets/js/store.js';
import { backupStatusInfo } from '../assets/js/views.js';
import {
  toISODate, addDays, formatQty, formatCurrency, stockStatus, toCSV, roundQty, deburrSearch,
} from '../assets/js/utils.js';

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

function freshStore() {
  const storage = memoryStorage();
  const store = createInventoryStore(storage);
  return { store, storage };
}

function emptyStore() {
  const storage = memoryStorage();
  const store = createInventoryStore(storage);
  store.clearAll();
  return { store, storage };
}

function makeItem(store, overrides = {}, initialStock = 0) {
  return store.addItem({
    code: 'TST-001',
    name: 'Barang Uji',
    category: 'Pengujian',
    unit: 'pcs',
    purchaseYear: new Date().getFullYear(),
    minStock: 5,
    cost: 1000,
    price: 1500,
    location: 'Rak U-1',
    notes: 'Catatan uji',
    ...overrides,
  }, initialStock);
}

/* ---------------- Data contoh ---------------- */

test('data contoh memiliki angka yang konsisten', () => {
  const { store, storage } = freshStore();
  const state = store.getState();

  assert.equal(state.items.length, 12);
  assert.equal(state.suppliers.length, 4);
  assert.equal(state.transactions.length, 49);
  assert.equal(state.settings.businessName, 'Toko Sumber Rejeki');
  assert.equal(state.settings.ownerName, 'Budi Santoso');

  const categories = new Set(state.items.map((it) => it.category));
  assert.equal(categories.size, 5);

  const totalUnits = state.items.reduce((sum, it) => sum + it.stock, 0);
  const totalValue = state.items.reduce((sum, it) => sum + it.stock * it.cost, 0);
  assert.equal(totalUnits, 189);
  assert.equal(totalValue, 5769000);

  const expectedStock = {
    'KOPI-001': 18, 'TEH-002': 7, 'AIR-003': 42, 'MKR-004': 9, 'MKR-005': 0, 'ATK-006': 26,
    'ATK-007': 14, 'KBR-008': 22, 'KBR-009': 5, 'ELK-010': 31, 'ELK-011': 12, 'ELK-012': 3,
  };
  for (const item of state.items) {
    assert.equal(item.stock, expectedStock[item.code], `stok ${item.code}`);
    assert.ok(Number.isInteger(item.purchaseYear), `tahun pengadaan ${item.code} berupa bilangan bulat`);
    assert.ok(item.purchaseYear >= 1990 && item.purchaseYear <= new Date().getFullYear());
  }

  const alerts = state.items.filter((it) => it.stock <= it.minStock).map((it) => it.code).sort();
  assert.deepEqual(alerts, ['ELK-012', 'KBR-009', 'MKR-004', 'MKR-005', 'TEH-002']);

  // State pertama kali tersimpan ke storage dengan kunci yang benar.
  const raw = storage.getItem(STORAGE_KEY);
  assert.ok(raw && JSON.parse(raw).items.length === 12);
});

/* ---------------- Barang ---------------- */

test('tambah barang dengan stok awal membuat transaksi saldo awal', () => {
  const { store } = emptyStore();
  const year = new Date().getFullYear();
  const item = makeItem(store, { code: 'brg-001', name: '  Kabel HDMI  ', purchaseYear: year - 1 }, 12);

  assert.equal(item.code, 'BRG-001');
  assert.equal(item.name, 'Kabel HDMI');
  assert.equal(item.stock, 12);
  assert.equal(item.purchaseYear, year - 1);

  const state = store.getState();
  assert.equal(state.items.length, 1);
  assert.equal(state.transactions.length, 1);
  const tx = state.transactions[0];
  assert.equal(tx.type, 'initial');
  assert.equal(tx.qty, 12);
  assert.equal(tx.before, 0);
  assert.equal(tx.after, 12);
  assert.equal(tx.itemId, item.id);
  assert.equal(tx.unit, 'pcs');
  assert.match(tx.number, /^SA-\d{8}-001$/);
});

test('tambah barang tanpa stok awal tidak membuat transaksi', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'BRG-002' }, 0);
  assert.equal(item.stock, 0);
  assert.equal(store.getState().transactions.length, 0);
});

test('kode barang otomatis berikutnya berurutan', () => {
  const { store } = emptyStore();
  assert.equal(store.nextItemCode(), 'BRG-001');
  store.addItem({ code: 'BRG-005', name: 'A', category: 'X', unit: 'pcs' }, 0);
  assert.equal(store.nextItemCode(), 'BRG-006');
});

test('validasi tahun pengadaan, kode ganda, dan field wajib', () => {
  const { store } = emptyStore();
  const base = { code: 'TST-001', name: 'Barang', category: 'Umum', unit: 'pcs' };

  assert.throws(() => store.addItem({ ...base, purchaseYear: 1985 }), /Tahun pengadaan/);
  assert.throws(() => store.addItem({ ...base, purchaseYear: new Date().getFullYear() + 1 }), /Tahun pengadaan/);
  assert.throws(() => store.addItem({ ...base, purchaseYear: 2024.5 }), /Tahun pengadaan/);
  assert.throws(() => store.addItem({ ...base, purchaseYear: 'abc' }), /Tahun pengadaan/);
  assert.throws(() => store.addItem({ ...base, name: '   ' }), /Nama barang wajib diisi/);
  assert.throws(() => store.addItem({ ...base, category: '' }), /Kategori wajib diisi/);
  assert.throws(() => store.addItem({ ...base, unit: '' }), /Satuan wajib diisi/);
  assert.throws(() => store.addItem({ ...base, code: 'bad code!' }), /Kode barang hanya boleh/);
  assert.throws(() => store.addItem({ ...base, minStock: -1 }), /Stok minimum/);
  assert.throws(() => store.addItem({ ...base, cost: -5 }), /Harga beli/);
  assert.throws(() => store.addItem(base, -3), /Stok awal/);

  // Tahun pengadaan kosong -> default tahun berjalan.
  const item = store.addItem({ ...base, purchaseYear: '' }, 0);
  assert.equal(item.purchaseYear, new Date().getFullYear());

  // Kode ganda (case-insensitive) ditolak.
  assert.throws(() => store.addItem({ ...base, code: 'tst-001', name: 'Lain' }, 0), /sudah digunakan/);
});

test('ubah barang mempertahankan stok dan tahun pengadaan dapat diubah', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 20);
  const year = new Date().getFullYear();

  const updated = store.updateItem(item.id, {
    code: 'TST-001', name: 'Nama Baru', category: 'Baru', unit: 'dus',
    purchaseYear: year - 2, minStock: 4, cost: 2500, price: 4000, location: 'Rak B', notes: 'ok',
  });
  assert.equal(updated.name, 'Nama Baru');
  assert.equal(updated.unit, 'dus');
  assert.equal(updated.purchaseYear, year - 2);
  assert.equal(updated.stock, 20);
  assert.equal(updated.cost, 2500);

  const other = makeItem(store, { code: 'TST-002', name: 'Lain' }, 0);
  assert.throws(() => store.updateItem(other.id, {
    code: 'TST-001', name: 'Lain', category: 'Baru', unit: 'pcs',
  }), /sudah digunakan/);
  assert.throws(() => store.updateItem(item.id, {
    code: 'TST-001', name: 'Nama Baru', category: 'Baru', unit: 'dus', purchaseYear: 1980,
  }), /Tahun pengadaan/);

  // Kode sendiri tetap boleh dipakai saat update.
  const same = store.updateItem(other.id, { code: 'TST-002', name: 'Lain Diubah', category: 'Baru', unit: 'pcs' });
  assert.equal(same.name, 'Lain Diubah');
});

test('hapus barang menghapus transaksi terkait', () => {
  const { store } = emptyStore();
  const a = makeItem(store, { code: 'TST-001' }, 10);
  const b = makeItem(store, { code: 'TST-002' }, 5);
  store.recordTransaction({ type: 'in', itemId: a.id, qty: 4, date: toISODate() });
  store.recordTransaction({ type: 'out', itemId: b.id, qty: 2, date: toISODate() });

  const res = store.deleteItem(a.id);
  assert.equal(res.item.id, a.id);
  assert.equal(res.removedTransactions, 2);
  assert.equal(store.getState().items.length, 1);
  assert.equal(store.getState().transactions.every((tx) => tx.itemId !== a.id), true);
  assert.throws(() => store.deleteItem('tidak-ada'), /tidak ditemukan/i);
});

/* ---------------- Transaksi ---------------- */

test('transaksi masuk, keluar, dan penyesuaian memperbarui stok', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 10);
  const today = toISODate();

  const txIn = store.recordTransaction({ type: 'in', itemId: item.id, qty: 5, date: today, reference: 'PO-1', notes: ' tambah ' });
  assert.equal(txIn.number, `BM-${today.replaceAll('-', '')}-001`);
  assert.equal(txIn.before, 10);
  assert.equal(txIn.after, 15);
  assert.equal(txIn.reference, 'PO-1');
  assert.equal(txIn.notes, 'tambah');
  assert.equal(store.getState().items[0].stock, 15);

  const txOut = store.recordTransaction({ type: 'out', itemId: item.id, qty: 6, date: today, party: 'Pelanggan A' });
  assert.equal(txOut.before, 15);
  assert.equal(txOut.after, 9);
  assert.equal(txOut.party, 'Pelanggan A');
  assert.equal(txOut.number, `BK-${today.replaceAll('-', '')}-001`);
  assert.equal(store.getState().items[0].stock, 9);

  const txAdj = store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: 7, date: today, reason: 'Stok opname' });
  assert.equal(txAdj.qty, -2);
  assert.equal(txAdj.before, 9);
  assert.equal(txAdj.after, 7);
  assert.equal(txAdj.reason, 'Stok opname');
  assert.equal(txAdj.number, `PNY-${today.replaceAll('-', '')}-001`);
  assert.equal(store.getState().items[0].stock, 7);

  // Penyesuaian positif.
  const txAdjUp = store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: 10.5, date: today });
  assert.equal(txAdjUp.qty, 3.5);
  assert.equal(store.getState().items[0].stock, 10.5);

  // Nomor transaksi bertambah per jenis & tanggal.
  const txIn2 = store.recordTransaction({ type: 'in', itemId: item.id, qty: 1, date: today });
  assert.equal(txIn2.number, `BM-${today.replaceAll('-', '')}-002`);
});

test('transaksi masuk dengan supplier menyimpan snapshot nama supplier', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 0);
  const sup = store.addSupplier({ name: 'PT Pemasok Jaya', contact: 'Rina', phone: '08123', email: 'a@b.co' });
  const tx = store.recordTransaction({ type: 'in', itemId: item.id, qty: 8, supplierId: sup.id, date: toISODate() });
  assert.equal(tx.supplierId, sup.id);
  assert.equal(tx.supplierName, 'PT Pemasok Jaya');
  assert.equal(txParty(tx), 'PT Pemasok Jaya');

  // Ubah nama supplier -> snapshot transaksi ikut diperbarui.
  store.updateSupplier(sup.id, { name: 'PT Pemasok Baru', email: 'a@b.co' });
  assert.equal(store.getState().transactions[0].supplierName, 'PT Pemasok Baru');
});

test('validasi transaksi: stok kurang, qty nol, tanggal masa depan, stok fisik sama', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 5);
  const today = toISODate();

  assert.throws(() => store.recordTransaction({ type: 'out', itemId: item.id, qty: 6, date: today }), /Stok tidak mencukupi/);
  assert.throws(() => store.recordTransaction({ type: 'in', itemId: item.id, qty: 0, date: today }), /lebih dari 0/);
  assert.throws(() => store.recordTransaction({ type: 'in', itemId: item.id, qty: -2, date: today }), /tidak boleh kurang/);
  assert.throws(() => store.recordTransaction({ type: 'in', itemId: item.id, qty: 'abc', date: today }), /angka yang valid/);
  assert.throws(() => store.recordTransaction({ type: 'in', itemId: item.id, qty: 1, date: addDays(today, 1) }), /melewati hari ini/);
  assert.throws(() => store.recordTransaction({ type: 'in', itemId: item.id, qty: 1, date: '2026-02-31' }), /Tanggal transaksi tidak valid/);
  assert.throws(() => store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: 5, date: today }), /sama dengan stok sistem/);
  assert.throws(() => store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: -1, date: today }), /tidak boleh kurang/);
  assert.throws(() => store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: '', date: today }), /wajib diisi/);
  assert.throws(() => store.recordTransaction({ type: 'in', itemId: 'tidak-ada', qty: 1, date: today }), /tidak ditemukan/i);
  assert.throws(() => store.recordTransaction({ type: 'initial', itemId: item.id, qty: 1, date: today }), /Jenis transaksi tidak valid/);

  // Tidak ada perubahan stok akibat transaksi gagal (hanya transaksi saldo awal yang ada).
  assert.equal(store.getState().items[0].stock, 5);
  assert.equal(store.getState().transactions.length, 1);
  assert.equal(store.getState().transactions[0].type, 'initial');
});

test('keluar seluruh stok diperbolehkan hingga nol, tetapi tidak boleh minus', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 3);
  const tx = store.recordTransaction({ type: 'out', itemId: item.id, qty: 3, date: toISODate() });
  assert.equal(tx.after, 0);
  assert.equal(store.getState().items[0].stock, 0);
  assert.equal(stockStatus(store.getState().items[0]).key, 'out');
  assert.throws(() => store.recordTransaction({ type: 'out', itemId: item.id, qty: 0.1, date: toISODate() }), /Stok tidak mencukupi/);
});

test('pembatalan transaksi mengembalikan stok dan menandai dibatalkan', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 10);
  const today = toISODate();
  const txIn = store.recordTransaction({ type: 'in', itemId: item.id, qty: 4, date: today });
  const txOut = store.recordTransaction({ type: 'out', itemId: item.id, qty: 8, date: today });
  const txAdj = store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: 9, date: today });

  // 10 + 4 - 8 + 3 = 9
  assert.equal(store.getState().items[0].stock, 9);

  // Batalkan penyesuaian (+3) -> stok 6.
  const voidedAdj = store.voidTransaction(txAdj.id);
  assert.equal(voidedAdj.voided, true);
  assert.ok(voidedAdj.voidedAt);
  assert.equal(store.getState().items[0].stock, 6);
  assert.throws(() => store.voidTransaction(txAdj.id), /sudah dibatalkan/);

  // Batalkan barang keluar (-8) -> stok 14.
  store.voidTransaction(txOut.id);
  assert.equal(store.getState().items[0].stock, 14);

  // Batalkan barang masuk (+4) -> stok 10.
  store.voidTransaction(txIn.id);
  assert.equal(store.getState().items[0].stock, 10);

  // Transaksi batal tidak dihitung dalam laporan; hanya saldo awal yang tersisa.
  const report = buildReport(store.getState(), '', '');
  assert.equal(report.summary.count, 1);
  assert.equal(report.summary.byType.initial.count, 1);
  assert.equal(report.rows[0].ending, 10);
  assert.equal(report.rows[0].opening, 0);
  assert.equal(report.rows[0].inQty, 10);
});

test('pembatalan setelah stok opname dihitung ulang dari buku besar (sama dengan sinkronisasi)', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-002' }, 8);
  const today = toISODate();
  store.recordTransaction({ type: 'in', itemId: item.id, qty: 5, date: today }); // 13
  const txOut = store.recordTransaction({ type: 'out', itemId: item.id, qty: 4, date: today }); // 9
  store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: 11, date: today }); // +2 -> 11
  assert.equal(store.getState().items[0].stock, 11);

  // Batalkan penjualan 4 yang terjadi sebelum opname: stok kembali 11 + 4 = 15.
  store.voidTransaction(txOut.id);
  assert.equal(store.getState().items[0].stock, 15);

  // Laporan dengan periode yang sama menunjukkan angka yang sama.
  const report = buildReport(store.getState(), '', '');
  assert.equal(report.rows[0].ending, 15);

  // Data yang dimuat ulang dari backup memakai hitungan yang sama.
  const restored = normaliseBackupPayload(JSON.parse(store.exportBackup()));
  assert.equal(restored.items[0].stock, 15);
});

test('pembatalan ditolak bila stok sudah terpakai transaksi lain', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 0);
  const today = toISODate();
  const masuk = store.recordTransaction({ type: 'in', itemId: item.id, qty: 5, date: today });
  store.recordTransaction({ type: 'out', itemId: item.id, qty: 4, date: today });
  assert.equal(store.getState().items[0].stock, 1);
  assert.throws(() => store.voidTransaction(masuk.id), /tidak dapat dibatalkan/i);
  assert.equal(store.getState().items[0].stock, 1);
  assert.equal(store.getState().transactions[0].voided, false);
  assert.equal(txDelta(masuk), 5);
  assert.throws(() => store.voidTransaction('tidak-ada'), /tidak ditemukan/i);
});

/* ---------------- Supplier ---------------- */

test('CRUD supplier dan validasinya', () => {
  const { store } = emptyStore();
  const sup = store.addSupplier({
    name: '  CV Makmur  ', contact: 'Andi', phone: '0811', email: 'makmur@toko.id', address: 'Jl. Melati 1', notes: 'Utama',
  });
  assert.equal(sup.name, 'CV Makmur');
  assert.equal(sup.email, 'makmur@toko.id');

  assert.throws(() => store.addSupplier({ name: 'cv makmur' }), /sudah terdaftar/);
  assert.throws(() => store.addSupplier({ name: '' }), /Nama supplier wajib diisi/);
  assert.throws(() => store.addSupplier({ name: 'Baru', email: 'bukan-email' }), /Format email/);

  const other = store.addSupplier({ name: 'CV Lain' });
  assert.throws(() => store.updateSupplier(other.id, { name: 'CV Makmur' }), /sudah terdaftar/);
  const updated = store.updateSupplier(other.id, { name: 'CV Lain Baru', contact: 'Sari', email: 'sari@lain.id' });
  assert.equal(updated.name, 'CV Lain Baru');
  assert.equal(updated.contact, 'Sari');

  const removed = store.deleteSupplier(sup.id);
  assert.equal(removed.id, sup.id);
  assert.equal(store.getState().suppliers.length, 1);
  assert.throws(() => store.deleteSupplier(sup.id), /tidak ditemukan/i);
});

test('hapus supplier mempertahankan riwayat nama pada transaksi', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 0);
  const sup = store.addSupplier({ name: 'PT Riwayat' });
  const tx = store.recordTransaction({ type: 'in', itemId: item.id, qty: 2, supplierId: sup.id, date: toISODate() });
  store.deleteSupplier(sup.id);
  const saved = store.getState().transactions.find((t) => t.id === tx.id);
  assert.equal(saved.supplierId, null);
  assert.equal(saved.supplierName, 'PT Riwayat');
  assert.equal(txParty(saved), 'PT Riwayat');
});

/* ---------------- Laporan ---------------- */

test('laporan: identitas stok awal + masuk - keluar + penyesuaian = stok akhir', () => {
  const { store } = freshStore();
  const state = store.getState();
  const today = toISODate();

  for (const range of [['', ''], [addDays(today, -6), today], [today, today], [addDays(today, -29), today], ['2030-01-01', '']]) {
    const report = buildReport(state, range[0], range[1]);
    for (const row of report.rows) {
      const calc = roundQty(row.opening + row.inQty - row.outQty + row.adjQty, 3);
      assert.ok(Math.abs(calc - row.ending) < 1e-9, `identitas baris ${row.item.code} pada ${range.join('..')}`);
    }
    const endingSum = roundQty(report.rows.reduce((s, r) => s + r.ending, 0), 3);
    assert.equal(endingSum, 189);
    assert.equal(report.summary.inventoryValue, 5769000);
  }

  const all = buildReport(state, '', '');
  const todayReport = buildReport(state, today, today);
  // Rentang "hari ini" adalah bagian dari rentang "semua".
  assert.ok(todayReport.summary.count <= all.summary.count);
  // Stok awal rentang semua harus nol karena seluruh transaksi tercakup.
  assert.equal(all.rows.every((r) => r.opening === 0), true);
  assert.equal(all.rows.every((r) => Math.abs(r.opening + r.inQty - r.outQty + r.adjQty - r.ending) < 1e-9), true);
});

test('laporan: rentang tanggal memisahkan stok awal dan mutasi periode', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 10); // saldo awal hari ini
  const today = toISODate();
  const yesterday = addDays(today, -1);
  const twoDaysAgo = addDays(today, -2);

  store.recordTransaction({ type: 'in', itemId: item.id, qty: 5, date: twoDaysAgo });
  store.recordTransaction({ type: 'out', itemId: item.id, qty: 3, date: yesterday });
  store.recordTransaction({ type: 'adjust', itemId: item.id, physicalStock: 13, date: today }); // +1

  const onlyToday = buildReport(store.getState(), today, today);
  const row = onlyToday.rows[0];
  assert.equal(row.ending, 13);
  assert.equal(row.inQty, 10);       // saldo awal (initial) hari ini termasuk "masuk"
  assert.equal(row.outQty, 0);
  assert.equal(row.adjQty, 1);
  assert.equal(row.opening, 2);      // 13 - (10 + 0 + 1)
  assert.equal(onlyToday.summary.byType.initial.count, 1);
  assert.equal(onlyToday.summary.count, 2);

  const yesterdayOnly = buildReport(store.getState(), yesterday, yesterday);
  const r2 = yesterdayOnly.rows[0];
  assert.equal(r2.opening, 16);      // 13 - (0 - 3 + 0): stok akhir dikurangi mutasi periode
  assert.equal(r2.inQty, 0);
  assert.equal(r2.outQty, 3);
  assert.equal(r2.ending, 13);
  assert.equal(roundQty(r2.opening + r2.inQty - r2.outQty + r2.adjQty, 3), r2.ending);

  const all = buildReport(store.getState(), '', '');
  const allRow = all.rows[0];
  assert.equal(allRow.opening, 0);
  assert.equal(allRow.inQty, 15);    // 10 saldo awal + 5 masuk
  assert.equal(allRow.outQty, 3);
  assert.equal(allRow.adjQty, 1);
  assert.equal(allRow.ending, 13);
  assert.equal(allRow.count, 4);
  assert.equal(all.summary.totalIn, 15);
  assert.equal(all.summary.totalOut, 3);
  assert.equal(all.summary.totalAdj, 1);
  assert.equal(all.summary.totalUnits, 13);
});

test('laporan: transaksi batal dan tanggal tidak valid diabaikan', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001' }, 10);
  const today = toISODate();
  const tx = store.recordTransaction({ type: 'in', itemId: item.id, qty: 5, date: today });
  store.recordTransaction({ type: 'out', itemId: item.id, qty: 4, date: today });
  store.voidTransaction(tx.id);

  const report = buildReport(store.getState(), 'bukan-tanggal', '2026-99-99');
  assert.equal(report.from, '');
  assert.equal(report.to, '');
  assert.equal(report.summary.count, 2); // saldo awal + keluar (masuk sudah batal)
  assert.equal(report.summary.totalOut, 4);
  assert.equal(report.rows[0].opening + report.rows[0].inQty - report.rows[0].outQty + report.rows[0].adjQty, 6);
});

test('laporan laba kotor: memakai snapshot harga saat transaksi & mengabaikan transaksi batal', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-001', cost: 1000, price: 1500 }, 10);
  const today = toISODate();
  const yesterday = addDays(today, -1);

  const out1 = store.recordTransaction({ type: 'out', itemId: item.id, qty: 2, date: yesterday });
  assert.equal(out1.costPrice, 1000);
  assert.equal(out1.sellPrice, 1500);

  // Harga barang berubah setelah penjualan: laporan tetap memakai harga saat transaksi.
  store.updateItem(item.id, { ...item, cost: 4000, price: 9000 });
  store.recordTransaction({ type: 'out', itemId: item.id, qty: 1, date: today });
  const voided = store.recordTransaction({ type: 'out', itemId: item.id, qty: 3, date: today });
  store.voidTransaction(voided.id);
  store.recordTransaction({ type: 'in', itemId: item.id, qty: 5, date: today }); // bukan penjualan

  const all = buildProfitReport(store.getState(), '', '');
  assert.equal(all.count, 2);
  assert.equal(all.units, 3);
  assert.equal(all.revenue, 2 * 1500 + 1 * 9000);
  assert.equal(all.cogs, 2 * 1000 + 1 * 4000);
  assert.equal(all.profit, 6000);
  assert.equal(all.margin, 50);

  const onlyToday = buildProfitReport(store.getState(), today, today);
  assert.equal(onlyToday.count, 1);
  assert.equal(onlyToday.revenue, 9000);
  assert.equal(onlyToday.profit, 5000);

  const none = buildProfitReport(store.getState(), '2030-01-01', '2030-12-31');
  assert.equal(none.count, 0);
  assert.equal(none.profit, 0);
  assert.equal(none.margin, 0);
});

test('laporan laba kotor: transaksi lama tanpa snapshot memakai harga barang saat ini', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'TST-002', cost: 2000, price: 3500 }, 5);
  store.recordTransaction({ type: 'out', itemId: item.id, qty: 2, date: toISODate() });
  const state = store.getState();
  for (const tx of state.transactions) { delete tx.costPrice; delete tx.sellPrice; }

  const report = buildProfitReport(state, '', '');
  assert.equal(report.revenue, 7000);
  assert.equal(report.cogs, 4000);
  assert.equal(report.profit, 3000);
});

test('barang lambat laku: stok tersisa tanpa barang keluar dalam 30/60/90 hari', () => {
  const { store } = emptyStore();
  const today = toISODate();
  const laku = makeItem(store, { code: 'TST-001', name: 'Laku', cost: 1000 }, 5);
  const lambat = makeItem(store, { code: 'TST-002', name: 'Lambat 45', cost: 2000 }, 4);
  const belum = makeItem(store, { code: 'TST-003', name: 'Belum Laku', cost: 500 }, 3);
  const lambat90 = makeItem(store, { code: 'TST-005', name: 'Lambat 75', cost: 300 }, 2);
  makeItem(store, { code: 'TST-004', name: 'Stok Habis', cost: 10000 }, 0);

  store.recordTransaction({ type: 'out', itemId: laku.id, qty: 1, date: addDays(today, -5) });
  store.recordTransaction({ type: 'out', itemId: lambat.id, qty: 1, date: addDays(today, -45) });
  store.recordTransaction({ type: 'out', itemId: lambat90.id, qty: 1, date: addDays(today, -75) });
  // Transaksi keluar yang dibatalkan tidak dihitung sebagai pergerakan.
  const batal = store.recordTransaction({ type: 'out', itemId: lambat.id, qty: 1, date: addDays(today, -2) });
  store.voidTransaction(batal.id);

  const d30 = buildDeadStock(store.getState(), 30, today);
  assert.deepEqual(d30.rows.map((r) => r.item.code), ['TST-002', 'TST-003', 'TST-005']);
  assert.equal(d30.cutoff, addDays(today, -29));
  assert.equal(d30.rows[0].daysSince, 45);
  assert.equal(d30.rows[0].lastOutDate, addDays(today, -45));
  assert.equal(d30.rows[1].lastOutDate, null);
  assert.equal(d30.rows[1].daysSince, null);
  assert.equal(d30.totalUnits, 7); // 3 + 3 + 1
  assert.equal(d30.totalValue, 3 * 2000 + 3 * 500 + 1 * 300);

  const d60 = buildDeadStock(store.getState(), 60, today);
  assert.deepEqual(d60.rows.map((r) => r.item.code), ['TST-003', 'TST-005']);
  assert.equal(d60.totalUnits, 4);
  assert.equal(d60.totalValue, 3 * 500 + 1 * 300);

  const d90 = buildDeadStock(store.getState(), 90, today);
  assert.deepEqual(d90.rows.map((r) => r.item.code), ['TST-003']);
  assert.equal(d90.totalUnits, 3);
  assert.equal(d90.totalValue, 1500);
});

test('pengingat backup: jatuh tempo bila belum pernah atau sudah 7 hari', () => {
  const now = new Date('2026-08-20T10:00:00.000Z');
  const never = backupStatusInfo({ lastBackupAt: null }, now);
  assert.equal(never.overdue, true);
  assert.equal(never.never, true);
  assert.equal(never.days, null);
  assert.ok(never.message.length > 0);

  const fresh = backupStatusInfo({ lastBackupAt: new Date(now.getTime() - 3 * 86400000).toISOString() }, now);
  assert.equal(fresh.overdue, false);
  assert.equal(fresh.days, 3);
  assert.equal(fresh.message, '');

  const almost = backupStatusInfo({ lastBackupAt: new Date(now.getTime() - 6.5 * 86400000).toISOString() }, now);
  assert.equal(almost.overdue, false);
  assert.equal(almost.days, 6);

  const due = backupStatusInfo({ lastBackupAt: new Date(now.getTime() - 7 * 86400000).toISOString() }, now);
  assert.equal(due.overdue, true);
  assert.equal(due.never, false);
  assert.equal(due.days, 7);
  assert.match(due.message, /7 hari/);
});

/* ---------------- Backup, reset, pengaturan ---------------- */

test('backup JSON dapat diekspor dan dipulihkan', () => {
  const { store } = freshStore();
  const item = makeItem(store, { code: 'TST-777', name: 'Barang Backup', purchaseYear: 2023 }, 7);
  store.updateSettings({ businessName: 'Usaha Uji', ownerName: 'Sari', phone: '0812', email: 'sari@usaha.id', address: 'Bandung', footerNote: 'Terima kasih' });

  const json = store.exportBackup();
  const parsed = JSON.parse(json);
  assert.equal(parsed.app, 'StokFlow');
  assert.equal(parsed.version, 1);
  assert.ok(parsed.exportedAt);
  assert.equal(parsed.data.items.length, 13);

  const { store: other } = emptyStore();
  assert.equal(other.getState().items.length, 0);
  other.importBackup(json);
  const restored = other.getState();
  assert.equal(restored.items.length, 13);
  assert.equal(restored.suppliers.length, 4);
  assert.equal(restored.settings.businessName, 'Usaha Uji');
  const restoredItem = restored.items.find((it) => it.code === 'TST-777');
  assert.equal(restoredItem.name, 'Barang Backup');
  assert.equal(restoredItem.stock, 7);
  assert.equal(restoredItem.purchaseYear, 2023);
  assert.equal(restored.transactions.length, 50);

  // Backup tetap dapat diimpor setelah disimpan sebagai string JSON ganda.
  other.importBackup(JSON.stringify(json));
  assert.equal(other.getState().items.length, 13);
});

test('import backup menolak data tidak valid tanpa merusak state', () => {
  const { store } = freshStore();
  const before = store.getState().items.length;

  assert.throws(() => store.importBackup('bukan json'), /JSON tidak dapat dibaca/);
  assert.throws(() => store.importBackup(JSON.stringify({ app: 'AplikasiLain', data: {} })), /bukan berasal dari aplikasi StokFlow/);
  assert.throws(() => store.importBackup(JSON.stringify({ app: 'StokFlow', data: { items: 'rusak' } })), /tidak lengkap|tidak ditemukan/i);
  assert.equal(store.getState().items.length, before);

  // Payload polos (tanpa pembungkus app) tetap diterima dan dinormalisasi.
  const payload = {
    items: [{ code: 'PLG-001', name: 'Polos', category: 'Umum', unit: 'pcs', stock: 4, minStock: 1, cost: 500, price: 800, purchaseYear: 2022 }],
    suppliers: [],
    transactions: [],
  };
  const norm = normaliseBackupPayload(payload);
  assert.equal(norm.items.length, 1);
  assert.equal(norm.items[0].purchaseYear, 2022);
  assert.equal(norm.items[0].stock, 4);
  assert.equal(norm.transactions.length, 0);
});

test('resetDemo mengembalikan data contoh dan markBackup mencatat waktu', () => {
  const { store } = freshStore();
  store.clearAll();
  assert.equal(store.getState().items.length, 0);

  const seeded = store.resetDemo();
  assert.equal(seeded.items.length, 12);
  assert.equal(seeded.transactions.length, 49);
  assert.equal(seeded.settings.businessName, 'Toko Sumber Rejeki');

  const stamp = store.markBackup();
  assert.ok(stamp && !Number.isNaN(new Date(stamp).getTime()));
  assert.equal(store.getState().settings.lastBackupAt, stamp);
});

test('clearAll mengosongkan data tetapi mempertahankan profil usaha', () => {
  const { store } = freshStore();
  store.updateSettings({ businessName: 'Toko Saya', ownerName: 'Ani', phone: '0813', email: 'ani@toko.id', address: 'Jakarta', footerNote: 'Salam' });
  const cleared = store.clearAll();

  assert.equal(cleared.items.length, 0);
  assert.equal(cleared.suppliers.length, 0);
  assert.equal(cleared.transactions.length, 0);
  assert.equal(cleared.settings.businessName, 'Toko Saya');
  assert.equal(cleared.settings.ownerName, 'Ani');
  assert.equal(cleared.settings.email, 'ani@toko.id');
  assert.equal(cleared.settings.lastBackupAt, null);
  assert.equal(cleared.settings.footerNote, 'Salam');
});

test('pengaturan usaha divalidasi dan disimpan', () => {
  const { store } = freshStore();
  assert.throws(() => store.updateSettings({ businessName: '   ' }), /Nama usaha wajib diisi/);
  assert.throws(() => store.updateSettings({ email: 'salah' }), /Format email usaha/);

  const updated = store.updateSettings({ businessName: '  Toko Baru  ', ownerName: 'Dewi', email: 'dewi@toko.id' });
  assert.equal(updated.businessName, 'Toko Baru');
  assert.equal(updated.ownerName, 'Dewi');
  // Field yang tidak dikirim tetap dipertahankan.
  assert.equal(updated.phone, store.getState().settings.phone);
});

test('stempel waktu record hanya berubah saat record itu sendiri diubah (siap sinkronisasi)', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const { store } = freshStore();
  store.clearAll();
  const item = makeItem(store, { code: 'TS-001' }, 10);
  const settingsStamp = store.getState().settings.updatedAt;
  const itemStamp = item.updatedAt;
  await sleep(6);

  // Transaksi mengubah stok dari buku besar, bukan stempel waktu master barang/profil.
  const tx = store.recordTransaction({ type: 'out', itemId: item.id, qty: 2, date: toISODate() });
  assert.equal(store.getState().items[0].stock, 8);
  assert.equal(store.getState().items[0].updatedAt, itemStamp);
  assert.equal(store.getState().settings.updatedAt, settingsStamp);
  assert.ok(tx.updatedAt >= tx.createdAt);

  // Pembatalan: stok dihitung ulang dari buku besar, stempel barang tetap.
  const txCreatedStamp = tx.updatedAt;
  await sleep(6);
  store.voidTransaction(tx.id);
  assert.equal(store.getState().items[0].stock, 10);
  assert.equal(store.getState().items[0].updatedAt, itemStamp);
  assert.ok(store.getState().transactions.find((t) => t.id === tx.id).updatedAt > txCreatedStamp);

  // Backup hanya menandai lastBackupAt, tanpa mengubah updatedAt profil.
  await sleep(6);
  store.markBackup();
  assert.equal(store.getState().settings.updatedAt, settingsStamp);

  // updateSettings menaikkan updatedAt profil.
  await sleep(6);
  store.updateSettings({ businessName: 'Toko Baru' });
  assert.ok(store.getState().settings.updatedAt > settingsStamp);

  // Edit barang menaikkan updatedAt barang.
  await sleep(6);
  store.updateItem(item.id, { ...item, name: 'Nama Baru' });
  assert.ok(store.getState().items[0].updatedAt > itemStamp);
});

test('perangkat baru ditandai data contoh murni sampai ada perubahan', () => {
  const storage = memoryStorage();
  const store = createInventoryStore(storage);
  assert.equal(store.isPristineSeed(), true);
  // Dibuka ulang tanpa perubahan: masih data contoh murni.
  const store2 = createInventoryStore(storage);
  assert.equal(store2.isPristineSeed(), true);
  store2.updateSettings({ businessName: 'Toko Saya' });
  assert.equal(store2.isPristineSeed(), false);
  const store3 = createInventoryStore(storage);
  assert.equal(store3.isPristineSeed(), false);
  // Memuat data contoh setelah perangkat dipakai bukan lagi data contoh murni.
  store3.resetDemo();
  assert.equal(store3.isPristineSeed(), false);
  // State kosong hasil sinkronisasi juga bukan data contoh murni.
  store3.replaceState(JSON.parse(JSON.stringify(store3.getState())));
  assert.equal(store3.isPristineSeed(), false);
});

test('pelacak penghapusan, penggantian state, dan replaceState untuk sinkronisasi', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const storage = memoryStorage();
  const deletes = [];
  const tracker = { recordDeletes: (entity, ids, at) => deletes.push({ entity, ids: [...ids], at }) };
  const store = createInventoryStore(storage, { tracker });
  const item = makeItem(store, { code: 'TRK-001' }, 3);
  const sup = store.addSupplier({ name: 'CV Pelacak' });
  store.recordTransaction({ type: 'in', itemId: item.id, qty: 1, date: toISODate(), supplierId: sup.id });
  const tx = store.getState().transactions.find((t) => t.supplierId === sup.id);
  assert.equal(tx.supplierName, 'CV Pelacak');
  const txStamp = tx.updatedAt;
  await sleep(6);

  // Nama supplier berubah: transaksi terkait ikut memperbarui updatedAt.
  store.updateSupplier(sup.id, { name: 'CV Pelacak Baru' });
  assert.equal(tx.supplierName, 'CV Pelacak Baru');
  assert.ok(tx.updatedAt > txStamp);

  // Hapus barang mencatat tombstone barang + seluruh transaksinya.
  store.deleteItem(item.id);
  assert.deepEqual(deletes[0], { entity: 'items', ids: [item.id], at: deletes[0].at });
  assert.equal(deletes[1].entity, 'transactions');
  assert.equal(deletes[1].ids.length, 2); // saldo awal + transaksi barang masuk
  assert.ok(deletes[1].ids.includes(tx.id));
  assert.equal(deletes[1].at, deletes[0].at);

  // Hapus supplier mencatat tombstone supplier.
  store.deleteSupplier(sup.id);
  assert.equal(deletes[2].entity, 'suppliers');
  assert.deepEqual(deletes[2].ids, [sup.id]);

  // Tambah satu barang baru, lalu kosongkan semua data: semua record yang hilang dicatat.
  const extra = makeItem(store, { code: 'TRK-002' }, 1);
  const oldIds = store.getState().items.map((it) => it.id);
  const oldSupIds = store.getState().suppliers.map((s) => s.id);
  const oldTxIds = store.getState().transactions.map((t) => t.id);
  assert.equal(oldIds.length, 13); // 12 barang contoh + 1 barang baru
  assert.ok(oldIds.includes(extra.id));
  await sleep(6);
  store.clearAll();
  const lastDeletes = (entity) => deletes.filter((d) => d.entity === entity).pop();
  assert.deepEqual(lastDeletes('items').ids.sort(), oldIds.sort());
  assert.deepEqual(lastDeletes('suppliers').ids.sort(), oldSupIds.sort());
  assert.deepEqual(lastDeletes('transactions').ids.sort(), oldTxIds.sort());

  // Memuat data contoh: record baru & profil memakai stempel waktu terbaru yang sama.
  await sleep(6);
  const demo = store.resetDemo();
  assert.equal(demo.items.length, 12);
  const stamps = new Set(demo.items.map((it) => it.updatedAt));
  assert.equal(stamps.size, 1);
  assert.ok([...stamps][0] > txStamp);
  assert.equal(demo.settings.updatedAt, [...stamps][0]);

  // replaceState (hasil gabungan sinkronisasi) tidak mengubah stempel waktu record.
  const cloudCopy = JSON.parse(JSON.stringify(demo));
  cloudCopy.settings.businessName = 'Dari Cloud';
  cloudCopy.settings.updatedAt = '2030-01-01T00:00:00.000Z';
  cloudCopy.items[0].updatedAt = '2030-01-01T00:00:00.000Z';
  store.replaceState(cloudCopy);
  assert.equal(store.getState().settings.businessName, 'Dari Cloud');
  assert.equal(store.getState().settings.updatedAt, '2030-01-01T00:00:00.000Z');
  assert.equal(store.getState().items[0].updatedAt, '2030-01-01T00:00:00.000Z');
  // Tersimpan permanen.
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).settings.businessName, 'Dari Cloud');
});

test('data tersimpan permanen di storage dan dimuat kembali oleh store baru', () => {
  const storage = memoryStorage();
  const store = createInventoryStore(storage);
  store.clearAll();
  const item = makeItem(store, { code: 'PRS-001', name: 'Barang Persisten', purchaseYear: 2021 }, 9);
  store.recordTransaction({ type: 'out', itemId: item.id, qty: 2, party: 'Umum', date: toISODate() });
  store.updateSettings({ businessName: 'Toko Persisten' });

  const reloaded = createInventoryStore(storage).getState();
  assert.equal(reloaded.settings.businessName, 'Toko Persisten');
  const saved = reloaded.items.find((it) => it.code === 'PRS-001');
  assert.equal(saved.name, 'Barang Persisten');
  assert.equal(saved.stock, 7);
  assert.equal(saved.purchaseYear, 2021);
  assert.equal(reloaded.transactions.length, 2);
});

test('data tersimpan yang rusak diganti data contoh tanpa crash', () => {
  const storage = memoryStorage({ [STORAGE_KEY]: '{bukan json' });
  const store = createInventoryStore(storage);
  assert.equal(store.getState().items.length, 12);
});

/* ---------------- Utilitas ---------------- */

test('format angka, status stok, dan pencarian', () => {
  assert.equal(formatQty(12.5), '12,5');
  assert.equal(formatQty(1000), '1.000');
  assert.match(formatCurrency(5769000), /^Rp\s?5\.769\.000$/);

  assert.deepEqual(stockStatus({ stock: 0, minStock: 5 }), { key: 'out', label: 'Habis', tone: 'danger' });
  assert.deepEqual(stockStatus({ stock: 5, minStock: 5 }), { key: 'low', label: 'Menipis', tone: 'warning' });
  assert.deepEqual(stockStatus({ stock: 6, minStock: 5 }), { key: 'safe', label: 'Aman', tone: 'success' });
  assert.deepEqual(stockStatus({ stock: 1, minStock: 0 }), { key: 'safe', label: 'Aman', tone: 'success' });

  assert.equal(deburrSearch('Kopi Gayo Café'), 'kopi gayo cafe');
  assert.equal(TX_LABEL.initial, 'Saldo Awal');
});

test('CSV memakai titik koma, BOM, dan proteksi formula', () => {
  const csv = toCSV(['Kode', 'Nama', 'Qty'], [
    ['A-1', 'Kopi; Gayo', 12.5],
    ['A-2', '=SUM(A1:A2)', '+62812'],
    ['A-3', 'Baris "dua"', 1000],
  ]);
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], 'Kode;Nama;Qty');
  assert.equal(lines[1], 'A-1;"Kopi; Gayo";12,5');
  assert.equal(lines[2], 'A-2;\'=SUM(A1:A2);\'+62812');
  assert.equal(lines[3], 'A-3;"Baris ""dua""";1000');
});

/* ---------------- Barcode ---------------- */

test('EAN-13 internal: digit cek, nomor urut, dan validasi', () => {
  assert.equal(ean13CheckDigit('200000000001'), 5);
  assert.equal(internalBarcode(1), '2000000000015');
  assert.equal(internalBarcode(42), internalBarcode(42));
  assert.equal(internalBarcodeSeq('2000000000015'), 1);
  assert.equal(internalBarcodeSeq(internalBarcode(123456789)), 123456789);
  assert.equal(isInternalBarcode('2000000000015'), true);
  assert.equal(isInternalBarcode('8991234567890'), false);
  assert.equal(isInternalBarcode('2000000000016'), false); // digit cek salah
  assert.equal(internalBarcodeSeq('2000000000000'), 0);
  assert.throws(() => internalBarcode(0), /tidak valid/);
  assert.throws(() => internalBarcode(1000000000), /tidak valid/);
  assert.throws(() => ean13CheckDigit('123'), /12 digit/);

  assert.equal(cleanBarcode('  8991234567890  '), '8991234567890');
  assert.equal(cleanBarcode('  ', { allowEmpty: true }), '');
  assert.throws(() => cleanBarcode(''), /wajib diisi/);
  assert.throws(() => cleanBarcode('ada spasi'), /tanpa spasi/);
  assert.throws(() => cleanBarcode('x'.repeat(49)), /maksimal 48/);
});

test('Code128: encoder menghasilkan bar yang dapat didekode kembali oleh ZXing', () => {
  const require = createRequire(import.meta.url);
  const ZXing = require('../assets/js/vendor/zxing.min.js');
  const hints = new Map([[ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.CODE_128]]]);

  for (const text of ['2000000000015', '8991234567890', 'KOPI-001', 'abcXYZ123', '!~%']) {
    const { total, bars } = code128Bars(text);
    assert.ok(bars.length > 10 && total > 50);
    const quiet = 12;
    const width = total + quiet * 2;
    const height = 40;
    const lum = new Uint8ClampedArray(width * height).fill(255);
    for (const bar of bars) {
      for (let y = 0; y < height; y += 1) {
        for (let x = bar.x + quiet; x < bar.x + quiet + bar.width; x += 1) lum[y * width + x] = 0;
      }
    }
    const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.RGBLuminanceSource(lum, width, height)));
    const result = new ZXing.MultiFormatReader().decode(bitmap, hints);
    assert.equal(result.getText(), text);
  }

  assert.throws(() => code128Bars(''), /kosong/i);
  assert.throws(() => code128Bars('kopi\u00e9'), /ASCII/);

  const svg = code128SVG('2000000000015', { label: 'Label <uji>' });
  assert.match(svg, /^<svg class="barcode-svg" viewBox="0 0 \d+ 44"/);
  assert.match(svg, /aria-label="Label &lt;uji&gt;"/);
  assert.ok((svg.match(/<rect /g) || []).length > 20);
});

test('data contoh: semua barang punya barcode internal unik dan berurutan', () => {
  const { store } = freshStore();
  const state = store.getState();
  assert.equal(state.barcodeSeq, 12);
  const barcodes = state.items.map((it) => it.barcode);
  assert.equal(new Set(barcodes).size, 12);
  state.items.forEach((it, index) => {
    assert.equal(it.barcode, internalBarcode(index + 1));
    assert.equal(internalBarcodeSeq(it.barcode), index + 1);
  });
  assert.equal(store.nextInternalBarcode(), internalBarcode(13));
  assert.equal(store.findByBarcode(internalBarcode(1)).code, 'KOPI-001');
});

test('barang baru otomatis mendapat barcode internal; barcode pabrik dipertahankan', () => {
  const { store } = emptyStore();
  const first = makeItem(store, { code: 'A-001', name: 'Tanpa Barcode' });
  assert.equal(first.barcode, internalBarcode(1));
  assert.equal(store.getState().barcodeSeq, 1);

  const second = makeItem(store, { code: 'A-002', name: 'Barcode Pabrik', barcode: ' 8991234567890 ' });
  assert.equal(second.barcode, '8991234567890');
  assert.equal(store.getState().barcodeSeq, 1);

  const preview = store.nextInternalBarcode();
  assert.equal(preview, internalBarcode(2)); // melewati kode yang sudah dipakai

  const third = makeItem(store, { code: 'A-003', name: 'Kosong String', barcode: '   ' });
  assert.equal(third.barcode, internalBarcode(2));
  assert.equal(store.getState().barcodeSeq, 2);

  // Update tanpa menyentuh barcode mempertahankan barcode lama.
  const updated = store.updateItem(second.id, { code: 'A-002', name: 'Barcode Pabrik (Revisi)', category: 'Umum', unit: 'pcs', purchaseYear: new Date().getFullYear(), minStock: 1, cost: 1, price: 2 });
  assert.equal(updated.barcode, '8991234567890');

  // Mengosongkan barcode saat update menerbitkan barcode internal baru.
  const rebarcoded = store.updateItem(third.id, { code: 'A-003', name: 'Kosong String', category: 'Umum', unit: 'pcs', purchaseYear: new Date().getFullYear(), minStock: 1, cost: 1, price: 2, barcode: '' });
  assert.equal(rebarcoded.barcode, internalBarcode(3));
  assert.equal(store.getState().barcodeSeq, 3);
});

test('barcode wajib unik (tanpa membedakan huruf besar/kecil) dan valid', () => {
  const { store } = emptyStore();
  const first = makeItem(store, { code: 'B-001', name: 'Kopi Susu', barcode: 'Kopi-001' });
  assert.equal(first.barcode, 'Kopi-001');

  assert.throws(
    () => makeItem(store, { code: 'B-002', name: 'Kopi Lain', barcode: 'kopi-001' }),
    /sudah dipakai oleh Kopi Susu/,
  );
  assert.throws(
    () => makeItem(store, { code: 'B-003', name: 'Rusak', barcode: 'ada spasi' }),
    /tanpa spasi/,
  );
  assert.throws(
    () => makeItem(store, { code: 'B-004', name: 'Panjang', barcode: 'X'.repeat(49) }),
    /maksimal 48/,
  );
  assert.equal(store.getState().items.length, 1);
  assert.equal(store.getState().barcodeSeq, 0); // percobaan gagal tidak menaikkan nomor urut

  const second = makeItem(store, { code: 'B-002', name: 'Teh Manis', barcode: 'TEH-002' });
  // Update ke barcode milik barang lain ditolak; ke barcode sendiri boleh.
  assert.throws(
    () => store.updateItem(second.id, { code: 'B-002', name: 'Teh Manis', category: 'Umum', unit: 'pcs', purchaseYear: new Date().getFullYear(), minStock: 1, cost: 1, price: 2, barcode: 'KOPI-001' }),
    /sudah dipakai oleh Kopi Susu/,
  );
  const same = store.updateItem(second.id, { code: 'B-002', name: 'Teh Manis', category: 'Umum', unit: 'pcs', purchaseYear: new Date().getFullYear(), minStock: 1, cost: 1, price: 2, barcode: 'TEH-002' });
  assert.equal(same.barcode, 'TEH-002');
});

test('pencarian scan mencocokkan barcode, kode, dan nama', () => {
  const { store } = emptyStore();
  const item = makeItem(store, { code: 'SCN-001', name: 'Susu UHT Cokelat', barcode: '8990001112223' });
  makeItem(store, { code: 'SCN-002', name: 'Susu UHT Vanila', barcode: '8990001112224' });

  assert.equal(store.findByBarcode(' 8990001112223 ').id, item.id);
  assert.equal(store.findByBarcode('tidak-ada'), null);
  assert.equal(store.findByScan('8990001112223').id, item.id);
  assert.equal(store.findByScan('scn-001').id, item.id);
  assert.equal(store.findByScan('Cokelat').id, item.id);
  assert.equal(store.findByScan('Susu UHT'), null); // ambigu, tidak mengembalikan barang
  assert.equal(store.findByScan(''), null);
});

test('normalisasi data lama: barcode dibuat otomatis, duplikat diperbaiki, nomor urut aman', () => {
  const legacy = {
    items: [
      { id: 'i1', code: 'OLD-001', name: 'Tanpa Barcode', stock: 0 },
      { id: 'i2', code: 'OLD-002', name: 'Juga Tanpa', stock: 2 },
      { id: 'i3', code: 'OLD-003', name: 'Barcode Pabrik', stock: 0, barcode: '8991234567890' },
      { id: 'i4', code: 'OLD-004', name: 'Duplikat', stock: 0, barcode: '8991234567890' },
      { id: 'i5', code: 'OLD-005', name: 'Internal Lama', stock: 0, barcode: internalBarcode(250) },
    ],
    suppliers: [],
    transactions: [],
  };
  const norm = normaliseBackupPayload(legacy);
  const byId = new Map(norm.items.map((it) => [it.id, it]));
  assert.equal(byId.get('i1').barcode, internalBarcode(1));
  assert.equal(byId.get('i2').barcode, internalBarcode(2));
  assert.equal(byId.get('i3').barcode, '8991234567890');
  assert.equal(byId.get('i4').barcode, internalBarcode(3));
  assert.equal(byId.get('i5').barcode, internalBarcode(250));
  assert.equal(norm.barcodeSeq, 250);
  assert.equal(new Set(norm.items.map((it) => it.barcode)).size, 5);

  // Nomor urut dari payload dihormati dan barcode internal berikutnya tidak bertabrakan.
  const withSeq = normaliseBackupPayload({ ...legacy, items: [legacy.items[0]], barcodeSeq: 500 });
  assert.equal(withSeq.items[0].barcode, internalBarcode(501));
  assert.equal(withSeq.barcodeSeq, 501);

  // Barang tanpa barcode yang diproses lebih dulu tidak membuat barcode internal ganda.
  const noReuse = normaliseBackupPayload({
    items: [
      { id: 'n1', code: 'N-1', name: 'Tanpa Barcode', stock: 0 },
      { id: 'n2', code: 'N-2', name: 'Sudah Punya', stock: 0, barcode: internalBarcode(1) },
    ],
    suppliers: [],
    transactions: [],
  });
  assert.equal(noReuse.items[0].barcode, internalBarcode(1));
  assert.equal(noReuse.items[1].barcode, internalBarcode(2)); // duplikat -> dibuat ulang
  assert.equal(new Set(noReuse.items.map((it) => it.barcode)).size, 2);

  assert.throws(
    () => normaliseBackupPayload({ items: [{ code: 'BAD-1', name: 'Rusak', stock: 0, barcode: 'tidak boleh ada spasi' }], suppliers: [], transactions: [] }),
    /Barcode Rusak tidak valid/,
  );
});

test('backup mempertahankan barcode dan nomor urut; clearAll mereset nomor urut', () => {
  const { store } = freshStore();
  const manual = makeItem(store, { code: 'TST-900', name: 'Barcode Pabrik', barcode: '8999999999999' }, 3);
  const auto = makeItem(store, { code: 'TST-901', name: 'Barcode Internal' }, 1);
  assert.equal(auto.barcode, internalBarcode(13));
  const json = store.exportBackup();

  const { store: other } = emptyStore();
  other.importBackup(json);
  const restored = other.getState();
  assert.equal(restored.barcodeSeq, 13);
  assert.equal(restored.items.find((it) => it.id === manual.id).barcode, '8999999999999');
  assert.equal(restored.items.find((it) => it.id === auto.id).barcode, internalBarcode(13));
  assert.equal(other.findByBarcode('8999999999999').name, 'Barcode Pabrik');

  const next = makeItem(other, { code: 'TST-902', name: 'Setelah Restore' });
  assert.equal(next.barcode, internalBarcode(14));

  const cleared = store.clearAll();
  assert.equal(cleared.barcodeSeq, 0);
  const afterClear = makeItem(store, { code: 'TST-903', name: 'Setelah Kosong' });
  assert.equal(afterClear.barcode, internalBarcode(1));
});
