import {
  convertFile,
  getAllowedTargets,
  getFileCategory,
  mergeImagesToSinglePdf,
} from './converter.js';
import { initPdfEditor } from './pdf-editor.js';
import { initPdfMerger } from './pdf-merge.js';

/* ============================================================================
 * Application State
 * ========================================================================== */

const state = {
  mode: 'auto', // 'auto' | 'pdf-docx' | 'pdf-xlsx' | 'pdf-jpg' | 'docx-pdf' | 'xlsx-pdf' | 'img-pdf'
  items: [], // { id, file, category, sourceExt, targetFormat, status, progress, statusText, result, error, downloadUrl }
  isConverting: false,
  nextId: 1,
};

const MODE_CONFIG = {
  auto: {
    accept: '.pdf,.docx,.xlsx,.xls,.csv,.jpg,.jpeg,.png,.webp',
    title: 'Seret & lepas file di sini, atau klik untuk memilih',
    sub: 'Mendukung PDF, Word (DOCX), Excel (XLSX), dan Gambar (JPG/PNG) sekaligus',
    defaultPdfTarget: 'docx',
  },
  'pdf-docx': {
    accept: '.pdf',
    title: 'Unggah file PDF untuk dikonversi ke Word (DOCX)',
    sub: 'Teks, judul, tabel, dan halaman scan dipertahankan ke format .docx',
    defaultPdfTarget: 'docx',
  },
  'pdf-xlsx': {
    accept: '.pdf',
    title: 'Unggah file PDF untuk dikonversi ke Excel (XLSX)',
    sub: 'Mengekstrak baris & kolom terstruktur ke lembar kerja .xlsx',
    defaultPdfTarget: 'xlsx',
  },
  'pdf-jpg': {
    accept: '.pdf',
    title: 'Unggah file PDF untuk dikonversi ke Gambar (JPG)',
    sub: 'Setiap halaman PDF dirender menjadi gambar JPG resolusi tinggi',
    defaultPdfTarget: 'jpg',
  },
  'docx-pdf': {
    accept: '.docx',
    title: 'Unggah dokumen Word (DOCX) untuk dikonversi ke PDF',
    sub: 'Mempertahankan tata letak, tabel, gambar, dan gaya halaman Word',
    defaultPdfTarget: 'docx',
  },
  'xlsx-pdf': {
    accept: '.xlsx,.xls,.csv',
    title: 'Unggah file Excel (XLSX/XLS/CSV) untuk dikonversi ke PDF',
    sub: 'Menghasilkan tabel PDF vektor tajam dengan orientasi otomatis',
    defaultPdfTarget: 'xlsx',
  },
  'img-pdf': {
    accept: '.jpg,.jpeg,.png,.webp',
    title: 'Unggah gambar (JPG/PNG) untuk dikonversi ke PDF',
    sub: 'Menyematkan gambar asli tanpa kompresi ulang dan tanpa watermark',
    defaultPdfTarget: 'jpg',
  },
};

/* ============================================================================
 * DOM References
 * ========================================================================== */

const el = {
  themeToggle: document.getElementById('theme-toggle'),
  themeSun: document.getElementById('theme-icon-sun'),
  themeMoon: document.getElementById('theme-icon-moon'),
  modeBtns: Array.from(document.querySelectorAll('.mode-btn')),
  alertBanner: document.getElementById('alert-banner'),
  alertTitle: document.getElementById('alert-title'),
  alertMessage: document.getElementById('alert-message'),
  alertClose: document.getElementById('alert-close'),
  dropzone: document.getElementById('dropzone'),
  dropzoneTitle: document.getElementById('dropzone-title'),
  dropzoneSub: document.getElementById('dropzone-sub'),
  dropzoneAddBtn: document.getElementById('dropzone-add-btn'),
  fileInput: document.getElementById('file-input'),
  queueCard: document.getElementById('queue-card'),
  queueCount: document.getElementById('queue-count'),
  queueSize: document.getElementById('queue-size'),
  batchPdfTargetWrap: document.getElementById('batch-pdf-target-wrap'),
  batchPdfTarget: document.getElementById('batch-pdf-target'),
  dpiOptionWrap: document.getElementById('dpi-option-wrap'),
  dpiSelect: document.getElementById('dpi-select'),
  imgPageWrap: document.getElementById('img-page-wrap'),
  imgPageSelect: document.getElementById('img-page-select'),
  mergeImagesBar: document.getElementById('merge-images-bar'),
  mergeImagesLabel: document.getElementById('merge-images-label'),
  btnMergeImages: document.getElementById('btn-merge-images'),
  fileList: document.getElementById('file-list'),
  btnClearAll: document.getElementById('btn-clear-all'),
  btnDownloadAll: document.getElementById('btn-download-all'),
  btnDownloadAllLabel: document.getElementById('btn-download-all-label'),
  btnConvertAll: document.getElementById('btn-convert-all'),
  btnConvertLabel: document.getElementById('btn-convert-label'),
};

