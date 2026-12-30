import {
  uid, roundQty, toISODate, addDays, parseISODate, isValidISODate, APP_VERSION,
} from './utils.js';
import { cleanBarcode, internalBarcode, internalBarcodeSeq } from './barcode.js';

export const STORAGE_KEY = 'stokflow_db_v1';
export const SCHEMA_VERSION = 1;

export const TX_TYPES = ['in', 'out', 'adjust', 'initial'];
const TX_PREFIX = { in: 'BM', out: 'BK', adjust: 'PNY', initial: 'SA' };
export const TX_LABEL = {
  in: 'Barang Masuk',
  out: 'Barang Keluar',
  adjust: 'Penyesuaian',
  initial: 'Saldo Awal',
};

/* ------------------------------------------------------------------ */
/* Helper                                                              */
/* ------------------------------------------------------------------ */

export function txDelta(tx) {
  if (!tx) return 0;
  if (tx.type === 'in' || tx.type === 'initial') return Number(tx.qty) || 0;
  if (tx.type === 'out') return -(Number(tx.qty) || 0);
  if (tx.type === 'adjust') return Number(tx.qty) || 0;
  return 0;
}

export function txParty(tx) {
  if (!tx) return '-';
  if (tx.type === 'in' || tx.type === 'initial') return tx.supplierName || '-';
  if (tx.type === 'out') return tx.party || '-';
  if (tx.type === 'adjust') return tx.reason || 'Penyesuaian stok';
  return '-';
}

/**
 * Menghitung ulang stok satu barang dari buku besar transaksinya.
 * Dipakai saat sinkronisasi (agar beberapa transaksi dari perangkat berbeda
 * dijumlahkan dengan benar) dan saat pembatalan transaksi.
 * Barang lama yang belum punya transaksi sama sekali mempertahankan stoknya.
 */
export function replayItemStock(item, itemTransactions) {
  const txs = (itemTransactions || []).filter((t) => t && t.itemId === item.id);
  if (txs.length === 0) return roundQty(Math.max(0, Number(item.stock) || 0), 3);
  const active = txs
    .filter((t) => !t.voided)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      || String(a.id || '').localeCompare(String(b.id || '')));
  // Setiap transaksi dijumlahkan sebagai selisih (termasuk penyesuaian stok opname
  // yang qty-nya sudah berupa selisih fisik - sistem), lalu dijepit agar tidak minus.
  // Dengan begitu membatalkan transaksi mengembalikan stok persis seperti sebelumnya,
  // dan hasilnya sama dengan hitungan laporan (stok awal + masuk - keluar + penyesuaian).
  let stock = 0;
  for (const tx of active) {
    stock = Math.max(0, roundQty(stock + txDelta(tx), 3));
  }
  return stock;
}

function cleanLine(value, max = 120) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(value, max = 500) {
  return String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim().slice(0, max);
}

function normalizeCode(value, { allowEmpty = false } = {}) {
  const code = String(value ?? '').trim().toUpperCase().replace(/\s+/g, '-');
  if (!code) {
    if (allowEmpty) return '';
    throw new Error('Kode barang wajib diisi.');
  }
  if (code.length > 30) throw new Error('Kode barang maksimal 30 karakter.');
  if (!/^[A-Z0-9][A-Z0-9._/-]*$/.test(code)) {
    throw new Error('Kode barang hanya boleh berisi huruf, angka, tanda hubung, titik, atau garis miring.');
  }
  return code;
}

function toFiniteNumber(value, label, { min = 0, max = 1e12 } = {}) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n)) {
    throw new Error(`${label} harus berupa angka yang valid.`);
  }
  if (n < min) throw new Error(`${label} tidak boleh kurang dari ${min}.`);
  if (n > max) throw new Error(`${label} terlalu besar.`);
  return n;
}

