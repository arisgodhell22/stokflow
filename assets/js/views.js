import { icon } from './icons.js';
import { TX_LABEL, txDelta, txParty, buildReport, buildProfitReport, buildDeadStock } from './store.js';
import {
  escapeHTML as esc, formatQty, formatCurrency, formatCompactCurrency, formatSignedQty,
  formatDate, formatDayShort, formatRelative, formatPercent, formatDateRange,
  formatFileSize, formatMonthYear, todayLong, greeting, stockStatus, categoryTone,
  initials, toISODate, addDays, deburrSearch, clamp,
} from './utils.js';

/* ------------------------------------------------------------------ */
/* Komponen kecil yang dipakai ulang                                    */
/* ------------------------------------------------------------------ */

function itemAvatar(item, size = 'md') {
  return `<span class="avatar avatar-${size} tone-${categoryTone(item.category)}" aria-hidden="true">${esc(initials(item.name))}</span>`;
}

function statusBadge(item, extraClass = '') {
  const st = stockStatus(item);
  const dot = st.key === 'safe' ? 'check' : st.key === 'low' ? 'alert-triangle' : 'x';
  return `<span class="badge badge-${st.tone}${extraClass ? ` ${extraClass}` : ''}">${icon(dot, 12)}${st.label}</span>`;
}

const TX_META = {
  in: { tone: 'success', icon: 'arrow-down-left' },
  out: { tone: 'warning', icon: 'arrow-up-right' },
  adjust: { tone: 'info', icon: 'sliders' },
  initial: { tone: 'slate', icon: 'archive' },
};

function txBadge(type, compact = false) {
  const meta = TX_META[type] || TX_META.adjust;
  const label = compact && type === 'initial' ? 'Saldo awal' : TX_LABEL[type];
  return `<span class="badge badge-${meta.tone} badge-tx">${icon(meta.icon, 12)}${label}</span>`;
}

function txSigned(tx, withUnit = false) {
  let text;
  if (tx.type === 'out') text = `-${formatQty(tx.qty)}`;
  else if (tx.type === 'adjust') text = formatSignedQty(tx.qty);
  else text = `+${formatQty(tx.qty)}`;
  return withUnit ? `${text} ${esc(tx.unit)}` : text;
}

function txQtyClass(tx) {
  if (tx.type === 'out') return 'qty-out';
  if (tx.type === 'adjust') return tx.qty > 0 ? 'qty-in' : tx.qty < 0 ? 'qty-out' : 'qty-flat';
  return 'qty-in';
}

function sortTxDesc(list) {
  return [...list].sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt.localeCompare(a.createdAt)) || (b.id.localeCompare(a.id)));
}

function truncate(text, max = 40) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function emptyState({ iconName = 'package', title, text, action = '' }) {
  return `
    <div class="empty-state">
      <div class="empty-icon">${icon(iconName, 30)}</div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      ${action ? `<div class="empty-action">${action}</div>` : ''}
    </div>`;
}

function pageHead({ eyebrow, title, subtitle, actions = '' }) {
  return `
    <div class="page-head">
      <div class="page-head-copy">
        ${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ''}
        <h1>${esc(title)}</h1>
        ${subtitle ? `<p class="page-sub">${subtitle}</p>` : ''}
      </div>
      ${actions ? `<div class="page-actions">${actions}</div>` : ''}
    </div>`;
}

function pageNumbers(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, current, current - 1, current + 1]);
  if (current <= 3) [2, 3, 4].forEach((p) => pages.add(p));
  if (current >= total - 2) [total - 3, total - 2, total - 1].forEach((p) => pages.add(p));
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const result = [];
  let prev = 0;
  for (const p of sorted) {
    if (p - prev > 1) result.push('…');
    result.push(p);
    prev = p;
  }
  return result;
}

function pagination({ scope, page, totalPages, totalItems, perPage, label = 'data' }) {
  if (!totalItems) return '';
  const from = (page - 1) * perPage + 1;
  const to = Math.min(page * perPage, totalItems);
  const numbers = pageNumbers(page, totalPages).map((p) => (p === '…'
    ? '<span class="page-ellipsis" aria-hidden="true">…</span>'
    : `<button type="button" class="page-btn${p === page ? ' is-active' : ''}" data-action="goto-page" data-scope="${scope}" data-page="${p}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`)).join('');
  return `
    <footer class="table-foot">
      <p>Menampilkan <strong>${from}–${to}</strong> dari <strong>${totalItems}</strong> ${esc(label)}</p>
      <nav class="pagination" aria-label="Navigasi halaman">
        <button type="button" class="page-btn page-arrow" data-action="goto-page" data-scope="${scope}" data-page="${page - 1}" aria-label="Halaman sebelumnya" ${page <= 1 ? 'disabled' : ''}>${icon('chevron-left', 16)}</button>
        ${numbers}
        <button type="button" class="page-btn page-arrow" data-action="goto-page" data-scope="${scope}" data-page="${page + 1}" aria-label="Halaman berikutnya" ${page >= totalPages ? 'disabled' : ''}>${icon('chevron-right', 16)}</button>
      </nav>
    </footer>`;
}

/* ------------------------------------------------------------------ */
/* DASHBOARD                                                            */
/* ------------------------------------------------------------------ */

function niceChartMax(maxValue) {
  if (maxValue <= 0) return { yMax: 4, step: 1 };
  const rough = maxValue / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const n = rough / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  const step = nice * pow;
  return { yMax: Math.ceil(maxValue / step) * step, step };
}

function renderFlowChart(activeTx) {
  const today = toISODate();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const series = days.map((date) => {
    const list = activeTx.filter((tx) => tx.date === date);
    return {
      date,
      inQty: list.filter((tx) => tx.type === 'in' || tx.type === 'initial').reduce((s, tx) => s + tx.qty, 0),
      outQty: list.filter((tx) => tx.type === 'out').reduce((s, tx) => s + tx.qty, 0),
    };
  });
  const totalIn = series.reduce((s, d) => s + d.inQty, 0);
  const totalOut = series.reduce((s, d) => s + d.outQty, 0);
  const maxVal = Math.max(...series.flatMap((d) => [d.inQty, d.outQty]), 0);
  const { yMax, step } = niceChartMax(maxVal);
  const W = 760;
  const H = 268;
  const left = 42;
  const right = 14;
  const top = 18;
  const bottom = 42;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const baseY = top + plotH;
  const slot = plotW / 7;
  const barW = 16;
  const gap = 5;

  const yOf = (v) => top + plotH - (v / yMax) * plotH;
  const ticks = [];
  for (let v = 0; v <= yMax + step / 2; v += step) ticks.push(v);

  const grid = ticks.map((v) => {
    const y = yOf(v).toFixed(1);
    return `<line x1="${left}" y1="${y}" x2="${W - right}" y2="${y}" class="${v === 0 ? 'chart-baseline' : 'chart-grid'}"/>`
      + `<text x="${left - 10}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-label">${formatQty(v)}</text>`;
  }).join('');

  const bars = series.map((d, i) => {
    const center = left + slot * (i + 0.5);
    const inH = Math.max(d.inQty > 0 ? 4 : 2, (d.inQty / yMax) * plotH);
    const outH = Math.max(d.outQty > 0 ? 4 : 2, (d.outQty / yMax) * plotH);
    const inX = center - gap / 2 - barW;
    const outX = center + gap / 2;
    const inY = baseY - inH;
    const outY = baseY - outH;
    const isToday = d.date === today;
    const label = formatDayShort(d.date);
    return `
      <g class="chart-group">
        <rect class="chart-bar chart-bar-in" x="${inX.toFixed(1)}" y="${inY.toFixed(1)}" width="${barW}" height="${inH.toFixed(1)}" rx="5" style="--i:${i}" fill="url(#gradIn)"><title>${label}: ${formatQty(d.inQty)} unit masuk</title></rect>
        <rect class="chart-bar chart-bar-out" x="${outX.toFixed(1)}" y="${outY.toFixed(1)}" width="${barW}" height="${outH.toFixed(1)}" rx="5" style="--i:${i}" fill="url(#gradOut)"><title>${label}: ${formatQty(d.outQty)} unit keluar</title></rect>
        <text x="${center.toFixed(1)}" y="${H - 14}" text-anchor="middle" class="chart-x-label${isToday ? ' is-today' : ''}">${isToday ? 'Hari ini' : label}</text>
      </g>`;
  }).join('');

  const overlay = (totalIn + totalOut === 0)
    ? `<div class="chart-empty"><span>${icon('chart', 22)}</span><p>Belum ada aktivitas stok dalam 7 hari terakhir.</p></div>`
    : '';

  return `
    <section class="card chart-card">
      <div class="card-head chart-head">
        <div>
          <h2>Arus stok 7 hari terakhir</h2>
          <p>Perbandingan unit barang masuk dan keluar setiap hari.</p>
        </div>
        <div class="chart-legend" aria-label="Legenda grafik">
          <span><i class="legend-dot legend-in"></i>Masuk <strong>${formatQty(totalIn)}</strong></span>
          <span><i class="legend-dot legend-out"></i>Keluar <strong>${formatQty(totalOut)}</strong></span>
        </div>
      </div>
      <div class="chart-wrap">
        <svg class="flow-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Grafik arus stok tujuh hari terakhir. Total masuk ${formatQty(totalIn)} unit dan keluar ${formatQty(totalOut)} unit.">
          <defs>
            <linearGradient id="gradIn" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#22A170"/>
              <stop offset="100%" stop-color="#6DD3A6"/>
            </linearGradient>
            <linearGradient id="gradOut" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#EE9A3A"/>
              <stop offset="100%" stop-color="#F8C681"/>
            </linearGradient>
          </defs>
          ${grid}
          ${bars}
        </svg>
        ${overlay}
      </div>
    </section>`;
}

