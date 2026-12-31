import { icon } from './icons.js';
import {
  createInventoryStore, TX_LABEL, txDelta, buildReport, normaliseBackupPayload,
} from './store.js';
import {
  viewDashboard, viewItems, viewTransactions, viewSuppliers, viewReports, viewSettings,
  syncPanelHTML, syncBadgeInfo, backupStatusInfo,
} from './views.js';
import { createSyncMetaStore, createSyncController } from './sync.js';
import {
  escapeHTML as esc, toISODate, addDays, formatDate, formatTime,
  formatCurrency, formatQty, formatSignedQty, stockStatus,
  categoryTone, initials, downloadFile, toCSV, readFileAsText, roundQty,
} from './utils.js';
import { code128SVG, isInternalBarcode, createCameraScanner } from './barcode.js';

/* ------------------------------------------------------------------ */
/* Inisialisasi & state                                                */
/* ------------------------------------------------------------------ */

const syncMeta = createSyncMetaStore(globalThis.localStorage);
const store = createInventoryStore(globalThis.localStorage, { tracker: syncMeta });

// Setiap perubahan data lokal dijadwalkan untuk dikirim ke cloud (bila sudah masuk akun).
const SYNCED_MUTATORS = [
  'addItem', 'updateItem', 'deleteItem', 'addSupplier', 'updateSupplier', 'deleteSupplier',
  'recordTransaction', 'voidTransaction', 'updateSettings', 'markBackup',
  'importBackup', 'resetDemo', 'clearAll',
];
for (const method of SYNCED_MUTATORS) {
  const original = store[method].bind(store);
  store[method] = (...args) => {
    const result = original(...args);
    sync.notifyLocalChange();
    return result;
  };
}

const ROUTES = {
  dashboard: { title: 'Dashboard', crumb: 'Ringkasan', view: viewDashboard },
  items: { title: 'Barang', crumb: 'Master data', view: viewItems },
  transactions: { title: 'Transaksi', crumb: 'Buku besar', view: viewTransactions },
  reports: { title: 'Laporan', crumb: 'Analitik', view: viewReports },
  suppliers: { title: 'Supplier', crumb: 'Master data', view: viewSuppliers },
  settings: { title: 'Pengaturan', crumb: 'Preferensi', view: viewSettings },
};

const defaultItemsFilter = () => ({ search: '', category: '', status: '', sort: 'name-asc', page: 1 });
const defaultTxFilter = () => ({ search: '', type: '', from: '', to: '', page: 1 });

const ui = {
  route: 'dashboard',
  sidebarOpen: false,
  items: defaultItemsFilter(),
  tx: defaultTxFilter(),
  suppliers: { search: '' },
  report: { preset: '30d', from: '', to: '', onlyMoved: false, deadDays: 30 },
};

let deferredInstallPrompt = null;
let isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
let activeModal = null;
let activeScanner = null;

const COMMON_UNITS = ['pcs', 'dus', 'pack', 'kotak', 'botol', 'lusin', 'rim', 'kg', 'gram', 'liter', 'ml', 'unit', 'box', 'karung', 'sachet', 'lembar', 'set'];
const ADJUST_REASONS = ['Stok opname', 'Barang rusak', 'Barang hilang', 'Kadaluarsa', 'Salah catat', 'Lainnya'];
const EXPENSE_ICON = { success: 'check-circle', error: 'alert-circle', warning: 'alert-triangle', info: 'info' };

let pendingSyncRender = false;

const sync = createSyncController({
  store,
  meta: syncMeta,
  onChange: () => updateSyncUI(),
  onDataApplied: () => {
    if (canAutoRender()) renderApp();
    else pendingSyncRender = true;
    // Data cloud bisa tiba setelah pemeriksaan awal saat aplikasi dibuka;
    // periksa lagi pengingat restok begitu data hasil sinkron diterapkan.
    setTimeout(maybeShowRestockNotice, 900);
  },
});

// Jangan gambar ulang halaman saat pengguna sedang mengetik di kolom isian / filter.
function canAutoRender() {
  const active = document.activeElement;
  if (!active || !active.closest) return true;
  if (!active.closest('#view')) return true;
  return !/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
}

function syncPanelSignature(s) {
  return JSON.stringify([
    Boolean(s.configured), Boolean(s.signedIn), s.state || 'local', s.email || '', s.url || '',
    s.lastSyncAt || '', s.lastError || '', s.lastSummary || null,
  ]);
}

function updateSyncUI() {
  const status = sync.getStatus();
  const badge = document.getElementById('sync-badge');
  if (badge) {
    const info = syncBadgeInfo(status, isOnline);
    badge.className = `sync-badge${info.className ? ` ${info.className}` : ''}`;
    badge.title = info.title || '';
    badge.innerHTML = `<i class="status-dot"></i>${esc(info.text)}`;
  }
  const panel = document.getElementById('sync-panel');
  if (panel) {
    const sig = syncPanelSignature(status);
    if (panel.dataset.sig !== sig) {
      panel.innerHTML = syncPanelHTML(status);
      panel.dataset.sig = sig;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Util UI                                                             */
/* ------------------------------------------------------------------ */

function applyReportPreset(preset) {
  const today = toISODate();
  ui.report.preset = preset;
  if (preset === 'today') { ui.report.from = today; ui.report.to = today; }
  else if (preset === '7d') { ui.report.from = addDays(today, -6); ui.report.to = today; }
  else if (preset === '30d') { ui.report.from = addDays(today, -29); ui.report.to = today; }
  else if (preset === 'month') { ui.report.from = `${today.slice(0, 8)}01`; ui.report.to = today; }
  else if (preset === 'all') { ui.report.from = ''; ui.report.to = ''; }
}

function resetAllFilters() {
  ui.items = defaultItemsFilter();
  ui.tx = defaultTxFilter();
  ui.suppliers = { search: '' };
  ui.report = { preset: '30d', from: '', to: '', onlyMoved: false, deadDays: 30 };
  applyReportPreset('30d');
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function numberOrZero(value) {
  if (value === '' || value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

function restoreFocus(id) {
  if (!id) return;
  const el = document.getElementById(id);
  if (!el) return;
  el.focus({ preventScroll: true });
  try {
    const v = el.value;
    if (typeof el.setSelectionRange === 'function') el.setSelectionRange(v.length, v.length);
  } catch { /* beberapa tipe input tidak mendukung selection */ }
}

// Posisi terakhir pil geser (menu sidebar & preset laporan) agar transisi
// berikutnya meluncur dari posisi lama, bukan muncul mendadak.
const slideMemory = { nav: null, preset: null };

function placeSlidingPill(container, pill, active, key) {
  if (!container || !pill) return;
  if (!active) {
    pill.style.opacity = '0';
    return;
  }
  // Offset relatif terhadap container (tidak terpengaruh transform animasi modal/sidebar).
  const target = {
    x: active.offsetLeft, y: active.offsetTop, w: active.offsetWidth, h: active.offsetHeight,
  };
  if (!target.w || !target.h) return;
  const prev = slideMemory[key];
  const start = prev || target;
  pill.style.transition = 'none';
  pill.style.width = `${start.w}px`;
  pill.style.height = `${start.h}px`;
  pill.style.transform = `translate(${start.x}px, ${start.y}px)`;
  pill.style.opacity = '1';
  void pill.offsetWidth;
  pill.style.transition = '';
  container.classList.add('has-pill');
  const moved = start.x !== target.x || start.y !== target.y || start.w !== target.w || start.h !== target.h;
  if (moved) {
    requestAnimationFrame(() => {
      if (!pill.isConnected) return;
      pill.style.width = `${target.w}px`;
      pill.style.height = `${target.h}px`;
      pill.style.transform = `translate(${target.x}px, ${target.y}px)`;
    });
  }
  slideMemory[key] = target;
}

function toast(message, type = 'success', title = '') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  while (root.children.length >= 3) root.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `
    <span class="toast-icon">${icon(EXPENSE_ICON[type] || 'info', 19)}</span>
    <div class="toast-copy">${title ? `<strong>${esc(title)}</strong>` : ''}<span>${esc(message)}</span></div>
    <button type="button" class="toast-close" aria-label="Tutup notifikasi">${icon('x', 15)}</button>`;
  root.appendChild(el);
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 200);
  };
  el.querySelector('.toast-close').addEventListener('click', remove);
  setTimeout(remove, type === 'error' ? 6500 : 4000);
}

/* ------------------------------------------------------------------ */
/* Modal dasar                                                         */
/* ------------------------------------------------------------------ */

function closeModal(result = false) {
  if (activeModal) activeModal.close(result);
}

function presentModal({
  title, subtitle = '', iconName = 'info', tone = 'forest', size = 'md',
  contentHTML = '', formId = null, formInnerHTML = '', onSubmit = null, initialFocus = null,
}) {
  if (activeScanner) closeScanner();
  if (activeModal) activeModal.close(false);

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  const inner = formId
    ? `<form id="${esc(formId)}" class="modal-form" novalidate>${formInnerHTML}</form>`
    : contentHTML;

  wrap.innerHTML = `
    <div class="modal modal-${esc(size)}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
      <div class="modal-head">
        <div class="modal-head-main">
          ${iconName ? `<span class="modal-icon tone-${esc(tone)}">${icon(iconName, 22)}</span>` : ''}
          <div class="modal-heading">
            <h2 id="modal-title">${esc(title)}</h2>
            ${subtitle ? `<p>${esc(subtitle)}</p>` : ''}
          </div>
        </div>
        <button type="button" class="icon-btn modal-x" data-modal-close aria-label="Tutup dialog">${icon('x', 20)}</button>
      </div>
      ${inner}
    </div>`;

  document.getElementById('modal-root').appendChild(wrap);
  document.body.classList.add('modal-open');

  const modal = wrap.querySelector('.modal');
  const form = wrap.querySelector('form');
  let closed = false;

  const ctl = {
    wrap, modal, form, onClose: null,
    close(result = false) {
      if (closed) return;
      closed = true;
      if (activeModal === ctl) activeModal = null;
      wrap.remove();
      if (!document.querySelector('.modal-backdrop')) document.body.classList.remove('modal-open');
      if (previousFocus && document.contains(previousFocus)) {
        try { previousFocus.focus({ preventScroll: true }); } catch { /* noop */ }
      }
      if (typeof ctl.onClose === 'function') ctl.onClose(result);
    },
  };
  activeModal = ctl;

  wrap.addEventListener('click', (event) => {
    if (event.target.closest('[data-modal-close]')) {
      event.preventDefault();
      ctl.close(false);
    }
  });
  wrap.addEventListener('mousedown', (event) => {
    if (event.target === wrap) ctl.close(false);
  });

  wrap.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusables = [...modal.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((el) => el.offsetParent !== null);
    if (!focusables.length) { event.preventDefault(); return; }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === modal)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  if (form && typeof onSubmit === 'function') {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearFormError(form);
      try {
        await onSubmit(form, ctl);
      } catch (err) {
        setFormError(form, err?.message || 'Terjadi kesalahan. Silakan coba lagi.');
      }
    });
  }

  requestAnimationFrame(() => {
    const target = (initialFocus && modal.querySelector(initialFocus))
      || modal.querySelector('[data-autofocus]')
      || modal.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])')
      || modal;
    try { target.focus({ preventScroll: true }); } catch { /* noop */ }
  });

  return ctl;
}

function clearFormError(form) {
  const box = form.querySelector('.form-error');
  if (box) { box.hidden = true; box.innerHTML = ''; box.classList.remove('is-success'); }
}

function setFormError(form, message) {
  const box = form.querySelector('.form-error');
  if (!box) { toast(message, 'error'); return; }
  box.innerHTML = `${icon('alert-circle', 18)}<span>${esc(message)}</span>`;
  box.hidden = false;
  try { box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* noop */ }
}

function confirmDialog({
  title, messageHTML, confirmLabel = 'Ya, lanjutkan', cancelLabel = 'Batal',
  tone = 'danger', iconName = 'alert-triangle',
}) {
  return new Promise((resolve) => {
    let settled = false;
    const btnClass = tone === 'danger' ? 'btn-danger-solid' : 'btn-primary';
    const ctl = presentModal({
      title,
      iconName,
      tone,
      size: 'sm',
      contentHTML: `<div class="modal-body"><div class="confirm-copy">${messageHTML}</div></div>
        <div class="modal-foot">
          <button type="button" class="btn btn-secondary" data-modal-close>${esc(cancelLabel)}</button>
          <button type="button" class="btn ${btnClass}" id="confirm-action">${esc(confirmLabel)}</button>
        </div>`,
    });
    ctl.onClose = () => {
      if (!settled) { settled = true; resolve(false); }
    };
    ctl.modal.querySelector('#confirm-action').addEventListener('click', () => {
      if (settled) return;
      settled = true;
      ctl.close('confirmed');
      resolve(true);
    });
  });
}

/* ------------------------------------------------------------------ */
/* Pemindai barcode (kamera)                                           */
/* ------------------------------------------------------------------ */

const SCAN_ERROR_COPY = {
  insecure: {
    title: 'Kamera memerlukan koneksi aman',
    text: 'Buka StokFlow melalui alamat https:// (atau localhost saat pengujian), lalu coba scan lagi. Kamera tidak dapat diakses dari http:// biasa.',
  },
  denied: {
    title: 'Izin kamera ditolak',
    text: 'Izinkan akses kamera untuk situs ini melalui pengaturan browser (ikon gembok di address bar), lalu muat ulang halaman dan coba lagi.',
  },
  notfound: {
    title: 'Kamera tidak ditemukan',
    text: 'Perangkat ini tidak memiliki kamera yang dapat digunakan. Ketik barcode secara manual di kolom scan.',
  },
  busy: {
    title: 'Kamera sedang dipakai',
    text: 'Tutup aplikasi atau tab lain yang menggunakan kamera, lalu coba lagi.',
  },
  lib: {
    title: 'Pemindai gagal dimuat',
    text: 'Pustaka pemindai barcode tidak dapat dimuat. Pastikan aplikasi pernah dibuka saat online agar tersimpan di cache, lalu muat ulang halaman.',
  },
  unknown: {
    title: 'Kamera tidak dapat dibuka',
    text: 'Terjadi kendala saat mengakses kamera. Coba muat ulang halaman atau ketik barcode secara manual.',
  },
};

function closeScanner() {
  const scanner = activeScanner;
  activeScanner = null;
  if (!scanner) return;
  scanner.closed = true;
  try { scanner.stop?.(); } catch { /* noop */ }
  try { scanner.wrap.remove(); } catch { /* noop */ }
  document.body.classList.remove('scanner-open');
  try { scanner.onClose?.(); } catch { /* noop */ }
}