function numOr(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Nilai uang opsional (snapshot harga pada transaksi lama bisa belum ada). */
function optionalMoney(value) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function defaultSettings() {
  const now = new Date().toISOString();
  return {
    businessName: 'Usaha Saya',
    ownerName: '',
    phone: '',
    email: '',
    address: '',
    footerNote: '',
    lastBackupAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeSettings(input = {}) {
  const base = defaultSettings();
  const src = input && typeof input === 'object' ? input : {};
  return {
    businessName: cleanLine(src.businessName, 80) || base.businessName,
    ownerName: cleanLine(src.ownerName, 80),
    phone: cleanLine(src.phone, 30),
    email: cleanLine(src.email, 100),
    address: cleanMultiline(src.address, 300),
    footerNote: cleanMultiline(src.footerNote, 240),
    lastBackupAt: src.lastBackupAt && !Number.isNaN(new Date(src.lastBackupAt).getTime())
      ? new Date(src.lastBackupAt).toISOString()
      : null,
    createdAt: src.createdAt && !Number.isNaN(new Date(src.createdAt).getTime())
      ? new Date(src.createdAt).toISOString()
      : base.createdAt,
    updatedAt: src.updatedAt && !Number.isNaN(new Date(src.updatedAt).getTime())
      ? new Date(src.updatedAt).toISOString()
      : base.updatedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Validasi / normalisasi state (dipakai saat memuat & restore backup) */
/* ------------------------------------------------------------------ */

export function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Struktur data tidak dikenali.');
  }
  if (raw.version && Number(raw.version) > SCHEMA_VERSION) {
    throw new Error('File backup dibuat oleh versi StokFlow yang lebih baru. Perbarui aplikasi terlebih dahulu.');
  }
  if (!Array.isArray(raw.items) || !Array.isArray(raw.transactions) || !Array.isArray(raw.suppliers)) {
    throw new Error('File backup tidak lengkap: data barang, supplier, atau transaksi tidak ditemukan.');
  }

  const itemIds = new Set();
  const itemCodes = new Set();
  const usedBarcodes = new Set();
  let barcodeSeq = Number.isInteger(raw.barcodeSeq) && raw.barcodeSeq > 0 ? raw.barcodeSeq : 0;

  function allocateBarcode() {
    let code = '';
    do {
      barcodeSeq += 1;
      if (barcodeSeq > 999999999) throw new Error('Nomor barcode internal sudah habis.');
      code = internalBarcode(barcodeSeq);
    } while (usedBarcodes.has(code.toLowerCase()));
    return code;
  }

  const items = raw.items.map((src, index) => {
    if (!src || typeof src !== 'object') throw new Error(`Data barang ke-${index + 1} tidak valid.`);
    const id = cleanLine(src.id, 64) || uid('itm');
    if (itemIds.has(id)) throw new Error('Data barang berisi ID ganda.');
    itemIds.add(id);
    const code = normalizeCode(src.code);
    if (itemCodes.has(code)) throw new Error(`Kode barang "${code}" muncul lebih dari sekali.`);
    itemCodes.add(code);
    const name = cleanLine(src.name, 80);
    if (!name) throw new Error(`Nama barang ke-${index + 1} wajib diisi.`);
    // Barcode: data lama tanpa barcode otomatis mendapat EAN-13 internal; barcode ganda diperbaiki.
    let barcode = '';
    try {
      barcode = cleanBarcode(src.barcode, { allowEmpty: true });
    } catch (err) {
      throw new Error(`Barcode ${name} tidak valid: ${err.message}`);
    }
    const internalSeq = barcode ? internalBarcodeSeq(barcode) : 0;
    if (internalSeq > barcodeSeq) barcodeSeq = internalSeq;
    if (barcode && usedBarcodes.has(barcode.toLowerCase())) barcode = ''; // duplikat -> dibuat ulang
    if (!barcode) barcode = allocateBarcode();
    usedBarcodes.add(barcode.toLowerCase());
    const stock = toFiniteNumber(src.stock, `Stok ${name}`, { min: 0, max: 1e9 });
    const minStock = toFiniteNumber(src.minStock ?? 0, `Stok minimum ${name}`, { min: 0, max: 1e9 });
    const cost = toFiniteNumber(src.cost ?? 0, `Harga beli ${name}`, { min: 0, max: 1e12 });
    const price = toFiniteNumber(src.price ?? 0, `Harga jual ${name}`, { min: 0, max: 1e12 });
    const createdDate = src.createdAt && !Number.isNaN(new Date(src.createdAt).getTime())
      ? new Date(src.createdAt) : new Date();
    const createdAt = createdDate.toISOString();
    const currentYear = new Date().getFullYear();
    const rawYear = src.purchaseYear;
    const purchaseYear = (rawYear === undefined || rawYear === null || rawYear === '')
      ? createdDate.getFullYear()
      : Number(rawYear);
    if (!Number.isInteger(purchaseYear) || purchaseYear < 1990 || purchaseYear > currentYear) {
      throw new Error(`Tahun pengadaan ${name} tidak valid (harus antara 1990 dan ${currentYear}).`);
    }
    return {
      id,
      code,
      barcode,
      name,
      category: cleanLine(src.category, 40) || 'Umum',
      unit: cleanLine(src.unit, 20) || 'pcs',
      purchaseYear,
      stock: roundQty(stock, 3),
      minStock: roundQty(minStock, 3),
      cost: Math.round(cost * 100) / 100,
      price: Math.round(price * 100) / 100,
      location: cleanLine(src.location, 60),
      notes: cleanMultiline(src.notes, 400),
      createdAt,
      updatedAt: src.updatedAt && !Number.isNaN(new Date(src.updatedAt).getTime())
        ? new Date(src.updatedAt).toISOString() : createdAt,
    };
  });

  const supplierIds = new Set();
  const suppliers = raw.suppliers.map((src, index) => {
    if (!src || typeof src !== 'object') throw new Error(`Data supplier ke-${index + 1} tidak valid.`);
    const id = cleanLine(src.id, 64) || uid('sup');
    if (supplierIds.has(id)) throw new Error('Data supplier berisi ID ganda.');
    supplierIds.add(id);
    const name = cleanLine(src.name, 80);
    if (!name) throw new Error(`Nama supplier ke-${index + 1} wajib diisi.`);
    const createdAt = src.createdAt && !Number.isNaN(new Date(src.createdAt).getTime())
      ? new Date(src.createdAt).toISOString() : new Date().toISOString();
    return {
      id,
      name,
      contact: cleanLine(src.contact, 80),
      phone: cleanLine(src.phone, 30),
      email: cleanLine(src.email, 100),
      address: cleanMultiline(src.address, 300),
      notes: cleanMultiline(src.notes, 300),
      createdAt,
      updatedAt: src.updatedAt && !Number.isNaN(new Date(src.updatedAt).getTime())
        ? new Date(src.updatedAt).toISOString() : createdAt,
    };
  });

  const today = toISODate();
  const transactions = raw.transactions.map((src, index) => {
    if (!src || typeof src !== 'object') throw new Error(`Data transaksi ke-${index + 1} tidak valid.`);
    if (!TX_TYPES.includes(src.type)) throw new Error(`Jenis transaksi ke-${index + 1} tidak dikenali.`);
    if (!itemIds.has(src.itemId)) throw new Error('Ada transaksi yang merujuk barang yang tidak ditemukan.');
    const qty = toFiniteNumber(src.qty, `Jumlah transaksi ke-${index + 1}`, { min: -1e9, max: 1e9 });
    if (src.type !== 'adjust' && qty <= 0) throw new Error(`Jumlah transaksi ke-${index + 1} harus lebih dari 0.`);
    const before = roundQty(toFiniteNumber(src.before, 'Stok sebelum transaksi', { min: 0, max: 1e9 }), 3);
    const after = roundQty(toFiniteNumber(src.after, 'Stok sesudah transaksi', { min: 0, max: 1e9 }), 3);
    const date = isValidISODate(src.date) ? src.date : today;
    const item = items.find((it) => it.id === src.itemId);
    const createdAt = src.createdAt && !Number.isNaN(new Date(src.createdAt).getTime())
      ? new Date(src.createdAt).toISOString() : new Date(`${date}T09:00:00`).toISOString();
    const voidedAt = src.voidedAt && !Number.isNaN(new Date(src.voidedAt).getTime())
      ? new Date(src.voidedAt).toISOString() : null;
    const updatedAt = src.updatedAt && !Number.isNaN(new Date(src.updatedAt).getTime())
      ? new Date(src.updatedAt).toISOString() : (voidedAt || createdAt);
    return {
      id: cleanLine(src.id, 64) || uid('trx'),
      number: cleanLine(src.number, 40) || `TRX-${index + 1}`,
      type: src.type,
      itemId: src.itemId,
      itemCode: cleanLine(src.itemCode, 30) || item.code,
      itemName: cleanLine(src.itemName, 80) || item.name,
      unit: cleanLine(src.unit, 20) || item.unit,
      qty: roundQty(qty, 3),
      before,
      after,
      date,
      createdAt,
      updatedAt,
      supplierId: src.supplierId && supplierIds.has(src.supplierId) ? src.supplierId : null,
      supplierName: cleanLine(src.supplierName, 80),
      party: cleanLine(src.party, 100),
      reference: cleanLine(src.reference, 60),
      reason: cleanLine(src.reason, 80),
      notes: cleanMultiline(src.notes, 500),
      // Snapshot harga beli/jual saat transaksi dicatat (dipakai hitung laba kotor).
      costPrice: optionalMoney(src.costPrice),
      sellPrice: optionalMoney(src.sellPrice),
      voided: Boolean(src.voided),
      voidedAt,
    };
  });

  return {
    version: SCHEMA_VERSION,
    barcodeSeq,
    settings: normalizeSettings(raw.settings),
    suppliers,
    items,
    transactions,
  };
}

/* ------------------------------------------------------------------ */
/* Data contoh                                                         */
/* ------------------------------------------------------------------ */

function createSeedState() {
  const now = new Date();
  const today = toISODate(now);
  // Stempel waktu master data contoh sengaja diletakkan di masa lalu: data contoh
  // adalah "data lama", sehingga edit/transaksi nyata dari perangkat mana pun
  // (yang memakai waktu sekarang) selalu menang saat sinkronisasi.
  const seedBaseISO = new Date(now.getTime() - 30 * 86400000).toISOString();

  const settings = {
    businessName: 'Toko Sumber Rejeki',
    ownerName: 'Budi Santoso',
    phone: '0812-3456-7890',
    email: 'halo@sumberrejeki.id',
    address: 'Jl. Merdeka No. 12, Bandung, Jawa Barat',
    footerNote: 'Terima kasih telah berbelanja di Toko Sumber Rejeki.',
    lastBackupAt: null,
    createdAt: seedBaseISO,
    updatedAt: seedBaseISO,
  };

  const suppliers = [
    ['sup_kopi', 'PT Kopi Nusantara', 'Andini Pratama', '0811-2233-4455', 'order@kopinusantara.co.id', 'Jl. Braga No. 45, Bandung', 'Pemasok kopi & minuman premium.'],
    ['sup_makmur', 'CV Sumber Makmur', 'Hendra Wijaya', '0812-8899-7766', 'sales@sumbermakmur.id', 'Kawasan Pergudangan Soekarno Hatta, Bandung', 'Makanan, minuman, dan kebutuhan rumah tangga.'],
    ['sup_cahaya', 'PT Cahaya Office', 'Maya Lestari', '022-7654-321', 'maya@cahayaoffice.co.id', 'Jl. Asia Afrika No. 88, Bandung', 'Alat tulis kantor & perlengkapan sekolah.'],
    ['sup_terang', 'PT Teknologi Terang', 'Rizky Firmansyah', '0813-5566-7788', 'rizky@teknologiterang.id', 'Jl. Soekarno Hatta No. 210, Bandung', 'Aksesori elektronik & lampu LED.'],
  ].map(([id, name, contact, phone, email, address, notes], i) => ({
    id,
    name,
    contact,
    phone,
    email,
    address,
    notes,
    createdAt: new Date(now.getTime() - (50 - i) * 86400000).toISOString(),
    updatedAt: new Date(now.getTime() - (50 - i) * 86400000).toISOString(),
  }));

  const currentYear = new Date().getFullYear();
  const purchaseYearOffset = {
    'KOPI-001': 0, 'TEH-002': -1, 'AIR-003': 0, 'MKR-004': 0,
    'MKR-005': -1, 'ATK-006': -1, 'ATK-007': 0, 'KBR-008': -1,
    'KBR-009': -1, 'ELK-010': -2, 'ELK-011': 0, 'ELK-012': -2,
  };
  const itemDefs = [
    {
      id: 'itm_kopi', code: 'KOPI-001', name: 'Kopi Gayo 200g', category: 'Minuman', unit: 'pcs',
      minStock: 10, cost: 28000, price: 38000, location: 'Rak A-1', notes: 'Biji arabika Gayo, kemasan 200 gram.',
      events: [
        { type: 'in', qty: 24, daysAgo: 24, supplierId: 'sup_kopi', notes: 'Pembelian rutin bulanan.' },
        { type: 'out', qty: 10, daysAgo: 8 },
        { type: 'in', qty: 8, daysAgo: 5, supplierId: 'sup_kopi', notes: 'Restok tambahan.' },
        { type: 'out', qty: 4, daysAgo: 2 },
      ],
    },
    {
      id: 'itm_teh', code: 'TEH-002', name: 'Teh Hijau Premium 50s', category: 'Minuman', unit: 'kotak',
      minStock: 12, cost: 19000, price: 27000, location: 'Rak A-2', notes: 'Isi 50 kantong celup per kotak.',
      events: [
        { type: 'in', qty: 20, daysAgo: 25, supplierId: 'sup_kopi' },
        { type: 'out', qty: 5, daysAgo: 6 },
        { type: 'out', qty: 4, daysAgo: 4 },
        { type: 'out', qty: 4, daysAgo: 1 },
      ],
    },
    {
      id: 'itm_air', code: 'AIR-003', name: 'Air Mineral 600ml', category: 'Minuman', unit: 'dus',
      minStock: 15, cost: 32000, price: 42000, location: 'Rak A-3', notes: '1 dus isi 24 botol.',
      events: [
        { type: 'in', qty: 36, daysAgo: 18, supplierId: 'sup_makmur' },
        { type: 'out', qty: 4, daysAgo: 7 },
        { type: 'in', qty: 12, daysAgo: 2, supplierId: 'sup_makmur' },
        { type: 'out', qty: 6, daysAgo: 2 },
        { type: 'in', qty: 10, daysAgo: 0, supplierId: 'sup_makmur', notes: 'Pengiriman pagi ini.' },
        { type: 'out', qty: 6, daysAgo: 0, party: 'Koperasi Karyawan' },
      ],
    },
    {
      id: 'itm_mie', code: 'MKR-004', name: 'Mi Instan Goreng', category: 'Makanan', unit: 'dus',
      minStock: 10, cost: 118000, price: 135000, location: 'Rak B-1', notes: '1 dus isi 40 bungkus.',
      events: [
        { type: 'in', qty: 18, daysAgo: 22, supplierId: 'sup_makmur' },
        { type: 'out', qty: 6, daysAgo: 6, party: 'Warung Bu Sari' },
        { type: 'in', qty: 2, daysAgo: 1, supplierId: 'sup_makmur' },
        { type: 'out', qty: 5, daysAgo: 0, party: 'Warung Bu Sari' },
      ],
    },
    {
      id: 'itm_biskuit', code: 'MKR-005', name: 'Biskuit Cokelat 120g', category: 'Makanan', unit: 'pcs',
      minStock: 8, cost: 9500, price: 13500, location: 'Rak B-2', notes: 'Perhatikan tanggal kedaluwarsa.',
      events: [
        { type: 'in', qty: 12, daysAgo: 28, supplierId: 'sup_makmur' },
        { type: 'out', qty: 10, daysAgo: 5 },
        { type: 'out', qty: 2, daysAgo: 1 },
      ],
    },
    {
      id: 'itm_buku', code: 'ATK-006', name: 'Buku Tulis 38 Lembar', category: 'ATK', unit: 'pack',
      minStock: 10, cost: 32000, price: 42000, location: 'Rak C-1', notes: '1 pack isi 10 buku.',
      events: [
        { type: 'in', qty: 30, daysAgo: 14, supplierId: 'sup_cahaya' },
        { type: 'out', qty: 4, daysAgo: 4, party: 'Kantor Kelurahan' },
        { type: 'in', qty: 6, daysAgo: 2, supplierId: 'sup_cahaya' },
        { type: 'out', qty: 6, daysAgo: 0, party: 'Kantor Kelurahan' },
      ],
    },
    {
      id: 'itm_pulpen', code: 'ATK-007', name: 'Pulpen Gel Hitam', category: 'ATK', unit: 'lusin',
      minStock: 6, cost: 28000, price: 38000, location: 'Rak C-2', notes: '1 lusin isi 12 pulpen.',
      events: [
        { type: 'in', qty: 14, daysAgo: 16, supplierId: 'sup_cahaya' },
        { type: 'out', qty: 4, daysAgo: 5 },
        { type: 'out', qty: 2, daysAgo: 3 },
        { type: 'in', qty: 6, daysAgo: 1, supplierId: 'sup_cahaya' },
      ],
    },
    {
      id: 'itm_sabun', code: 'KBR-008', name: 'Sabun Cuci Piring 800ml', category: 'Kebersihan', unit: 'botol',
      minStock: 8, cost: 14500, price: 19500, location: 'Rak D-1', notes: 'Warna kemasan dapat bervariasi.',
      events: [
        { type: 'in', qty: 26, daysAgo: 12, supplierId: 'sup_makmur' },
        { type: 'out', qty: 5, daysAgo: 4 },
        { type: 'adjust', qty: -1, daysAgo: 2, reason: 'Stok opname', notes: 'Selisih hitung fisik gudang.' },
        { type: 'in', qty: 6, daysAgo: 1, supplierId: 'sup_makmur' },
        { type: 'out', qty: 4, daysAgo: 0 },
      ],
    },
    {
      id: 'itm_detergen', code: 'KBR-009', name: 'Detergen Bubuk 1kg', category: 'Kebersihan', unit: 'pcs',
      minStock: 6, cost: 24000, price: 32000, location: 'Rak D-2', notes: '',
      events: [
        { type: 'in', qty: 10, daysAgo: 21, supplierId: 'sup_makmur' },
        { type: 'out', qty: 3, daysAgo: 3 },
        { type: 'in', qty: 3, daysAgo: 2, supplierId: 'sup_makmur' },
        { type: 'out', qty: 5, daysAgo: 1 },
      ],
    },
    {
      id: 'itm_lampu', code: 'ELK-010', name: 'Lampu LED 12W', category: 'Elektronik', unit: 'pcs',
      minStock: 10, cost: 22000, price: 32000, location: 'Rak E-1', notes: 'Cahaya putih dingin, garansi 1 tahun.',
      events: [
        { type: 'in', qty: 42, daysAgo: 15, supplierId: 'sup_terang' },
        { type: 'out', qty: 8, daysAgo: 4 },
        { type: 'in', qty: 4, daysAgo: 2, supplierId: 'sup_terang' },
        { type: 'out', qty: 7, daysAgo: 1 },
      ],
    },
    {
      id: 'itm_kabel', code: 'ELK-011', name: 'Kabel Data USB-C 1m', category: 'Elektronik', unit: 'pcs',
      minStock: 6, cost: 18000, price: 29000, location: 'Rak E-2', notes: 'Mendukung pengisian cepat 60W.',
      events: [
        { type: 'in', qty: 18, daysAgo: 10, supplierId: 'sup_terang' },
        { type: 'out', qty: 5, daysAgo: 6 },
        { type: 'in', qty: 3, daysAgo: 2, supplierId: 'sup_terang' },
        { type: 'out', qty: 4, daysAgo: 0 },
      ],
    },
    {
      id: 'itm_charger', code: 'ELK-012', name: 'Charger Cepat 20W', category: 'Elektronik', unit: 'pcs',
      minStock: 5, cost: 55000, price: 79000, location: 'Rak E-3', notes: 'Kepala charger tanpa kabel.',
      events: [
        { type: 'in', qty: 8, daysAgo: 13, supplierId: 'sup_terang' },
        { type: 'out', qty: 3, daysAgo: 6 },
        { type: 'out', qty: 2, daysAgo: 3 },
      ],
    },
  ];

  const supplierMap = new Map(suppliers.map((s) => [s.id, s]));
  const parties = [
    'Pelanggan umum', 'Warung Bu Sari', 'Kantor Kelurahan', 'Koperasi Karyawan', 'Ibu Rina',
  ];

  // Kumpulkan seluruh event lalu urutkan secara kronologis.
  const rawEvents = [];
  let seq = 0;
  for (const def of itemDefs) {
    for (const ev of def.events) {
      rawEvents.push({
        itemId: def.id,
        type: ev.type,
        qty: ev.qty,
        daysAgo: ev.daysAgo,
        supplierId: ev.supplierId || null,
        party: ev.party || '',
        reason: ev.reason || '',
        notes: ev.notes || '',
        seq: seq += 1,
      });
    }
  }
  rawEvents.sort((a, b) => (b.daysAgo - a.daysAgo) || (a.seq - b.seq));

  const dayCounts = new Map();
  for (const ev of rawEvents) dayCounts.set(ev.daysAgo, (dayCounts.get(ev.daysAgo) || 0) + 1);
  const daySeen = new Map();
  const todayTotal = dayCounts.get(0) || 0;
  let todayIndex = 0;

  const items = itemDefs.map((def, index) => ({
    id: def.id,
    code: def.code,
    barcode: internalBarcode(index + 1),
    name: def.name,
    category: def.category,
    unit: def.unit,
    purchaseYear: currentYear + (purchaseYearOffset[def.code] ?? 0),
    stock: 0,
    minStock: def.minStock,
    cost: def.cost,
    price: def.price,
    location: def.location,
    notes: def.notes,
    createdAt: new Date(now.getTime() - 35 * 86400000).toISOString(),
    updatedAt: new Date(now.getTime() - 35 * 86400000).toISOString(),
  }));
  const itemMap = new Map(items.map((it) => [it.id, it]));

  const numberCounters = new Map();
  const refCounters = { in: 0, out: 0, adjust: 0 };
  const transactions = [];

  for (const ev of rawEvents) {
    const item = itemMap.get(ev.itemId);
    const date = addDays(today, -ev.daysAgo);
    const seen = daySeen.get(ev.daysAgo) || 0;
    daySeen.set(ev.daysAgo, seen + 1);

    let createdAt;
    if (ev.daysAgo === 0) {
      const minutesAgo = (todayTotal - todayIndex) * 22;
      createdAt = new Date(now.getTime() - minutesAgo * 60000).toISOString();
      todayIndex += 1;
    } else {
      const base = new Date(`${date}T09:00:00`);
      base.setMinutes(base.getMinutes() + seen * 9);
      createdAt = base.toISOString();
    }

    const before = roundQty(item.stock, 3);
    const delta = ev.type === 'out' ? -ev.qty : ev.qty;
    const after = roundQty(before + delta, 3);
    if (after < 0) throw new Error(`Data contoh tidak konsisten untuk ${item.name}.`);
    item.stock = after;

    const counterKey = `${ev.type}_${date}`;
    const sequence = (numberCounters.get(counterKey) || 0) + 1;
    numberCounters.set(counterKey, sequence);
    const number = `${TX_PREFIX[ev.type]}-${date.replaceAll('-', '')}-${String(sequence).padStart(3, '0')}`;

    const year = date.slice(0, 4);
    let reference = '';
    if (ev.type === 'in') {
      refCounters.in += 1;
      reference = `PO-${year}-${String(refCounters.in).padStart(3, '0')}`;
    } else if (ev.type === 'out') {
      refCounters.out += 1;
      reference = `SO-${year}-${String(refCounters.out).padStart(3, '0')}`;
    } else if (ev.type === 'adjust') {
      refCounters.adjust += 1;
      reference = `OPN-${year}-${String(refCounters.adjust).padStart(3, '0')}`;
    }

    const supplier = ev.supplierId ? supplierMap.get(ev.supplierId) : null;
    const party = ev.type === 'out'
      ? (ev.party || parties[ev.seq % parties.length])
      : '';

    let notes = ev.notes;
    if (!notes && ev.type === 'in' && supplier) notes = `Pembelian rutin dari ${supplier.name}.`;
    if (!notes && ev.type === 'out') notes = 'Penjualan rutin pelanggan.';
    if (!notes && ev.type === 'adjust') notes = 'Selisih hitung fisik saat stok opname.';

    transactions.push({
      id: `trx_${String(ev.seq).padStart(4, '0')}`,
      number,
      type: ev.type,
      itemId: item.id,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      qty: roundQty(ev.qty, 3),
      before,
      after,
      date,
      createdAt,
      updatedAt: createdAt,
      supplierId: ev.type === 'in' ? (supplier?.id || null) : null,
      supplierName: ev.type === 'in' ? (supplier?.name || '') : '',
      party,
      reference,
      reason: ev.type === 'adjust' ? (ev.reason || 'Stok opname') : '',
      notes,
      voided: false,
      voidedAt: null,
    });
  }

  // Sanity check: stok akhir harus sama dengan target.
  for (const def of itemDefs) {
    const item = itemMap.get(def.id);
    const expected = def.events.reduce((sum, ev) => sum + (ev.type === 'out' ? -ev.qty : ev.qty), 0);
    if (roundQty(item.stock, 3) !== roundQty(expected, 3)) {
      throw new Error(`Stok data contoh tidak sesuai untuk ${def.name}.`);
    }
  }

  return {
    version: SCHEMA_VERSION,
    barcodeSeq: itemDefs.length,
    settings,
    suppliers,
    items,
    transactions,
  };
}

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

export function createInventoryStore(storage = globalThis.localStorage, options = {}) {
  const key = options.key || STORAGE_KEY;
  // Opsional: pelacak penghapusan (dipakai lapisan sinkronisasi untuk tombstone).
  const tracker = options.tracker && typeof options.tracker.recordDeletes === 'function' ? options.tracker : null;

  function recordDeletes(entity, ids, at) {
    if (!tracker || !ids || ids.length === 0) return;
    try {
      tracker.recordDeletes(entity, ids, at);
    } catch (err) {
      console.warn('Gagal mencatat riwayat penghapusan:', err?.message || err);
    }
  }

  function removedIds(previous, next) {
    const keep = new Set(next.map((rec) => rec.id));
    return previous.filter((rec) => !keep.has(rec.id)).map((rec) => rec.id);
  }

  // Penanda bahwa isi penyimpanan masih data contoh bawaan yang belum pernah
  // disentuh pengguna. Dipakai sinkronisasi agar perangkat baru yang baru
  // bergabung tidak menimpa data toko di cloud dengan data contoh.
  const seedFlagKey = `${key}_seed_v1`;

  function readInitial() {
    try {
      const raw = storage.getItem(key);
      if (raw) return normalizeState(JSON.parse(raw));
    } catch (err) {
      console.warn('Data tersimpan tidak dapat dibaca, memuat data contoh:', err?.message || err);
    }
    const fresh = createSeedState();
    try {
      storage.setItem(key, JSON.stringify(fresh));
      storage.setItem(seedFlagKey, '1');
    } catch (err) {
      console.warn('Penyimpanan tidak tersedia:', err?.message || err);
    }
    return fresh;
  }

  let state = readInitial();

  function isPristineSeed() {
    try {
      return storage.getItem(seedFlagKey) === '1';
    } catch {
      return false;
    }
  }

  // Stempel waktu transaksi selalu naik minimal 1 ms dari transaksi sebelumnya,
  // sehingga urutan buku besar (dasar hitung ulang stok) tidak pernah tertukar.
  let lastTxStamp = 0;
  function syncTxStamp() {
    lastTxStamp = 0;
    for (const tx of state.transactions) {
      const t = Date.parse(tx.createdAt || '');
      if (Number.isFinite(t) && t > lastTxStamp) lastTxStamp = t;
    }
  }
  function nextTxISO() {
    let t = Date.now();
    if (t <= lastTxStamp) t = lastTxStamp + 1;
    lastTxStamp = t;
    return new Date(t).toISOString();
  }
  syncTxStamp();

  function persist() {
    try {
      storage.setItem(key, JSON.stringify(state));
    } catch (err) {
      throw new Error('Gagal menyimpan data. Penyimpanan perangkat mungkin penuh atau diblokir.');
    }
    // Data sudah diubah pengguna / hasil sinkronisasi: bukan lagi data contoh murni.
    try {
      storage.removeItem?.(seedFlagKey);
    } catch { /* abaikan */ }
  }

  /**
   * Mengganti seluruh data (pulihkan backup, muat data contoh, kosongkan data).
   * Semua data yang hilang dicatat sebagai tombstone agar ikut terhapus di perangkat
   * lain, dan semua data pengganti diberi stempel waktu terbaru agar menang saat sinkron.
   */
  function adoptReplacement(next) {
    const nowISO = new Date().toISOString();
    const previous = state;
    recordDeletes('items', removedIds(previous.items, next.items), nowISO);
    recordDeletes('suppliers', removedIds(previous.suppliers, next.suppliers), nowISO);
    recordDeletes('transactions', removedIds(previous.transactions, next.transactions), nowISO);
    for (const collection of [next.items, next.suppliers, next.transactions]) {
      for (const rec of collection) rec.updatedAt = nowISO;
    }
    next.settings.updatedAt = nowISO;
    state = next;
    syncTxStamp();
    persist();
  }

  function findItem(id) {
    const item = state.items.find((it) => it.id === id);
    if (!item) throw new Error('Barang tidak ditemukan. Mungkin sudah dihapus.');
    return item;
  }

  function findSupplier(id) {
    const supplier = state.suppliers.find((sup) => sup.id === id);
    if (!supplier) throw new Error('Supplier tidak ditemukan. Mungkin sudah dihapus.');
    return supplier;
  }

  function nextItemCode() {
    let max = 0;
    for (const item of state.items) {
      const match = /^BRG-(\d+)$/i.exec(item.code);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `BRG-${String(max + 1).padStart(3, '0')}`;
  }

  function nextNumber(type, date) {
    const prefix = `${TX_PREFIX[type]}-${date.replaceAll('-', '')}-`;
    let max = 0;
    for (const tx of state.transactions) {
      if (typeof tx.number === 'string' && tx.number.startsWith(prefix)) {
        const n = Number(tx.number.slice(prefix.length));
        if (Number.isFinite(n)) max = Math.max(max, n);
      }
    }
    return `${prefix}${String(max + 1).padStart(3, '0')}`;
  }

  function validateItemPayload(payload = {}, { forUpdate = false } = {}) {
    const name = cleanLine(payload.name, 80);
    if (!name) throw new Error('Nama barang wajib diisi.');
    const category = cleanLine(payload.category, 40);
    if (!category) throw new Error('Kategori wajib diisi.');
    const unit = cleanLine(payload.unit, 20);
    if (!unit) throw new Error('Satuan wajib diisi.');
    const minStock = roundQty(toFiniteNumber(payload.minStock ?? 0, 'Stok minimum', { min: 0, max: 1e9 }), 3);
    const cost = Math.round(toFiniteNumber(payload.cost ?? 0, 'Harga beli', { min: 0, max: 1e12 }) * 100) / 100;
    const price = Math.round(toFiniteNumber(payload.price ?? 0, 'Harga jual', { min: 0, max: 1e12 }) * 100) / 100;
    const location = cleanLine(payload.location, 60);
    const notes = cleanMultiline(payload.notes, 400);
    let purchaseYear;
    if (payload.purchaseYear === '' || payload.purchaseYear === null || payload.purchaseYear === undefined) {
      purchaseYear = new Date().getFullYear();
    } else {
      purchaseYear = Number(payload.purchaseYear);
      const currentYear = new Date().getFullYear();
      if (!Number.isInteger(purchaseYear) || purchaseYear < 1990 || purchaseYear > currentYear) {
        throw new Error(`Tahun pengadaan harus berupa angka tahun antara 1990 dan ${currentYear}.`);
      }
    }
    let code = normalizeCode(payload.code, { allowEmpty: !forUpdate });
    if (!code) code = nextItemCode();

    const duplicate = state.items.find((it) => it.code.toUpperCase() === code && it.id !== payload.id);
    if (duplicate) throw new Error(`Kode barang "${code}" sudah digunakan oleh ${duplicate.name}.`);

    // Barcode: kosong -> dibuat otomatis (EAN-13 internal) saat disimpan; harus unik.
    const current = payload.id ? state.items.find((it) => it.id === payload.id) : null;
    let barcode;
    if (payload.barcode === undefined) barcode = forUpdate && current ? current.barcode : '';
    else barcode = cleanBarcode(payload.barcode, { allowEmpty: true });
    if (barcode) {
      const dupeBarcode = state.items.find(
        (it) => it.id !== payload.id && it.barcode && it.barcode.toLowerCase() === barcode.toLowerCase(),
      );
      if (dupeBarcode) throw new Error(`Barcode "${barcode}" sudah dipakai oleh ${dupeBarcode.name}.`);
    }

    return { code, barcode, name, category, unit, purchaseYear, minStock, cost, price, location, notes };
  }

  /**
   * Mengintip EAN-13 internal berikutnya tanpa mengubah nomor urut.
   * Dipakai untuk mengisi otomatis kolom barcode di formulir barang baru.
   */
  function nextInternalBarcode() {
    let seq = Number(state.barcodeSeq) || 0;
    let code = '';
    do {
      seq += 1;
      if (seq > 999999999) throw new Error('Nomor barcode internal sudah habis.');
      code = internalBarcode(seq);
    } while (state.items.some((it) => it.barcode && it.barcode.toLowerCase() === code.toLowerCase()));
    return code;
  }

  /** Menerbitkan EAN-13 internal berikutnya (nomor urut tidak pernah dipakai ulang). */
  function allocateInternalBarcode() {
    const code = nextInternalBarcode();
    state.barcodeSeq = internalBarcodeSeq(code);
    return code;
  }

  function findByBarcode(code) {
    const key = String(code ?? '').trim().toLowerCase();
    if (!key) return null;
    return state.items.find((it) => it.barcode && it.barcode.toLowerCase() === key) || null;
  }

  /**
   * Mencari barang dari hasil scan/ketikan: cocokkan barcode, lalu kode barang,
   * lalu nama (hanya jika tepat satu barang yang cocok).
   */
  function findByScan(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const byBarcode = findByBarcode(raw);
    if (byBarcode) return byBarcode;
    const lower = raw.toLowerCase();
    const byCode = state.items.find((it) => it.code.toLowerCase() === lower);
    if (byCode) return byCode;
    const byName = state.items.filter((it) => it.name.toLowerCase().includes(lower));
    return byName.length === 1 ? byName[0] : null;
  }

  function addItem(payload = {}, initialStockInput = 0) {
    const fields = validateItemPayload(payload);
    const initialStock = roundQty(toFiniteNumber(initialStockInput ?? 0, 'Stok awal', { min: 0, max: 1e9 }), 3);
    if (!fields.barcode) fields.barcode = allocateInternalBarcode();
    const nowISO = new Date().toISOString();
    const item = {
      id: uid('itm'),
      ...fields,
      stock: initialStock,
      createdAt: nowISO,
      updatedAt: nowISO,
    };
    state.items.push(item);

    if (initialStock > 0) {
      const today = toISODate();
      const txISO = nextTxISO();
      state.transactions.push({
        id: uid('trx'),
        number: nextNumber('initial', today),
        type: 'initial',
        itemId: item.id,
        itemCode: item.code,
        itemName: item.name,
        unit: item.unit,
        qty: initialStock,
        before: 0,
        after: initialStock,
        date: today,
        createdAt: txISO,
        updatedAt: txISO,
        supplierId: null,
        supplierName: '',
        party: '',
        reference: '',
        reason: '',
        notes: 'Stok awal saat barang ditambahkan.',
        voided: false,
        voidedAt: null,
      });
    }
    persist();
    return item;
  }

  function updateItem(id, payload = {}) {
    const item = findItem(id);
    const fields = validateItemPayload({ ...payload, id }, { forUpdate: true });
    if (!fields.barcode) fields.barcode = allocateInternalBarcode();
    Object.assign(item, fields, { updatedAt: new Date().toISOString() });
    persist();
    return item;
  }

  function deleteItem(id) {
    const item = findItem(id);
    const nowISO = new Date().toISOString();
    const removedTxIds = state.transactions.filter((tx) => tx.itemId === id).map((tx) => tx.id);
    state.items = state.items.filter((it) => it.id !== id);
    state.transactions = state.transactions.filter((tx) => tx.itemId !== id);
    recordDeletes('items', [id], nowISO);
    recordDeletes('transactions', removedTxIds, nowISO);
    persist();
    return { item, removedTransactions: removedTxIds.length };
  }

  function validateSupplierPayload(payload = {}) {
    const name = cleanLine(payload.name, 80);
    if (!name) throw new Error('Nama supplier wajib diisi.');
    const email = cleanLine(payload.email, 100);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Format email supplier tidak valid.');
    }
    return {
      name,
      contact: cleanLine(payload.contact, 80),
      phone: cleanLine(payload.phone, 30),
      email,
      address: cleanMultiline(payload.address, 300),
      notes: cleanMultiline(payload.notes, 300),
    };
  }

  function addSupplier(payload = {}) {
    const fields = validateSupplierPayload(payload);
    const dup = state.suppliers.find((s) => s.name.toLowerCase() === fields.name.toLowerCase());
    if (dup) throw new Error(`Supplier dengan nama "${fields.name}" sudah terdaftar.`);
    const nowISO = new Date().toISOString();
    const supplier = { id: uid('sup'), ...fields, createdAt: nowISO, updatedAt: nowISO };
    state.suppliers.push(supplier);
    persist();
    return supplier;
  }

  function updateSupplier(id, payload = {}) {
    const supplier = findSupplier(id);
    const fields = validateSupplierPayload(payload);
    const dup = state.suppliers.find((s) => s.id !== id && s.name.toLowerCase() === fields.name.toLowerCase());
    if (dup) throw new Error(`Supplier dengan nama "${fields.name}" sudah terdaftar.`);
    const nowISO = new Date().toISOString();
    Object.assign(supplier, fields, { updatedAt: nowISO });
    // Perbarui snapshot nama supplier pada transaksi lama agar riwayat tetap sinkron.
    for (const tx of state.transactions) {
      if (tx.supplierId === id) {
        tx.supplierName = fields.name;
        tx.updatedAt = nowISO;
      }
    }
    persist();
    return supplier;
  }

  function deleteSupplier(id) {
    const supplier = findSupplier(id);
    const nowISO = new Date().toISOString();
    state.suppliers = state.suppliers.filter((s) => s.id !== id);
    for (const tx of state.transactions) {
      if (tx.supplierId === id) {
        tx.supplierId = null; // snapshot supplierName tetap disimpan
        tx.updatedAt = nowISO;
      }
    }
    recordDeletes('suppliers', [id], nowISO);
    persist();
    return supplier;
  }

  function recordTransaction(input = {}) {
    const type = input.type;
    if (!['in', 'out', 'adjust'].includes(type)) {
      throw new Error('Jenis transaksi tidak valid.');
    }
    const item = findItem(input.itemId);

    const date = input.date || toISODate();
    if (!isValidISODate(date)) throw new Error('Tanggal transaksi tidak valid.');
    if (date > toISODate()) throw new Error('Tanggal transaksi tidak boleh melewati hari ini.');

    const before = roundQty(item.stock, 3);
    let after;
    let qty;
    let reason = '';
    let supplier = null;
    let party = '';
    let reference = cleanLine(input.reference, 60);
    const notes = cleanMultiline(input.notes, 500);

    if (type === 'in') {
      qty = roundQty(toFiniteNumber(input.qty, 'Jumlah barang masuk', { min: 0, max: 1e9 }), 3);
      if (qty <= 0) throw new Error('Jumlah barang masuk harus lebih dari 0.');
      after = roundQty(before + qty, 3);
      if (input.supplierId) supplier = findSupplier(input.supplierId);
    } else if (type === 'out') {
      qty = roundQty(toFiniteNumber(input.qty, 'Jumlah barang keluar', { min: 0, max: 1e9 }), 3);
      if (qty <= 0) throw new Error('Jumlah barang keluar harus lebih dari 0.');
      if (qty > before + 1e-9) {
        throw new Error(`Stok tidak mencukupi. Stok ${item.name} saat ini ${before} ${item.unit}, diminta ${qty} ${item.unit}.`);
      }
      after = roundQty(before - qty, 3);
      party = cleanLine(input.party, 100);
    } else {
      if (input.physicalStock === '' || input.physicalStock === null || input.physicalStock === undefined) {
        throw new Error('Stok fisik aktual wajib diisi.');
      }
      const physical = roundQty(toFiniteNumber(input.physicalStock, 'Stok fisik aktual', { min: 0, max: 1e9 }), 3);
      if (physical === before) {
        throw new Error('Stok fisik sama dengan stok sistem. Tidak ada penyesuaian yang perlu dicatat.');
      }
      qty = roundQty(physical - before, 3);
      after = physical;
      reason = cleanLine(input.reason, 80) || 'Penyesuaian stok';
    }

    const nowISO = nextTxISO();
    const tx = {
      id: uid('trx'),
      number: nextNumber(type, date),
      type,
      itemId: item.id,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      qty,
      before,
      after,
      date,
      createdAt: nowISO,
      updatedAt: nowISO,
      supplierId: supplier?.id || null,
      supplierName: supplier?.name || '',
      party,
      reference,
      reason,
      notes,
      costPrice: Math.round((Number(item.cost) || 0) * 100) / 100,
      sellPrice: Math.round((Number(item.price) || 0) * 100) / 100,
      voided: false,
      voidedAt: null,
    };

    state.transactions.push(tx);
    // Stok berubah, tetapi stempel waktu master barang tidak diubah agar edit
    // data barang dari perangkat lain tidak kalah saat sinkronisasi.
    item.stock = after;
    persist();
    return tx;
  }

  function voidTransaction(id) {
    const tx = state.transactions.find((t) => t.id === id);
    if (!tx) throw new Error('Transaksi tidak ditemukan.');
    if (tx.voided) throw new Error('Transaksi ini sudah dibatalkan sebelumnya.');
    const item = findItem(tx.itemId);
    const delta = txDelta(tx);
    const newStock = roundQty(item.stock - delta, 3);
    if (newStock < 0) {
      throw new Error(
        `Transaksi tidak dapat dibatalkan karena stok ${item.name} saat ini ${item.stock} ${item.unit}. `
        + 'Stok sudah terpakai oleh transaksi lain.',
      );
    }
    const nowISO = new Date().toISOString();
    tx.voided = true;
    tx.voidedAt = nowISO;
    tx.updatedAt = nowISO;
    // Hitung ulang dari buku besar agar hasilnya sama dengan hasil sinkronisasi.
    item.stock = replayItemStock(item, state.transactions);
    persist();
    return tx;
  }

  function updateSettings(patch = {}) {
    const businessName = cleanLine(patch.businessName ?? state.settings.businessName, 80);
    if (!businessName) throw new Error('Nama usaha wajib diisi.');
    const email = cleanLine(patch.email ?? state.settings.email, 100);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Format email usaha tidak valid.');
    }
    Object.assign(state.settings, {
      businessName,
      ownerName: cleanLine(patch.ownerName ?? state.settings.ownerName, 80),
      phone: cleanLine(patch.phone ?? state.settings.phone, 30),
      email,
      address: cleanMultiline(patch.address ?? state.settings.address, 300),
      footerNote: cleanMultiline(patch.footerNote ?? state.settings.footerNote, 240),
      updatedAt: new Date().toISOString(),
    });
    persist();
    return state.settings;
  }

  function markBackup() {
    // Sengaja tidak menaikkan settings.updatedAt: pencadangan bersifat lokal dan
    // tidak boleh mengalahkan edit profil usaha yang lebih baru dari perangkat lain.
    state.settings.lastBackupAt = new Date().toISOString();
    persist();
    return state.settings.lastBackupAt;
  }

  function exportBackup() {
    return JSON.stringify({
      app: 'StokFlow',
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      data: state,
    }, null, 2);
  }

  function importBackup(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
      if (typeof parsed === 'string') parsed = JSON.parse(parsed);
    } catch {
      throw new Error('File bukan backup StokFlow yang valid (JSON tidak dapat dibaca).');
    }
    const next = normaliseBackupPayload(parsed);
    adoptReplacement(next);
    return true;
  }

  function resetDemo() {
    adoptReplacement(createSeedState());
    return state;
  }

  function clearAll() {
    const keep = {
      ...defaultSettings(),
      businessName: state.settings.businessName,
      ownerName: state.settings.ownerName,
      phone: state.settings.phone,
      email: state.settings.email,
      address: state.settings.address,
      footerNote: state.settings.footerNote,
      createdAt: state.settings.createdAt,
      lastBackupAt: null,
    };
    adoptReplacement({ version: SCHEMA_VERSION, barcodeSeq: 0, settings: keep, suppliers: [], items: [], transactions: [] });
    return state;
  }

  /**
   * Mengganti state dengan hasil penggabungan sinkronisasi tanpa mengubah
   * stempel waktu record (dipakai modul sinkronisasi).
   */
  function replaceState(nextState) {
    state = nextState;
    syncTxStamp();
    persist();
    return state;
  }

  return {
    getState: () => state,
    isPristineSeed,
    nextItemCode,
    nextInternalBarcode,
    findByBarcode,
    findByScan,
    addItem,
    updateItem,
    deleteItem,
    addSupplier,
    updateSupplier,
    deleteSupplier,
    recordTransaction,
    voidTransaction,
    updateSettings,
    markBackup,
    exportBackup,
    importBackup,
    resetDemo,
    clearAll,
    replaceState,
  };
}

export function normaliseBackupPayload(parsed) {
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.app && parsed.app !== 'StokFlow') {
    throw new Error('File backup bukan berasal dari aplikasi StokFlow.');
  }
  const payload = parsed && typeof parsed === 'object' && parsed.app === 'StokFlow' && parsed.data
    ? parsed.data
    : parsed;
  return normalizeState(payload);
}