function renderCategoryCard(items) {
  const map = new Map();
  for (const item of items) {
    const key = item.category || 'Umum';
    const cur = map.get(key) || { name: key, units: 0, value: 0, sku: 0 };
    cur.units += item.stock;
    cur.value += item.stock * item.cost;
    cur.sku += 1;
    map.set(key, cur);
  }
  const cats = [...map.values()].sort((a, b) => b.units - a.units || a.name.localeCompare(b.name));
  const totalUnits = cats.reduce((s, c) => s + c.units, 0);
  const maxUnits = Math.max(...cats.map((c) => c.units), 1);

  const body = cats.length === 0
    ? emptyState({ iconName: 'layers', title: 'Belum ada kategori', text: 'Kategori terbentuk otomatis saat Anda menambahkan barang.' })
    : `<ul class="cat-list">
        ${cats.map((c) => {
          const share = totalUnits > 0 ? (c.units / totalUnits) * 100 : 0;
          const width = Math.max(c.units > 0 ? 4 : 0, (c.units / maxUnits) * 100);
          return `<li class="cat-row tone-${categoryTone(c.name)}">
            <div class="cat-line">
              <span class="cat-name"><i class="cat-dot"></i>${esc(c.name)}<small>${c.sku} barang</small></span>
              <span class="cat-units"><strong>${formatQty(c.units)}</strong> unit <small>(${formatPercent(share)})</small></span>
            </div>
            <div class="cat-bar"><span style="width:${width.toFixed(1)}%"></span></div>
          </li>`;
        }).join('')}
      </ul>
      <div class="cat-foot"><span>Total</span><strong>${formatQty(totalUnits)} unit • ${cats.length} kategori</strong></div>`;

  return `
    <section class="card category-card">
      <div class="card-head">
        <div>
          <h2>Komposisi kategori</h2>
          <p>Sebaran unit stok saat ini.</p>
        </div>
        <a href="#/items" class="icon-link" aria-label="Lihat semua barang" title="Lihat semua barang">${icon('arrow-up-right', 18)}</a>
      </div>
      ${body}
    </section>`;
}

export function viewDashboard({ state }) {
  const { items, settings, transactions, suppliers } = state;
  const activeTx = transactions.filter((tx) => !tx.voided);
  const categories = [...new Set(items.map((i) => i.category).filter(Boolean))];
  const totalUnits = items.reduce((s, i) => s + i.stock, 0);
  const totalValue = items.reduce((s, i) => s + i.stock * i.cost, 0);
  const today = toISODate();
  const monthStart = `${today.slice(0, 8)}01`;
  const monthNet = activeTx.filter((t) => t.date >= monthStart && t.date <= today).reduce((s, t) => s + txDelta(t), 0);
  const alerts = items
    .filter((i) => i.stock <= i.minStock)
    .sort((a, b) => {
      const ra = a.stock <= 0 ? -1 : a.stock / Math.max(a.minStock, 1);
      const rb = b.stock <= 0 ? -1 : b.stock / Math.max(b.minStock, 1);
      return ra - rb || a.name.localeCompare(b.name);
    });
  const outCount = alerts.filter((i) => i.stock <= 0).length;
  const lowCount = alerts.length - outCount;
  const recent = sortTxDesc(activeTx).slice(0, 5);
  const ownerFirst = (settings.ownerName || '').trim().split(/\s+/)[0] || 'Admin';
  const safeCount = items.length - alerts.length;

  const netTone = monthNet > 0 ? 'up' : monthNet < 0 ? 'down' : 'flat';
  const netIcon = monthNet > 0 ? 'trending-up' : monthNet < 0 ? 'trending-down' : 'minus';
  const netLabel = monthNet === 0
    ? 'Belum ada pergerakan bulan ini'
    : `Arus bersih ${monthNet > 0 ? '+' : ''}${formatQty(monthNet)} unit bulan ini`;

  return `
    <section class="page dashboard-page">
      <div class="page-head dashboard-head">
        <div class="page-head-copy">
          <p class="eyebrow">Ringkasan persediaan</p>
          <h1>${esc(greeting())}, ${esc(ownerFirst)}</h1>
          <p class="page-sub">Kondisi stok <strong>${esc(settings.businessName)}</strong> per ${esc(todayLong())}.</p>
        </div>
        <div class="page-actions">
          <a class="btn btn-secondary" href="#/reports">${icon('chart', 18)}Lihat laporan</a>
        </div>
      </div>

      <div class="metrics-grid">
        <article class="metric-card metric-hero">
          <div class="metric-top">
            <span class="metric-label">Nilai persediaan</span>
            <span class="metric-icon">${icon('wallet', 20)}</span>
          </div>
          <div class="metric-value" title="${esc(formatCurrency(totalValue))}">${esc(formatCompactCurrency(totalValue))}</div>
          <div class="metric-foot"><span>${esc(formatCurrency(totalValue))}</span><i class="metric-sep"></i><span>harga beli</span></div>
        </article>

        <article class="metric-card">
          <div class="metric-top">
            <span class="metric-label">Total SKU</span>
            <span class="metric-icon tone-blue">${icon('package', 20)}</span>
          </div>
          <div class="metric-value">${formatQty(items.length)}</div>
          <div class="metric-foot"><span>${categories.length} kategori</span><i class="metric-sep"></i><span>${suppliers.length} supplier</span></div>
        </article>

        <article class="metric-card">
          <div class="metric-top">
            <span class="metric-label">Total unit stok</span>
            <span class="metric-icon tone-mint">${icon('layers', 20)}</span>
          </div>
          <div class="metric-value">${formatQty(totalUnits)}</div>
          <div class="metric-foot metric-net metric-net-${netTone}">${icon(netIcon, 14)}<span>${esc(netLabel)}</span></div>
        </article>

        <article class="metric-card${alerts.length ? ' metric-attention' : ''}">
          <div class="metric-top">
            <span class="metric-label">Perlu restok</span>
            <span class="metric-icon ${alerts.length ? 'tone-amber' : 'tone-mint'}">${icon(alerts.length ? 'alert-triangle' : 'shield', 20)}</span>
          </div>
          <div class="metric-value">${formatQty(alerts.length)}</div>
          <div class="metric-foot metric-alert-foot">
            <span>${alerts.length ? `${outCount} habis • ${lowCount} menipis` : 'Semua stok aman'}</span>
            ${alerts.length ? `<a href="#/items?status=alert" class="metric-link">Lihat daftar ${icon('arrow-right', 13)}</a>` : ''}
          </div>
        </article>
      </div>

      <div class="dash-main-grid">
        ${renderFlowChart(activeTx)}
        ${renderCategoryCard(items)}
      </div>

      <div class="dash-bottom-grid">
        <section class="card list-card">
          <div class="card-head">
            <div class="card-title-group">
              <span class="section-icon tone-amber">${icon('alert-triangle', 19)}</span>
              <div>
                <h2>Perlu segera restok</h2>
                <p>Barang dengan stok di bawah atau sama dengan batas minimum.</p>
              </div>
            </div>
            ${alerts.length ? `<span class="count-pill count-pill-warning">${alerts.length} barang</span>` : ''}
          </div>
          ${alerts.length === 0
            ? emptyState({
              iconName: 'shield',
              title: items.length ? 'Semua stok aman' : 'Belum ada barang',
              text: items.length ? 'Tidak ada barang yang mencapai batas minimum. Pertahankan!' : 'Tambahkan barang agar peringatan stok rendah dapat dipantau di sini.',
              action: items.length ? '' : `<button type="button" class="btn btn-primary btn-sm" data-action="add-item">${icon('plus', 16)}Tambah Barang</button>`,
            })
            : `<ul class="alert-list">
                ${alerts.slice(0, 5).map((item) => `
                  <li class="alert-row">
                    ${itemAvatar(item)}
                    <div class="row-main">
                      <button type="button" class="row-title linklike" data-action="view-item" data-id="${esc(item.id)}">${esc(item.name)}</button>
                      <span class="row-sub">${esc(item.code)} • min. ${formatQty(item.minStock)} ${esc(item.unit)}</span>
                    </div>
                    <div class="alert-stock">
                      <span class="stock-now">${formatQty(item.stock)} <small>${esc(item.unit)}</small></span>
                      ${statusBadge(item)}
                    </div>
                    <button type="button" class="btn btn-soft btn-sm" data-action="restock-item" data-id="${esc(item.id)}" title="Catat barang masuk untuk ${esc(item.name)}">${icon('plus', 15)}Restok</button>
                  </li>`).join('')}
              </ul>
              ${alerts.length > 5 ? `<div class="card-foot-link"><a href="#/items?status=alert" class="link-arrow">Lihat semua ${alerts.length} barang ${icon('arrow-right', 15)}</a></div>` : ''}`}
        </section>

        <section class="card list-card">
          <div class="card-head">
            <div class="card-title-group">
              <span class="section-icon tone-mint">${icon('transactions', 19)}</span>
              <div>
                <h2>Aktivitas terbaru</h2>
                <p>Perubahan stok yang terakhir dicatat.</p>
              </div>
            </div>
            <a href="#/transactions" class="link-arrow link-arrow-muted">Semua ${icon('arrow-right', 15)}</a>
          </div>
          ${recent.length === 0
            ? emptyState({
              iconName: 'transactions',
              title: 'Belum ada transaksi',
              text: 'Catat barang masuk atau keluar pertama Anda untuk melihat riwayatnya di sini.',
              action: `<button type="button" class="btn btn-primary btn-sm" data-action="open-tx-modal" data-type="in">${icon('plus', 16)}Catat Barang Masuk</button>`,
            })
            : `<ul class="activity-list">
                ${recent.map((tx) => {
                  const meta = TX_META[tx.type] || TX_META.adjust;
                  return `<li class="activity-row">
                    <span class="tx-icon tone-${meta.tone}">${icon(meta.icon, 18)}</span>
                    <div class="row-main">
                      <strong class="row-title">${esc(tx.itemName)}</strong>
                      <span class="row-sub">${esc(TX_LABEL[tx.type])} • ${esc(tx.number)} • ${esc(formatRelative(tx.createdAt))}</span>
                    </div>
                    <div class="activity-qty">
                      <span class="qty ${txQtyClass(tx)}">${esc(txSigned(tx, true))}</span>
                      <small>Sisa ${formatQty(tx.after)} ${esc(tx.unit)}</small>
                    </div>
                  </li>`;
                }).join('')}
              </ul>`}
        </section>
      </div>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* BARANG                                                               */
/* ------------------------------------------------------------------ */

function filteredItems(items, filter) {
  const q = deburrSearch(filter.search);
  let list = items.filter((item) => {
    if (filter.category && item.category !== filter.category) return false;
    const st = stockStatus(item).key;
    if (filter.status === 'alert' && item.stock > item.minStock) return false;
    if (['safe', 'low', 'out'].includes(filter.status) && st !== filter.status) return false;
    if (q) {
      const hay = deburrSearch(`${item.name} ${item.code} ${item.barcode || ''} ${item.category} ${item.location} ${item.notes} ${item.purchaseYear || ''}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sorters = {
    'name-asc': (a, b) => a.name.localeCompare(b.name, 'id'),
    'name-desc': (a, b) => b.name.localeCompare(a.name, 'id'),
    'stock-asc': (a, b) => a.stock - b.stock || a.name.localeCompare(b.name, 'id'),
    'stock-desc': (a, b) => b.stock - a.stock || a.name.localeCompare(b.name, 'id'),
    'value-desc': (a, b) => b.stock * b.cost - a.stock * a.cost,
    recent: (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)),
  };
  list = list.sort(sorters[filter.sort] || sorters['name-asc']);
  return list;
}