function openScannerModal({ onDetected, onClose = null, title = 'Scan Barcode', hint = '' } = {}) {
  if (activeScanner) closeScanner();
  const wrap = document.createElement('div');
  wrap.className = 'scanner-overlay';
  wrap.innerHTML = `
    <div class="scanner-panel" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="scanner-head">
        <div class="scanner-head-main">
          <span class="scanner-head-icon">${icon('camera', 19)}</span>
          <div>
            <h3>${esc(title)}</h3>
            <p id="scanner-status">Menyiapkan kamera…</p>
          </div>
        </div>
        <button type="button" class="icon-btn scanner-x" id="scanner-close" aria-label="Tutup pemindai">${icon('x', 20)}</button>
      </div>
      <div class="scanner-stage" id="scanner-stage">
        <video id="scanner-video" class="scanner-video" playsinline muted autoplay></video>
        <div class="scanner-frame" id="scanner-frame" hidden></div>
        <div class="scanner-msg" id="scanner-msg">${icon('camera', 26)}<span>Meminta izin kamera…</span></div>
      </div>
      <div class="scanner-foot">
        <p class="scanner-tip">${esc(hint || 'Dekatkan kamera 10–20 cm dari barcode dan pastikan pencahayaan cukup.')}</p>
        <button type="button" class="btn btn-scanner-ghost btn-sm" id="scanner-torch" aria-pressed="false" hidden>${icon('zap', 15)}<span>Lampu</span></button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('scanner-open');

  const video = wrap.querySelector('#scanner-video');
  const frame = wrap.querySelector('#scanner-frame');
  const msg = wrap.querySelector('#scanner-msg');
  const status = wrap.querySelector('#scanner-status');
  const torchBtn = wrap.querySelector('#scanner-torch');
  const stage = wrap.querySelector('#scanner-stage');

  const scanner = { wrap, stop: null, closed: false, onClose, toggleTorch: null };
  activeScanner = scanner;

  wrap.addEventListener('click', (event) => {
    if (event.target === wrap || event.target.closest('#scanner-close')) { closeScanner(); return; }
    if (event.target.closest('#scanner-torch')) {
      event.preventDefault();
      if (typeof scanner.toggleTorch !== 'function') return;
      scanner.toggleTorch().then((on) => {
        torchBtn.classList.toggle('is-active', Boolean(on));
        torchBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      }).catch(() => {});
    }
  });

  function showError(err) {
    if (scanner.closed) return;
    const code = err?.code && SCAN_ERROR_COPY[err.code] ? err.code : 'unknown';
    const copy = SCAN_ERROR_COPY[code];
    video.hidden = true;
    frame.hidden = true;
    torchBtn.hidden = true;
    stage.classList.add('has-error');
    status.textContent = 'Kamera tidak aktif';
    msg.hidden = false;
    msg.innerHTML = `${icon(code === 'insecure' ? 'shield' : 'alert-triangle', 26)}<strong>${esc(copy.title)}</strong><span>${esc(copy.text)}${code === 'unknown' && err?.message ? ` (${esc(err.message)})` : ''}</span>`;
  }

  createCameraScanner({
    video,
    onDetected: (code) => {
      if (scanner.closed) return;
      const value = String(code || '').trim();
      closeScanner();
      if (!value) return;
      try { onDetected?.(value); } catch (err) { toast(err?.message || 'Gagal memproses hasil scan.', 'error'); }
    },
    onStatus: (text) => {
      if (scanner.closed) return;
      status.textContent = text || 'Arahkan kamera ke barcode barang.';
      msg.hidden = true;
      frame.hidden = false;
    },
    onTorch: ({ supported, toggle }) => {
      if (scanner.closed || !supported) return;
      scanner.toggleTorch = toggle;
      torchBtn.hidden = false;
    },
  }).then((handle) => {
    if (scanner.closed) { try { handle.stop(); } catch { /* noop */ } return; }
    scanner.stop = handle.stop;
  }).catch((err) => {
    showError(err);
  });
}

/* ------------------------------------------------------------------ */
/* Label barcode (Code128)                                             */
/* ------------------------------------------------------------------ */

const LABELS_PER_PAGE = 24;

function labelHTML(item, storeName, includePrice) {
  const showPrice = includePrice && Number(item.price) > 0;
  return `<div class="label">
    <div class="label-head">
      <span class="label-store">${esc(storeName || 'StokFlow')}</span>
      ${showPrice ? `<span class="label-price">${esc(formatCurrency(item.price))}</span>` : ''}
    </div>
    <div class="label-name">${esc(item.name)}</div>
    <div class="label-barcode">${code128SVG(item.barcode, { height: 40, quiet: 10, className: 'label-barcode-svg', label: `Barcode ${item.barcode}` })}</div>
    <div class="label-digits">${esc(item.barcode)}</div>
  </div>`;
}

function cleanupLabelPrint() {
  document.body.classList.remove('printing-labels');
  const rootEl = document.getElementById('print-root');
  if (rootEl) rootEl.innerHTML = '';
}

function printLabelSheet(entries, includePrice) {
  const state = store.getState();
  const rootEl = document.getElementById('print-root');
  if (!rootEl) { toast('Area cetak tidak tersedia. Muat ulang halaman lalu coba lagi.', 'error'); return false; }
  const labels = [];
  for (const { item, copies } of entries) {
    for (let i = 0; i < copies; i += 1) labels.push(labelHTML(item, state.settings.businessName, includePrice));
  }
  if (!labels.length) { toast('Pilih minimal satu barang untuk dicetak.', 'warning'); return false; }
  rootEl.innerHTML = `<div class="label-sheet">${labels.join('')}</div>`;
  document.body.classList.add('printing-labels');
  window.addEventListener('afterprint', cleanupLabelPrint, { once: true });
  window.print();
  return true;
}

function openLabelModal(itemIds = null, { single = false } = {}) {
  const state = store.getState();
  const items = [...state.items].sort((a, b) => a.name.localeCompare(b.name, 'id'));
  if (!items.length) { toast('Belum ada barang untuk dicetak labelnya.', 'warning'); return; }
  const presetIds = new Set(Array.isArray(itemIds) ? itemIds : []);
  const isSingle = Boolean(single) && presetIds.size === 1;
  const singleItem = isSingle ? items.find((it) => presetIds.has(it.id)) : null;
  if (isSingle && !singleItem) { toast('Barang tidak ditemukan.', 'error'); return; }

  const itemById = new Map(items.map((it) => [it.id, it]));

  const singleBody = `
    <div class="modal-body label-modal-body">
      <div class="label-preview-wrap">
        <span class="eyebrow-sm">Pratinjau label</span>
        <div class="label-preview" id="label-preview"></div>
      </div>
      <div class="label-options">
        <div class="field">
          <label for="label-copies">Jumlah label</label>
          <input id="label-copies" type="number" min="1" max="99" step="1" inputmode="numeric" value="1">
          <small class="field-hint">Maksimal 99 lembar per barang dalam sekali cetak.</small>
        </div>
        <label class="check-card" for="label-include-price">
          <input id="label-include-price" type="checkbox">
          <span><strong>Sertakan harga jual</strong><small>Tampilkan harga jual di pojok kanan atas label.</small></span>
        </label>
      </div>
      <div class="info-banner">${icon('info', 18)}<p>Label dicetak sebagai Code128 pada kertas A4 (grid 3 kolom × 8 baris, ±62 × 32,5 mm per label). Atur skala cetak ke <strong>100%</strong> atau ukuran sebenarnya agar pas dengan kertas stiker.</p></div>
    </div>
    <div class="modal-foot modal-foot-split">
      <span class="label-foot-summary" id="label-summary"></span>
      <div class="foot-actions">
        <button type="button" class="btn btn-secondary" data-modal-close>Batal</button>
        <button type="button" class="btn btn-primary" id="label-print">${icon('printer', 16)}Cetak Label</button>
      </div>
    </div>`;

  const bulkBody = `
    <div class="modal-body label-modal-body">
      <div class="label-bulk-toolbar">
        <label class="label-search" for="label-search">${icon('search', 16)}<input id="label-search" type="search" placeholder="Cari nama, kode, atau barcode..." autocomplete="off"></label>
        <div class="label-bulk-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="label-select-all">Pilih semua</button>
          <button type="button" class="btn btn-ghost btn-sm" id="label-select-none">Kosongkan</button>
        </div>
      </div>
      <div class="label-pick-list" id="label-pick-list">
        ${items.map((it) => {
          const hay = `${it.name} ${it.code} ${it.barcode}`.toLowerCase();
          return `<div class="label-pick" data-id="${esc(it.id)}" data-search="${esc(hay)}">
            <label class="label-pick-check">
              <input type="checkbox" class="label-pick-cb" value="${esc(it.id)}" checked>
              <span class="label-pick-main">
                <strong>${esc(it.name)}</strong>
                <small><span class="mono">${esc(it.barcode)}</span> • ${esc(it.code)} • stok ${formatQty(it.stock)} ${esc(it.unit)}</small>
              </span>
            </label>
            <label class="label-pick-copies">
              <span>Jumlah</span>
              <input type="number" class="label-copies" min="0" max="99" step="1" inputmode="numeric" value="1" aria-label="Jumlah label ${esc(it.name)}">
            </label>
          </div>`;
        }).join('')}
      </div>
      <p class="label-empty" id="label-empty" hidden>Tidak ada barang yang cocok dengan pencarian.</p>
      <div class="label-bulk-foot">
        <label class="label-inline-check" for="label-include-price">
          <input id="label-include-price" type="checkbox">
          <span>Sertakan harga jual</span>
        </label>
        <div class="label-preview-inline">
          <span class="eyebrow-sm">Pratinjau</span>
          <div class="label-preview label-preview-sm" id="label-preview"></div>
        </div>
      </div>
      <div class="info-banner">${icon('info', 18)}<p>Satu halaman A4 memuat hingga 24 label (3 kolom × 8 baris). Atur skala cetak ke <strong>100%</strong> atau ukuran sebenarnya agar pas dengan kertas stiker.</p></div>
    </div>
    <div class="modal-foot modal-foot-split">
      <span class="label-foot-summary" id="label-summary"></span>
      <div class="foot-actions">
        <button type="button" class="btn btn-secondary" data-modal-close>Batal</button>
        <button type="button" class="btn btn-primary" id="label-print">${icon('printer', 16)}Cetak Label</button>
      </div>
    </div>`;

  const ctl = presentModal({
    title: 'Cetak Label Barcode',
    subtitle: isSingle
      ? `${singleItem.name} • ${singleItem.barcode}`
      : 'Pilih barang dan jumlah label yang ingin dicetak. Label memakai barcode Code128.',
    iconName: 'printer',
    tone: 'forest',
    size: 'lg',
    contentHTML: isSingle ? singleBody : bulkBody,
    initialFocus: isSingle ? '#label-copies' : null,
  });

  const modal = ctl.modal;
  const previewEl = modal.querySelector('#label-preview');
  const priceCb = modal.querySelector('#label-include-price');
  const summaryEl = modal.querySelector('#label-summary');
  const listEl = modal.querySelector('#label-pick-list');
  const searchEl = modal.querySelector('#label-search');
  const emptyEl = modal.querySelector('#label-empty');

  const clampCopies = (raw) => {
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(99, n);
  };

  const pickedRows = () => (isSingle ? [] : [...listEl.querySelectorAll('.label-pick')].filter((row) => row.querySelector('.label-pick-cb').checked));

  const firstPreviewItem = () => {
    if (isSingle) return singleItem;
    const row = pickedRows()[0] || listEl.querySelector('.label-pick:not([hidden])');
    return row ? itemById.get(row.dataset.id) || null : null;
  };

  const collectEntries = () => {
    if (isSingle) {
      const copies = clampCopies(modal.querySelector('#label-copies')?.value);
      return copies > 0 ? [{ item: singleItem, copies }] : [];
    }
    return pickedRows()
      .map((row) => ({ item: itemById.get(row.dataset.id), copies: clampCopies(row.querySelector('.label-copies').value) }))
      .filter((entry) => entry.item && entry.copies > 0);
  };

  const setSummary = (text, isError = false) => {
    summaryEl.textContent = text;
    summaryEl.classList.toggle('is-error', isError);
  };

  const refresh = () => {
    const entries = collectEntries();
    const total = entries.reduce((sum, e) => sum + e.copies, 0);
    const previewItem = firstPreviewItem();
    if (previewEl) {
      previewEl.innerHTML = previewItem
        ? labelHTML(previewItem, state.settings.businessName, priceCb.checked)
        : `<div class="label-preview-empty">${icon('tag', 20)}<span>Pilih barang untuk melihat pratinjau label.</span></div>`;
    }
    if (total > 0) {
      const pages = Math.ceil(total / LABELS_PER_PAGE);
      setSummary(`${total} label • ${pages} halaman A4`);
    } else if (isSingle) {
      setSummary('Isi jumlah label minimal 1.', true);
    } else {
      setSummary('Belum ada label yang dipilih.', true);
    }
  };

  modal.addEventListener('input', (event) => {
    if (event.target === searchEl) {
      const q = searchEl.value.trim().toLowerCase();
      let visible = 0;
      listEl.querySelectorAll('.label-pick').forEach((row) => {
        const match = !q || row.dataset.search.includes(q);
        row.hidden = !match;
        if (!match) row.querySelector('.label-pick-cb').checked = false; // yang tersembunyi tidak ikut tercetak
        if (match) visible += 1;
      });
      emptyEl.hidden = visible > 0;
      refresh();
      return;
    }
    refresh();
  });
  modal.addEventListener('change', () => refresh());

  if (!isSingle) {
    modal.querySelector('#label-select-all').addEventListener('click', () => {
      listEl.querySelectorAll('.label-pick:not([hidden])').forEach((row) => {
        row.querySelector('.label-pick-cb').checked = true;
        const copies = row.querySelector('.label-copies');
        if (!(Number(copies.value) > 0)) copies.value = '1';
      });
      refresh();
    });
    modal.querySelector('#label-select-none').addEventListener('click', () => {
      listEl.querySelectorAll('.label-pick-cb').forEach((cb) => { cb.checked = false; });
      refresh();
    });
  }

  modal.querySelector('#label-print').addEventListener('click', () => {
    const entries = collectEntries();
    const total = entries.reduce((sum, e) => sum + e.copies, 0);
    if (!total) {
      setSummary(isSingle ? 'Isi jumlah label minimal 1.' : 'Pilih minimal satu barang dan isi jumlah label minimal 1.', true);
      return;
    }
    const ok = printLabelSheet(entries, priceCb.checked);
    if (ok) toast(`${total} label disiapkan untuk dicetak.`, 'info', 'Cetak Label');
  });

  refresh();
}

/* ------------------------------------------------------------------ */
/* Sidebar, topbar, router                                             */
/* ------------------------------------------------------------------ */

function renderSidebar(state) {
  const root = document.getElementById('sidebar-root');
  if (!root) return;
  const { items, transactions, settings } = state;
  const alerts = items.filter((i) => i.stock <= i.minStock).length;
  const safePct = items.length ? Math.round(((items.length - alerts) / items.length) * 100) : 0;
  const activeTxCount = transactions.filter((tx) => !tx.voided).length;
  const lowCount = items.filter((i) => i.stock > 0 && i.stock <= i.minStock).length;
  const outCount = items.filter((i) => i.stock <= 0).length;
  const backupDue = !store.isPristineSeed() && backupStatusInfo(settings).overdue;

  const navLink = (route, iconName, label, badge = '', dot = false) => {
    const active = ui.route === route;
    return `<a class="nav-link${active ? ' is-active' : ''}" href="#/${route}" ${active ? 'aria-current="page"' : ''}>
      ${icon(iconName, 19)}<span>${label}</span>${badge !== '' ? `<span class="nav-badge">${badge}</span>` : ''}${dot ? '<span class="nav-dot" title="Backup data belum dilakukan" aria-label="Pengingat backup"></span>' : ''}
    </a>`;
  };

  root.innerHTML = `
    <aside class="sidebar" id="sidebar" aria-label="Navigasi utama">
      <div class="sidebar-top">
        <div class="sidebar-brand">
          <a href="#/dashboard" class="brand" aria-label="StokFlow, kembali ke dashboard">
            <span class="brand-mark">${icon('package', 22)}</span>
            <span class="brand-text"><strong>StokFlow</strong><small>Inventory Manager</small></span>
          </a>
          <button type="button" class="icon-btn sidebar-close" data-action="close-sidebar" aria-label="Tutup menu">${icon('x', 20)}</button>
        </div>

        <nav class="sidebar-nav">
          <span class="nav-indicator" aria-hidden="true"></span>
          <p class="nav-label">Utama</p>
          ${navLink('dashboard', 'dashboard', 'Dashboard')}
          ${navLink('items', 'package', 'Barang')}
          ${navLink('transactions', 'transactions', 'Transaksi', activeTxCount ? String(activeTxCount) : '')}
          <p class="nav-label nav-label-gap">Analitik & data</p>
          ${navLink('reports', 'chart', 'Laporan')}
          ${navLink('suppliers', 'truck', 'Supplier')}
          ${navLink('settings', 'settings', 'Pengaturan', '', backupDue)}
        </nav>
      </div>

      <div class="sidebar-bottom">
        <div class="health-card">
          <div class="health-head"><span class="health-icon">${icon('shield', 16)}</span><span>Kesehatan stok</span></div>
          <div class="health-value">
            <strong>${items.length ? `${safePct}%` : '—'}</strong>
            <span>${items.length ? `${items.length - alerts} dari ${items.length} barang aman` : 'Belum ada barang tercatat'}</span>
          </div>
          <div class="health-bar" role="presentation"><span style="width:${safePct}%"></span></div>
          ${alerts > 0
            ? `<a class="health-link" href="#/items?status=alert">${outCount} habis, ${lowCount} menipis ${icon('arrow-right', 14)}</a>`
            : `<span class="health-ok">${icon('check-circle', 14)}${items.length ? 'Semua stok aman' : 'Mulai tambahkan barang'}</span>`}
        </div>
        <div class="sidebar-meta">
          <span>StokFlow v1.0.0</span><i></i><span>${isOnline ? 'Siap offline' : 'Mode offline'}</span>
        </div>
      </div>
    </aside>`;

  const nav = root.querySelector('.sidebar-nav');
  if (nav) {
    placeSlidingPill(nav, nav.querySelector('.nav-indicator'), nav.querySelector('.nav-link.is-active'), 'nav');
  }
}

function renderTopbar(routeChanged = false) {
  const root = document.getElementById('topbar-root');
  if (!root) return;
  const cfg = ROUTES[ui.route] || ROUTES.dashboard;
  const badge = syncBadgeInfo(sync.getStatus(), isOnline);
  root.innerHTML = `
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="icon-btn menu-btn" data-action="open-sidebar" aria-label="Buka menu navigasi">${icon('menu', 21)}</button>
        <div class="topbar-crumb${routeChanged ? ' is-swapping' : ''}"><span>${esc(cfg.crumb)}</span>${icon('chevron-right', 13)}<strong>${esc(cfg.title)}</strong></div>
      </div>
      <div class="topbar-right">
        <span id="sync-badge" class="sync-badge${badge.className ? ` ${badge.className}` : ''}" title="${esc(badge.title)}"><i class="status-dot"></i>${esc(badge.text)}</span>
        <button type="button" class="btn btn-secondary btn-sm topbar-install" data-action="install-app" ${deferredInstallPrompt ? '' : 'hidden'}>${icon('download', 16)}<span>Install App</span></button>
        <button type="button" class="btn btn-primary btn-sm topbar-action topbar-add" data-action="open-tx-picker" title="Catat barang masuk atau keluar" aria-label="Catat barang masuk atau keluar">${icon('plus', 16)}<span>Catat</span></button>
      </div>
    </header>`;
}

// reason: 'route' (pindah menu), 'filter' (ganti filter/preset/halaman), 'update' (data berubah).
function renderApp(reason = 'update') {
  const state = store.getState();
  renderSidebar(state);
  renderTopbar(reason === 'route');
  const cfg = ROUTES[ui.route] || ROUTES.dashboard;
  const view = document.getElementById('view');
  const syncStatus = sync.getStatus();
  if (view) {
    view.innerHTML = cfg.view({
      state, ui, ctx: { installed: isStandalone(), online: isOnline, sync: syncStatus, pristine: store.isPristineSeed() },
    });
    view.classList.toggle('view-enter', reason === 'route');
    view.classList.toggle('view-filter', reason === 'filter');
    view.classList.toggle('view-update', reason !== 'route' && reason !== 'filter');
    if (ui.route === 'reports') {
      if (reason === 'route') slideMemory.preset = null;
      const group = view.querySelector('.preset-group');
      if (group) placeSlidingPill(group, group.querySelector('.preset-pill'), group.querySelector('.preset-btn.is-active'), 'preset');
    }
  }
  const panel = document.getElementById('sync-panel');
  if (panel) panel.dataset.sig = syncPanelSignature(syncStatus);
  document.title = `${cfg.title} • StokFlow`;
  document.body.classList.toggle('sidebar-open', ui.sidebarOpen);
  pendingSyncRender = false;
  updateSyncUI();
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  return {
    route: ROUTES[pathPart] ? pathPart : 'dashboard',
    hasRoute: Boolean(ROUTES[pathPart]),
    params: new URLSearchParams(queryPart),
  };
}

function handleRouteChange() {
  const { route, hasRoute, params } = parseRoute();
  if (!hasRoute) history.replaceState(null, '', '#/dashboard');
  ui.route = route;
  ui.sidebarOpen = false;

  if (route === 'items') {
    ui.items = defaultItemsFilter();
    if (params.has('status')) ui.items.status = params.get('status') || '';
    if (params.has('category')) ui.items.category = params.get('category') || '';
    if (params.has('search')) ui.items.search = params.get('search') || '';
  } else if (route === 'transactions') {
    ui.tx = defaultTxFilter();
    if (params.has('type')) ui.tx.type = params.get('type') || '';
  } else if (route === 'suppliers') {
    ui.suppliers = { search: params.get('search') || '' };
  } else if (route === 'reports') {
    applyReportPreset(params.get('preset') || '30d');
  }

  const quickNew = route === 'transactions' ? params.get('new') : '';
  if (quickNew) history.replaceState(null, '', '#/transactions');

  renderApp('route');
  window.scrollTo({ top: 0, behavior: 'auto' });

  if (quickNew && ['in', 'out', 'adjust'].includes(quickNew)) {
    setTimeout(() => openTransactionModal(quickNew), 60);
  }
}

/* ------------------------------------------------------------------ */
/* Barang: tambah, edit, detail, hapus                                 */
/* ------------------------------------------------------------------ */

function openItemModal(itemId = null, options = {}) {
  const state = store.getState();
  const editing = itemId ? state.items.find((it) => it.id === itemId) : null;
  if (itemId && !editing) { toast('Barang tidak ditemukan. Mungkin sudah dihapus.', 'error'); return; }

  const currentYear = new Date().getFullYear();
  const categories = [...new Set(state.items.map((it) => it.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'id'));
  const units = [...new Set([...COMMON_UNITS, ...state.items.map((it) => it.unit).filter(Boolean)])];
  const codeValue = editing ? editing.code : store.nextItemCode();
  const yearValue = editing ? (editing.purchaseYear || currentYear) : currentYear;
  const quickCtx = options.quickAddContext || null;

  let barcodeValue = '';
  if (editing) barcodeValue = editing.barcode;
  else if (options.prefillBarcode) barcodeValue = options.prefillBarcode;
  else {
    try { barcodeValue = store.nextInternalBarcode(); } catch { barcodeValue = ''; }
  }

  const quickBanner = quickCtx
    ? `<div class="info-banner scan-quick-banner">${icon('barcode', 18)}<p>Barcode <strong class="mono">${esc(options.prefillBarcode || '')}</strong> belum terdaftar. Simpan sebagai barang baru, lalu pencatatan ${quickCtx.type === 'out' ? 'barang keluar' : 'barang masuk'} akan dilanjutkan otomatis.</p></div>`
    : '';

  const formInnerHTML = `
    <div class="form-error" role="alert" hidden></div>
    <div class="modal-body">
      ${quickBanner}
      <div class="form-grid form-grid-4">
        <div class="field span-2">
          <label for="item-code">Kode barang <span class="req">*</span></label>
          <input id="item-code" name="code" type="text" maxlength="30" value="${esc(codeValue)}" required autocomplete="off" spellcheck="false">
        </div>
        <div class="field span-2">
          <label for="item-category">Kategori <span class="req">*</span></label>
          <input id="item-category" name="category" type="text" list="category-options" maxlength="40" value="${esc(editing?.category || '')}" placeholder="Contoh: Minuman" required autocomplete="off">
          <datalist id="category-options">${categories.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>
        </div>
        <div class="field span-4">
          <label for="item-name">Nama barang <span class="req">*</span></label>
          <input id="item-name" name="name" type="text" maxlength="80" value="${esc(editing?.name || '')}" placeholder="Contoh: Kopi Gayo 200g" required autocomplete="off" data-autofocus>
        </div>
        <div class="field span-2">
          <label for="item-barcode">Barcode <span class="req">*</span></label>
          <div class="barcode-field-row">
            <input id="item-barcode" name="barcode" type="text" maxlength="48" value="${esc(barcodeValue)}" placeholder="Scan atau ketik barcode" required autocomplete="off" autocapitalize="off" spellcheck="false">
            <button type="button" class="btn btn-secondary btn-sm barcode-field-btn" id="item-barcode-scan" title="Scan barcode dengan kamera">${icon('camera', 16)}<span>Scan</span></button>
            <button type="button" class="btn btn-secondary btn-sm barcode-field-btn" id="item-barcode-auto" title="Buat barcode internal EAN-13 otomatis">${icon('sparkles', 15)}<span>Otomatis</span></button>
          </div>
          <small class="field-hint" id="item-barcode-hint" aria-live="polite"></small>
        </div>
        ${editing
          ? `<div class="field span-2">
              <label>Stok saat ini</label>
              <div class="readonly-box"><strong>${formatQty(editing.stock)} ${esc(editing.unit)}</strong><span>Ubah lewat transaksi Penyesuaian.</span></div>
            </div>`
          : `<div class="field span-2">
              <label for="item-initial">Stok awal</label>
              <input id="item-initial" name="initialStock" type="number" min="0" step="any" inputmode="decimal" value="0">
              <small class="field-hint">Akan dicatat sebagai transaksi saldo awal.</small>
            </div>`}
        <div class="field span-1">
          <label for="item-unit">Satuan <span class="req">*</span></label>
          <input id="item-unit" name="unit" type="text" list="unit-options" maxlength="20" value="${esc(editing?.unit || '')}" placeholder="pcs, dus, kg..." required autocomplete="off">
          <datalist id="unit-options">${units.map((u) => `<option value="${esc(u)}"></option>`).join('')}</datalist>
        </div>
        <div class="field span-1">
          <label for="item-year">Tahun pengadaan <span class="req">*</span></label>
          <input id="item-year" name="purchaseYear" type="number" min="1990" max="${currentYear}" step="1" inputmode="numeric" value="${esc(yearValue)}" required>
        </div>
        <div class="field span-1">
          <label for="item-min">Stok minimum</label>
          <input id="item-min" name="minStock" type="number" min="0" step="any" inputmode="decimal" value="${esc(editing ? editing.minStock : 5)}">
        </div>
        <div class="field span-1">
          <label for="item-location">Lokasi rak / gudang</label>
          <input id="item-location" name="location" type="text" maxlength="60" value="${esc(editing?.location || '')}" placeholder="Contoh: Rak A-1" autocomplete="off">
        </div>
        <div class="field span-1">
          <label for="item-cost">Harga beli (Rp)</label>
          <input id="item-cost" name="cost" type="number" min="0" step="any" inputmode="decimal" value="${esc(editing ? editing.cost : '')}" placeholder="0">
        </div>
        <div class="field span-1">
          <label for="item-price">Harga jual (Rp)</label>
          <input id="item-price" name="price" type="number" min="0" step="any" inputmode="decimal" value="${esc(editing ? editing.price : '')}" placeholder="0">
        </div>
        <div class="field span-2">
          <label for="item-notes">Catatan</label>
          <textarea id="item-notes" name="notes" rows="2" maxlength="400" placeholder="Informasi tambahan tentang barang (opsional)">${esc(editing?.notes || '')}</textarea>
        </div>
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-secondary" data-modal-close>Batal</button>
      <button type="submit" class="btn btn-primary">${icon(editing ? 'check' : 'plus', 17)}${editing ? 'Simpan Perubahan' : 'Tambah Barang'}</button>
    </div>`;

  const ctl = presentModal({
    title: editing ? 'Edit Barang' : 'Tambah Barang',
    subtitle: editing
      ? 'Perbarui informasi barang. Stok hanya berubah melalui transaksi.'
      : quickCtx
        ? 'Barang baru dari hasil scan. Lengkapi datanya, lalu lanjutkan mencatat barang masuk.'
        : 'Lengkapi data barang baru beserta barcode, stok awal, dan tahun pengadaannya.',
    iconName: editing ? 'edit' : 'package',
    tone: 'mint',
    size: 'lg',
    formId: 'item-form',
    formInnerHTML,
    initialFocus: '#item-name',
    onSubmit: async (form, modalCtl) => {
      const fd = new FormData(form);
      const payload = {
        code: String(fd.get('code') || ''),
        barcode: String(fd.get('barcode') || ''),
        name: String(fd.get('name') || ''),
        category: String(fd.get('category') || ''),
        unit: String(fd.get('unit') || ''),
        purchaseYear: fd.get('purchaseYear') === '' ? '' : Number(fd.get('purchaseYear')),
        minStock: numberOrZero(fd.get('minStock')),
        cost: numberOrZero(fd.get('cost')),
        price: numberOrZero(fd.get('price')),
        location: String(fd.get('location') || ''),
        notes: String(fd.get('notes') || ''),
      };
      if (editing) {
        const updated = store.updateItem(editing.id, payload);
        modalCtl.close();
        renderApp();
        toast(`"${updated.name}" berhasil diperbarui.`, 'success');
      } else {
        const initial = numberOrZero(fd.get('initialStock'));
        const item = store.addItem(payload, initial);
        modalCtl.close();
        renderApp();
        toast(
          initial > 0
            ? `"${item.name}" ditambahkan dengan stok awal ${formatQty(initial)} ${item.unit}. Barcode: ${item.barcode}.`
            : `"${item.name}" berhasil ditambahkan. Barcode: ${item.barcode}.`,
          'success',
        );
        if (quickCtx) {
          openTransactionModal(quickCtx.type, item.id, {
            carry: quickCtx.carry,
            keepOpen: true,
            focus: '#tx-qty',
            notice: `"${item.name}" tersimpan dengan barcode ${item.barcode}. Masukkan jumlah barang masuk untuk melanjutkan.`,
          });
        }
      }
    },
  });

  const form = ctl.form;
  const barcodeInput = form.querySelector('#item-barcode');
  const barcodeHintEl = form.querySelector('#item-barcode-hint');

  const updateBarcodeHint = () => {
    const value = barcodeInput.value.trim();
    let text;
    let isError = false;
    if (!value) {
      text = 'Kosongkan seperti ini agar barcode internal (EAN-13) dibuat otomatis saat disimpan.';
    } else if (value.length > 48 || !/^[\x21-\x7E]+$/.test(value)) {
      text = 'Barcode hanya boleh huruf, angka, dan simbol tanpa spasi (maks. 48 karakter).';
      isError = true;
    } else {
      let owner = null;
      try { owner = store.findByBarcode(value); } catch { owner = null; }
      if (owner && owner.id !== editing?.id) {
        text = `Barcode sudah dipakai oleh ${owner.name}. Gunakan barcode lain.`;
        isError = true;
      } else if (isInternalBarcode(value)) {
        text = 'Barcode internal StokFlow (EAN-13). Unik dan siap dicetak.';
      } else {
        text = 'Barcode pabrik/manual. Unik dan akan dicetak sebagai Code128.';
      }
    }
    barcodeHintEl.textContent = text;
    barcodeHintEl.classList.toggle('is-error', isError);
  };

  barcodeInput.addEventListener('input', updateBarcodeHint);
  form.querySelector('#item-barcode-auto').addEventListener('click', () => {
    try { barcodeInput.value = store.nextInternalBarcode(); } catch { /* noop */ }
    updateBarcodeHint();
    barcodeInput.focus();
  });
  form.querySelector('#item-barcode-scan').addEventListener('click', () => {
    openScannerModal({
      title: 'Scan Barcode Barang',
      hint: 'Arahkan kamera ke barcode pada kemasan. Hasil scan langsung mengisi kolom barcode.',
      onDetected: (code) => {
        barcodeInput.value = code;
        updateBarcodeHint();
        barcodeInput.focus();
      },
    });
  });
  updateBarcodeHint();
}

function openItemDetail(itemId) {
  const state = store.getState();
  const item = state.items.find((it) => it.id === itemId);
  if (!item) { toast('Barang tidak ditemukan. Mungkin sudah dihapus.', 'error'); return; }
  const allTx = state.transactions
    .filter((tx) => tx.itemId === item.id)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  const shown = allTx.slice(0, 6);
  const metaIcon = { in: ['arrow-down-left', 'success'], out: ['arrow-up-right', 'warning'], adjust: ['sliders', 'info'], initial: ['archive', 'slate'] };
  const updatedDate = new Date(item.updatedAt);
  const updatedLabel = `${formatDate(toISODate(updatedDate), { longMonth: true })}, ${formatTime(item.updatedAt)}`;

  const historyHTML = shown.length === 0
    ? `<div class="mini-empty">${icon('transactions', 20)}<span>Belum ada mutasi stok untuk barang ini.</span></div>`
    : `<div class="table-wrap detail-history">
        <table class="data-table compact-table">
          <thead><tr><th>Tanggal</th><th>Jenis</th><th class="num">Qty</th><th>Stok</th><th>Pihak</th></tr></thead>
          <tbody>
            ${shown.map((tx) => {
              const [ic, tone] = metaIcon[tx.type] || metaIcon.adjust;
              const signed = tx.type === 'out' ? `-${formatQty(tx.qty)}` : tx.type === 'adjust' ? formatSignedQty(tx.qty) : `+${formatQty(tx.qty)}`;
              const qtyCls = tx.type === 'out' || (tx.type === 'adjust' && tx.qty < 0) ? 'qty-out' : 'qty-in';
              const party = tx.type === 'in' || tx.type === 'initial' ? (tx.supplierName || '—') : tx.type === 'out' ? (tx.party || '—') : (tx.reason || 'Penyesuaian');
              return `<tr class="${tx.voided ? 'is-void' : ''}">
                <td>${esc(formatDate(tx.date, { year: false }))}${tx.voided ? ' <span class="badge badge-danger badge-xs">Batal</span>' : ''}</td>
                <td><span class="badge badge-${tone} badge-tx">${icon(ic, 12)}${esc(TX_LABEL[tx.type])}</span></td>
                <td class="num"><span class="qty ${qtyCls}">${signed} ${esc(tx.unit)}</span></td>
                <td class="nowrap"><span class="stock-flow">${formatQty(tx.before)} ${icon('arrow-right', 12)} <strong>${formatQty(tx.after)}</strong></span></td>
                <td>${esc(party)}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;

  const contentHTML = `
    <div class="modal-body detail-body">
      <div class="detail-hero">
        <div class="detail-item-head">
          <span class="avatar avatar-lg tone-${categoryTone(item.category)}">${esc(initials(item.name))}</span>
          <div class="row-main">
            <h3>${esc(item.name)}</h3>
            <span class="row-sub"><span class="mono">${esc(item.code)}</span> • ${esc(item.category)}</span>
          </div>
          <div class="detail-badges">${statusBadgeFor(item)}</div>
        </div>
        <div class="detail-stock-grid">
          <div class="detail-stock-main">
            <span>Stok tersedia</span>
            <strong>${formatQty(item.stock)} <small>${esc(item.unit)}</small></strong>
            <small>Min. ${formatQty(item.minStock)} ${esc(item.unit)}</small>
          </div>
          <div><span>Harga beli</span><strong>${esc(formatCurrency(item.cost))}</strong></div>
          <div><span>Harga jual</span><strong>${esc(formatCurrency(item.price))}</strong></div>
          <div><span>Nilai stok</span><strong>${esc(formatCurrency(item.stock * item.cost))}</strong></div>
        </div>
      </div>
      <dl class="detail-info">
        <div class="full detail-barcode-row">
          <dt>${icon('barcode', 15)}Barcode</dt>
          <dd>
            <div class="detail-barcode-main">
              <span class="mono detail-barcode-value">${esc(item.barcode)}</span>
              <div class="detail-barcode-svg">${code128SVG(item.barcode, { height: 40, quiet: 12, className: 'barcode-svg', label: `Barcode ${item.barcode}` })}</div>
            </div>
          </dd>
        </div>
        <div><dt>${icon('map-pin', 15)}Lokasi</dt><dd>${esc(item.location || 'Belum ditentukan')}</dd></div>
        <div><dt>${icon('calendar', 15)}Tahun pengadaan</dt><dd>${item.purchaseYear ? `${esc(String(item.purchaseYear))}` : '—'}</dd></div>
        <div><dt>${icon('clock', 15)}Terakhir diperbarui</dt><dd>${esc(updatedLabel)}</dd></div>
        <div><dt>${icon('layers', 15)}Kategori</dt><dd>${esc(item.category)}</dd></div>
        <div class="full"><dt>${icon('file-text', 15)}Catatan</dt><dd>${item.notes ? esc(item.notes) : 'Tidak ada catatan.'}</dd></div>
      </dl>
      <div class="detail-section">
        <div class="detail-section-head">
          <h4>Riwayat mutasi terbaru</h4>
          <span>${allTx.length} transaksi${allTx.length > shown.length ? ` • menampilkan ${shown.length} terbaru` : ''}</span>
        </div>
        ${historyHTML}
      </div>
    </div>
    <div class="modal-foot modal-foot-split">
      <button type="button" class="btn btn-ghost" data-modal-close>Tutup</button>
      <div class="foot-actions">
        <button type="button" class="btn btn-secondary" id="detail-label">${icon('printer', 16)}Cetak Label</button>
        <button type="button" class="btn btn-secondary" id="detail-edit">${icon('edit', 16)}Edit Barang</button>
        <button type="button" class="btn btn-outline-warm" id="detail-out">${icon('arrow-up-right', 16)}Barang Keluar</button>
        <button type="button" class="btn btn-primary" id="detail-in">${icon('arrow-down-left', 16)}Barang Masuk</button>
      </div>
    </div>`;

  const ctl = presentModal({
    title: 'Detail Barang',
    subtitle: 'Informasi lengkap dan riwayat pergerakan stok.',
    iconName: 'package',
    tone: 'mint',
    size: 'lg',
    contentHTML,
  });
  ctl.modal.querySelector('#detail-label').addEventListener('click', () => { ctl.close(); openLabelModal([item.id], { single: true }); });
  ctl.modal.querySelector('#detail-edit').addEventListener('click', () => { ctl.close(); openItemModal(item.id); });
  ctl.modal.querySelector('#detail-in').addEventListener('click', () => { ctl.close(); openTransactionModal('in', item.id); });
  ctl.modal.querySelector('#detail-out').addEventListener('click', () => { ctl.close(); openTransactionModal('out', item.id); });
}

function statusBadgeFor(item) {
  const st = stockStatus(item);
  const ic = st.key === 'safe' ? 'check' : st.key === 'low' ? 'alert-triangle' : 'x';
  return `<span class="badge badge-${st.tone}">${icon(ic, 12)}${st.label}</span>`;
}

async function deleteItemFlow(itemId) {
  const state = store.getState();
  const item = state.items.find((it) => it.id === itemId);
  if (!item) { toast('Barang tidak ditemukan.', 'error'); return; }
  const txCount = state.transactions.filter((tx) => tx.itemId === item.id).length;
  const ok = await confirmDialog({
    title: 'Hapus barang ini?',
    iconName: 'trash',
    tone: 'danger',
    messageHTML: `
      <p>Barang <strong>${esc(item.name)}</strong> (<span class="mono">${esc(item.code)}</span>) beserta stoknya akan dihapus permanen.</p>
      ${txCount ? `<p class="confirm-warning">Sebanyak <strong>${txCount} riwayat transaksi</strong> barang ini juga akan ikut terhapus dan tidak dapat dikembalikan.</p>` : '<p>Tindakan ini tidak dapat dibatalkan.</p>'}`,
    confirmLabel: 'Hapus Barang',
    cancelLabel: 'Batal',
  });
  if (!ok) return;
  try {
    const res = store.deleteItem(item.id);
    renderApp();
    toast(`"${item.name}" dihapus${res.removedTransactions ? ` beserta ${res.removedTransactions} transaksi` : ''}.`, 'success');
  } catch (err) {
    toast(err.message || 'Gagal menghapus barang.', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Supplier                                                            */
/* ------------------------------------------------------------------ */

function openSupplierModal(supplierId = null) {
  const state = store.getState();
  const editing = supplierId ? state.suppliers.find((s) => s.id === supplierId) : null;
  if (supplierId && !editing) { toast('Supplier tidak ditemukan.', 'error'); return; }

  const formInnerHTML = `
    <div class="form-error" role="alert" hidden></div>
    <div class="modal-body">
      <div class="form-grid">
        <div class="field field-full">
          <label for="sup-name">Nama supplier <span class="req">*</span></label>
          <input id="sup-name" name="name" type="text" maxlength="80" value="${esc(editing?.name || '')}" placeholder="Contoh: PT Sumber Makmur" required autocomplete="off" data-autofocus>
        </div>
        <div class="field">
          <label for="sup-contact">Kontak person</label>
          <input id="sup-contact" name="contact" type="text" maxlength="80" value="${esc(editing?.contact || '')}" placeholder="Nama PIC" autocomplete="off">
        </div>
        <div class="field">
          <label for="sup-phone">No. telepon</label>
          <input id="sup-phone" name="phone" type="tel" maxlength="30" value="${esc(editing?.phone || '')}" placeholder="0812-xxxx-xxxx" autocomplete="off">
        </div>
        <div class="field field-full">
          <label for="sup-email">Email</label>
          <input id="sup-email" name="email" type="email" maxlength="100" value="${esc(editing?.email || '')}" placeholder="order@supplier.id" autocomplete="off">
        </div>
        <div class="field field-full">
          <label for="sup-address">Alamat</label>
          <textarea id="sup-address" name="address" rows="2" maxlength="300" placeholder="Alamat kantor atau gudang supplier">${esc(editing?.address || '')}</textarea>
        </div>
        <div class="field field-full">
          <label for="sup-notes">Catatan</label>
          <textarea id="sup-notes" name="notes" rows="2" maxlength="300" placeholder="Contoh: Pemasok utama kategori minuman">${esc(editing?.notes || '')}</textarea>
        </div>
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-secondary" data-modal-close>Batal</button>
      <button type="submit" class="btn btn-primary">${icon(editing ? 'check' : 'plus', 17)}${editing ? 'Simpan Perubahan' : 'Tambah Supplier'}</button>
    </div>`;

  presentModal({
    title: editing ? 'Edit Supplier' : 'Tambah Supplier',
    subtitle: editing ? 'Perbarui data dan informasi kontak supplier.' : 'Simpan data pemasok untuk mempercepat pencatatan barang masuk.',
    iconName: 'truck',
    tone: 'violet',
    size: 'md',
    formId: 'supplier-form',
    formInnerHTML,
    onSubmit: async (form, ctl) => {
      const fd = new FormData(form);
      const payload = {
        name: String(fd.get('name') || ''),
        contact: String(fd.get('contact') || ''),
        phone: String(fd.get('phone') || ''),
        email: String(fd.get('email') || ''),
        address: String(fd.get('address') || ''),
        notes: String(fd.get('notes') || ''),
      };
      if (editing) {
        const updated = store.updateSupplier(editing.id, payload);
        ctl.close();
        renderApp();
        toast(`Supplier "${updated.name}" berhasil diperbarui.`, 'success');
      } else {
        const created = store.addSupplier(payload);
        ctl.close();
        renderApp();
        toast(`Supplier "${created.name}" berhasil ditambahkan.`, 'success');
      }
    },
  });
}

async function deleteSupplierFlow(supplierId) {
  const state = store.getState();
  const supplier = state.suppliers.find((s) => s.id === supplierId);
  if (!supplier) { toast('Supplier tidak ditemukan.', 'error'); return; }
  const linked = state.transactions.filter((tx) => tx.supplierId === supplier.id).length;
  const ok = await confirmDialog({
    title: 'Hapus supplier ini?',
    iconName: 'trash',
    tone: 'danger',
    messageHTML: `
      <p>Supplier <strong>${esc(supplier.name)}</strong> akan dihapus dari daftar.</p>
      ${linked ? `<p class="confirm-info">${icon('info', 16)} <span>${linked} transaksi yang mencantumkan supplier ini tetap tersimpan dengan nama supplier sebagai riwayat.</span></p>` : ''}`,
    confirmLabel: 'Hapus Supplier',
  });
  if (!ok) return;
  try {
    store.deleteSupplier(supplier.id);
    renderApp();
    toast(`Supplier "${supplier.name}" dihapus.`, 'success');
  } catch (err) {
    toast(err.message || 'Gagal menghapus supplier.', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Transaksi stok                                                      */
/* ------------------------------------------------------------------ */

function txPreviewHTML(draft, state) {
  const item = state.items.find((it) => it.id === draft.itemId);
  if (!item) {
    return `<div class="tx-preview" id="tx-preview">${icon('scan', 18)}<p>Scan barcode atau pilih barang untuk melihat ringkasan stok.</p></div>`;
  }
  const before = item.stock;
  const unit = esc(item.unit);

  if (draft.type === 'adjust') {
    if (draft.physicalStock === '' || draft.physicalStock === null || draft.physicalStock === undefined) {
      return `<div class="tx-preview" id="tx-preview">${icon('info', 18)}<p>Masukkan stok fisik aktual untuk melihat selisih penyesuaian.</p></div>`;
    }
    const physical = Number(draft.physicalStock);
    if (!Number.isFinite(physical)) return `<div class="tx-preview is-error" id="tx-preview">${icon('alert-circle', 18)}<p>Stok fisik harus berupa angka yang valid.</p></div>`;
    if (physical < 0) return `<div class="tx-preview is-error" id="tx-preview">${icon('alert-circle', 18)}<p>Stok fisik tidak boleh kurang dari 0.</p></div>`;
    const phys = roundQty(physical, 3);
    const delta = roundQty(phys - before, 3);
    if (delta === 0) return `<div class="tx-preview" id="tx-preview">${icon('info', 18)}<p>Stok fisik sama dengan stok sistem. Tidak ada penyesuaian yang perlu dicatat.</p></div>`;
    return `<div class="tx-preview ${delta > 0 ? 'is-up' : 'is-down'}" id="tx-preview">${icon(delta > 0 ? 'trending-up' : 'trending-down', 18)}<p>Selisih <strong>${esc(formatSignedQty(delta))} ${unit}</strong>. Stok sistem <strong>${formatQty(before)} ${unit}</strong> disesuaikan menjadi <strong>${formatQty(phys)} ${unit}</strong>.</p></div>`;
  }

  if (draft.qty === '' || draft.qty === null || draft.qty === undefined) {
    return `<div class="tx-preview" id="tx-preview">${icon('info', 18)}<p>Masukkan jumlah untuk melihat stok setelah transaksi.</p></div>`;
  }
  const qty = Number(draft.qty);
  if (!Number.isFinite(qty)) return `<div class="tx-preview is-error" id="tx-preview">${icon('alert-circle', 18)}<p>Jumlah harus berupa angka yang valid.</p></div>`;
  if (qty <= 0) return `<div class="tx-preview is-error" id="tx-preview">${icon('alert-circle', 18)}<p>Jumlah harus lebih dari 0.</p></div>`;
  const q = roundQty(qty, 3);
  if (draft.type === 'out') {
    if (q > before + 1e-9) {
      return `<div class="tx-preview is-error" id="tx-preview">${icon('alert-circle', 18)}<p>Stok tidak mencukupi. Tersedia <strong>${formatQty(before)} ${unit}</strong>, diminta <strong>${formatQty(q)} ${unit}</strong>.</p></div>`;
    }
    const after = roundQty(before - q, 3);
    return `<div class="tx-preview is-ok" id="tx-preview">${icon('check-circle', 18)}<p>Stok setelah transaksi: <strong>${formatQty(before)} − ${formatQty(q)} = ${formatQty(after)} ${unit}</strong>.</p></div>`;
  }
  const after = roundQty(before + q, 3);
  return `<div class="tx-preview is-ok" id="tx-preview">${icon('check-circle', 18)}<p>Stok setelah transaksi: <strong>${formatQty(before)} + ${formatQty(q)} = ${formatQty(after)} ${unit}</strong>.</p></div>`;
}

const TX_TYPE_META = {
  in: { title: 'Catat Barang Masuk', subtitle: 'Tambahkan stok barang yang diterima dari supplier atau pembelian.', icon: 'arrow-down-left', tone: 'mint' },
  out: { title: 'Catat Barang Keluar', subtitle: 'Kurangi stok barang untuk penjualan, pemakaian, atau pengiriman.', icon: 'arrow-up-right', tone: 'amber' },
  adjust: { title: 'Penyesuaian Stok', subtitle: 'Sesuaikan stok sistem dengan hasil hitung fisik di gudang.', icon: 'sliders', tone: 'blue' },
};

function txFormHTML(draft, state) {
  const sortedItems = [...state.items].sort((a, b) => a.name.localeCompare(b.name, 'id'));
  if (!sortedItems.length) return '<div class="modal-body"><p>Belum ada barang.</p></div>';
  if (draft.itemId && !sortedItems.some((it) => it.id === draft.itemId)) draft.itemId = '';
  const item = sortedItems.find((it) => it.id === draft.itemId) || null;
  const unit = item ? esc(item.unit) : '—';

  const today = toISODate();
  const type = draft.type;
  const st = item ? stockStatus(item) : null;
  const stTone = !st ? 'slate' : st.tone === 'success' ? 'success' : st.tone === 'warning' ? 'amber' : 'danger';
  if (draft.supplierId && !state.suppliers.some((s) => s.id === draft.supplierId)) draft.supplierId = '';
  if (type === 'adjust' && !ADJUST_REASONS.includes(draft.reason)) draft.reason = 'Stok opname';
  if (!draft.date) draft.date = today;
  const notice = draft.notice || '';
  draft.notice = '';

  const itemOptions = sortedItems.map((it) => `<option value="${esc(it.id)}" ${it.id === draft.itemId ? 'selected' : ''}>${esc(it.name)} — ${esc(it.code)} (stok ${formatQty(it.stock)} ${esc(it.unit)})</option>`).join('');
  const itemField = `
    <div class="field field-full">
      <label for="tx-item">Barang <span class="req">*</span></label>
      <select id="tx-item" name="itemId" class="select select-full" required>
        <option value="" ${item ? '' : 'selected'}>— Pilih barang atau scan barcode —</option>
        ${itemOptions}
      </select>
    </div>`;

  const scanBoxHTML = type === 'adjust' ? '' : `
    <div class="scan-box">
      <span class="scan-box-icon" aria-hidden="true">${icon('scan', 18)}</span>
      <input id="tx-scan" class="scan-input" type="text" maxlength="128" placeholder="${type === 'in' ? 'Scan / ketik barcode barang masuk, lalu Enter…' : 'Scan / ketik barcode barang keluar, lalu Enter…'}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" aria-label="Scan atau ketik barcode barang">
      <button type="button" class="btn btn-secondary btn-sm scan-cam-btn" id="tx-scan-cam" title="Scan barcode dengan kamera">${icon('camera', 16)}<span>Kamera</span></button>
    </div>`;

  const stockInfoHTML = item
    ? `<div class="stock-info">
        <div class="stock-info-main">
          <span class="tx-icon tone-${stTone}">${icon('package', 17)}</span>
          <div><span>Stok saat ini</span><strong>${formatQty(item.stock)} ${esc(item.unit)}</strong></div>
        </div>
        <div class="stock-info-meta"><span>Min. ${formatQty(item.minStock)} ${esc(item.unit)}</span>${statusBadgeFor(item)}</div>
      </div>`
    : `<div class="stock-info stock-info-empty">
        <div class="stock-info-main">
          <span class="tx-icon tone-slate">${icon('package', 17)}</span>
          <div><span>Belum ada barang dipilih</span><strong>Scan barcode atau pilih manual</strong></div>
        </div>
      </div>`;

  const noticeHTML = notice
    ? `<div class="info-banner scan-quick-banner">${icon('check-circle', 18)}<p>${esc(notice)}</p></div>`
    : '';

  const dateField = `
    <div class="field">
      <label for="tx-date">Tanggal transaksi <span class="req">*</span></label>
      <input id="tx-date" name="date" type="date" max="${today}" value="${esc(draft.date)}" required>
    </div>`;
  const notesField = `
    <div class="field field-full">
      <label for="tx-notes">Catatan</label>
      <textarea id="tx-notes" name="notes" rows="2" maxlength="500" placeholder="Catatan tambahan (opsional)">${esc(draft.notes)}</textarea>
    </div>`;

  let fields;
  if (type === 'adjust') {
    fields = `
      ${itemField}
      <div class="field">
        <label>Stok sistem</label>
        <div class="readonly-box"><strong>${item ? `${formatQty(item.stock)} ${esc(item.unit)}` : '—'}</strong><span>Sebelum penyesuaian</span></div>
      </div>
      <div class="field">
        <label for="tx-physical">Stok fisik aktual <span class="req">*</span></label>
        <div class="qty-input">
          <button type="button" class="qty-step" data-step="-1" data-target="tx-physical" aria-label="Kurangi stok fisik" ${item ? '' : 'disabled'}>${icon('minus', 16)}</button>
          <input id="tx-physical" name="physicalStock" type="number" min="0" step="any" inputmode="decimal" value="${esc(draft.physicalStock)}" placeholder="0" required ${item ? '' : 'disabled'}>
          <span class="qty-unit">${unit}</span>
          <button type="button" class="qty-step" data-step="1" data-target="tx-physical" aria-label="Tambah stok fisik" ${item ? '' : 'disabled'}>${icon('plus', 16)}</button>
        </div>
      </div>
      ${dateField}
      <div class="field">
        <label for="tx-reason">Alasan penyesuaian <span class="req">*</span></label>
        <select id="tx-reason" name="reason" class="select select-full">
          ${ADJUST_REASONS.map((r) => `<option value="${esc(r)}" ${draft.reason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
        </select>
      </div>
      ${notesField}`;
  } else {
    const supplierField = type === 'in'
      ? `<div class="field">
          <label for="tx-supplier">Supplier</label>
          <select id="tx-supplier" name="supplierId" class="select select-full">
            <option value="">Tanpa supplier (opsional)</option>
            ${[...state.suppliers].sort((a, b) => a.name.localeCompare(b.name, 'id')).map((s) => `<option value="${esc(s.id)}" ${draft.supplierId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
        </div>`
      : `<div class="field">
          <label for="tx-party">Tujuan / pelanggan</label>
          <input id="tx-party" name="party" type="text" maxlength="100" value="${esc(draft.party)}" placeholder="Contoh: Pelanggan umum" autocomplete="off">
        </div>`;
    fields = `
      ${itemField}
      <div class="field">
        <label for="tx-qty">Jumlah ${type === 'in' ? 'masuk' : 'keluar'} <span class="req">*</span></label>
        <div class="qty-input">
          <button type="button" class="qty-step" data-step="-1" data-target="tx-qty" aria-label="Kurangi jumlah" ${item ? '' : 'disabled'}>${icon('minus', 16)}</button>
          <input id="tx-qty" name="qty" type="number" min="0" step="any" inputmode="decimal" value="${esc(draft.qty)}" placeholder="${item ? '0' : 'Scan dulu'}" required ${item ? '' : 'disabled'}>
          <span class="qty-unit">${unit}</span>
          <button type="button" class="qty-step" data-step="1" data-target="tx-qty" aria-label="Tambah jumlah" ${item ? '' : 'disabled'}>${icon('plus', 16)}</button>
        </div>
      </div>
      ${dateField}
      ${supplierField}
      <div class="field">
        <label for="tx-reference">No. referensi</label>
        <input id="tx-reference" name="reference" type="text" maxlength="60" value="${esc(draft.reference)}" placeholder="${type === 'in' ? 'Contoh: PO-2026-014' : 'Contoh: INV-014'}" autocomplete="off">
      </div>
      ${notesField}`;
  }

  const submitLabel = type === 'in' ? 'Simpan Barang Masuk' : type === 'out' ? 'Simpan Barang Keluar' : 'Simpan Penyesuaian';
  const submitIcon = type === 'in' ? 'arrow-down-left' : type === 'out' ? 'arrow-up-right' : 'sliders';
  const submitClass = type === 'in' ? 'btn-primary' : type === 'out' ? 'btn-warm' : 'btn-blue';

  return `
    <div class="form-error" role="alert" hidden></div>
    <div class="modal-body">
      <div class="segmented" role="tablist" aria-label="Jenis transaksi">
        <span class="seg-pill" aria-hidden="true"></span>
        ${[['in', 'Barang Masuk', 'arrow-down-left'], ['out', 'Barang Keluar', 'arrow-up-right'], ['adjust', 'Penyesuaian', 'sliders']].map(([t, label, ic]) => `
          <button type="button" role="tab" aria-selected="${type === t}" class="segment${type === t ? ` is-active segment-${t}` : ''}" data-tx-type="${t}">${icon(ic, 16)}<span>${label}</span></button>`).join('')}
      </div>
      <div class="tx-form-body">
        ${noticeHTML}
        ${scanBoxHTML}
        ${stockInfoHTML}
        <div class="form-grid">${fields}</div>
        ${txPreviewHTML(draft, state)}
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-secondary" data-modal-close>Batal</button>
      <button type="submit" class="btn ${submitClass}" id="tx-submit">${icon(submitIcon, 17)}${submitLabel}</button>
    </div>`;
}

function openTxPicker() {
  const ctl = presentModal({
    title: 'Tambah Barang',
    subtitle: 'Mau barang masuk atau barang keluar?',
    iconName: 'plus',
    tone: 'forest',
    size: 'sm',
    initialFocus: '.tx-pick',
    contentHTML: `
      <div class="modal-body">
        <div class="tx-picker" role="group" aria-label="Pilih jenis pencatatan stok">
          <button type="button" class="tx-pick" data-pick="in">
            <span class="tx-pick-icon tone-mint">${icon('arrow-down-left', 22)}</span>
            <span class="tx-pick-copy"><strong>Barang Masuk</strong><small>Stok bertambah dari supplier atau pembelian.</small></span>
            ${icon('chevron-right', 18)}
          </button>
          <button type="button" class="tx-pick" data-pick="out">
            <span class="tx-pick-icon tone-amber">${icon('arrow-up-right', 22)}</span>
            <span class="tx-pick-copy"><strong>Barang Keluar</strong><small>Stok berkurang untuk penjualan atau pemakaian.</small></span>
            ${icon('chevron-right', 18)}
          </button>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-secondary" data-modal-close>Batal</button>
      </div>`,
  });
  ctl.wrap.addEventListener('click', (event) => {
    const pick = event.target.closest('[data-pick]');
    if (!pick) return;
    const type = pick.dataset.pick === 'out' ? 'out' : 'in';
    ctl.close();
    openTransactionModal(type);
  });
}

function openTransactionModal(type = 'in', itemId = null, options = {}) {
  const state = store.getState();
  if (!state.items.length) {
    toast('Tambahkan barang terlebih dahulu sebelum mencatat transaksi.', 'warning');
    openItemModal();
    return;
  }
  const validType = ['in', 'out', 'adjust'].includes(type) ? type : 'in';
  const sorted = [...state.items].sort((a, b) => a.name.localeCompare(b.name, 'id'));
  const hasPreset = Boolean(itemId && state.items.some((it) => it.id === itemId));
  // Barang masuk/keluar tanpa barang terpilih memakai alur scan: mulai dari kosong dan fokus ke kolom scan.
  const chosenId = hasPreset ? itemId : (validType === 'adjust' ? sorted[0].id : '');
  const stayOpen = options.keepOpen !== undefined ? Boolean(options.keepOpen) : (validType !== 'adjust' && !hasPreset);

  const draft = {
    type: validType,
    itemId: chosenId,
    qty: '',
    physicalStock: '',
    date: options.carry?.date || toISODate(),
    supplierId: options.carry?.supplierId || '',
    party: options.carry?.party || '',
    reference: options.carry?.reference || '',
    reason: 'Stok opname',
    notes: options.carry?.notes || '',
    notice: options.notice || '',
  };

  const typeMeta = TX_TYPE_META[validType];
  const initialFocus = options.focus
    || (validType === 'adjust'
      ? (chosenId ? '#tx-physical' : '#tx-item')
      : (chosenId ? '#tx-qty' : '#tx-scan'));

  const ctl = presentModal({
    title: typeMeta.title,
    subtitle: typeMeta.subtitle,
    iconName: typeMeta.icon,
    tone: typeMeta.tone,
    size: 'md',
    formId: 'tx-form',
    formInnerHTML: txFormHTML({ ...draft }, state),
    initialFocus,
    onSubmit: async (form, modalCtl) => {
      const fd = new FormData(form);
      const payload = {
        type: draft.type,
        itemId: String(fd.get('itemId') || draft.itemId || ''),
        date: String(fd.get('date') || ''),
        reference: String(fd.get('reference') || ''),
        notes: String(fd.get('notes') || ''),
      };
      if (!payload.itemId) throw new Error('Barang wajib dipilih. Scan barcode atau pilih dari daftar terlebih dahulu.');
      if (draft.type === 'adjust') {
        payload.physicalStock = fd.get('physicalStock') ?? '';
        payload.reason = String(fd.get('reason') || 'Stok opname');
      } else {
        const rawQty = fd.get('qty');
        if (rawQty === '' || rawQty === null || rawQty === undefined) throw new Error('Jumlah wajib diisi.');
        payload.qty = Number(rawQty);
        if (!Number.isFinite(payload.qty)) throw new Error('Jumlah harus berupa angka yang valid.');
        if (draft.type === 'in') payload.supplierId = String(fd.get('supplierId') || '');
        if (draft.type === 'out') payload.party = String(fd.get('party') || '');
      }
      const tx = store.recordTransaction(payload);
      const message = tx.type === 'in'
        ? `Barang masuk tercatat. Stok ${tx.itemName} kini ${formatQty(tx.after)} ${tx.unit}.`
        : tx.type === 'out'
          ? `Barang keluar tercatat. Stok ${tx.itemName} tersisa ${formatQty(tx.after)} ${tx.unit}.`
          : `Penyesuaian tersimpan. Stok ${tx.itemName} kini ${formatQty(tx.after)} ${tx.unit}.`;

      // Penyesuaian selalu menutup modal; mode scan beruntun hanya untuk barang masuk/keluar.
      const keepOpen = draft.type !== 'adjust' && stayOpen;
      if (!keepOpen) {
        modalCtl.close();
        renderApp();
        toast(message, 'success', tx.number);
        return;
      }

      // Mode scan beruntun: modal tetap terbuka, barang & jumlah dikosongkan, isian umum dipertahankan.
      draft.itemId = '';
      draft.qty = '';
      draft.physicalStock = '';
      draft.notice = '';
      draft.date = payload.date || draft.date;
      if (draft.type === 'in') draft.supplierId = payload.supplierId || '';
      if (draft.type === 'out') draft.party = String(fd.get('party') || draft.party || '');
      draft.reference = payload.reference;
      draft.notes = payload.notes;
      renderApp();
      toast(message, 'success', tx.number);
      form.innerHTML = txFormHTML({ ...draft }, store.getState());
      syncSegPill();
      requestAnimationFrame(() => form.querySelector('#tx-scan')?.focus());
    },
  });

  const form = ctl.form;
  // Pil geser pada pilihan jenis transaksi (Masuk / Keluar / Penyesuaian).
  let segPos = null;
  const syncSegPill = () => {
    const seg = form.querySelector('.segmented');
    const pill = seg?.querySelector('.seg-pill');
    const active = seg?.querySelector('.segment.is-active');
    if (!seg || !pill || !active) return;
    const target = { x: active.offsetLeft, y: active.offsetTop, w: active.offsetWidth, h: active.offsetHeight };
    if (!target.w || !target.h) return;
    const start = segPos || target;
    pill.style.transition = 'none';
    pill.style.width = `${start.w}px`;
    pill.style.height = `${start.h}px`;
    pill.style.transform = `translate(${start.x}px, ${start.y}px)`;
    pill.style.opacity = '1';
    void pill.offsetWidth;
    pill.style.transition = '';
    seg.classList.add('has-pill');
    if (start.x !== target.x || start.y !== target.y || start.w !== target.w || start.h !== target.h) {
      requestAnimationFrame(() => {
        if (!pill.isConnected) return;
        pill.style.width = `${target.w}px`;
        pill.style.height = `${target.h}px`;
        pill.style.transform = `translate(${target.x}px, ${target.y}px)`;
      });
    }
    segPos = target;
  };
  const updateTxHeader = () => {
    const meta = TX_TYPE_META[draft.type];
    const iconEl = ctl.modal.querySelector('.modal-icon');
    const headingEl = ctl.modal.querySelector('.modal-heading');
    const titleEl = ctl.modal.querySelector('#modal-title');
    const subEl = ctl.modal.querySelector('.modal-heading p');
    if (iconEl) {
      iconEl.className = `modal-icon tone-${meta.tone}`;
      iconEl.innerHTML = icon(meta.icon, 22);
    }
    if (titleEl) titleEl.textContent = meta.title;
    if (subEl) subEl.textContent = meta.subtitle;
    [iconEl, headingEl].forEach((el) => {
      if (!el) return;
      el.classList.remove('is-swapped');
      void el.offsetWidth;
      el.classList.add('is-swapped');
    });
  };
  syncSegPill();
  const readDraft = () => {
    const current = new FormData(form);
    if (current.has('itemId')) draft.itemId = String(current.get('itemId') || '');
    if (current.has('qty')) draft.qty = String(current.get('qty') ?? '');
    if (current.has('physicalStock')) draft.physicalStock = String(current.get('physicalStock') ?? '');
    if (current.has('date')) draft.date = String(current.get('date') || draft.date);
    if (current.has('supplierId')) draft.supplierId = String(current.get('supplierId') || '');
    if (current.has('party')) draft.party = String(current.get('party') ?? '');
    if (current.has('reference')) draft.reference = String(current.get('reference') ?? '');
    if (current.has('reason')) draft.reason = String(current.get('reason') || 'Stok opname');
    if (current.has('notes')) draft.notes = String(current.get('notes') ?? '');
  };
  const refreshPreview = () => {
    const preview = form.querySelector('#tx-preview');
    if (!preview) return;
    preview.outerHTML = txPreviewHTML({ ...draft }, store.getState());
  };
  const rerenderForm = (focusSel, { select = false } = {}) => {
    form.innerHTML = txFormHTML({ ...draft }, store.getState());
    syncSegPill();
    if (!focusSel) return;
    requestAnimationFrame(() => {
      const el = form.querySelector(focusSel);
      if (!el) return;
      try { el.focus({ preventScroll: true }); } catch { /* noop */ }
      if (select && typeof el.select === 'function') { try { el.select(); } catch { /* noop */ } }
    });
  };
  const defaultOutQty = (it) => (it.stock >= 1 ? '1' : String(roundQty(Math.max(0, it.stock), 3)));

  const handleScan = (rawValue) => {
    const value = String(rawValue ?? '').trim();
    if (!value) return;
    clearFormError(form);
    readDraft();
    const item = store.findByScan(value);
    if (!item) {
      if (draft.type === 'in') {
        const carry = { date: draft.date, supplierId: draft.supplierId, party: draft.party, reference: draft.reference, notes: draft.notes };
        ctl.close();
        openItemModal(null, { prefillBarcode: value, quickAddContext: { type: draft.type, carry } });
        return;
      }
      const scanInput = form.querySelector('#tx-scan');
      if (scanInput) { scanInput.value = ''; scanInput.focus(); }
      setFormError(form, `"${value}" belum terdaftar di master barang. Daftarkan dulu lewat menu Barang, atau catat sebagai barang masuk.`);
      return;
    }
    if (draft.type === 'out') {
      if (!(item.stock > 0)) {
        draft.itemId = '';
        draft.qty = '';
        rerenderForm('#tx-scan');
        setFormError(form, `Stok ${item.name} habis (0 ${item.unit}). Barang keluar tidak dapat dicatat.`);
        return;
      }
      draft.itemId = item.id;
      draft.qty = defaultOutQty(item);
      rerenderForm('#tx-qty', { select: true });
      return;
    }
    // Barang masuk / penyesuaian: pilih barang, lalu fokus ke jumlah (atau stok fisik).
    draft.itemId = item.id;
    if (draft.type === 'adjust') {
      draft.physicalStock = '';
      rerenderForm('#tx-physical', { select: true });
    } else {
      draft.qty = '';
      rerenderForm('#tx-qty', { select: true });
    }
  };

  ctl.wrap.addEventListener('click', (event) => {
    const typeBtn = event.target.closest('[data-tx-type]');
    if (typeBtn && form.contains(typeBtn)) {
      readDraft();
      const next = typeBtn.dataset.txType;
      if (next === draft.type) return;
      draft.type = next;
      draft.qty = '';
      draft.physicalStock = '';
      draft.reference = '';
      if (next === 'adjust' && !ADJUST_REASONS.includes(draft.reason)) draft.reason = 'Stok opname';
      form.innerHTML = txFormHTML({ ...draft }, store.getState());
      syncSegPill();
      updateTxHeader();
      form.querySelector('.tx-form-body')?.classList.add('is-entering');
      const focusSel = next === 'adjust'
        ? (draft.itemId ? '#tx-physical' : '#tx-item')
        : (draft.itemId ? '#tx-qty' : '#tx-scan');
      requestAnimationFrame(() => form.querySelector(focusSel)?.focus());
      return;
    }
    const scanCamBtn = event.target.closest('#tx-scan-cam');
    if (scanCamBtn && form.contains(scanCamBtn)) {
      event.preventDefault();
      readDraft();
      openScannerModal({
        title: draft.type === 'in' ? 'Scan Barang Masuk' : 'Scan Barang Keluar',
        hint: draft.type === 'in'
          ? 'Arahkan kamera ke barcode barang yang diterima, lalu isi jumlahnya.'
          : 'Arahkan kamera ke barcode barang yang akan dikeluarkan. Jumlah otomatis 1.',
        onDetected: (code) => handleScan(code),
      });
      return;
    }
    const stepBtn = event.target.closest('[data-step]');
    if (stepBtn && form.contains(stepBtn)) {
      event.preventDefault();
      const targetId = stepBtn.dataset.target;
      const input = form.querySelector(`#${targetId}`);
      if (!input || input.disabled) return;
      const next = Math.max(0, roundQty((Number(input.value) || 0) + Number(stepBtn.dataset.step), 3));
      input.value = String(next);
      if (targetId === 'tx-qty') draft.qty = input.value;
      else draft.physicalStock = input.value;
      refreshPreview();
      input.focus();
    }
  });

  ctl.wrap.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.id !== 'tx-scan') return;
    event.preventDefault();
    handleScan(target.value);
  });

  ctl.wrap.addEventListener('input', (event) => {
    const target = event.target;
    if (target.id === 'tx-qty') { draft.qty = target.value; refreshPreview(); }
    else if (target.id === 'tx-physical') { draft.physicalStock = target.value; refreshPreview(); }
  });

  ctl.wrap.addEventListener('change', (event) => {
    if (event.target.id !== 'tx-item') return;
    readDraft();
    clearFormError(form);
    const picked = store.getState().items.find((it) => it.id === draft.itemId) || null;
    if (draft.type === 'adjust') {
      draft.physicalStock = '';
      rerenderForm(picked ? '#tx-physical' : '#tx-item');
      return;
    }
    if (draft.type === 'out') {
      if (picked && !(picked.stock > 0)) {
        draft.itemId = '';
        draft.qty = '';
        rerenderForm('#tx-scan');
        setFormError(form, `Stok ${picked.name} habis (0 ${picked.unit}). Barang keluar tidak dapat dicatat.`);
        return;
      }
      draft.qty = picked ? defaultOutQty(picked) : '';
      rerenderForm(picked ? '#tx-qty' : '#tx-scan', { select: Boolean(picked) });
      return;
    }
    draft.qty = '';
    rerenderForm(picked ? '#tx-qty' : '#tx-scan', { select: Boolean(picked) });
  });
}

/* ------------------------------------------------------------------ */
/* Stok opname: hitung fisik dengan scan beruntun                      */
/* ------------------------------------------------------------------ */

function opnamePreviewHTML(item, physicalInput) {
  if (!item) {
    return `<div class="tx-preview" id="opname-preview">${icon('scan', 18)}<p>Scan barcode barang untuk mulai menghitung. Barang yang stok fisiknya cocok tidak diubah; selisihnya otomatis dicatat sebagai penyesuaian stok opname.</p></div>`;
  }
  const unit = esc(item.unit);
  if (physicalInput === '' || physicalInput === null || physicalInput === undefined) {
    return `<div class="tx-preview" id="opname-preview">${icon('info', 18)}<p>Masukkan stok fisik hasil hitung untuk melihat selisihnya terhadap stok sistem.</p></div>`;
  }
  const physical = Number(physicalInput);
  if (!Number.isFinite(physical)) return `<div class="tx-preview is-error" id="opname-preview">${icon('alert-circle', 18)}<p>Stok fisik harus berupa angka yang valid.</p></div>`;
  if (physical < 0) return `<div class="tx-preview is-error" id="opname-preview">${icon('alert-circle', 18)}<p>Stok fisik tidak boleh kurang dari 0.</p></div>`;
  const phys = roundQty(physical, 3);
  const delta = roundQty(phys - item.stock, 3);
  if (delta === 0) {
    return `<div class="tx-preview is-ok" id="opname-preview">${icon('check-circle', 18)}<p>Stok fisik <strong>cocok</strong> dengan stok sistem (<strong>${formatQty(item.stock)} ${unit}</strong>). Tidak ada penyesuaian yang dicatat.</p></div>`;
  }
  return `<div class="tx-preview ${delta > 0 ? 'is-up' : 'is-down'}" id="opname-preview">${icon(delta > 0 ? 'trending-up' : 'trending-down', 18)}<p>Selisih <strong>${esc(formatSignedQty(delta))} ${unit}</strong>. Stok sistem <strong>${formatQty(item.stock)} ${unit}</strong> disesuaikan menjadi <strong>${formatQty(phys)} ${unit}</strong>.</p></div>`;
}

function opnameSessionHTML(session) {
  const entries = [...session.values()];
  if (!entries.length) {
    return `<div class="opname-session opname-session-empty">${icon('info', 16)}<span>Belum ada barang dihitung pada sesi ini.</span></div>`;
  }
  const diffs = entries.filter((e) => e.delta !== 0);
  const plus = roundQty(entries.filter((e) => e.delta > 0).reduce((s, e) => s + e.delta, 0), 3);
  const minus = roundQty(entries.filter((e) => e.delta < 0).reduce((s, e) => s + e.delta, 0), 3);
  return `<div class="opname-session">
    <div class="opname-session-head">
      <strong>Sesi hitung: ${entries.length} barang dihitung</strong>
      <span class="opname-session-sum">${diffs.length} selisih • <i class="qty-in">+${formatQty(plus)}</i> / <i class="qty-out">−${formatQty(Math.abs(minus))}</i> unit</span>
    </div>
    <ul class="opname-list">
      ${entries.map((e) => {
        const cls = e.delta > 0 ? 'is-up' : e.delta < 0 ? 'is-down' : 'is-same';
        const detail = e.delta === 0 ? 'Cocok' : `${formatSignedQty(e.delta)} ${esc(e.unit)}`;
        return `<li class="opname-row">
          <div class="row-main"><strong class="row-title">${esc(e.name)}</strong><span class="row-sub">Fisik ${formatQty(e.physical)} ${esc(e.unit)}</span></div>
          <span class="opname-delta ${cls}">${icon(e.delta === 0 ? 'check-circle' : e.delta > 0 ? 'trending-up' : 'trending-down', 14)}${esc(detail)}</span>
        </li>`;
      }).join('')}
    </ul>
  </div>`;
}

function opnameFormHTML(draft, state, session) {
  if (!state.items.length) return '<div class="modal-body"><p>Belum ada barang.</p></div>';
  if (draft.itemId && !state.items.some((it) => it.id === draft.itemId)) draft.itemId = '';
  const item = state.items.find((it) => it.id === draft.itemId) || null;
  const st = item ? stockStatus(item) : null;
  const stTone = !st ? 'slate' : st.tone === 'success' ? 'success' : st.tone === 'warning' ? 'amber' : 'danger';

  const itemPanel = item
    ? `<div class="stock-info opname-current">
        <div class="stock-info-main">
          <span class="tx-icon tone-${stTone}">${icon('package', 17)}</span>
          <div><span>${esc(item.name)} • ${esc(item.code)}</span><strong>Stok sistem ${formatQty(item.stock)} ${esc(item.unit)}</strong></div>
        </div>
        <div class="stock-info-meta"><span>Min. ${formatQty(item.minStock)} ${esc(item.unit)}</span>${statusBadgeFor(item)}</div>
      </div>
      <div class="field field-full opname-physical-field">
        <label for="opname-physical">Stok fisik hasil hitung <span class="req">*</span></label>
        <div class="qty-input">
          <button type="button" class="qty-step" data-opname-step="-1" aria-label="Kurangi stok fisik">${icon('minus', 16)}</button>
          <input id="opname-physical" name="physicalStock" type="number" min="0" step="any" inputmode="decimal" value="${esc(draft.physicalStock)}" placeholder="0" autocomplete="off" required>
          <span class="qty-unit">${esc(item.unit)}</span>
          <button type="button" class="qty-step" data-opname-step="1" aria-label="Tambah stok fisik">${icon('plus', 16)}</button>
        </div>
      </div>
      ${opnamePreviewHTML(item, draft.physicalStock)}`
    : `<div class="stock-info stock-info-empty">
        <div class="stock-info-main">
          <span class="tx-icon tone-slate">${icon('scan', 17)}</span>
          <div><span>Belum ada barang dipilih</span><strong>Scan barcode atau ketik kode barang</strong></div>
        </div>
      </div>
      ${opnamePreviewHTML(null, '')}`;

  return `
    <div class="form-error" role="alert" hidden></div>
    <div class="modal-body opname-body">
      <div class="scan-box">
        <span class="scan-box-icon" aria-hidden="true">${icon('scan', 18)}</span>
        <input id="opname-scan" class="scan-input" type="text" maxlength="128" placeholder="Scan / ketik barcode barang yang dihitung, lalu Enter…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" aria-label="Scan atau ketik barcode barang untuk stok opname">
        <button type="button" class="btn btn-secondary btn-sm scan-cam-btn" id="opname-scan-cam" title="Scan barcode dengan kamera">${icon('camera', 16)}<span>Kamera</span></button>
      </div>
      ${itemPanel}
      ${opnameSessionHTML(session)}
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-secondary" data-modal-close>Selesai</button>
      <button type="submit" class="btn btn-blue" id="opname-submit" ${item ? '' : 'disabled'}>${icon('check', 17)}Simpan &amp; Lanjut</button>
    </div>`;
}

function openOpnameModal() {
  const state = store.getState();
  if (!state.items.length) {
    toast('Tambahkan barang terlebih dahulu sebelum memulai stok opname.', 'warning');
    openItemModal();
    return;
  }
  const draft = { itemId: '', physicalStock: '' };
  const session = new Map();

  const ctl = presentModal({
    title: 'Stok Opname — Scan Beruntun',
    subtitle: 'Hitung stok fisik tiap barang; selisih dengan stok sistem tersimpan otomatis sebagai penyesuaian.',
    iconName: 'scan',
    tone: 'blue',
    size: 'md',
    formId: 'opname-form',
    formInnerHTML: opnameFormHTML({ ...draft }, state, session),
    initialFocus: '#opname-scan',
    onSubmit: async (form) => {
      if (!draft.itemId) throw new Error('Scan atau pilih barang terlebih dahulu.');
      const current = store.getState().items.find((it) => it.id === draft.itemId);
      if (!current) throw new Error('Barang tidak ditemukan. Mungkin sudah dihapus.');
      const raw = String(draft.physicalStock ?? '').trim();
      if (raw === '') throw new Error('Stok fisik hasil hitung wajib diisi.');
      const physical = roundQty(Number(raw), 3);
      if (!Number.isFinite(physical) || physical < 0) throw new Error('Stok fisik harus berupa angka 0 atau lebih.');
      let delta = roundQty(physical - current.stock, 3);
      if (delta !== 0) {
        const tx = store.recordTransaction({
          type: 'adjust',
          itemId: current.id,
          physicalStock: physical,
          reason: 'Stok opname',
          date: toISODate(),
          notes: 'Stok opname via scan beruntun.',
        });
        delta = roundQty(tx.qty, 3);
        toast(`Selisih tercatat: ${tx.itemName} ${formatSignedQty(tx.qty)} ${tx.unit} → stok ${formatQty(tx.after)} ${tx.unit}.`, 'success', tx.number);
      } else {
        toast(`Stok ${current.name} cocok (${formatQty(current.stock)} ${current.unit}). Tidak ada penyesuaian.`, 'info', 'Stok cocok');
      }
      const prev = session.get(current.id);
      session.set(current.id, {
        itemId: current.id,
        name: current.name,
        code: current.code,
        unit: current.unit,
        physical,
        delta: roundQty((prev ? prev.delta : 0) + delta, 3),
      });
      draft.itemId = '';
      draft.physicalStock = '';
      renderApp();
      form.innerHTML = opnameFormHTML({ ...draft }, store.getState(), session);
      requestAnimationFrame(() => form.querySelector('#opname-scan')?.focus());
    },
  });

  const form = ctl.form;
  const readDraft = () => {
    const phys = form.querySelector('#opname-physical');
    if (phys) draft.physicalStock = phys.value;
  };
  const refreshPreview = () => {
    const preview = form.querySelector('#opname-preview');
    if (!preview) return;
    const item = store.getState().items.find((it) => it.id === draft.itemId) || null;
    preview.outerHTML = opnamePreviewHTML(item, draft.physicalStock);
  };
  const handleOpnameScan = (rawValue) => {
    const value = String(rawValue ?? '').trim();
    if (!value) return;
    clearFormError(form);
    readDraft();
    const item = store.findByScan(value);
    if (!item) {
      const scanInput = form.querySelector('#opname-scan');
      if (scanInput) { scanInput.value = ''; scanInput.focus(); }
      setFormError(form, `"${value}" belum terdaftar di master barang. Periksa barcode atau daftarkan barangnya dulu.`);
      return;
    }
    draft.itemId = item.id;
    draft.physicalStock = '';
    form.innerHTML = opnameFormHTML({ ...draft }, store.getState(), session);
    requestAnimationFrame(() => {
      const el = form.querySelector('#opname-physical');
      if (!el) return;
      el.focus({ preventScroll: true });
      try { el.select(); } catch { /* noop */ }
    });
  };

  ctl.wrap.addEventListener('click', (event) => {
    const camBtn = event.target.closest('#opname-scan-cam');
    if (camBtn && form.contains(camBtn)) {
      event.preventDefault();
      openScannerModal({
        title: 'Scan Stok Opname',
        hint: 'Arahkan kamera ke barcode barang yang sedang dihitung stok fisiknya.',
        onDetected: (code) => handleOpnameScan(code),
      });
      return;
    }
    const stepBtn = event.target.closest('[data-opname-step]');
    if (stepBtn && form.contains(stepBtn)) {
      event.preventDefault();
      const input = form.querySelector('#opname-physical');
      if (!input) return;
      const next = Math.max(0, roundQty((Number(input.value) || 0) + Number(stepBtn.dataset.opnameStep), 3));
      input.value = String(next);
      draft.physicalStock = input.value;
      refreshPreview();
      input.focus();
    }
  });

  ctl.wrap.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'opname-scan') {
      event.preventDefault();
      handleOpnameScan(target.value);
    }
  });

  ctl.wrap.addEventListener('input', (event) => {
    if (event.target.id !== 'opname-physical') return;
    draft.physicalStock = event.target.value;
    refreshPreview();
  });
}

