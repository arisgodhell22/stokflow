export const APP_NAME = 'StokFlow';
export const APP_VERSION = '1.0.0';

const DAY_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const DAY_LONG = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const MONTH_LONG = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

/** Membulatkan angka untuk menghindari error floating point (0.1 + 0.2). */
export function roundQty(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

export function uid(prefix = 'id') {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return `${prefix}_${c.randomUUID().slice(0, 8)}`;
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function toISODate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseISODate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function isValidISODate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = parseISODate(iso);
  return !Number.isNaN(d.getTime()) && toISODate(d) === iso;
}

export function addDays(iso, days) {
  const d = parseISODate(iso);
  d.setDate(d.getDate() + Number(days));
  return toISODate(d);
}

export function formatDate(iso, options = {}) {
  if (!iso || !isValidISODate(iso)) return '-';
  const d = parseISODate(iso);
  const { year = true, weekday = false, longMonth = false, short = false } = options;
  const months = short ? MONTH_SHORT : longMonth ? MONTH_LONG : MONTH_SHORT;
  const month = months[d.getMonth()];
  const datePart = short
    ? `${d.getDate()} ${month}`
    : `${d.getDate()} ${month}${year ? ` ${d.getFullYear()}` : ''}`;
  if (weekday) return `${DAY_LONG[d.getDay()]}, ${datePart}`;
  return datePart;
}

export function todayLong(date = new Date()) {
  const day = DAY_LONG[date.getDay()];
  return `${day}, ${date.getDate()} ${MONTH_LONG[date.getMonth()]} ${date.getFullYear()}`;
}

export function formatDayShort(iso) {
  if (!iso || !isValidISODate(iso)) return '-';
  const d = parseISODate(iso);
  return `${DAY_SHORT[d.getDay()]} ${d.getDate()}`;
}

export function formatMonthYear(iso) {
  if (!iso || !isValidISODate(iso)) return '';
  const d = parseISODate(iso);
  return `${MONTH_LONG[d.getMonth()]} ${d.getFullYear()}`;
}

export function formatDateRange(from, to) {
  if (!from && !to) return 'Semua periode';
  if (from && to && from === to) return formatDate(from, { longMonth: true, weekday: true });
  if (from && to) {
    const a = parseISODate(from);
    const b = parseISODate(to);
    if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) {
      return `${a.getDate()} – ${b.getDate()} ${MONTH_LONG[b.getMonth()]} ${b.getFullYear()}`;
    }
    if (a.getFullYear() === b.getFullYear()) {
      return `${a.getDate()} ${MONTH_SHORT[a.getMonth()]} – ${b.getDate()} ${MONTH_SHORT[b.getMonth()]} ${b.getFullYear()}`;
    }
    return `${formatDate(from)} – ${formatDate(to)}`;
  }
  if (from) return `Sejak ${formatDate(from, { longMonth: true })}`;
  return `Sampai ${formatDate(to, { longMonth: true })}`;
}

export function formatTime(isoDateTime) {
  if (!isoDateTime) return '';
  const d = new Date(isoDateTime);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatRelative(isoDateTime, now = new Date()) {
  if (!isoDateTime) return '-';
  const d = new Date(isoDateTime);
  if (Number.isNaN(d.getTime())) return '-';
  const diffMs = now.getTime() - d.getTime();
  if (diffMs < 0) return 'Baru saja';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Baru saja';
  if (mins < 60) return `${mins} mnt lalu`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} jam lalu`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Kemarin';
  if (days < 7) return `${days} hari lalu`;
  return formatDate(toISODate(d));
}

export function greeting(date = new Date()) {
  const h = date.getHours();
  if (h < 11) return 'Selamat pagi';
  if (h < 15) return 'Selamat siang';
  if (h < 18) return 'Selamat sore';
  return 'Selamat malam';
}

const numberFormatter = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 });
const integerFormatter = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

export function formatQty(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return numberFormatter.format(n);
}

export function formatInteger(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return integerFormatter.format(Math.round(n));
}

export function formatCurrency(value) {
  const n = Number(value) || 0;
  const abs = Math.round(Math.abs(n));
  const formatted = `Rp ${integerFormatter.format(abs)}`;
  return n < 0 ? `-${formatted}` : formatted;
}

export function formatCompactCurrency(value) {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  const fmt = (v) => new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 }).format(v);
  if (abs >= 1e12) return `${sign}Rp ${fmt(abs / 1e12)} T`;
  if (abs >= 1e9) return `${sign}Rp ${fmt(abs / 1e9)} M`;
  if (abs >= 1e6) return `${sign}Rp ${fmt(abs / 1e6)} jt`;
  if (abs >= 1e3) return `${sign}Rp ${fmt(abs / 1e3)} rb`;
  return formatCurrency(n);
}

export function formatSignedQty(value) {
  const n = Number(value) || 0;
  if (n > 0) return `+${formatQty(n)}`;
  return formatQty(n);
}

export function formatPercent(value, digits = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0%';
  return `${new Intl.NumberFormat('id-ID', { maximumFractionDigits: digits }).format(n)}%`;
}

export function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(n / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

export function escapeHTML(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function debounce(fn, wait = 180) {
  let timer;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function stockStatus(item) {
  const stock = Number(item.stock) || 0;
  const min = Number(item.minStock) || 0;
  if (stock <= 0) return { key: 'out', label: 'Habis', tone: 'danger' };
  if (stock <= min) return { key: 'low', label: 'Menipis', tone: 'warning' };
  return { key: 'safe', label: 'Aman', tone: 'success' };
}

/** Warna avatar barang berdasarkan kategori (deterministik). */
export function categoryTone(category = '') {
  const palettes = ['mint', 'blue', 'amber', 'violet', 'rose', 'teal', 'lime', 'slate'];
  let hash = 0;
  const text = String(category).toLowerCase();
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return palettes[hash % palettes.length];
}

export function initials(name = '', max = 2) {
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return words.slice(0, max).map((w) => w[0]).join('').toUpperCase();
}

/** CSV aman untuk Excel ber-locale Indonesia (pemisah titik koma + BOM UTF-8). */
export function toCSV(headers, rows) {
  const escapeCell = (value) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value).replace('.', ',');
    }
    let text = String(value ?? '');
    // Cegah CSV formula injection untuk sel bertipe teks.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    if (/[;"\n\r]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
    return text;
  };
  const lines = [headers, ...rows].map((row) => row.map(escapeCell).join(';'));
  return `\uFEFF${lines.join('\r\n')}`;
}

export function downloadFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('File tidak dapat dibaca.'));
    reader.readAsText(file);
  });
}

export function deburrSearch(value = '') {
  return String(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}