/* ============================================================================
 * Utilities
 * ========================================================================== */

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

function getSourceExtLabel(file, category) {
  const name = file.name || '';
  const idx = name.lastIndexOf('.');
  if (idx > 0 && idx < name.length - 1) {
    return name.slice(idx + 1).toUpperCase().slice(0, 5);
  }
  return category.toUpperCase();
}

function showAlert(title, message) {
  el.alertTitle.textContent = title;
  el.alertMessage.textContent = message;
  el.alertBanner.classList.remove('hidden');
}

function hideAlert() {
  el.alertBanner.classList.add('hidden');
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function getOptions() {
  return {
    dpi: Number(el.dpiSelect.value) || 200,
    jpgQuality: 0.92,
    pageSize: el.imgPageSelect.value || 'fit',
  };
}

/* ============================================================================
 * Theme Handling
 * ========================================================================== */

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const isDark = theme === 'dark';
  el.themeSun.classList.toggle('hidden', !isDark);
  el.themeMoon.classList.toggle('hidden', isDark);
  try {
    localStorage.setItem('pdf_converter_theme', theme);
  } catch {
    // ignore storage errors
  }
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem('pdf_converter_theme');
  } catch {
    // ignore
  }
  const prefersDark =
    window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}

/* ============================================================================
 * Mode Switching
 * ========================================================================== */

function setMode(mode) {
  state.mode = mode;
  const cfg = MODE_CONFIG[mode] || MODE_CONFIG.auto;

  for (const btn of el.modeBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
  }

  el.fileInput.accept = cfg.accept;
  el.dropzoneTitle.textContent =
    state.items.length > 0 ? 'Tambah file lain ke antrean' : cfg.title;
  el.dropzoneSub.textContent = cfg.sub;

  // If user selected a PDF->X mode, update pending PDFs in the queue
  if (mode === 'pdf-docx' || mode === 'pdf-xlsx' || mode === 'pdf-jpg') {
    const target = cfg.defaultPdfTarget;
    el.batchPdfTarget.value = target;
    let changed = false;
    for (const item of state.items) {
      if (item.category === 'pdf' && item.status !== 'converting') {
        item.targetFormat = target;
        resetItemResult(item);
        changed = true;
      }
    }
    if (changed) renderQueue();
  }
}

/* ============================================================================
 * Queue Management
 * ========================================================================== */

function resetItemResult(item) {
  if (item.downloadUrl) {
    URL.revokeObjectURL(item.downloadUrl);
    item.downloadUrl = null;
  }
  item.status = 'ready';
  item.progress = 0;
  item.statusText = 'Siap dikonversi';
  item.result = null;
  item.error = null;
}

function addFiles(fileList) {
  hideAlert();
  const files = Array.from(fileList || []);
  if (!files.length) return;

  const rejected = [];
  const cfg = MODE_CONFIG[state.mode] || MODE_CONFIG.auto;

  for (const file of files) {
    const category = getFileCategory(file);
    if (category === 'unsupported') {
      rejected.push(file.name);
      continue;
    }

    const targets = getAllowedTargets(category);
    const defaultTarget =
      category === 'pdf' ? cfg.defaultPdfTarget || 'docx' : targets[0].value;

    state.items.push({
      id: state.nextId++,
      file,
      category,
      sourceExt: getSourceExtLabel(file, category),
      targetFormat: defaultTarget,
      status: 'ready', // 'ready' | 'converting' | 'done' | 'error'
      progress: 0,
      statusText: 'Siap dikonversi',
      result: null,
      error: null,
      downloadUrl: null,
    });
  }

  if (rejected.length) {
    showAlert(
      `${rejected.length} file tidak didukung`,
      `Format yang didukung: PDF, DOCX, XLSX/XLS/CSV, JPG, PNG, WEBP. Dilewati: ${rejected.slice(0, 3).join(', ')}${rejected.length > 3 ? '...' : ''}`
    );
  }

  renderQueue();
}