function openTransactionDetail(txId) {
  const state = store.getState();
  const tx = state.transactions.find((t) => t.id === txId);
  if (!tx) { toast('Transaksi tidak ditemukan.', 'error'); return; }
  const meta = { in: ['arrow-down-left', 'success'], out: ['arrow-up-right', 'amber'], adjust: ['sliders', 'info'], initial: ['archive', 'slate'] }[tx.type] || ['info', 'info'];
  const signed = tx.type === 'out' ? `-${formatQty(tx.qty)} ${tx.unit}` : tx.type === 'adjust' ? `${formatSignedQty(tx.qty)} ${tx.unit}` : `+${formatQty(tx.qty)} ${tx.unit}`;
  const qtyCls = tx.type === 'out' || (tx.type === 'adjust' && tx.qty < 0) ? 'qty-out' : 'qty-in';
  const partyLabel = tx.type === 'in' ? 'Supplier' : tx.type === 'out' ? 'Tujuan / pelanggan' : tx.type === 'adjust' ? 'Alasan penyesuaian' : 'Sumber';
  const partyValue = tx.type === 'in' || tx.type === 'initial' ? (tx.supplierName || '—') : tx.type === 'out' ? (tx.party || '—') : (tx.reason || '—');
  const createdLabel = `${formatDate(toISODate(new Date(tx.createdAt)), { longMonth: true })}, ${formatTime(tx.createdAt)}`;

  const contentHTML = `
    <div class="modal-body tx-detail-body">
      ${tx.voided ? `<div class="void-banner">${icon('alert-triangle', 18)}<span>Transaksi ini telah dibatalkan${tx.voidedAt ? ` pada ${esc(formatDate(toISODate(new Date(tx.voidedAt)), { longMonth: true }))} pukul ${esc(formatTime(tx.voidedAt))}` : ''}. Stok sudah dikembalikan ke posisi sebelum transaksi.</span></div>` : ''}
      <div class="tx-detail-hero">
        <span class="tx-icon tx-icon-lg tone-${meta[1]}">${icon(meta[0], 23)}</span>
        <div class="row-main">
          <span class="eyebrow-sm">${esc(TX_LABEL[tx.type])}</span>
          <h3>${esc(tx.itemName)}</h3>
          <span class="row-sub"><span class="mono">${esc(tx.itemCode)}</span> • ${esc(tx.number)}</span>
        </div>
        <div class="tx-detail-qty">
          <span class="qty ${qtyCls}">${esc(signed)}</span>
          <small>${formatQty(tx.before)} ${icon('arrow-right', 12)} ${formatQty(tx.after)} ${esc(tx.unit)}</small>
        </div>
      </div>
      <dl class="detail-info">
        <div><dt>Nomor transaksi</dt><dd class="mono">${esc(tx.number)}</dd></div>
        <div><dt>Tanggal transaksi</dt><dd>${esc(formatDate(tx.date, { longMonth: true, weekday: true }))}</dd></div>
        <div><dt>Dicatat pada</dt><dd>${esc(createdLabel)}</dd></div>
        <div><dt>${esc(partyLabel)}</dt><dd>${esc(partyValue)}</dd></div>
        <div><dt>No. referensi</dt><dd>${esc(tx.reference || '—')}</dd></div>
        <div><dt>Stok sebelum</dt><dd>${formatQty(tx.before)} ${esc(tx.unit)}</dd></div>
        <div><dt>Stok sesudah</dt><dd><strong>${formatQty(tx.after)} ${esc(tx.unit)}</strong></dd></div>
        <div><dt>Status</dt><dd>${tx.voided ? '<span class="badge badge-danger">Dibatalkan</span>' : '<span class="badge badge-success">Aktif</span>'}</dd></div>
        <div class="full"><dt>Catatan</dt><dd>${tx.notes ? esc(tx.notes) : 'Tidak ada catatan.'}</dd></div>
      </dl>
    </div>
    <div class="modal-foot modal-foot-split">
      <button type="button" class="btn btn-ghost" data-modal-close>Tutup</button>
      ${tx.voided ? '' : `<button type="button" class="btn btn-danger-outline" id="tx-detail-void">${icon('undo', 16)}Batalkan Transaksi</button>`}
    </div>`;

  const ctl = presentModal({
    title: 'Detail Transaksi',
    subtitle: tx.number,
    iconName: 'file-text',
    tone: 'forest',
    size: 'md',
    contentHTML,
  });
  const voidBtn = ctl.modal.querySelector('#tx-detail-void');
  if (voidBtn) voidBtn.addEventListener('click', () => { ctl.close(); voidTransactionFlow(tx.id); });
}