/* ------------------------------------------------------------------ */
/* Laporan                                                             */
/* ------------------------------------------------------------------ */

/**
 * Membuat ringkasan mutasi stok per barang untuk rentang tanggal inklusif.
 * `from` / `to` boleh kosong untuk semua periode.
 */
export function buildReport(state, from = '', to = '') {
  const validFrom = isValidISODate(from) ? from : '';
  const validTo = isValidISODate(to) ? to : '';
  const active = state.transactions.filter((tx) => !tx.voided
    && (!validFrom || tx.date >= validFrom)
    && (!validTo || tx.date <= validTo));

  const rows = state.items.map((item) => ({
    item,
    opening: 0,
    inQty: 0,
    outQty: 0,
    adjQty: 0,
    net: 0,
    ending: roundQty(item.stock, 3),
    count: 0,
  }));
  const rowByItem = new Map(rows.map((row) => [row.item.id, row]));

  let totalIn = 0;
  let totalOut = 0;
  let totalAdj = 0;
  const summaryByType = { in: { count: 0, qty: 0 }, out: { count: 0, qty: 0 }, adjust: { count: 0, qty: 0 }, initial: { count: 0, qty: 0 } };

  for (const tx of active) {
    if (summaryByType[tx.type]) {
      summaryByType[tx.type].count += 1;
      summaryByType[tx.type].qty = roundQty(summaryByType[tx.type].qty + (tx.type === 'out' ? tx.qty : (tx.type === 'adjust' ? Math.abs(tx.qty) : tx.qty)), 3);
    }
    const row = rowByItem.get(tx.itemId);
    if (!row) continue;
    const delta = txDelta(tx);
    row.net = roundQty(row.net + delta, 3);
    row.count += 1;
    if (tx.type === 'in' || tx.type === 'initial') row.inQty = roundQty(row.inQty + tx.qty, 3);
    else if (tx.type === 'out') row.outQty = roundQty(row.outQty + tx.qty, 3);
    else if (tx.type === 'adjust') row.adjQty = roundQty(row.adjQty + tx.qty, 3);
  }

  for (const row of rows) {
    row.opening = roundQty(row.ending - row.net, 3);
    totalIn = roundQty(totalIn + row.inQty, 3);
    totalOut = roundQty(totalOut + row.outQty, 3);
    totalAdj = roundQty(totalAdj + row.adjQty, 3);
  }

  const inventoryValue = roundQty(state.items.reduce((sum, it) => sum + it.stock * it.cost, 0), 2);
  const potentialSales = roundQty(state.items.reduce((sum, it) => sum + it.stock * it.price, 0), 2);

  return {
    from: validFrom,
    to: validTo,
    rows,
    transactions: active,
    summary: {
      totalIn,
      totalOut,
      totalAdj,
      count: active.length,
      byType: summaryByType,
      inventoryValue,
      potentialSales,
      totalUnits: roundQty(state.items.reduce((sum, it) => sum + it.stock, 0), 3),
    },
  };
}