function removeItem(id) {
  const idx = state.items.findIndex((i) => i.id === id);
  if (idx === -1) return;
  const [removed] = state.items.splice(idx, 1);
  if (removed.downloadUrl) URL.revokeObjectURL(removed.downloadUrl);
  renderQueue();
}

function clearAll() {
  if (state.isConverting) return;
  for (const item of state.items) {
    if (item.downloadUrl) URL.revokeObjectURL(item.downloadUrl);
  }
  state.items = [];
  hideAlert();
  renderQueue();
}

/* ============================================================================
 * Rendering
 * ========================================================================== */

function renderQueue() {
  const hasItems = state.items.length > 0;
  el.queueCard.classList.toggle('hidden', !hasItems);
  el.dropzone.classList.toggle('compact', hasItems);
  el.dropzoneAddBtn.classList.toggle('hidden', !hasItems);

  const cfg = MODE_CONFIG[state.mode] || MODE_CONFIG.auto;
  el.dropzoneTitle.textContent = hasItems ? 'Tambah file lain ke antrean' : cfg.title;
  el.dropzoneSub.textContent = hasItems
    ? 'Seret & lepas atau klik untuk menambahkan lebih banyak file'
    : cfg.sub;

  if (!hasItems) {
    el.fileList.innerHTML = '';
    return;
  }

  const totalSize = state.items.reduce((sum, it) => sum + (it.file.size || 0), 0);
  const doneCount = state.items.filter((it) => it.status === 'done').length;
  const pdfCount = state.items.filter((it) => it.category === 'pdf').length;
  const hasPdfToJpg = state.items.some(
    (it) => it.category === 'pdf' && it.targetFormat === 'jpg'
  );
  const imageItems = state.items.filter((it) => it.category === 'image');

  el.queueCount.textContent = `${state.items.length} file${doneCount ? ` (${doneCount} selesai)` : ''}`;
  el.queueSize.textContent = formatBytes(totalSize);

  el.batchPdfTargetWrap.classList.toggle('hidden', pdfCount < 2);
  el.dpiOptionWrap.classList.toggle('hidden', !hasPdfToJpg);
  el.imgPageWrap.classList.toggle('hidden', imageItems.length === 0);

  // Merge images helper bar when >=2 images are uploaded
  const showMerge = imageItems.length >= 2;
  el.mergeImagesBar.classList.toggle('hidden', !showMerge);
  if (showMerge) {
    el.mergeImagesLabel.textContent = `${imageItems.length} gambar di antrean — ingin digabung jadi satu PDF?`;
  }
  el.btnMergeImages.disabled = state.isConverting;

  // Render list items
  el.fileList.innerHTML = '';
  for (const item of state.items) {
    el.fileList.appendChild(createFileRowElement(item));
  }

  // Footer buttons state
  const pendingOrError = state.items.filter(
    (it) => it.status === 'ready' || it.status === 'error'
  ).length;
  el.btnConvertAll.disabled = state.isConverting || pendingOrError === 0;
  el.btnClearAll.disabled = state.isConverting;

  if (state.isConverting) {
    el.btnConvertLabel.textContent = 'Mengonversi...';
  } else if (pendingOrError === 0 && doneCount > 0) {
    el.btnConvertLabel.textContent = 'Semua Selesai';
  } else if (doneCount > 0) {
    el.btnConvertLabel.textContent = `Convert ${pendingOrError} File Lagi`;
  } else {
    el.btnConvertLabel.textContent =
      state.items.length > 1 ? `Convert ${state.items.length} File` : 'Convert Sekarang';
  }

  el.btnDownloadAll.classList.toggle('hidden', doneCount === 0);
  el.btnDownloadAll.disabled = state.isConverting;
  el.btnDownloadAllLabel.textContent =
    doneCount > 1 ? `Download All (${doneCount} File • ZIP)` : 'Download All (ZIP)';
}