async function voidTransactionFlow(txId) {
  const state = store.getState();
  const tx = state.transactions.find((t) => t.id === txId);
  if (!tx) { toast('Transaksi tidak ditemukan.', 'error'); return; }
  if (tx.voided) { toast('Transaksi ini sudah dibatalkan sebelumnya.', 'info'); return; }
  const item = state.items.find((it) => it.id === tx.itemId);
  if (!item) { toast('Barang terkait transaksi tidak ditemukan.', 'error'); return; }
  const projected = roundQty(item.stock - txDelta(tx), 3);
  if (projected < 0) {
    toast(`Tidak dapat dibatalkan: stok ${item.name} saat ini ${formatQty(item.stock)} ${item.unit}, sedangkan pembatalan membutuhkan ${formatQty(-txDelta(tx))} ${item.unit}.`, 'error');
    return;
  }
  const ok = await confirmDialog({
    title: 'Batalkan transaksi ini?',
    iconName: 'undo',
    tone: 'danger',
    messageHTML: `
      <p>Transaksi <strong class="mono">${esc(tx.number)}</strong> (${esc(TX_LABEL[tx.type])}) untuk <strong>${esc(tx.itemName)}</strong> akan dibatalkan.</p>
      <p>Stok akan disesuaikan dari <strong>${formatQty(item.stock)}</strong> menjadi <strong>${formatQty(projected)} ${esc(item.unit)}</strong>. Riwayat transaksi tetap tersimpan dengan status dibatalkan.</p>`,
    confirmLabel: 'Ya, Batalkan',
    cancelLabel: 'Kembali',
  });
  if (!ok) return;
  try {
    store.voidTransaction(tx.id);
    renderApp();
    const updated = store.getState().items.find((it) => it.id === item.id);
    toast(`Transaksi ${tx.number} dibatalkan. Stok ${tx.itemName} kini ${formatQty(updated?.stock ?? projected)} ${tx.unit}.`, 'success');
  } catch (err) {
    toast(err.message || 'Gagal membatalkan transaksi.', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Pemasangan aplikasi (PWA)                                           */
/* ------------------------------------------------------------------ */

function showInstallHelp() {
  if (isStandalone()) {
    toast('StokFlow sudah terpasang dan berjalan sebagai aplikasi di perangkat ini.', 'info');
    return;
  }
  const steps = [
    ['Chrome / Edge di komputer', 'Klik ikon <strong>Install</strong> di sisi kanan address bar, atau buka menu tiga titik lalu pilih <strong>Install StokFlow</strong>.'],
    ['Chrome di Android', 'Buka menu tiga titik, lalu pilih <strong>Tambahkan ke layar utama</strong> atau <strong>Install aplikasi</strong>.'],
    ['Safari di iPhone / iPad', 'Ketuk tombol <strong>Bagikan</strong>, lalu pilih <strong>Tambahkan ke Layar Utama</strong>.'],
  ];
  presentModal({
    title: 'Pasang StokFlow di perangkat',
    subtitle: 'Akses lebih cepat, tampil layar penuh, dan tetap bisa digunakan tanpa internet.',
    iconName: 'download',
    tone: 'blue',
    size: 'md',
    contentHTML: `
      <div class="modal-body install-body">
        <div class="install-steps">
          ${steps.map(([title, text], i) => `<div class="install-step"><span class="step-num">${i + 1}</span><div><strong>${title}</strong><p>${text}</p></div></div>`).join('')}
        </div>
        <div class="info-banner">${icon('info', 18)}<p>Pemasangan memerlukan koneksi internet saat pertama kali. Setelah terpasang, seluruh fitur dapat digunakan secara offline.</p></div>
      </div>
      <div class="modal-foot"><button type="button" class="btn btn-primary" data-modal-close>Mengerti</button></div>`,
  });
}

async function handleInstallApp() {
  if (isStandalone()) {
    toast('Aplikasi sudah berjalan dalam mode terpasang.', 'info');
    return;
  }
  if (!deferredInstallPrompt) { showInstallHelp(); return; }
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    renderTopbar();
    if (choice?.outcome === 'accepted') toast('StokFlow berhasil dipasang di perangkat Anda.', 'success');
    else toast('Pemasangan dibatalkan. Anda dapat memasangnya kapan saja melalui Pengaturan.', 'info');
  } catch {
    renderTopbar();
    showInstallHelp();
  }
}

/* ------------------------------------------------------------------ */
/* Filter & pencarian                                                  */
/* ------------------------------------------------------------------ */

const searchTimers = new Map();

function applySearch(key, value, inputId) {
  const [section, prop] = key.split('.');
  if (!ui[section]) return;
  ui[section][prop] = value;
  if ('page' in ui[section]) ui[section].page = 1;
  renderApp('filter');
  restoreFocus(inputId);
}

function applyFilterChange(el) {
  const key = el.dataset.filter;
  if (!key) return;
  const isCheckbox = el.type === 'checkbox';
  const value = isCheckbox ? el.checked : el.value;

  if (key === 'report.onlyMoved') {
    ui.report.onlyMoved = Boolean(value);
    renderApp('filter');
    return;
  }
  if (key === 'report.from' || key === 'report.to') {
    ui.report.preset = 'custom';
    if (key === 'report.from') {
      ui.report.from = value;
      if (ui.report.to && ui.report.from && ui.report.from > ui.report.to) ui.report.to = ui.report.from;
    } else {
      ui.report.to = value;
      if (ui.report.from && ui.report.to && ui.report.to < ui.report.from) ui.report.from = ui.report.to;
    }
    renderApp('filter');
    return;
  }
  if (key === 'tx.from' || key === 'tx.to') {
    if (key === 'tx.from') {
      ui.tx.from = value;
      if (ui.tx.to && ui.tx.from && ui.tx.from > ui.tx.to) ui.tx.to = ui.tx.from;
    } else {
      ui.tx.to = value;
      if (ui.tx.from && ui.tx.to && ui.tx.to < ui.tx.from) ui.tx.from = ui.tx.to;
    }
    ui.tx.page = 1;
    renderApp('filter');
    return;
  }
  const [section, prop] = key.split('.');
  if (!ui[section]) return;
  ui[section][prop] = value;
  if ('page' in ui[section]) ui[section].page = 1;
  renderApp('filter');
}

/* ------------------------------------------------------------------ */
/* Ekspor, backup, reset                                               */
/* ------------------------------------------------------------------ */

function exportItemsCSV() {
  const state = store.getState();
  if (!state.items.length) { toast('Belum ada barang untuk diekspor.', 'warning'); return; }
  const rows = [...state.items]
    .sort((a, b) => a.name.localeCompare(b.name, 'id'))
    .map((it) => [
      it.code, it.barcode, it.name, it.category, it.unit, it.purchaseYear || '', it.stock, it.minStock,
      it.cost, it.price, roundQty(it.stock * it.cost, 2), it.location, it.notes, stockStatus(it).label,
    ]);
  const csv = toCSV([
    'Kode Barang', 'Barcode', 'Nama Barang', 'Kategori', 'Satuan', 'Tahun Pengadaan', 'Stok Saat Ini', 'Stok Minimum',
    'Harga Beli', 'Harga Jual', 'Nilai Stok', 'Lokasi Rak', 'Catatan', 'Status',
  ], rows);
  downloadFile(`daftar-barang_${toISODate()}.csv`, csv, 'text/csv;charset=utf-8');
  toast(`${rows.length} barang berhasil diekspor ke CSV.`, 'success');
}

function exportReportCSV() {
  const state = store.getState();
  if (!state.items.length) { toast('Belum ada data untuk diekspor.', 'warning'); return; }
  const report = buildReport(state, ui.report.from, ui.report.to);
  const rows = (ui.report.onlyMoved ? report.rows.filter((r) => r.count > 0) : report.rows)
    .sort((a, b) => a.item.category.localeCompare(b.item.category, 'id') || a.item.name.localeCompare(b.item.name, 'id'));
  if (!rows.length) { toast('Tidak ada mutasi stok pada periode ini untuk diekspor.', 'warning'); return; }
  const csvRows = rows.map((r) => [
    r.item.code, r.item.name, r.item.category, r.item.unit, r.item.purchaseYear || '',
    r.opening, r.inQty, r.outQty, r.adjQty, r.ending, r.item.minStock, stockStatus(r.item).label,
  ]);
  const csv = toCSV([
    'Kode Barang', 'Nama Barang', 'Kategori', 'Satuan', 'Tahun Pengadaan', 'Stok Awal',
    'Masuk', 'Keluar', 'Penyesuaian', 'Stok Akhir', 'Stok Minimum', 'Status',
  ], csvRows);
  const fromPart = ui.report.from || 'awal';
  const toPart = ui.report.to || toISODate();
  downloadFile(`laporan-mutasi-stok_${fromPart}_${toPart}.csv`, csv, 'text/csv;charset=utf-8');
  toast(`Laporan ${rows.length} barang berhasil diekspor ke CSV.`, 'success');
}

function exportBackupFlow() {
  try {
    // Tandai waktu pencadangan lebih dulu agar nilai lastBackupAt ikut tersimpan di dalam file backup.
    store.markBackup();
    const json = store.exportBackup();
    downloadFile(`stokflow-backup_${toISODate()}.json`, json, 'application/json;charset=utf-8');
    renderApp();
    toast('Backup berhasil diunduh. Simpan file di tempat yang aman.', 'success');
  } catch (err) {
    toast(err.message || 'Gagal membuat backup.', 'error');
  }
}

async function handleBackupFile(file) {
  if (!file) return;
  try {
    const text = await readFileAsText(file);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      toast('File bukan backup StokFlow yang valid (JSON tidak dapat dibaca).', 'error');
      return;
    }
    let preview;
    try {
      preview = normaliseBackupPayload(parsed);
    } catch (err) {
      toast(err.message || 'File backup tidak valid.', 'error');
      return;
    }
    const ok = await confirmDialog({
      title: 'Pulihkan data dari backup?',
      iconName: 'upload',
      tone: 'danger',
      messageHTML: `
        <p>Data saat ini akan <strong>diganti seluruhnya</strong> dengan isi file <strong>${esc(file.name)}</strong>:</p>
        <ul class="confirm-list">
          <li>${preview.items.length} barang</li>
          <li>${preview.suppliers.length} supplier</li>
          <li>${preview.transactions.length} transaksi</li>
        </ul>
        <p class="confirm-warning">Tindakan ini tidak dapat dibatalkan. Pastikan Anda sudah mencadangkan data saat ini.</p>`,
      confirmLabel: 'Pulihkan Data',
    });
    if (!ok) return;
    store.importBackup(text);
    resetAllFilters();
    renderApp();
    toast(`Data berhasil dipulihkan: ${preview.items.length} barang dan ${preview.transactions.length} transaksi.`, 'success');
  } catch (err) {
    toast(err.message || 'Gagal memulihkan backup.', 'error');
  }
}

async function resetDemoFlow() {
  const ok = await confirmDialog({
    title: 'Muat ulang data contoh?',
    iconName: 'refresh',
    tone: 'danger',
    messageHTML: `
      <p>Seluruh data saat ini — barang, supplier, transaksi, dan profil usaha — akan diganti dengan data contoh bawaan StokFlow.</p>
      <p class="confirm-warning">Semua perubahan Anda akan hilang dan tidak dapat dikembalikan.</p>`,
    confirmLabel: 'Muat Data Contoh',
  });
  if (!ok) return;
  try {
    store.resetDemo();
    resetAllFilters();
    renderApp();
    toast('Data contoh berhasil dimuat ulang.', 'success');
  } catch (err) {
    toast(err.message || 'Gagal memuat data contoh.', 'error');
  }
}

async function clearAllFlow() {
  const ok = await confirmDialog({
    title: 'Kosongkan semua data?',
    iconName: 'trash',
    tone: 'danger',
    messageHTML: `
      <p>Semua <strong>barang, supplier, dan transaksi</strong> akan dihapus permanen. Profil usaha Anda tetap dipertahankan.</p>
      <p class="confirm-warning">Tindakan ini tidak dapat dibatalkan. Unduh backup terlebih dahulu jika data masih dibutuhkan.</p>`,
    confirmLabel: 'Ya, Kosongkan Data',
  });
  if (!ok) return;
  try {
    store.clearAll();
    resetAllFilters();
    if (location.hash === '#/dashboard') renderApp();
    else location.hash = '#/dashboard';
    toast('Semua data barang, supplier, dan transaksi telah dikosongkan.', 'success');
  } catch (err) {
    toast(err.message || 'Gagal mengosongkan data.', 'error');
  }
}

function saveSettingsForm(form) {
  clearFormError(form);
  const fd = new FormData(form);
  try {
    store.updateSettings({
      businessName: String(fd.get('businessName') || ''),
      ownerName: String(fd.get('ownerName') || ''),
      phone: String(fd.get('phone') || ''),
      email: String(fd.get('email') || ''),
      address: String(fd.get('address') || ''),
      footerNote: String(fd.get('footerNote') || ''),
    });
    renderApp();
    toast('Profil usaha berhasil disimpan.', 'success');
  } catch (err) {
    setFormError(form, err.message || 'Gagal menyimpan profil usaha.');
  }
}

/* ------------------------------------------------------------------ */
/* Sinkronisasi cloud — formulir & aksi                                */
/* ------------------------------------------------------------------ */

function setSyncBusy(form, busy) {
  form.querySelectorAll('button').forEach((btn) => { btn.disabled = busy; });
}

function showFormNotice(form, message) {
  const box = form.querySelector('.form-error');
  if (!box) { toast(message, 'success'); return; }
  box.classList.add('is-success');
  box.innerHTML = `${icon('check-circle', 18)}<span>${esc(message)}</span>`;
  box.hidden = false;
}

async function saveSyncConfigForm(form) {
  clearFormError(form);
  setSyncBusy(form, true);
  try {
    await sync.configure(form.querySelector('#sync-url')?.value || '', form.querySelector('#sync-key')?.value || '');
    toast('Proyek Supabase tersimpan. Silakan masuk atau daftar akun untuk mulai sinkron.', 'success', 'Sinkronisasi cloud');
    updateSyncUI();
  } catch (err) {
    if (form.isConnected) setFormError(form, err?.message || 'Konfigurasi sinkronisasi tidak valid.');
  } finally {
    if (form.isConnected) setSyncBusy(form, false);
  }
}

function finishSyncAuth() {
  renderApp();
  const st = sync.getStatus();
  if (st.signedIn && st.lastError) {
    toast(`Berhasil masuk, tetapi sinkronisasi belum berhasil: ${st.lastError}`, 'error', 'Sinkronisasi cloud');
  } else if (st.signedIn) {
    toast('Berhasil masuk. Data telah disinkronkan dengan cloud.', 'success', 'Sinkronisasi cloud');
  }
}

async function saveSyncAuthForm(form, mode = 'in') {
  clearFormError(form);
  const email = form.querySelector('#sync-email')?.value || '';
  const password = form.querySelector('#sync-password')?.value || '';
  setSyncBusy(form, true);
  try {
    if (mode === 'up') {
      const res = await sync.signUp(email, password);
      if (res.needsConfirmation) {
        if (form.isConnected) showFormNotice(form, 'Akun berhasil dibuat. Buka tautan konfirmasi di kotak masuk email Anda, lalu masuk di sini.');
        toast('Cek email Anda untuk mengonfirmasi akun sebelum masuk.', 'info', 'Pendaftaran berhasil');
        return;
      }
    } else {
      await sync.signIn(email, password);
    }
    finishSyncAuth();
  } catch (err) {
    const message = err?.message || (mode === 'up' ? 'Gagal mendaftar akun.' : 'Gagal masuk.');
    if (form.isConnected) setFormError(form, message);
    else toast(message, 'error', 'Sinkronisasi cloud');
  } finally {
    if (form.isConnected) setSyncBusy(form, false);
  }
}

async function syncNowFlow(actionEl) {
  if (actionEl && actionEl.dataset.busy === '1') return;
  if (actionEl) {
    actionEl.dataset.busy = '1';
    actionEl.disabled = true;
  }
  const res = await sync.syncNow({ reason: 'manual' });
  if (res.ok) {
    const sum = res.summary || {};
    const extra = [
      sum.pushed ? `${sum.pushed} perubahan dikirim` : '',
      sum.duplicates ? `${sum.duplicates} bentrok kode/barcode dirapikan` : '',
    ].filter(Boolean).join(', ');
    if (extra) toast(`Sinkronisasi selesai: ${extra}.`, 'success', 'Sinkronisasi cloud');
    else if (sum.changed) toast('Sinkronisasi selesai: data terbaru dari cloud telah diterima.', 'success', 'Sinkronisasi cloud');
    else toast('Data sudah tersinkron dengan cloud.', 'success', 'Sinkronisasi cloud');
  } else {
    toast(res.error?.message || 'Sinkronisasi gagal.', 'error', 'Sinkronisasi cloud');
  }
  updateSyncUI();
  if (pendingSyncRender && canAutoRender()) renderApp();
}

async function resetSyncConfigFlow() {
  const ok = await confirmDialog({
    title: 'Hapus konfigurasi sinkronisasi?',
    iconName: 'cloud-off',
    tone: 'danger',
    messageHTML: `
      <p>URL proyek, kunci anon, dan sesi akun di perangkat ini akan dihapus.</p>
      <ul class="confirm-list">
        <li>Data di cloud <strong>tidak ikut terhapus</strong></li>
        <li>Data lokal di perangkat ini tetap tersimpan</li>
      </ul>
      <p class="confirm-warning">Untuk berbagi data lagi, masukkan kembali URL dan kunci proyek Supabase.</p>`,
    confirmLabel: 'Hapus Konfigurasi',
  });
  if (!ok) return;
  sync.resetConfig();
  if (ui.route === 'settings') renderApp();
  toast('Konfigurasi sinkronisasi cloud dihapus. Data lokal tetap tersimpan.', 'info');
}

/* ------------------------------------------------------------------ */
/* Event global                                                        */
/* ------------------------------------------------------------------ */

async function handleActionClick(actionEl, event) {
  const action = actionEl.dataset.action;
  switch (action) {
    case 'open-sidebar':
      ui.sidebarOpen = true;
      document.body.classList.add('sidebar-open');
      break;
    case 'close-sidebar':
      ui.sidebarOpen = false;
      document.body.classList.remove('sidebar-open');
      break;
    case 'add-item':
      openItemModal();
      break;
    case 'edit-item':
      openItemModal(actionEl.dataset.id);
      break;
    case 'view-item':
      openItemDetail(actionEl.dataset.id);
      break;
    case 'delete-item':
      deleteItemFlow(actionEl.dataset.id);
      break;
    case 'restock-item':
      openTransactionModal('in', actionEl.dataset.id);
      break;
    case 'open-tx-picker':
      openTxPicker();
      break;
    case 'open-tx-modal':
      openTransactionModal(actionEl.dataset.type || 'in', actionEl.dataset.item || null);
      break;
    case 'open-opname':
      openOpnameModal();
      break;
    case 'dead-window':
      ui.report.deadDays = [30, 60, 90].includes(Number(actionEl.dataset.days)) ? Number(actionEl.dataset.days) : 30;
      renderApp('filter');
      break;
    case 'view-tx':
      openTransactionDetail(actionEl.dataset.id);
      break;
    case 'void-tx':
      voidTransactionFlow(actionEl.dataset.id);
      break;
    case 'add-supplier':
      openSupplierModal();
      break;
    case 'edit-supplier':
      openSupplierModal(actionEl.dataset.id);
      break;
    case 'delete-supplier':
      deleteSupplierFlow(actionEl.dataset.id);
      break;
    case 'goto-page': {
      const scope = actionEl.dataset.scope;
      const page = Number(actionEl.dataset.page);
      if (!ui[scope] || !Number.isFinite(page)) break;
      ui[scope].page = Math.max(1, page);
      renderApp('filter');
      const target = document.querySelector('.table-card');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      break;
    }
    case 'reset-item-filters':
      ui.items = defaultItemsFilter();
      if (location.hash.startsWith('#/items?')) history.replaceState(null, '', '#/items');
      renderApp('filter');
      break;
    case 'reset-tx-filters':
      ui.tx = defaultTxFilter();
      renderApp('filter');
      break;
    case 'reset-supplier-search':
      ui.suppliers.search = '';
      renderApp('filter');
      restoreFocus('suppliers-search');
      break;
    case 'report-preset':
      applyReportPreset(actionEl.dataset.preset || '30d');
      renderApp('filter');
      break;
    case 'export-report-csv':
      exportReportCSV();
      break;
    case 'print-report':
      window.print();
      break;
    case 'export-items-csv':
      exportItemsCSV();
      break;
    case 'print-labels':
      openLabelModal();
      break;
    case 'export-backup':
      exportBackupFlow();
      break;
    case 'import-backup':
      document.getElementById('backup-file')?.click();
      break;
    case 'reset-demo':
      await resetDemoFlow();
      break;
    case 'clear-all':
      await clearAllFlow();
      break;
    case 'install-app':
      await handleInstallApp();
      break;
    case 'sync-signup': {
      const form = document.getElementById('sync-auth-form');
      if (form) await saveSyncAuthForm(form, 'up');
      break;
    }
    case 'sync-now':
      await syncNowFlow(actionEl);
      break;
    case 'sync-signout':
      await sync.signOut();
      if (ui.route === 'settings') renderApp();
      else updateSyncUI();
      toast('Anda telah keluar dari akun sinkronisasi. Data tetap tersimpan di perangkat ini.', 'info');
      break;
    case 'sync-reset-config':
      await resetSyncConfigFlow();
      break;
    default:
      break;
  }
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    const navLink = event.target.closest('.sidebar .nav-link');
    if (navLink) {
      ui.sidebarOpen = false;
      document.body.classList.remove('sidebar-open');
      const href = navLink.getAttribute('href') || '';
      if (href === `#/${ui.route}`) {
        event.preventDefault();
        handleRouteChange();
      }
      return;
    }
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl || actionEl.disabled) return;
    if (actionEl.closest('.modal')) return;
    handleActionClick(actionEl, event);
  });

  document.addEventListener('input', (event) => {
    const el = event.target.closest('[data-filter]');
    if (!el || el.type !== 'search') return;
    const key = el.dataset.filter;
    const value = el.value;
    const inputId = el.id;
    clearTimeout(searchTimers.get(key));
    searchTimers.set(key, setTimeout(() => applySearch(key, value, inputId), 170));
  });

  document.addEventListener('change', (event) => {
    const el = event.target;
    if (el && el.id === 'backup-file') {
      const file = el.files && el.files[0];
      handleBackupFile(file);
      return;
    }
    const filterEl = el.closest('[data-filter]');
    if (filterEl) {
      if (filterEl.type === 'search') return;
      applyFilterChange(filterEl);
    }
  });

  document.addEventListener('submit', (event) => {
    const form = event.target.closest('#settings-form, #sync-config-form, #sync-auth-form');
    if (!form) return;
    event.preventDefault();
    if (form.id === 'settings-form') saveSettingsForm(form);
    else if (form.id === 'sync-config-form') saveSyncConfigForm(form);
    else if (form.id === 'sync-auth-form') saveSyncAuthForm(form, 'in');
  });

  document.addEventListener('focusout', () => {
    if (!pendingSyncRender) return;
    setTimeout(() => {
      if (pendingSyncRender && canAutoRender()) renderApp();
    }, 0);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const st = sync.getStatus();
    if (st.configured && st.signedIn && st.online) {
      if (!st.lastSyncAt || Date.now() - Date.parse(st.lastSyncAt) > 4000) sync.syncNow({ reason: 'visible' });
    }
    setTimeout(maybeShowRestockNotice, 500);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (activeScanner) {
      event.preventDefault();
      closeScanner();
    } else if (activeModal) {
      event.preventDefault();
      closeModal(false);
    } else if (ui.sidebarOpen) {
      ui.sidebarOpen = false;
      document.body.classList.remove('sidebar-open');
    }
  });

  window.addEventListener('afterprint', cleanupLabelPrint);
  window.addEventListener('hashchange', handleRouteChange);

  window.addEventListener('online', () => {
    isOnline = true;
    sync.setOnline(true);
    renderApp();
    toast('Kembali online. Semua data tetap tersimpan di perangkat ini.', 'info');
  });
  window.addEventListener('offline', () => {
    isOnline = false;
    sync.setOnline(false);
    renderApp();
    toast('Anda sedang offline. StokFlow tetap dapat digunakan seperti biasa.', 'info');
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    renderTopbar();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    renderTopbar();
    toast('StokFlow berhasil dipasang. Buka dari ikon aplikasi di perangkat Anda.', 'success');
  });
}

