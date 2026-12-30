/**
 * StokFlow — utilitas barcode.
 * - EAN-13 internal (prefix 200) untuk barang tanpa barcode pabrik.
 * - Encoder Code128 (set B) murni JavaScript untuk gambar SVG label.
 * - Pemindai kamera (BarcodeDetector bawaan browser atau ZXing lokal sebagai cadangan).
 *
 * Modul ini tidak menyentuh DOM saat diimpor sehingga aman dipakai di Node (pengujian).
 */

export const INTERNAL_PREFIX = '200';
export const MAX_BARCODE_LENGTH = 48;

/* ------------------------------------------------------------------ */
/* EAN-13 internal                                                     */
/* ------------------------------------------------------------------ */

export function ean13CheckDigit(first12) {
  const digits = String(first12 ?? '');
  if (!/^\d{12}$/.test(digits)) throw new Error('EAN-13 membutuhkan tepat 12 digit angka.');
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** Membuat barcode internal dari nomor urut (1 .. 999.999.999): 200 + 9 digit + digit cek. */
export function internalBarcode(seq) {
  const n = Number(seq);
  if (!Number.isInteger(n) || n < 1 || n > 999999999) {
    throw new Error('Nomor urut barcode internal tidak valid.');
  }
  const base = `${INTERNAL_PREFIX}${String(n).padStart(9, '0')}`;
  return `${base}${ean13CheckDigit(base)}`;
}

/** Mengembalikan nomor urut bila kode adalah EAN-13 internal yang valid, selain itu 0. */
export function internalBarcodeSeq(code) {
  const value = String(code ?? '');
  const match = /^200(\d{9})\d$/.exec(value);
  if (!match) return 0;
  if (ean13CheckDigit(value.slice(0, 12)) !== Number(value[12])) return 0;
  return Number(match[1]);
}

export function isInternalBarcode(code) {
  return internalBarcodeSeq(code) > 0;
}

/* ------------------------------------------------------------------ */
/* Validasi barcode                                                    */
/* ------------------------------------------------------------------ */

/**
 * Membersihkan & memvalidasi barcode. Barcode dicetak dengan Code128 sehingga
 * karakter ASCII yang terlihat (tanpa spasi) 1–48 karakter didukung.
 */
export function cleanBarcode(value, { allowEmpty = false, label = 'Barcode' } = {}) {
  const barcode = String(value ?? '').trim();
  if (!barcode) {
    if (allowEmpty) return '';
    throw new Error(`${label} wajib diisi.`);
  }
  if (barcode.length > MAX_BARCODE_LENGTH) {
    throw new Error(`${label} maksimal ${MAX_BARCODE_LENGTH} karakter.`);
  }
  if (!/^[\x21-\x7E]+$/.test(barcode)) {
    throw new Error(`${label} hanya boleh berisi huruf, angka, dan simbol tanpa spasi.`);
  }
  return barcode;
}

/* ------------------------------------------------------------------ */
/* Code128 (set B) — encoder murni                                     */
/* ------------------------------------------------------------------ */

// Pola lebar batang/spasi Code128 untuk nilai 0–106 (bergantian: batang, spasi, ...).
// Indeks 106 adalah STOP (7 elemen, 13 modul).
const CODE128_PATTERNS = `
  212222 222122 222221 121223 121322 131222 122213 122312 132212 221213
  221312 231212 112232 122132 122231 113222 123122 123221 223211 221132
  221231 213212 223112 312131 311222 321122 321221 312212 322112 322211
  212123 212321 232121 111323 131123 131321 112313 132113 132311 211313
  231113 231311 112133 112331 132131 113123 113321 133121 313121 211331
  231131 213113 213311 213131 311123 311321 331121 312113 312311 332111
  314111 221411 431111 111224 111422 121124 121421 141122 141221 112214
  112412 122114 122411 142112 142211 241211 221114 413111 241112 134111
  111242 121142 121241 114212 124112 124211 411212 421112 421211 212141
  214121 412121 111143 111341 131141 114113 114311 411113 411311 113141
  114131 311141 411131 211412 211214 211232 2331112
`.trim().split(/\s+/).map((pattern) => pattern.split('').map(Number));

const CODE128_START_B = 104;
const CODE128_STOP = 106;

/**
 * Mengubah teks menjadi daftar batang hitam Code128-B.
 * @returns {{ total: number, bars: Array<{ x: number, width: number }> }}
 */
export function code128Bars(text) {
  const value = String(text ?? '');
  if (!value) throw new Error('Teks barcode kosong.');
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c < 32 || c > 126) {
      throw new Error('Barcode hanya mendukung karakter ASCII standar (huruf, angka, dan simbol).');
    }
  }

  const dataValues = [...value].map((ch) => ch.charCodeAt(0) - 32);
  const codes = [CODE128_START_B, ...dataValues];
  let checksum = CODE128_START_B;
  dataValues.forEach((v, index) => { checksum += v * (index + 1); });
  codes.push(checksum % 103, CODE128_STOP);

  const bars = [];
  let x = 0;
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    for (let i = 0; i < pattern.length; i += 1) {
      const width = pattern[i];
      if (i % 2 === 0) bars.push({ x, width }); // elemen genap = batang hitam
      x += width;
    }
  }
  return { total: x, bars };
}