/**
 * Ringkasan laba kotor dari transaksi barang keluar pada rentang tanggal inklusif.
 * Memakai snapshot harga beli/jual yang tersimpan di transaksi; transaksi lama yang
 * belum memiliki snapshot memakai harga barang saat ini.
 */
export function buildProfitReport(state, from = '', to = '') {
  const validFrom = isValidISODate(from) ? from : '';
  const validTo = isValidISODate(to) ? to : '';
  const itemById = new Map(state.items.map((it) => [it.id, it]));
  let revenue = 0;
  let cogs = 0;
  let units = 0;
  let count = 0;

  for (const tx of state.transactions) {
    if (!tx || tx.voided || tx.type !== 'out') continue;
    if (validFrom && tx.date < validFrom) continue;
    if (validTo && tx.date > validTo) continue;
    const item = itemById.get(tx.itemId);
    const sell = optionalMoney(tx.sellPrice) ?? Math.max(0, Number(item?.price) || 0);
    const cost = optionalMoney(tx.costPrice) ?? Math.max(0, Number(item?.cost) || 0);
    const qty = Number(tx.qty) || 0;
    revenue += qty * sell;
    cogs += qty * cost;
    units += qty;
    count += 1;
  }

  revenue = roundQty(revenue, 2);
  cogs = roundQty(cogs, 2);
  const profit = roundQty(revenue - cogs, 2);
  return {
    from: validFrom,
    to: validTo,
    revenue,
    cogs,
    profit,
    margin: revenue > 0 ? roundQty((profit / revenue) * 100, 1) : 0,
    units: roundQty(units, 3),
    count,
  };
}