function createFileRowElement(item) {
  const li = document.createElement('li');
  li.className = 'file-item';
  li.dataset.id = String(item.id);

  const badgeClass =
    item.category === 'pdf'
      ? 'fmt-pdf'
      : item.category === 'docx'
      ? 'fmt-docx'
      : item.category === 'xlsx'
      ? 'fmt-xlsx'
      : 'fmt-image';

  // Top row
  const top = document.createElement('div');
  top.className = 'file-item-top';

  const info = document.createElement('div');
  info.className = 'file-info';

  const badge = document.createElement('span');
  badge.className = `fmt-badge ${badgeClass}`;
  badge.textContent = item.sourceExt;

  const textWrap = document.createElement('div');
  textWrap.className = 'file-text';

  const nameEl = document.createElement('p');
  nameEl.className = 'file-name';
  nameEl.textContent = item.file.name;

  const subEl = document.createElement('p');
  subEl.className = 'file-sub';
  const sizeSpan = document.createElement('span');
  sizeSpan.className = 'mono';
  sizeSpan.textContent = formatBytes(item.file.size);
  subEl.appendChild(sizeSpan);

  if (item.result) {
    const sep = document.createElement('span');
    sep.textContent = '•';
    const outSpan = document.createElement('span');
    outSpan.textContent = `${item.result.details} (${formatBytes(item.result.blob.size)})`;
    subEl.append(sep, outSpan);
  }

  textWrap.append(nameEl, subEl);
  info.append(badge, textWrap);

  // Right actions
  const actions = document.createElement('div');
  actions.className = 'file-actions';

  const arrow = document.createElement('span');
  arrow.className = 'arrow-label';
  arrow.textContent = '→';
  actions.appendChild(arrow);

  const targets = getAllowedTargets(item.category);
  if (targets.length > 1) {
    const sel = document.createElement('select');
    sel.className = 'select-sm';
    sel.setAttribute('aria-label', `Format tujuan untuk ${item.file.name}`);
    sel.disabled = state.isConverting || item.status === 'converting';
    for (const t of targets) {
      const opt = document.createElement('option');
      opt.value = t.value;
      opt.textContent = t.label;
      if (t.value === item.targetFormat) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', (e) => {
      item.targetFormat = e.target.value;
      resetItemResult(item);
      renderQueue();
    });
    actions.appendChild(sel);
  } else {
    const fixed = document.createElement('span');
    fixed.className = 'target-fixed';
    fixed.textContent = targets[0]?.label || 'PDF';
    actions.appendChild(fixed);
  }

  if (item.status === 'done' && item.result) {
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn-download-item';
    dlBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Download`;
    dlBtn.addEventListener('click', () => {
      triggerDownload(item.result.blob, item.result.filename);
    });
    actions.appendChild(dlBtn);
  } else if (item.status === 'error') {
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn-retry-item';
    retryBtn.textContent = 'Coba Lagi';
    retryBtn.disabled = state.isConverting;
    retryBtn.addEventListener('click', () => convertSingleItem(item));
    actions.appendChild(retryBtn);
  }

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'btn-remove';
  removeBtn.title = 'Hapus file';
  removeBtn.setAttribute('aria-label', `Hapus ${item.file.name}`);
  removeBtn.disabled = state.isConverting;
  removeBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
  removeBtn.addEventListener('click', () => removeItem(item.id));
  actions.appendChild(removeBtn);

  top.append(info, actions);
  li.appendChild(top);

  // Progress bar row (always visible so every file has a clear progress indicator)
  const progWrap = document.createElement('div');
  progWrap.className = 'file-progress-wrap';

  const track = document.createElement('div');
  track.className = 'progress-track';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  if (item.status === 'done') fill.classList.add('is-done');
  if (item.status === 'error') fill.classList.add('is-error');
  fill.style.width = `${item.progress}%`;
  track.appendChild(fill);

  const meta = document.createElement('div');
  meta.className = 'progress-meta';
  const statusSpan = document.createElement('span');
  statusSpan.className = 'status-text';
  if (item.status === 'done') statusSpan.classList.add('is-done');
  if (item.status === 'error') statusSpan.classList.add('is-error');
  statusSpan.textContent = item.status === 'error' ? item.error || 'Gagal mengonversi' : item.statusText;

  const pctSpan = document.createElement('span');
  pctSpan.className = 'mono';
  pctSpan.textContent = `${item.progress}%`;

  meta.append(statusSpan, pctSpan);
  progWrap.append(track, meta);
  li.appendChild(progWrap);

  return li;
}

function updateItemProgressDom(item) {
  const row = el.fileList.querySelector(`li[data-id="${item.id}"]`);
  if (!row) return;
  const fill = row.querySelector('.progress-fill');
  const statusEl = row.querySelector('.status-text');
  const pctEl = row.querySelector('.progress-meta .mono');
  if (fill) {
    fill.style.width = `${item.progress}%`;
    fill.classList.toggle('is-done', item.status === 'done');
    fill.classList.toggle('is-error', item.status === 'error');
  }
  if (statusEl) {
    statusEl.textContent =
      item.status === 'error' ? item.error || 'Gagal mengonversi' : item.statusText;
    statusEl.classList.toggle('is-done', item.status === 'done');
    statusEl.classList.toggle('is-error', item.status === 'error');
  }
  if (pctEl) {
    pctEl.textContent = `${item.progress}%`;
  }
}

/* ============================================================================
 * Conversion Execution
 * ========================================================================== */

async function processItem(item) {
  item.status = 'converting';
  item.error = null;
  item.progress = 2;
  item.statusText = 'Memulai konversi...';
  updateItemProgressDom(item);

  try {
    const result = await convertFile(
      item.file,
      item.targetFormat,
      getOptions(),
      (pct, msg) => {
        item.progress = Math.max(0, Math.min(100, Math.round(pct)));
        if (msg) item.statusText = msg;
        updateItemProgressDom(item);
      }
    );

    item.result = result;
    item.status = 'done';
    item.progress = 100;
    item.statusText = `Selesai — ${result.filename}`;
  } catch (err) {
    console.error('Conversion failed for', item.file.name, err);
    item.status = 'error';
    item.error = err && err.message ? err.message : 'Terjadi kesalahan saat mengonversi file.';
    item.statusText = item.error;
  }
}

async function convertSingleItem(item) {
  if (state.isConverting) return;
  state.isConverting = true;
  renderQueue();
  await processItem(item);
  state.isConverting = false;
  renderQueue();
}

async function convertAllPending() {
  if (state.isConverting) return;
  const targets = state.items.filter((it) => it.status === 'ready' || it.status === 'error');
  if (!targets.length) return;

  hideAlert();
  state.isConverting = true;
  renderQueue();

  for (const item of targets) {
    await processItem(item);
    // Yield to browser paint between files
    await new Promise((r) => setTimeout(r, 30));
  }

  state.isConverting = false;
  renderQueue();
}

async function handleMergeAllImages() {
  if (state.isConverting) return;
  const imageFiles = state.items.filter((it) => it.category === 'image').map((it) => it.file);
  if (imageFiles.length < 2) return;

  state.isConverting = true;
  el.btnMergeImages.disabled = true;
  el.btnMergeImages.textContent = 'Menggabungkan...';
  try {
    const result = await mergeImagesToSinglePdf(imageFiles, getOptions(), (pct) => {
      el.btnMergeImages.textContent = `Menggabungkan (${pct}%)...`;
    });
    triggerDownload(result.blob, result.filename);
  } catch (err) {
    showAlert('Gagal menggabungkan gambar', err.message || 'Terjadi kesalahan.');
  } finally {
    state.isConverting = false;
    el.btnMergeImages.textContent = 'Gabungkan Semua Gambar ke 1 PDF';
    renderQueue();
  }
}

async function handleDownloadAllZip() {
  const doneItems = state.items.filter((it) => it.status === 'done' && it.result);
  if (!doneItems.length) return;

  const JSZip = window.JSZip;
  if (!JSZip) {
    showAlert('Library ZIP tidak tersedia', 'Silakan unduh file satu per satu.');
    return;
  }

  el.btnDownloadAll.disabled = true;
  const prevLabel = el.btnDownloadAllLabel.textContent;
  el.btnDownloadAllLabel.textContent = 'Menyiapkan ZIP...';

  try {
    const zip = new JSZip();
    const usedPaths = new Set();

    const uniquePath = (path) => {
      if (!usedPaths.has(path)) {
        usedPaths.add(path);
        return path;
      }
      const dot = path.lastIndexOf('.');
      const base = dot > 0 ? path.slice(0, dot) : path;
      const ext = dot > 0 ? path.slice(dot) : '';
      let n = 2;
      while (usedPaths.has(`${base}_${n}${ext}`)) n++;
      const next = `${base}_${n}${ext}`;
      usedPaths.add(next);
      return next;
    };

    for (const item of doneItems) {
      if (item.result.zipEntries && item.result.zipEntries.length) {
        for (const entry of item.result.zipEntries) {
          zip.file(uniquePath(entry.path), entry.blob);
        }
      } else {
        zip.file(uniquePath(item.result.filename), item.result.blob);
      }
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(zipBlob, `hasil-konversi-pdf-${stamp}.zip`);
  } catch (err) {
    showAlert('Gagal membuat arsip ZIP', err.message || 'Terjadi kesalahan.');
  } finally {
    el.btnDownloadAll.disabled = false;
    el.btnDownloadAllLabel.textContent = prevLabel;
  }
}

/* ============================================================================
 * Event Listeners
 * ========================================================================== */

function bindEvents() {
  el.themeToggle.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  el.alertClose.addEventListener('click', hideAlert);

  for (const btn of el.modeBtns) {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  }

  // Dropzone click & keyboard
  el.dropzone.addEventListener('click', () => el.fileInput.click());
  el.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.fileInput.click();
    }
  });

  el.fileInput.addEventListener('change', (e) => {
    addFiles(e.target.files);
    e.target.value = '';
  });

  // Drag & Drop
  let dragDepth = 0;
  el.dropzone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    el.dropzone.classList.add('drag-active');
  });
  el.dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  el.dropzone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.dropzone.classList.remove('drag-active');
  });
  el.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    el.dropzone.classList.remove('drag-active');
    if (e.dataTransfer && e.dataTransfer.files) {
      addFiles(e.dataTransfer.files);
    }
  });

  // Prevent accidental navigation when dropping outside dropzone
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  // Batch PDF target selector
  el.batchPdfTarget.addEventListener('change', (e) => {
    const target = e.target.value;
    for (const item of state.items) {
      if (item.category === 'pdf' && item.status !== 'converting') {
        item.targetFormat = target;
        resetItemResult(item);
      }
    }
    renderQueue();
  });

  el.btnConvertAll.addEventListener('click', convertAllPending);
  el.btnDownloadAll.addEventListener('click', handleDownloadAllZip);
  el.btnClearAll.addEventListener('click', clearAll);
  el.btnMergeImages.addEventListener('click', handleMergeAllImages);
}

function initWorkspaceTabs() {
  const tabs = [
    { key: 'convert', btn: document.getElementById('tab-convert'), panel: document.getElementById('panel-convert') },
    { key: 'editor', btn: document.getElementById('tab-editor'), panel: document.getElementById('panel-editor') },
    { key: 'merge', btn: document.getElementById('tab-merge'), panel: document.getElementById('panel-merge') },
  ];

  function activate(which) {
    for (const t of tabs) {
      if (!t.btn || !t.panel) continue;
      const active = t.key === which;
      t.btn.setAttribute('aria-selected', String(active));
      t.panel.classList.toggle('hidden', !active);
    }
  }

  for (const t of tabs) {
    if (t.btn) t.btn.addEventListener('click', () => activate(t.key));
  }
}

initTheme();
bindEvents();
setMode('auto');
initWorkspaceTabs();
initPdfEditor();
initPdfMerger();