/* ------------------------------------------------------------------ */
/* Inisialisasi aplikasi                                               */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Pengingat stok menipis saat aplikasi dibuka                         */
/* ------------------------------------------------------------------ */

const RESTOCK_NOTICE_KEY = 'stokflow_restock_notice_v1';

function maybeShowRestockNotice() {
  try {
    if (store.isPristineSeed() || activeModal || activeScanner) return;
    const today = toISODate();
    if (localStorage.getItem(RESTOCK_NOTICE_KEY) === today) return;
    const state = store.getState();
    const alerts = state.items
      .filter((i) => i.stock <= i.minStock)
      .sort((a, b) => {
        const ra = a.stock <= 0 ? -1 : a.stock / Math.max(a.minStock, 1);
        const rb = b.stock <= 0 ? -1 : b.stock / Math.max(b.minStock, 1);
        return ra - rb || a.name.localeCompare(b.name, 'id');
      });
    if (!alerts.length) return;
    const outCount = alerts.filter((i) => i.stock <= 0).length;
    const lowCount = alerts.length - outCount;
    const subtitle = [outCount ? `${outCount} barang habis` : '', lowCount ? `${lowCount} barang menipis` : ''].filter(Boolean).join(' • ');
    const rows = alerts.slice(0, 5).map((item) => `
      <li class="alert-row">
        <span class="avatar avatar-sm tone-${categoryTone(item.category)}" aria-hidden="true">${esc(initials(item.name))}</span>
        <div class="row-main">
          <strong class="row-title">${esc(item.name)}</strong>
          <span class="row-sub">${esc(item.code)} • min. ${formatQty(item.minStock)} ${esc(item.unit)}</span>
        </div>
        <div class="alert-stock">
          <span class="stock-now">${formatQty(item.stock)} <small>${esc(item.unit)}</small></span>
          ${statusBadgeFor(item)}
        </div>
      </li>`).join('');
    const ctl = presentModal({
      title: 'Ada barang yang perlu restok',
      subtitle,
      iconName: 'alert-triangle',
      tone: 'amber',
      size: 'sm',
      contentHTML: `
        <div class="modal-body restock-reminder-body">
          <ul class="alert-list restock-reminder-list">${rows}</ul>
          ${alerts.length > 5 ? `<p class="restock-more">dan ${alerts.length - 5} barang lainnya.</p>` : ''}
          <p class="restock-note">${icon('info', 15)} Peringatan ini tampil sekali sehari saat aplikasi dibuka.</p>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-secondary" data-modal-close>Nanti saja</button>
          <button type="button" class="btn btn-primary" id="restock-view-all">${icon('package', 16)}Lihat daftar barang</button>
        </div>`,
      initialFocus: '#restock-view-all',
    });
    try { localStorage.setItem(RESTOCK_NOTICE_KEY, today); } catch { /* abaikan */ }
    ctl.modal.querySelector('#restock-view-all')?.addEventListener('click', () => {
      ctl.close(true);
      if (location.hash === '#/items?status=alert') handleRouteChange();
      else location.hash = '#/items?status=alert';
    });
  } catch (err) {
    console.warn('Pengingat restok dilewati:', err?.message || err);
  }
}