/**
 * Daftar barang lambat laku: masih punya stok tetapi tidak ada barang keluar
 * dalam `days` hari terakhir (termasuk hari ini). Diurutkan dari nilai stok terbesar.
 */
export function buildDeadStock(state, days = 30, today = toISODate()) {
  const span = Math.max(1, Math.floor(Number(days) || 30));
  const end = isValidISODate(today) ? today : toISODate();
  const cutoff = addDays(end, -(span - 1));
  const lastOut = new Map();
  for (const tx of state.transactions) {
    if (!tx || tx.voided || tx.type !== 'out' || tx.date > end) continue;
    const prev = lastOut.get(tx.itemId);
    if (!prev || tx.date > prev) lastOut.set(tx.itemId, tx.date);
  }

  const rows = [];
  for (const item of state.items) {
    const stock = Number(item.stock) || 0;
    if (stock <= 0) continue;
    const last = lastOut.get(item.id) || '';
    if (last && last >= cutoff) continue;
    const daysSince = last
      ? Math.max(0, Math.round((parseISODate(end) - parseISODate(last)) / 86400000))
      : null;
    rows.push({
      item,
      lastOutDate: last || null,
      daysSince,
      value: roundQty(stock * (Number(item.cost) || 0), 2),
    });
  }

  rows.sort((a, b) => b.value - a.value || a.item.name.localeCompare(b.item.name, 'id'));
  return {
    days: span,
    cutoff,
    rows,
    totalValue: roundQty(rows.reduce((sum, r) => sum + r.value, 0), 2),
    totalUnits: roundQty(rows.reduce((sum, r) => sum + (Number(r.item.stock) || 0), 0), 3),
  };
}

export function appVersion() {
  return APP_VERSION;
}