export function viewItems({ state, ui }) {
  const perPage = 8;
  const filter = ui.items;
  const all = state.items;
  const categories = [...new Set(all.map((i) => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'id'));
  const list = filteredItems(all, filter);
  const totalPages = Math.max(1, Math.ceil(list.length / perPage));
  filter.page = clamp(filter.page, 1, totalPages);
  const pageItems = list.slice((filter.page - 1) * perPage, filter.page * perPage);
  const hasFilters = Boolean(filter.search || filter.category || filter.status);
  const totalStock = all.reduce((s, i) => s + i.stock, 0);

  const lowCount = all.filter((i) => i.stock > 0 && i.stock <= i.minStock).length;
  const outCount = all.filter((i) => i.stock <= 0).length;

  const actions = `
    <button type="button" class="btn btn-secondary" data-action="export-items-csv" ${all.length ? '' : 'disabled'}>${icon('download', 17)}Export CSV</button>
    <button type="button" class="btn btn-secondary" data-action="print-labels" ${all.length ? '' : 'disabled'} title="Cetak label barcode untuk barang">${icon('tag', 17)}Cetak Label</button>
    <button type="button" class="btn btn-primary" data-action="add-item">${icon('plus', 18)}Tambah Barang</button>`;

  const filterBar = `
    <div class="toolbar card">
      <label class="search-field">
        <span class="sr-only">Cari barang</span>
        ${icon('search', 18)}
        <input id="items-search" type="search" placeholder="Cari nama, kode, barcode, kategori, atau rak..." value="${esc(filter.search)}" data-filter="items.search" autocomplete="off">
      </label>
      <div class="toolbar-selects">
        <select class="select" data-filter="items.category" aria-label="Filter kategori">
          <option value="">Semua kategori</option>
          ${categories.map((c) => `<option value="${esc(c)}" ${filter.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <select class="select" data-filter="items.status" aria-label="Filter status stok">
          <option value="" ${filter.status === '' ? 'selected' : ''}>Semua status</option>
          <option value="alert" ${filter.status === 'alert' ? 'selected' : ''}>Perlu restok</option>
          <option value="safe" ${filter.status === 'safe' ? 'selected' : ''}>Aman</option>
          <option value="low" ${filter.status === 'low' ? 'selected' : ''}>Menipis</option>
          <option value="out" ${filter.status === 'out' ? 'selected' : ''}>Habis</option>
        </select>
        <select class="select" data-filter="items.sort" aria-label="Urutkan barang">
          <option value="name-asc" ${filter.sort === 'name-asc' ? 'selected' : ''}>Nama (A–Z)</option>
          <option value="name-desc" ${filter.sort === 'name-desc' ? 'selected' : ''}>Nama (Z–A)</option>
          <option value="stock-asc" ${filter.sort === 'stock-asc' ? 'selected' : ''}>Stok terendah</option>
          <option value="stock-desc" ${filter.sort === 'stock-desc' ? 'selected' : ''}>Stok tertinggi</option>
          <option value="value-desc" ${filter.sort === 'value-desc' ? 'selected' : ''}>Nilai stok tertinggi</option>
          <option value="recent" ${filter.sort === 'recent' ? 'selected' : ''}>Terakhir diperbarui</option>
        </select>
        ${hasFilters ? `<button type="button" class="btn btn-ghost btn-sm toolbar-reset" data-action="reset-item-filters">${icon('rotate-ccw', 15)}Reset</button>` : ''}
      </div>
    </div>`;

  let content;
  if (all.length === 0) {
    content = `
      <div class="card table-card">
        ${emptyState({
          iconName: 'package',
          title: 'Belum ada barang',
          text: 'Mulai dengan menambahkan barang pertama Anda. Stok awal, harga, dan batas minimum dapat diisi sekaligus.',
          action: `<button type="button" class="btn btn-primary" data-action="add-item">${icon('plus', 18)}Tambah Barang Pertama</button>`,
        })}
      </div>`;
  } else {
    const desktopTable = `
      <div class="table-wrap">
        <table class="data-table items-table">
          <thead>
            <tr>
              <th>Barang</th>
              <th>Kategori &amp; pengadaan</th>
              <th>Stok tersedia</th>
              <th class="num">Harga beli</th>
              <th class="num">Nilai stok</th>
              <th>Status</th>
              <th class="actions-col">Aksi</th>
            </tr>
          </thead>
          <tbody>
            ${pageItems.map((item) => {
              const st = stockStatus(item);
              const denom = Math.max(item.minStock * 2, item.stock, 1);
              const pct = clamp((item.stock / denom) * 100, 0, 100);
              return `<tr>
                <td>
                  <div class="item-cell">
                    ${itemAvatar(item)}
                    <div class="row-main">
                      <button type="button" class="row-title linklike" data-action="view-item" data-id="${esc(item.id)}">${esc(item.name)}</button>
                      <span class="row-sub">${esc(item.code)}${item.location ? ` • ${esc(item.location)}` : ''}</span>
                      ${item.barcode ? `<span class="row-barcode">${icon('barcode', 12)}<span class="mono">${esc(item.barcode)}</span></span>` : ''}
                    </div>
                  </div>
                </td>
                <td>
                  <div class="cell-stack">
                    <span class="chip">${esc(item.category)}</span>
                    <span class="cell-sub">Pengadaan ${esc(String(item.purchaseYear || '—'))}</span>
                  </div>
                </td>
                <td>
                  <div class="stock-cell">
                    <div class="stock-line"><strong>${formatQty(item.stock)}</strong> <span>${esc(item.unit)}</span></div>
                    <div class="stock-meter meter-${st.tone}" title="Min. ${formatQty(item.minStock)} ${esc(item.unit)}"><span style="width:${pct.toFixed(1)}%"></span></div>
                    <small>Min. ${formatQty(item.minStock)} ${esc(item.unit)}</small>
                  </div>
                </td>
                <td class="num">${esc(formatCurrency(item.cost))}</td>
                <td class="num strong">${esc(formatCurrency(item.stock * item.cost))}</td>
                <td>${statusBadge(item)}</td>
                <td class="actions-col">
                  <div class="row-actions">
                    <button type="button" class="icon-btn icon-btn-soft" data-action="restock-item" data-id="${esc(item.id)}" title="Catat barang masuk" aria-label="Catat barang masuk untuk ${esc(item.name)}">${icon('plus', 17)}</button>
                    <button type="button" class="icon-btn icon-btn-soft" data-action="open-tx-modal" data-type="out" data-item="${esc(item.id)}" title="Catat barang keluar" aria-label="Catat barang keluar untuk ${esc(item.name)}">${icon('minus', 17)}</button>
                    <button type="button" class="icon-btn" data-action="edit-item" data-id="${esc(item.id)}" title="Edit barang" aria-label="Edit ${esc(item.name)}">${icon('edit', 17)}</button>
                    <button type="button" class="icon-btn icon-btn-danger" data-action="delete-item" data-id="${esc(item.id)}" title="Hapus barang" aria-label="Hapus ${esc(item.name)}">${icon('trash', 17)}</button>
                  </div>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;

    const mobileList = `
      <div class="mobile-list">
        ${pageItems.map((item) => `
          <article class="mobile-card">
            <div class="mobile-card-top">
              ${itemAvatar(item)}
              <div class="row-main">
                <button type="button" class="row-title linklike" data-action="view-item" data-id="${esc(item.id)}">${esc(item.name)}</button>
                <span class="row-sub">${esc(item.code)} • ${esc(item.category)} • Pengadaan ${esc(String(item.purchaseYear || '—'))}</span>
                ${item.barcode ? `<span class="row-barcode">${icon('barcode', 12)}<span class="mono">${esc(item.barcode)}</span></span>` : ''}
              </div>
              ${statusBadge(item)}
            </div>
            <div class="mobile-card-stats mobile-card-stats-4">
              <div><span>Stok tersedia</span><strong>${formatQty(item.stock)} ${esc(item.unit)}</strong></div>
              <div><span>Nilai stok</span><strong>${esc(formatCurrency(item.stock * item.cost))}</strong></div>
              <div><span>Min. stok</span><strong>${formatQty(item.minStock)} ${esc(item.unit)}</strong></div>
              <div><span>Tahun pengadaan</span><strong>${esc(String(item.purchaseYear || '—'))}</strong></div>
            </div>
            <div class="mobile-card-actions">
              <button type="button" class="btn btn-soft btn-sm" data-action="restock-item" data-id="${esc(item.id)}">${icon('plus', 15)}Masuk</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="open-tx-modal" data-type="out" data-item="${esc(item.id)}">${icon('minus', 15)}Keluar</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="edit-item" data-id="${esc(item.id)}">${icon('edit', 15)}Edit</button>
              <button type="button" class="icon-btn icon-btn-danger btn-sm-icon" data-action="delete-item" data-id="${esc(item.id)}" aria-label="Hapus ${esc(item.name)}">${icon('trash', 16)}</button>
            </div>
          </article>`).join('')}
      </div>`;

    content = `
      <div class="card table-card">
        <div class="table-card-head">
          <div>
            <strong>${hasFilters ? `${list.length} barang ditemukan` : `${all.length} barang terdaftar`}</strong>
            <span>${formatQty(totalStock)} unit • ${esc(formatCurrency(all.reduce((s, i) => s + i.stock * i.cost, 0)))}</span>
          </div>
          <div class="head-chips">
            <span class="mini-chip"><i class="dot dot-success"></i>${all.length - lowCount - outCount} aman</span>
            <span class="mini-chip"><i class="dot dot-warning"></i>${lowCount} menipis</span>
            <span class="mini-chip"><i class="dot dot-danger"></i>${outCount} habis</span>
          </div>
        </div>
        ${list.length === 0
          ? emptyState({
            iconName: 'search',
            title: 'Barang tidak ditemukan',
            text: 'Tidak ada barang yang sesuai dengan pencarian atau filter Anda. Coba kata kunci lain.',
            action: `<button type="button" class="btn btn-secondary" data-action="reset-item-filters">${icon('rotate-ccw', 16)}Reset filter</button>`,
          })
          : `${desktopTable}${mobileList}${pagination({ scope: 'items', page: filter.page, totalPages, totalItems: list.length, perPage, label: 'barang' })}`}
      </div>`;
  }

  return `
    <section class="page items-page">
      ${pageHead({
        eyebrow: 'Master data',
        title: 'Daftar Barang',
        subtitle: 'Kelola informasi, harga, dan ketersediaan seluruh produk Anda.',
        actions,
      })}
      ${all.length ? filterBar : ''}
      ${content}
    </section>`;
}

/* ------------------------------------------------------------------ */
/* TRANSAKSI                                                            */
/* ------------------------------------------------------------------ */

export function viewTransactions({ state, ui }) {
  const perPage = 9;
  const filter = ui.tx;
  const all = state.transactions;
  const q = deburrSearch(filter.search);
  const barcodeByItem = new Map(state.items.map((it) => [it.id, it.barcode || '']));

  let list = all.filter((tx) => {
    if (filter.type && tx.type !== filter.type) return false;
    if (filter.from && tx.date < filter.from) return false;
    if (filter.to && tx.date > filter.to) return false;
    if (q) {
      const hay = deburrSearch([
        tx.itemName, tx.itemCode, barcodeByItem.get(tx.itemId) || '', tx.number, tx.reference, tx.party,
        tx.supplierName, tx.reason, tx.notes, TX_LABEL[tx.type], tx.unit,
      ].join(' '));
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  list = sortTxDesc(list);

  const totalPages = Math.max(1, Math.ceil(list.length / perPage));
  filter.page = clamp(filter.page, 1, totalPages);
  const pageRows = list.slice((filter.page - 1) * perPage, filter.page * perPage);
  const hasFilters = Boolean(filter.search || filter.type || filter.from || filter.to);

  const active = list.filter((tx) => !tx.voided);
  const sumIn = active.filter((t) => t.type === 'in' || t.type === 'initial').reduce((s, t) => s + t.qty, 0);
  const sumOut = active.filter((t) => t.type === 'out').reduce((s, t) => s + t.qty, 0);
  const sumAdj = active.filter((t) => t.type === 'adjust').reduce((s, t) => s + t.qty, 0);

  const actions = `
    <button type="button" class="btn btn-secondary" data-action="open-opname" title="Hitung stok fisik dengan scan barcode beruntun">${icon('scan', 17)}Stok Opname</button>
    <button type="button" class="btn btn-secondary" data-action="open-tx-modal" data-type="adjust">${icon('sliders', 17)}Penyesuaian</button>
    <button type="button" class="btn btn-outline-warm" data-action="open-tx-modal" data-type="out">${icon('arrow-up-right', 17)}Barang Keluar</button>
    <button type="button" class="btn btn-primary" data-action="open-tx-modal" data-type="in">${icon('arrow-down-left', 18)}Barang Masuk</button>`;

  const filterBar = `
    <div class="toolbar card toolbar-tx">
      <label class="search-field">
        <span class="sr-only">Cari transaksi</span>
        ${icon('search', 18)}
        <input id="tx-search" type="search" placeholder="Cari barang, barcode, nomor transaksi, atau pihak..." value="${esc(filter.search)}" data-filter="tx.search" autocomplete="off">
      </label>
      <div class="toolbar-selects">
        <select class="select" data-filter="tx.type" aria-label="Filter jenis transaksi">
          <option value="">Semua jenis</option>
          <option value="in" ${filter.type === 'in' ? 'selected' : ''}>Barang Masuk</option>
          <option value="out" ${filter.type === 'out' ? 'selected' : ''}>Barang Keluar</option>
          <option value="adjust" ${filter.type === 'adjust' ? 'selected' : ''}>Penyesuaian</option>
          <option value="initial" ${filter.type === 'initial' ? 'selected' : ''}>Saldo Awal</option>
        </select>
        <label class="date-field">
          <span>Dari</span>
          <input type="date" id="tx-from" value="${esc(filter.from)}" max="${toISODate()}" data-filter="tx.from" aria-label="Tanggal mulai">
        </label>
        <label class="date-field">
          <span>Sampai</span>
          <input type="date" id="tx-to" value="${esc(filter.to)}" max="${toISODate()}" data-filter="tx.to" aria-label="Tanggal akhir">
        </label>
        ${hasFilters ? `<button type="button" class="btn btn-ghost btn-sm toolbar-reset" data-action="reset-tx-filters">${icon('rotate-ccw', 15)}Reset</button>` : ''}
      </div>
    </div>`;

  let content;
  if (all.length === 0) {
    content = `
      <div class="card table-card">
        ${emptyState({
          iconName: 'transactions',
          title: 'Belum ada transaksi',
          text: 'Setiap barang masuk, keluar, dan penyesuaian stok akan tercatat rapi di sini.',
          action: `<button type="button" class="btn btn-primary" data-action="open-tx-modal" data-type="in">${icon('plus', 18)}Catat Transaksi Pertama</button>`,
        })}
      </div>`;
  } else {
    const summaryPills = `
      <div class="flow-summary">
        <span class="flow-pill flow-in"><i class="dot dot-success"></i>Masuk <strong>+${formatQty(sumIn)}</strong></span>
        <span class="flow-pill flow-out"><i class="dot dot-warning"></i>Keluar <strong>-${formatQty(sumOut)}</strong></span>
        <span class="flow-pill flow-adj"><i class="dot dot-info"></i>Penyesuaian <strong>${sumAdj > 0 ? '+' : ''}${formatQty(sumAdj)}</strong></span>
      </div>`;

    const desktopTable = `
      <div class="table-wrap">
        <table class="data-table tx-table">
          <thead>
            <tr>
              <th>Tanggal</th>
              <th>No. Transaksi</th>
              <th>Jenis</th>
              <th>Barang</th>
              <th class="num">Qty</th>
              <th>Stok</th>
              <th>Pihak / Keterangan</th>
              <th class="actions-col">Aksi</th>
            </tr>
          </thead>
          <tbody>
            ${pageRows.map((tx) => {
              const party = txParty(tx);
              const notesShort = tx.notes ? truncate(tx.notes, 32) : '';
              const subParts = [];
              if (tx.reference) subParts.push(`Ref: ${tx.reference}`);
              if (notesShort) subParts.push(notesShort);
              return `<tr class="${tx.voided ? 'is-void' : ''}">
                <td>
                  <div class="cell-stack"><strong>${esc(formatDate(tx.date))}</strong><span class="cell-sub">${esc(formatDate(tx.date, { weekday: true }).split(',')[0])}</span></div>
                </td>
                <td>
                  <div class="cell-stack"><span class="mono">${esc(tx.number)}</span>${tx.voided ? '<span class="badge badge-danger badge-xs">Dibatalkan</span>' : ''}</div>
                </td>
                <td>${txBadge(tx.type)}</td>
                <td>
                  <div class="cell-stack"><strong>${esc(tx.itemName)}</strong><span class="cell-sub">${esc(tx.itemCode)}</span></div>
                </td>
                <td class="num"><span class="qty ${txQtyClass(tx)}">${esc(txSigned(tx, true))}</span></td>
                <td>
                  <span class="stock-move">${formatQty(tx.before)} ${icon('arrow-right', 13)} <strong>${formatQty(tx.after)}</strong></span>
                </td>
                <td>
                  <div class="cell-stack"><strong>${esc(party)}</strong><span class="cell-sub">${esc(subParts.join(' • ') || '—')}</span></div>
                </td>
                <td class="actions-col">
                  <div class="row-actions">
                    <button type="button" class="icon-btn" data-action="view-tx" data-id="${esc(tx.id)}" title="Lihat detail" aria-label="Lihat detail transaksi ${esc(tx.number)}">${icon('eye', 17)}</button>
                    ${tx.voided ? '' : `<button type="button" class="icon-btn icon-btn-danger" data-action="void-tx" data-id="${esc(tx.id)}" title="Batalkan transaksi" aria-label="Batalkan transaksi ${esc(tx.number)}">${icon('undo', 17)}</button>`}
                  </div>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;

    const mobileList = `
      <div class="mobile-list">
        ${pageRows.map((tx) => {
          const party = txParty(tx);
          return `<article class="mobile-card tx-mobile-card${tx.voided ? ' is-void' : ''}">
            <div class="tx-mobile-top">
              <div class="tx-mobile-badges">${txBadge(tx.type)}${tx.voided ? '<span class="badge badge-danger badge-xs">Dibatalkan</span>' : ''}</div>
              <span class="tx-mobile-date">${esc(formatDate(tx.date))}</span>
            </div>
            <div class="tx-mobile-main">
              <div class="row-main">
                <strong class="row-title">${esc(tx.itemName)}</strong>
                <span class="row-sub">${esc(tx.number)} • ${esc(tx.itemCode)}</span>
              </div>
              <div class="activity-qty">
                <span class="qty ${txQtyClass(tx)}">${esc(txSigned(tx, true))}</span>
                <small>${formatQty(tx.before)} → ${formatQty(tx.after)}</small>
              </div>
            </div>
            <div class="tx-mobile-meta"><span>${icon('user', 14)}${esc(party)}</span>${tx.reference ? `<span>${icon('file-text', 14)}${esc(tx.reference)}</span>` : ''}</div>
            <div class="mobile-card-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-action="view-tx" data-id="${esc(tx.id)}">${icon('eye', 15)}Detail</button>
              ${tx.voided ? '' : `<button type="button" class="btn btn-danger-soft btn-sm" data-action="void-tx" data-id="${esc(tx.id)}">${icon('undo', 15)}Batalkan</button>`}
            </div>
          </article>`;
        }).join('')}
      </div>`;

    content = `
      <div class="card table-card">
        <div class="table-card-head">
          <div>
            <strong>${hasFilters ? `${list.length} transaksi ditemukan` : `${all.length} transaksi tercatat`}</strong>
            <span>${active.length} aktif${list.length - active.length ? ` • ${list.length - active.length} dibatalkan` : ''}</span>
          </div>
          ${summaryPills}
        </div>
        ${list.length === 0
          ? emptyState({
            iconName: 'search',
            title: 'Transaksi tidak ditemukan',
            text: 'Tidak ada transaksi yang cocok dengan filter yang dipilih. Coba perluas rentang tanggal atau reset filter.',
            action: `<button type="button" class="btn btn-secondary" data-action="reset-tx-filters">${icon('rotate-ccw', 16)}Reset filter</button>`,
          })
          : `${desktopTable}${mobileList}${pagination({ scope: 'tx', page: filter.page, totalPages, totalItems: list.length, perPage, label: 'transaksi' })}`}
      </div>`;
  }

  return `
    <section class="page tx-page">
      ${pageHead({
        eyebrow: 'Buku besar stok',
        title: 'Riwayat Transaksi',
        subtitle: 'Semua barang masuk, keluar, dan penyesuaian stok tercatat dalam satu riwayat.',
        actions,
      })}
      ${filterBar}
      ${content}
    </section>`;
}

/* ------------------------------------------------------------------ */
/* SUPPLIER                                                             */
/* ------------------------------------------------------------------ */

export function viewSuppliers({ state, ui }) {
  const q = deburrSearch(ui.suppliers.search);
  const suppliers = state.suppliers.filter((s) => {
    if (!q) return true;
    return deburrSearch(`${s.name} ${s.contact} ${s.phone} ${s.email} ${s.address} ${s.notes}`).includes(q);
  });
  const activeIn = state.transactions.filter((tx) => !tx.voided && tx.type === 'in');
  const statsFor = (id) => {
    const list = activeIn.filter((tx) => tx.supplierId === id);
    return {
      count: list.length,
      units: list.reduce((s, tx) => s + tx.qty, 0),
      last: list.reduce((max, tx) => (tx.date > max ? tx.date : max), ''),
    };
  };

  const actions = `<button type="button" class="btn btn-primary" data-action="add-supplier">${icon('plus', 18)}Tambah Supplier</button>`;

  const toolbar = state.suppliers.length ? `
    <div class="toolbar card toolbar-slim">
      <label class="search-field">
        <span class="sr-only">Cari supplier</span>
        ${icon('search', 18)}
        <input id="suppliers-search" type="search" placeholder="Cari nama supplier, kontak, atau telepon..." value="${esc(ui.suppliers.search)}" data-filter="suppliers.search" autocomplete="off">
      </label>
      <span class="toolbar-note">${suppliers.length} dari ${state.suppliers.length} supplier</span>
    </div>` : '';

  let content;
  if (state.suppliers.length === 0) {
    content = `<div class="card">${emptyState({
      iconName: 'truck',
      title: 'Belum ada supplier',
      text: 'Simpan data pemasok agar pencatatan barang masuk lebih cepat dan riwayat pembelian mudah ditelusuri.',
      action: `<button type="button" class="btn btn-primary" data-action="add-supplier">${icon('plus', 18)}Tambah Supplier Pertama</button>`,
    })}</div>`;
  } else if (suppliers.length === 0) {
    content = `<div class="card">${emptyState({
      iconName: 'search',
      title: 'Supplier tidak ditemukan',
      text: 'Coba gunakan kata kunci lain untuk mencari supplier.',
      action: `<button type="button" class="btn btn-secondary" data-action="reset-supplier-search">${icon('rotate-ccw', 16)}Reset pencarian</button>`,
    })}</div>`;
  } else {
    content = `<div class="supplier-grid">
      ${suppliers.map((s) => {
        const st = statsFor(s.id);
        const info = [
          s.phone ? `<span>${icon('phone', 15)}${esc(s.phone)}</span>` : '',
          s.email ? `<span>${icon('mail', 15)}${esc(s.email)}</span>` : '',
          s.address ? `<span class="supplier-address">${icon('map-pin', 15)}${esc(s.address)}</span>` : '',
        ].filter(Boolean).join('');
        return `<article class="card supplier-card">
          <div class="supplier-head">
            <span class="avatar avatar-md tone-violet" aria-hidden="true">${esc(initials(s.name))}</span>
            <div class="row-main">
              <h3 class="supplier-name">${esc(s.name)}</h3>
              <span class="row-sub">${esc(s.contact || 'Tanpa kontak person')}</span>
            </div>
            <div class="row-actions">
              <button type="button" class="icon-btn" data-action="edit-supplier" data-id="${esc(s.id)}" title="Edit supplier" aria-label="Edit ${esc(s.name)}">${icon('edit', 17)}</button>
              <button type="button" class="icon-btn icon-btn-danger" data-action="delete-supplier" data-id="${esc(s.id)}" title="Hapus supplier" aria-label="Hapus ${esc(s.name)}">${icon('trash', 17)}</button>
            </div>
          </div>
          ${info ? `<div class="supplier-info">${info}</div>` : '<p class="supplier-empty-info">Belum ada informasi kontak.</p>'}
          ${s.notes ? `<p class="supplier-notes">${esc(s.notes)}</p>` : ''}
          <div class="supplier-foot">
            <div><strong>${formatQty(st.count)}</strong><span>Transaksi masuk</span></div>
            <div><strong>${formatQty(st.units)}</strong><span>Unit dipasok</span></div>
            <div><strong>${st.last ? esc(formatDate(st.last, { year: false })) : '—'}</strong><span>Pasokan terakhir</span></div>
          </div>
        </article>`;
      }).join('')}
    </div>`;
  }

  return `
    <section class="page suppliers-page">
      ${pageHead({
        eyebrow: 'Master data',
        title: 'Supplier',
        subtitle: 'Kelola data pemasok dan pantau kontribusi pasokan barang ke usaha Anda.',
        actions,
      })}
      ${toolbar}
      ${content}
    </section>`;
}

/* ------------------------------------------------------------------ */
/* LAPORAN                                                              */
/* ------------------------------------------------------------------ */

export function reportRangeLabel(report) {
  return formatDateRange(report.from, report.to);
}

export function viewReports({ state, ui }) {
  const reportUi = ui.report;
  const report = buildReport(state, reportUi.from, reportUi.to);
  const { summary } = report;
  const visibleRows = (reportUi.onlyMoved ? report.rows.filter((r) => r.count > 0) : [...report.rows])
    .sort((a, b) => a.item.category.localeCompare(b.item.category, 'id') || a.item.name.localeCompare(b.item.name, 'id'));
  const hiddenCount = report.rows.length - visibleRows.length;
  const rangeLabel = reportRangeLabel(reportUi);
  const hasInvalidRange = Boolean(reportUi.from && reportUi.to && reportUi.from > reportUi.to);

  const presets = [
    ['today', 'Hari ini'],
    ['7d', '7 hari'],
    ['30d', '30 hari'],
    ['month', 'Bulan ini'],
    ['all', 'Semua'],
  ];

  const totals = visibleRows.reduce((acc, r) => ({
    opening: acc.opening + r.opening,
    inQty: acc.inQty + r.inQty,
    outQty: acc.outQty + r.outQty,
    adjQty: acc.adjQty + r.adjQty,
    ending: acc.ending + r.ending,
  }), { opening: 0, inQty: 0, outQty: 0, adjQty: 0, ending: 0 });

  const actions = `
    <button type="button" class="btn btn-secondary" data-action="print-report">${icon('printer', 17)}Cetak / PDF</button>
    <button type="button" class="btn btn-primary" data-action="export-report-csv" ${state.items.length ? '' : 'disabled'}>${icon('download', 17)}Export CSV</button>`;

  const toolbar = `
    <div class="toolbar card report-toolbar no-print">
      <div class="preset-group" role="group" aria-label="Pilih rentang laporan">
        <span class="preset-pill" aria-hidden="true"></span>
        ${presets.map(([key, label]) => `<button type="button" class="preset-btn${reportUi.preset === key ? ' is-active' : ''}" data-action="report-preset" data-preset="${key}" aria-pressed="${reportUi.preset === key}">${label}</button>`).join('')}
        ${reportUi.preset === 'custom' ? '<span class="preset-custom">Kustom</span>' : ''}
      </div>
      <div class="report-dates">
        <label class="date-field"><span>Dari</span><input type="date" id="report-from" value="${esc(reportUi.from)}" data-filter="report.from" aria-label="Tanggal mulai laporan"></label>
        <span class="date-sep">–</span>
        <label class="date-field"><span>Sampai</span><input type="date" id="report-to" value="${esc(reportUi.to)}" data-filter="report.to" aria-label="Tanggal akhir laporan"></label>
      </div>
    </div>`;

  const rangeNote = `
    <div class="report-range-note">
      <span class="section-icon tone-mint">${icon('calendar', 18)}</span>
      <div><span>Periode laporan</span><strong>${esc(rangeLabel)}</strong></div>
    </div>`;

  const printHead = `
    <div class="print-only print-head">
      <div class="print-brand">
        <span class="brand-mark">${icon('package', 24)}</span>
        <div><strong>${esc(state.settings.businessName)}</strong><span>${esc(state.settings.address || '')}</span></div>
      </div>
      <div class="print-title"><h1>Laporan Mutasi Stok</h1><p>${esc(rangeLabel)}</p></div>
      <div class="print-meta"><span>Dicetak: ${esc(todayLong())}</span>${state.settings.phone ? `<span>Telp: ${esc(state.settings.phone)}</span>` : ''}</div>
    </div>`;

  if (state.items.length === 0) {
    return `
      <section class="page reports-page">
        ${printHead}
        ${pageHead({
          eyebrow: 'Analitik',
          title: 'Laporan Persediaan',
          subtitle: 'Analisis mutasi stok, nilai persediaan, dan performa kategori dalam satu laporan.',
          actions,
        })}
        ${toolbar}
        <div class="card">${emptyState({
          iconName: 'chart',
          title: 'Laporan belum tersedia',
          text: 'Tambahkan barang dan catat transaksi terlebih dahulu. Laporan mutasi stok akan otomatis tersusun di sini.',
          action: `<a class="btn btn-primary" href="#/items">${icon('plus', 18)}Kelola Barang</a>`,
        })}</div>
      </section>`;
  }

  const statCards = `
    <div class="report-stats">
      <article class="card report-stat report-stat-hero">
        <div class="metric-top"><span class="metric-label">Nilai persediaan</span><span class="metric-icon">${icon('wallet', 20)}</span></div>
        <div class="report-stat-value">${esc(formatCurrency(summary.inventoryValue))}</div>
        <p class="report-stat-sub">Potensi nilai jual ${esc(formatCurrency(summary.potentialSales))}</p>
      </article>
      <article class="card report-stat">
        <div class="metric-top"><span class="metric-label">Barang masuk</span><span class="metric-icon tone-mint">${icon('arrow-down-left', 20)}</span></div>
        <div class="report-stat-value qty-in">+${formatQty(summary.totalIn)} <small>unit</small></div>
        <p class="report-stat-sub">${summary.byType.in.count + summary.byType.initial.count} transaksi${summary.byType.initial.count ? ' (termasuk saldo awal)' : ''}</p>
      </article>
      <article class="card report-stat">
        <div class="metric-top"><span class="metric-label">Barang keluar</span><span class="metric-icon tone-amber">${icon('arrow-up-right', 20)}</span></div>
        <div class="report-stat-value qty-out">-${formatQty(summary.totalOut)} <small>unit</small></div>
        <p class="report-stat-sub">${summary.byType.out.count} transaksi</p>
      </article>
      <article class="card report-stat">
        <div class="metric-top"><span class="metric-label">Penyesuaian</span><span class="metric-icon tone-blue">${icon('sliders', 20)}</span></div>
        <div class="report-stat-value ${summary.totalAdj > 0 ? 'qty-in' : summary.totalAdj < 0 ? 'qty-out' : ''}">${summary.totalAdj > 0 ? '+' : ''}${formatQty(summary.totalAdj)} <small>unit</small></div>
        <p class="report-stat-sub">${summary.byType.adjust.count} transaksi • ${summary.count} total transaksi</p>
      </article>
    </div>`;

  const tableRows = visibleRows.map((row) => {
    const { item } = row;
    return `<tr>
      <td>
        <div class="item-cell">
          ${itemAvatar(item, 'sm')}
          <div class="row-main">
            <strong class="row-title">${esc(item.name)}</strong>
            <span class="row-sub">${esc(item.code)}${item.barcode ? ` • ${esc(item.barcode)}` : ''} • ${esc(item.unit)} • Pengadaan ${esc(String(item.purchaseYear || '—'))}</span>
          </div>
        </div>
      </td>
      <td class="num">${formatQty(row.opening)}</td>
      <td class="num ${row.inQty > 0 ? 'col-in' : 'col-zero'}">${row.inQty > 0 ? `+${formatQty(row.inQty)}` : '—'}</td>
      <td class="num ${row.outQty > 0 ? 'col-out' : 'col-zero'}">${row.outQty > 0 ? `-${formatQty(row.outQty)}` : '—'}</td>
      <td class="num ${row.adjQty > 0 ? 'col-in' : row.adjQty < 0 ? 'col-out' : 'col-zero'}">${row.adjQty !== 0 ? esc(formatSignedQty(row.adjQty)) : '—'}</td>
      <td class="num strong">${formatQty(row.ending)}</td>
      <td>${statusBadge(item)}</td>
    </tr>`;
  }).join('');

  const movementTable = `
    <div class="table-wrap">
      <table class="data-table report-table">
        <thead>
          <tr>
            <th>Barang</th>
            <th class="num">Stok awal</th>
            <th class="num">Masuk</th>
            <th class="num">Keluar</th>
            <th class="num">Penyesuaian</th>
            <th class="num">Stok akhir</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows || `<tr><td colspan="7"><div class="table-empty-inline">${icon('info', 18)} Tidak ada barang yang bergerak pada periode ini.${hiddenCount ? ' Nonaktifkan filter untuk melihat semua barang.' : ''}</div></td></tr>`}
        </tbody>
        ${visibleRows.length ? `<tfoot>
          <tr>
            <td>Total ${visibleRows.length} barang</td>
            <td class="num">${formatQty(totals.opening)}</td>
            <td class="num col-in">${totals.inQty > 0 ? `+${formatQty(totals.inQty)}` : '—'}</td>
            <td class="num col-out">${totals.outQty > 0 ? `-${formatQty(totals.outQty)}` : '—'}</td>
            <td class="num">${totals.adjQty !== 0 ? esc(formatSignedQty(totals.adjQty)) : '—'}</td>
            <td class="num">${formatQty(totals.ending)}</td>
            <td></td>
          </tr>
        </tfoot>` : ''}
      </table>
    </div>`;

  const profit = buildProfitReport(state, reportUi.from, reportUi.to);
  const profitCard = `
    <section class="card report-profit-card">
      <div class="card-head">
        <div class="card-title-group">
          <span class="section-icon tone-mint">${icon('trending-up', 19)}</span>
          <div>
            <h2>Laba kotor penjualan</h2>
            <p>Perkiraan dari transaksi barang keluar pada ${esc(rangeLabel.toLowerCase())}.</p>
          </div>
        </div>
        <span class="count-pill">${profit.count} transaksi keluar</span>
      </div>
      <div class="profit-grid">
        <div class="profit-cell">
          <span>Pendapatan</span>
          <strong>${esc(formatCurrency(profit.revenue))}</strong>
          <small>${formatQty(profit.units)} unit terjual</small>
        </div>
        <div class="profit-cell">
          <span>Modal barang terjual (HPP)</span>
          <strong>${esc(formatCurrency(profit.cogs))}</strong>
          <small>Harga beli tercatat per unit</small>
        </div>
        <div class="profit-cell profit-highlight${profit.profit < 0 ? ' is-negative' : ''}">
          <span>Laba kotor</span>
          <strong>${esc(formatCurrency(profit.profit))}</strong>
          <small>Margin ${formatPercent(profit.margin, 1)}</small>
        </div>
      </div>
      <p class="report-hint">${icon('info', 15)} Dihitung dari harga beli &amp; harga jual barang saat transaksi dicatat.</p>
    </section>`;

  const deadDays = [30, 60, 90].includes(Number(reportUi.deadDays)) ? Number(reportUi.deadDays) : 30;
  const dead = buildDeadStock(state, deadDays);
  const deadRows = dead.rows.slice(0, 8).map((row) => `
    <li class="dead-row">
      ${itemAvatar(row.item, 'sm')}
      <div class="row-main">
        <strong class="row-title">${esc(row.item.name)}</strong>
        <span class="row-sub">${esc(row.item.code)} • ${row.lastOutDate ? `Terakhir keluar ${esc(formatDate(row.lastOutDate))} (${row.daysSince} hari lalu)` : 'Belum pernah ada barang keluar'}</span>
      </div>
      <div class="dead-meta">
        <span class="dead-stock">${formatQty(row.item.stock)} <small>${esc(row.item.unit)}</small></span>
        <span class="dead-value">${esc(formatCurrency(row.value))}</span>
      </div>
    </li>`).join('');
  const deadStockCard = `
    <section class="card report-dead-card">
      <div class="card-head">
        <div class="card-title-group">
          <span class="section-icon tone-amber">${icon('clock', 19)}</span>
          <div>
            <h2>Barang lambat laku</h2>
            <p>Barang bersisa stok yang tidak punya transaksi keluar dalam ${deadDays} hari terakhir (per ${esc(formatDate(toISODate()))}).</p>
          </div>
        </div>
        <div class="dead-window no-print" role="group" aria-label="Pilih rentang hari barang lambat laku">
          ${[30, 60, 90].map((d) => `<button type="button" class="dead-day-btn${deadDays === d ? ' is-active' : ''}" data-action="dead-window" data-days="${d}" aria-pressed="${deadDays === d}">${d} hari</button>`).join('')}
        </div>
      </div>
      ${dead.rows.length === 0
        ? `<div class="table-empty-inline dead-empty">${icon('check-circle', 18)} Semua barang bersisa stok bergerak (ada barang keluar) dalam ${deadDays} hari terakhir.</div>`
        : `<ul class="dead-list">${deadRows}</ul>
          ${dead.rows.length > 8 ? `<div class="card-foot-link"><span class="dead-more">dan ${dead.rows.length - 8} barang lainnya</span></div>` : ''}`}
      ${dead.rows.length ? `<div class="dead-foot">
        <span>${dead.rows.length} barang • ${formatQty(dead.totalUnits)} unit tersimpan tanpa pergerakan keluar</span>
        <strong>Nilai stok ${esc(formatCurrency(dead.totalValue))}</strong>
      </div>` : ''}
    </section>`;

  const catMap = new Map();
  for (const item of state.items) {
    const key = item.category || 'Umum';
    const cur = catMap.get(key) || { name: key, sku: 0, units: 0, value: 0 };
    cur.sku += 1;
    cur.units += item.stock;
    cur.value += item.stock * item.cost;
    catMap.set(key, cur);
  }
  const cats = [...catMap.values()].sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'id'));
  const maxCatValue = Math.max(...cats.map((c) => c.value), 1);
  const totalCatValue = cats.reduce((s, c) => s + c.value, 0);

  const categorySummary = `
    <section class="card report-cat-card">
      <div class="card-head">
        <div>
          <h2>Ringkasan per kategori</h2>
          <p>Kontribusi nilai persediaan tiap kategori saat ini.</p>
        </div>
        <span class="count-pill">${cats.length} kategori</span>
      </div>
      <div class="report-cat-list">
        ${cats.map((c) => {
          const share = totalCatValue > 0 ? (c.value / totalCatValue) * 100 : 0;
          return `<div class="report-cat-row tone-${categoryTone(c.name)}">
            <div class="report-cat-main">
              <div class="cat-line">
                <span class="cat-name"><i class="cat-dot"></i>${esc(c.name)}<small>${c.sku} barang • ${formatQty(c.units)} unit</small></span>
                <span class="cat-units"><strong>${esc(formatCurrency(c.value))}</strong> <small>(${formatPercent(share, 1)})</small></span>
              </div>
              <div class="cat-bar"><span style="width:${Math.max(c.value > 0 ? 4 : 0, (c.value / maxCatValue) * 100).toFixed(1)}%"></span></div>
            </div>
          </div>`;
        }).join('')}
      </div>
      <div class="cat-foot"><span>Total nilai persediaan</span><strong>${esc(formatCurrency(totalCatValue))}</strong></div>
    </section>`;

  return `
    <section class="page reports-page">
      ${printHead}
      ${pageHead({
        eyebrow: 'Analitik',
        title: 'Laporan Persediaan',
        subtitle: 'Analisis mutasi stok, nilai persediaan, dan performa kategori dalam satu laporan.',
        actions,
      })}
      ${toolbar}
      ${hasInvalidRange ? `<div class="inline-alert">${icon('alert-triangle', 18)} Tanggal akhir harus sama dengan atau setelah tanggal mulai.</div>` : ''}
      <div class="report-meta-row no-print">${rangeNote}<span class="report-hint">${icon('info', 15)} Ekspor CSV dapat dibuka di Excel atau Google Sheets.</span></div>
      ${statCards}
      ${profitCard}
      <section class="card table-card report-table-card">
        <div class="table-card-head report-table-head">
          <div>
            <h2>Mutasi stok per barang</h2>
            <p>Posisi stok awal, pergerakan, dan stok akhir pada ${esc(rangeLabel.toLowerCase())}.</p>
          </div>
          <label class="check-field no-print">
            <input type="checkbox" data-filter="report.onlyMoved" ${reportUi.onlyMoved ? 'checked' : ''}>
            <span class="check-box">${icon('check', 13)}</span>
            <span>Hanya yang bergerak</span>
          </label>
        </div>
        <p class="table-scroll-hint no-print">${icon('transactions', 15)} Geser tabel ke samping untuk melihat seluruh kolom.</p>
        ${movementTable}
      </section>
      ${deadStockCard}
      ${categorySummary}
      <p class="print-only print-foot">Dibuat otomatis dengan StokFlow • ${esc(settingsSafe(state))} • ${esc(todayLong())}</p>
    </section>`;
}

function settingsSafe(state) {
  return state.settings.businessName || 'Usaha Saya';
}

/* ------------------------------------------------------------------ */
/* PENGATURAN                                                           */
/* ------------------------------------------------------------------ */

const SYNC_STATE_META = {
  'signed-out': {
    icon: 'cloud-off', tone: 'slate', className: 'is-idle', label: 'Belum masuk',
    detail: 'Masuk atau daftar akun untuk mulai mencadangkan dan berbagi data.',
  },
  idle: {
    icon: 'cloud', tone: 'info', className: 'is-idle', label: 'Siap sinkron',
    detail: 'Belum ada sinkronisasi. Tekan Sinkronkan Sekarang untuk memulai.',
  },
  syncing: {
    icon: 'refresh', tone: 'info', className: 'is-syncing', label: 'Menyinkronkan…',
    detail: 'Menggabungkan data di perangkat ini dengan cloud.',
  },
  offline: {
    icon: 'wifi-off', tone: 'warning', className: 'is-offline', label: 'Offline — sinkron nanti',
    detail: 'Perubahan disimpan di perangkat dan dikirim otomatis saat internet tersambung.',
  },
  error: {
    icon: 'alert-circle', tone: 'danger', className: 'is-error', label: 'Gagal sinkron',
    detail: 'Data tetap aman di perangkat ini. Coba sinkronkan lagi.',
  },
  ok: {
    icon: 'check-circle', tone: 'success', className: 'is-ok', label: 'Tersinkron',
    detail: 'Data di perangkat ini sudah sama dengan cloud.',
  },
};

/** Teks & kelas lencana status sinkronisasi di topbar. */
export function syncBadgeInfo(sync = {}, online = true) {
  if (!sync.configured) {
    return online
      ? { text: 'Tersimpan di perangkat', className: '', title: 'Data tersimpan di perangkat ini. Aktifkan sinkronisasi cloud di Pengaturan bila ingin berbagi antar perangkat.' }
      : { text: 'Mode offline', className: 'is-offline', title: 'Sedang offline. Semua data tetap tersimpan di perangkat ini.' };
  }
  const state = sync.state || 'signed-out';
  const meta = SYNC_STATE_META[state] || SYNC_STATE_META['signed-out'];
  return {
    text: meta.label,
    className: meta.className,
    title: state === 'error' && sync.lastError ? sync.lastError : meta.detail,
  };
}

/** Isi panel "Sinkronisasi cloud" di halaman Pengaturan. */
export function syncPanelHTML(sync = {}) {
  const configured = Boolean(sync.configured);
  const signedIn = Boolean(sync.signedIn);

  if (!configured) {
    return `
      <form id="sync-config-form" class="sync-form" novalidate>
        <div class="form-error" role="alert" hidden></div>
        <p class="sync-intro">Aplikasi tetap bekerja penuh secara offline. Hubungkan ke proyek Supabase agar data bisa dicadangkan dan dipakai bersama di beberapa perangkat.</p>
        <div class="field">
          <label for="sync-url">URL proyek Supabase</label>
          <input id="sync-url" name="url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://abcdefgh.supabase.co" required>
          <small class="field-hint">Salin dari Supabase → Project Settings → API → Project URL.</small>
        </div>
        <div class="field">
          <label for="sync-key">Kunci anon (publishable)</label>
          <input id="sync-key" name="anonKey" type="text" autocomplete="off" spellcheck="false" placeholder="eyJhbGciOi… atau sb_publishable_…" required>
          <small class="field-hint">Project Settings → API → anon public key. Data dilindungi aturan keamanan (RLS) dan hanya bisa diakses setelah masuk akun.</small>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary btn-sm">${icon('cloud-upload', 16)}Simpan &amp; Hubungkan</button>
        </div>
      </form>`;
  }

  if (!signedIn) {
    const host = String(sync.url || '').replace(/^https?:\/\//, '');
    return `
      <form id="sync-auth-form" class="sync-form" novalidate>
        <div class="form-error" role="alert" hidden></div>
        <div class="sync-project" title="${esc(sync.url || '')}">${icon('cloud', 15)}<span>${esc(host)}</span></div>
        <p class="sync-intro">Masuk dengan akun yang sama di setiap perangkat. Semua akun yang terdaftar di proyek ini melihat data toko yang sama.</p>
        <div class="field">
          <label for="sync-email">Email</label>
          <input id="sync-email" name="email" type="email" autocomplete="username" placeholder="nama@usaha.id" required>
        </div>
        <div class="field">
          <label for="sync-password">Kata sandi</label>
          <input id="sync-password" name="password" type="password" autocomplete="current-password" minlength="6" placeholder="Minimal 6 karakter" required>
        </div>
        <div class="form-actions sync-actions">
          <button type="submit" class="btn btn-primary btn-sm">${icon('log-in', 16)}Masuk</button>
          <button type="button" id="sync-signup" class="btn btn-secondary btn-sm" data-action="sync-signup">${icon('user-plus', 16)}Daftar Akun</button>
        </div>
        <button type="button" class="sync-link" data-action="sync-reset-config">Ganti proyek / hapus konfigurasi</button>
      </form>`;
  }

  const state = sync.state || 'idle';
  const meta = SYNC_STATE_META[state] || SYNC_STATE_META.idle;
  const summary = sync.lastSummary;
  const detail = state === 'error'
    ? (sync.lastError || meta.detail)
    : (state === 'syncing' || state === 'offline' ? meta.detail : `${sync.email ? `Akun: ${sync.email}. ` : ''}${meta.detail}`);
  const chips = [];
  if (sync.lastSyncAt) chips.push(`<span class="sync-chip">${icon('clock', 13)}Terakhir ${esc(formatRelative(sync.lastSyncAt))}</span>`);
  if (summary && summary.pushed) chips.push(`<span class="sync-chip">${icon('cloud-upload', 13)}${summary.pushed} perubahan dikirim</span>`);
  if (summary && summary.duplicates) chips.push(`<span class="sync-chip">${icon('shield', 13)}${summary.duplicates} bentrok kode/barcode dirapikan</span>`);

  return `
    <div class="sync-account">
      <span class="status-icon tone-${meta.tone}">${icon(meta.icon, 18)}</span>
      <div class="sync-account-main">
        <span class="sync-email">${icon('user', 13)}${esc(sync.email || 'Akun Supabase')}</span>
        <strong id="sync-status" class="sync-status-text tone-${meta.tone}">${esc(meta.label)}</strong>
      </div>
    </div>
    <p class="sync-detail" id="sync-detail">${esc(detail)}</p>
    ${chips.length ? `<div class="sync-chips">${chips.join('')}</div>` : ''}
    <div class="form-actions sync-actions">
      <button type="button" class="btn btn-primary btn-sm" data-action="sync-now" ${state === 'syncing' ? 'disabled' : ''}>${icon('refresh', 16)}${state === 'syncing' ? 'Menyinkronkan…' : 'Sinkronkan Sekarang'}</button>
      <button type="button" class="btn btn-secondary btn-sm" data-action="sync-signout">${icon('log-out', 16)}Keluar</button>
    </div>
    <button type="button" class="sync-link" data-action="sync-reset-config">Ganti proyek / hapus konfigurasi</button>`;
}

/**
 * Status pengingat backup lokal: jatuh tempo bila belum pernah backup atau
 * sudah >= 7 hari sejak backup terakhir.
 */
export function backupStatusInfo(settings, now = new Date()) {
  const raw = settings?.lastBackupAt;
  const t = raw ? new Date(raw).getTime() : NaN;
  if (!Number.isFinite(t)) {
    return { overdue: true, never: true, days: null, message: 'Data belum pernah dicadangkan. Unduh backup agar data tetap aman saat berganti perangkat atau membersihkan browser.' };
  }
  const days = Math.max(0, Math.floor((now.getTime() - t) / 86400000));
  if (days >= 7) {
    return { overdue: true, never: false, days, message: `Sudah ${days} hari sejak backup terakhir. Saatnya mencadangkan data lagi agar aman.` };
  }
  return { overdue: false, never: false, days, message: '' };
}

export function viewSettings({ state, ctx }) {
  const s = state.settings;
  const dataSize = new Blob([JSON.stringify(state)]).size;
  const lastBackup = s.lastBackupAt ? `${formatDate(toISODate(new Date(s.lastBackupAt)), { longMonth: true })} pukul ${new Date(s.lastBackupAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}` : 'Belum pernah dicadangkan';
  const installed = ctx?.installed === true;
  const online = ctx?.online !== false;
  const backupInfo = backupStatusInfo(s);
  const showBackupReminder = backupInfo.overdue && ctx?.pristine !== true;
  const sync = ctx?.sync || { configured: false, signedIn: false, state: 'local', online };
  const cloudActive = Boolean(sync.configured && sync.signedIn);

  return `
    <section class="page settings-page">
      ${pageHead({
        eyebrow: 'Preferensi',
        title: 'Pengaturan',
        subtitle: 'Atur profil usaha, kelola pencadangan data, dan pasang aplikasi di perangkat Anda.',
      })}
      <div class="settings-grid">
        <div class="settings-col">
          <section class="card settings-card">
            <div class="card-head card-head-bordered">
              <div class="card-title-group">
                <span class="section-icon tone-mint">${icon('building', 19)}</span>
                <div><h2>Profil usaha</h2><p>Informasi ini tampil pada laporan dan dokumen cetak.</p></div>
              </div>
            </div>
            <form id="settings-form" class="form-grid" novalidate>
              <div class="form-error" role="alert" hidden></div>
              <div class="field">
                <label for="set-business">Nama usaha <span class="req">*</span></label>
                <input id="set-business" name="businessName" type="text" maxlength="80" required value="${esc(s.businessName)}" placeholder="Contoh: Toko Sumber Rejeki">
              </div>
              <div class="field">
                <label for="set-owner">Nama pemilik / PIC</label>
                <input id="set-owner" name="ownerName" type="text" maxlength="80" value="${esc(s.ownerName)}" placeholder="Nama penanggung jawab">
              </div>
              <div class="field">
                <label for="set-phone">Nomor telepon</label>
                <input id="set-phone" name="phone" type="tel" maxlength="30" value="${esc(s.phone)}" placeholder="0812-xxxx-xxxx">
              </div>
              <div class="field">
                <label for="set-email">Email</label>
                <input id="set-email" name="email" type="email" maxlength="100" value="${esc(s.email)}" placeholder="halo@usaha.id">
              </div>
              <div class="field field-full">
                <label for="set-address">Alamat usaha</label>
                <textarea id="set-address" name="address" rows="2" maxlength="300" placeholder="Alamat lengkap usaha">${esc(s.address)}</textarea>
              </div>
              <div class="field field-full">
                <label for="set-footer">Catatan kaki laporan</label>
                <textarea id="set-footer" name="footerNote" rows="2" maxlength="240" placeholder="Contoh: Terima kasih telah berbelanja.">${esc(s.footerNote)}</textarea>
                <small class="field-hint">Ditampilkan di bagian bawah laporan cetak.</small>
              </div>
              <div class="form-actions field-full">
                <button type="submit" class="btn btn-primary">${icon('check', 17)}Simpan Perubahan</button>
              </div>
            </form>
          </section>

          <section class="card settings-card app-card">
            <div class="card-head card-head-bordered">
              <div class="card-title-group">
                <span class="section-icon tone-blue">${icon('sparkles', 19)}</span>
                <div><h2>Aplikasi & mode offline</h2><p>StokFlow dapat dipasang seperti aplikasi di HP maupun komputer.</p></div>
              </div>
            </div>
            <div class="app-panel">
              <div class="app-brand-large">
                <span class="brand-mark brand-mark-lg">${icon('package', 26)}</span>
                <div>
                  <strong>StokFlow</strong>
                  <span>Versi 1.0.0 • Inventory Manager</span>
                </div>
              </div>
              <button type="button" class="btn btn-secondary" data-action="install-app">${icon('download', 17)}${installed ? 'Aplikasi sudah terpasang' : 'Pasang di perangkat'}</button>
            </div>
            <div class="status-list">
              <div class="status-row">
                <span class="status-icon ${online ? 'tone-success' : 'tone-warning'}">${icon(online ? 'check-circle' : 'wifi-off', 17)}</span>
                <div><strong>${online ? 'Terhubung ke internet' : 'Sedang offline'}</strong><span>${online ? 'Aplikasi tetap dapat digunakan tanpa koneksi.' : 'Semua fitur tetap berjalan normal dengan data lokal.'}</span></div>
              </div>
              <div class="status-row">
                <span class="status-icon tone-info">${icon('database', 17)}</span>
                <div><strong>Penyimpanan lokal aktif</strong><span>${cloudActive ? 'Data selalu disimpan di perangkat ini lebih dulu, lalu disinkronkan ke Supabase saat online.' : 'Data tersimpan di browser perangkat ini, bukan di server.'}</span></div>
              </div>
              <div class="status-row">
                <span class="status-icon tone-violet">${icon('camera', 17)}</span>
                <div><strong>Scan barcode dengan kamera</strong><span>Berfungsi offline setelah aplikasi dipasang. Kamera memerlukan alamat HTTPS atau localhost.</span></div>
              </div>
            </div>
          </section>
        </div>

        <div class="settings-col">
          <section class="card settings-card sync-card">
            <div class="card-head card-head-bordered">
              <div class="card-title-group">
                <span class="section-icon tone-blue">${icon('cloud', 19)}</span>
                <div><h2>Sinkronisasi cloud</h2><p>Opsional — bagikan data antar perangkat lewat Supabase.</p></div>
              </div>
            </div>
            <div id="sync-panel" class="sync-panel">${syncPanelHTML(sync)}</div>
          </section>

          <section class="card settings-card">
            <div class="card-head card-head-bordered">
              <div class="card-title-group">
                <span class="section-icon tone-blue">${icon('database', 19)}</span>
                <div><h2>Data & pencadangan</h2><p>Amankan data Anda secara berkala.</p></div>
              </div>
            </div>
            ${showBackupReminder
              ? `<div class="inline-alert backup-reminder">${icon('alert-triangle', 18)}<span>${esc(backupInfo.message)}</span><button type="button" class="btn btn-soft btn-sm" data-action="export-backup">${icon('download', 15)}Unduh Backup</button></div>`
              : ''}
            <div class="info-banner">${icon('info', 18)}<p>${cloudActive
              ? 'Data tersimpan di perangkat ini dan disinkronkan ke Supabase. Backup lokal tetap disarankan sebagai cadangan tambahan.'
              : 'Data hanya tersimpan di perangkat ini. Unduh backup secara rutin agar data tetap aman saat berganti perangkat atau membersihkan browser.'}</p></div>
            <div class="data-actions">
              <div class="data-action-row">
                <span class="status-icon tone-success">${icon('download', 18)}</span>
                <div class="row-main"><strong>Cadangkan data</strong><span>Unduh seluruh data dalam satu file JSON.</span></div>
                <button type="button" class="btn btn-secondary btn-sm" data-action="export-backup">Unduh Backup</button>
              </div>
              <div class="data-action-row">
                <span class="status-icon tone-info">${icon('upload', 18)}</span>
                <div class="row-main"><strong>Pulihkan dari backup</strong><span>Ganti data saat ini dengan isi file backup.</span></div>
                <button type="button" class="btn btn-secondary btn-sm" data-action="import-backup">Pilih File</button>
                <input id="backup-file" type="file" accept=".json,application/json" class="sr-only" tabindex="-1" aria-hidden="true">
              </div>
              <div class="data-action-row">
                <span class="status-icon tone-warning">${icon('refresh', 18)}</span>
                <div class="row-main"><strong>Muat ulang data contoh</strong><span>Kembalikan data demo lengkap beserta transaksinya.</span></div>
                <button type="button" class="btn btn-secondary btn-sm" data-action="reset-demo">Muat Data Contoh</button>
              </div>
            </div>
            <div class="backup-status">
              <div><span>Terakhir dicadangkan</span><strong>${esc(lastBackup)}</strong></div>
              <div><span>Ukuran data</span><strong>${esc(formatFileSize(dataSize))}</strong></div>
            </div>
          </section>

          <section class="card danger-card">
            <div class="card-head">
              <div class="card-title-group">
                <span class="section-icon tone-danger">${icon('alert-triangle', 19)}</span>
                <div><h2>Zona berbahaya</h2><p>Tindakan ini tidak dapat dibatalkan.</p></div>
              </div>
            </div>
            <p class="danger-text">Menghapus semua data barang, supplier, dan transaksi secara permanen. Profil usaha tetap dipertahankan. Unduh backup terlebih dahulu jika diperlukan.</p>
            <button type="button" class="btn btn-danger-outline" data-action="clear-all">${icon('trash', 17)}Kosongkan Semua Data</button>
          </section>
        </div>
      </div>
    </section>`;
}