let swRefreshing = false;

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  // Bila versi baru mengambil alih (controllerchange), muat ulang sekali agar
  // halaman yang masih memakai aset lama langsung memakai versi terbaru.
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || swRefreshing) return;
    swRefreshing = true;
    location.reload();
  });
  navigator.serviceWorker.register('./sw.js').catch((err) => {
    console.warn('Service worker gagal didaftarkan:', err);
  });
}

function init() {
  applyReportPreset('30d');
  bindEvents();
  if (!location.hash || location.hash === '#' || location.hash === '#/') {
    history.replaceState(null, '', '#/dashboard');
  }
  handleRouteChange();
  if (document.readyState === 'complete') registerServiceWorker();
  else window.addEventListener('load', registerServiceWorker, { once: true });
  sync.startAutoSync(60000);
  // Sinkronkan sekali saat aplikasi dibuka (bila sudah masuk akun & online).
  setTimeout(() => {
    const st = sync.getStatus();
    if (st.configured && st.signedIn && st.online) sync.syncNow({ reason: 'startup' });
  }, 700);
  // Pengingat stok menipis/habis: tampil sekali sehari saat aplikasi dibuka.
  // Pemeriksaan kedua menjadi cadangan bila sinkronisasi awal masih berjalan.
  setTimeout(maybeShowRestockNotice, 1300);
  setTimeout(maybeShowRestockNotice, 4200);
}

init();