function escapeAttr(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Gambar barcode Code128 sebagai SVG vektor (tajam saat dicetak, tanpa dependensi).
 * SVG memakai `preserveAspectRatio="none"` sehingga lebar mengikuti kontainer.
 */
export function code128SVG(text, { height = 44, quiet = 10, className = 'barcode-svg', label = '' } = {}) {
  const { total, bars } = code128Bars(text);
  const width = total + quiet * 2;
  const rects = bars.map((bar) => `<rect x="${bar.x + quiet}" y="0" width="${bar.width}" height="${height}"/>`).join('');
  const aria = escapeAttr(label || `Barcode ${text}`);
  return `<svg class="${escapeAttr(className)}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${aria}" xmlns="http://www.w3.org/2000/svg"><rect width="${width}" height="${height}" fill="#ffffff" opacity="0"/><g fill="#000000" shape-rendering="crispEdges">${rects}</g></svg>`;
}

/* ------------------------------------------------------------------ */
/* Pemindai kamera (browser)                                           */
/* ------------------------------------------------------------------ */

const CAMERA_FORMATS = ['ean_13', 'ean_8', 'code_128', 'code_39', 'code_93', 'upc_a', 'upc_e', 'itf', 'codabar'];
const ZXING_SCRIPT = './assets/js/vendor/zxing.min.js';

let zxingPromise = null;

/** Memuat pustaka ZXing lokal (di-cache Service Worker) hanya saat dibutuhkan. */
export function loadZXing() {
  if (globalThis.ZXing) return Promise.resolve(globalThis.ZXing);
  if (typeof document === 'undefined') return Promise.reject(Object.assign(new Error('Lingkungan tanpa browser.'), { code: 'lib' }));
  if (!zxingPromise) {
    zxingPromise = new Promise((resolve, reject) => {
      const fail = () => {
        zxingPromise = null;
        reject(Object.assign(new Error('Pustaka pemindai barcode gagal dimuat.'), { code: 'lib' }));
      };
      const existing = document.querySelector('script[data-zxing]');
      if (existing) {
        existing.addEventListener('load', () => (globalThis.ZXing ? resolve(globalThis.ZXing) : fail()), { once: true });
        existing.addEventListener('error', fail, { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = ZXING_SCRIPT;
      script.async = true;
      script.dataset.zxing = '1';
      script.addEventListener('load', () => (globalThis.ZXing ? resolve(globalThis.ZXing) : fail()), { once: true });
      script.addEventListener('error', () => { script.remove(); fail(); }, { once: true });
      document.head.appendChild(script);
    });
  }
  return zxingPromise;
}

export function cameraAvailable() {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
}

function scannerError(code, message) {
  return Object.assign(new Error(message), { code });
}

function mapCameraError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return scannerError('denied', 'Izin kamera ditolak.');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return scannerError('notfound', 'Kamera tidak ditemukan.');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return scannerError('busy', 'Kamera sedang tidak dapat diakses.');
  }
  return scannerError('unknown', err?.message || 'Kamera tidak dapat dibuka.');
}

/**
 * Membuka kamera belakang dan memindai barcode secara terus-menerus.
 * Memakai BarcodeDetector bawaan bila tersedia; jika tidak memakai ZXing lokal.
 *
 * @param {object} opts
 * @param {HTMLVideoElement} opts.video elemen video tujuan
 * @param {(code: string) => void} opts.onDetected dipanggil sekali saat barcode terbaca
 * @param {(state: { supported: boolean, toggle: () => Promise<boolean> }) => void} [opts.onTorch]
 * @returns {Promise<{ stop: () => void }>}
 */
export async function createCameraScanner({ video, onDetected, onTorch = () => {}, onStatus = () => {} }) {
  if (!cameraAvailable()) {
    throw scannerError('insecure', 'Kamera membutuhkan koneksi aman (HTTPS atau localhost).');
  }

  // 1. Siapkan pendeteksi: utamakan BarcodeDetector bawaan browser.
  let nativeDetector = null;
  let zxing = null;
  const NativeDetector = globalThis.BarcodeDetector;
  if (typeof NativeDetector === 'function') {
    try {
      const supported = typeof NativeDetector.getSupportedFormats === 'function'
        ? await NativeDetector.getSupportedFormats()
        : [];
      const formats = CAMERA_FORMATS.filter((format) => supported.includes(format));
      if (formats.length) nativeDetector = new NativeDetector({ formats });
    } catch {
      nativeDetector = null;
    }
  }
  if (!nativeDetector) zxing = await loadZXing();

  // 2. Buka kamera belakang.
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
  } catch (err) {
    throw mapCameraError(err);
  }

  let stopped = false;
  let streamStopped = false;
  let timer = null;
  let busy = false;
  let lastCode = '';
  let lastAt = 0;
  let torchOn = false;

  const workCanvas = document.createElement('canvas');
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  const hints = zxing
    ? new Map([[
      zxing.DecodeHintType.POSSIBLE_FORMATS,
      [
        zxing.BarcodeFormat.EAN_13, zxing.BarcodeFormat.EAN_8, zxing.BarcodeFormat.CODE_128,
        zxing.BarcodeFormat.CODE_39, zxing.BarcodeFormat.CODE_93, zxing.BarcodeFormat.UPC_A,
        zxing.BarcodeFormat.UPC_E, zxing.BarcodeFormat.ITF, zxing.BarcodeFormat.CODABAR,
      ],
    ]])
    : null;
  const reader = zxing ? new zxing.MultiFormatReader() : null;

  // Barcode 1D butuh minimal ~2 piksel per modul agar terbaca. Karena itu frame
  // diproses pada resolusi asli kamera (tanpa diperkecil) dan area di dalam bingkai
  // pemindai dipindai lebih dulu supaya barcode kecil/lumayan jauh tetap terbaca.
  const MAX_DECODE_DIM = 1920;
  const ROI_W = 0.78;
  const ROI_H = 0.42;

  function decodeCanvas(canvas) {
    if (!zxing || !reader) return '';
    for (const Binarizer of [zxing.HybridBinarizer, zxing.GlobalHistogramBinarizer]) {
      try {
        const source = new zxing.HTMLCanvasElementLuminanceSource(canvas);
        const bitmap = new zxing.BinaryBitmap(new Binarizer(source));
        const result = reader.decode(bitmap, hints);
        if (result) {
          const text = result.getText();
          if (text) return text;
        }
      } catch {
        // NotFoundException adalah hal biasa saat barcode belum terlihat; coba binarizer lain.
      }
    }
    return '';
  }

  function grabFrame(sx, sy, sw, sh) {
    const scale = Math.min(1, MAX_DECODE_DIM / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    if (workCanvas.width !== w) workCanvas.width = w;
    if (workCanvas.height !== h) workCanvas.height = h;
    workCtx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
    return workCanvas;
  }

  function stopStream() {
    if (streamStopped) return;
    streamStopped = true;
    try { stream.getTracks().forEach((track) => track.stop()); } catch { /* noop */ }
    try { video.pause(); } catch { /* noop */ }
    try { video.srcObject = null; } catch { /* noop */ }
  }

  function stop() {
    stopped = true;
    if (timer) { clearTimeout(timer); timer = null; }
    stopStream();
  }

  function schedule() {
    if (!stopped) timer = setTimeout(tick, 120);
  }

  async function tick() {
    if (stopped || busy) return;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) { schedule(); return; }
    busy = true;
    let raw = '';
    try {
      if (nativeDetector) {
        const codes = await nativeDetector.detect(video);
        if (codes && codes.length) raw = codes[0].rawValue || '';
      } else if (zxing && reader) {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        // 1) Area di dalam bingkai pemindai lebih dulu (piksel asli, tanpa diperkecil).
        const rw = Math.max(1, Math.round(vw * ROI_W));
        const rh = Math.max(1, Math.round(vh * ROI_H));
        const rx = Math.max(0, Math.round((vw - rw) / 2));
        const ry = Math.max(0, Math.round((vh - rh) / 2));
        raw = decodeCanvas(grabFrame(rx, ry, rw, rh));
        // 2) Bila belum terbaca, coba seluruh bidang pandang.
        if (!raw) raw = decodeCanvas(grabFrame(0, 0, vw, vh));
      }
    } catch {
      raw = '';
    }
    busy = false;
    if (stopped) return;

    const code = String(raw || '').trim();
    if (code) {
      const now = Date.now();
      if (code !== lastCode || now - lastAt > 1500) {
        lastCode = code;
        lastAt = now;
        stop();
        try { navigator.vibrate?.(70); } catch { /* noop */ }
        onDetected(code);
        return;
      }
    }
    schedule();
  }

  // 3. Pasang stream ke elemen video.
  video.setAttribute('playsinline', '');
  video.muted = true;
  video.srcObject = stream;
  try {
    await video.play();
  } catch {
    // Sebagian browser menolak play() sebelum metadata siap; loop tetap menunggu readyState.
  }
  if (stopped) { stopStream(); return { stop }; }

  // 4. Lampu kilat (bila didukung perangkat).
  let torchSupported = false;
  try {
    const track = stream.getVideoTracks()[0];
    const caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
    torchSupported = Boolean(caps && caps.torch);
    if (torchSupported) {
      onTorch({
        supported: true,
        toggle: async () => {
          const next = !torchOn;
          try {
            await track.applyConstraints({ advanced: [{ torch: next }] });
            torchOn = next;
          } catch { /* abaikan, status tetap */ }
          return torchOn;
        },
      });
    }
  } catch { /* noop */ }

  onStatus('Arahkan kamera ke barcode barang.');
  schedule();
  return { stop };
}
