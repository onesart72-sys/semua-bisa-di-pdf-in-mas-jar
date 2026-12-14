/**
 * SEMUA BISA DI PDF IN MAS JAR — PDF Page Organizer & Area Eraser
 * Supports:
 *  - Thumbnail rendering per page (pdf.js)
 *  - Delete pages & reset/restore
 *  - Reorder pages (drag & drop + move left/right buttons)
 *  - Rotate 90° & Portrait / Landscape orientation switching (per page & batch)
 *  - Erase / whiteout selected rectangular regions inside any page
 *  - Lossless PDF export via pdf-lib (zero watermark, 100% client-side)
 */

import { stripExtension } from './converter.js';

let pdfjsLibPromise = null;
async function getPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import('./vendor/pdf.min.js').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.js', import.meta.url).href;
      return mod;
    });
  }
  return pdfjsLibPromise;
}

const editorState = {
  file: null,
  originalBytes: null,
  pdfJsDoc: null,
  totalOriginalPages: 0,
  /**
   * Each entry:
   * {
   *   uid: number,
   *   origIndex: number,      // 0-based index in source PDF
   *   baseWidth: number,      // intrinsic unrotated width (pt)
   *   baseHeight: number,     // intrinsic unrotated height (pt)
   *   baseRotation: number,   // original page rotation (0|90|180|270)
   *   extraRotation: number,  // user-added rotation (0|90|180|270)
   *   thumbDataUrl: string,   // rendered thumbnail at baseRotation
   *   erases: Array<{ nx: number, ny: number, nw: number, nh: number }>
   *          // normalized [0..1] rects in the page's CURRENT display space (top-left origin)
   * }
   */
  pages: [],
  nextUid: 1,
  isBusy: false,
  dragSrcUid: null,
  // Modal state for erasing regions on a specific page
  modal: {
    open: false,
    pageUid: null,
    draftErases: [],
    drawing: false,
    startX: 0,
    startY: 0,
    curX: 0,
    curY: 0,
    baseImage: null, // HTMLCanvasElement holding rendered page
  },
};

function normRot(deg) {
  return ((deg % 360) + 360) % 360;
}

function getEffectiveDimensions(p) {
  const totalRot = normRot(p.baseRotation + p.extraRotation);
  const swapped = totalRot === 90 || totalRot === 270;
  return {
    width: swapped ? p.baseHeight : p.baseWidth,
    height: swapped ? p.baseWidth : p.baseHeight,
    totalRot,
    orientation: (swapped ? p.baseHeight : p.baseWidth) > (swapped ? p.baseWidth : p.baseHeight)
      ? 'landscape'
      : 'portrait',
  };
}

function rotateNormRectCW(r) {
  // Rotating displayed image 90deg clockwise maps (x, y) -> (1 - y - h, x), (w, h) -> (h, w)
  return {
    nx: 1 - (r.ny + r.nh),
    ny: r.nx,
    nw: r.nh,
    nh: r.nw,
  };
}

function rotatePageBy(p, deltaDeg) {
  const steps = (normRot(deltaDeg) / 90) % 4;
  p.extraRotation = normRot(p.extraRotation + deltaDeg);
  for (let s = 0; s < steps; s++) {
    p.erases = p.erases.map(rotateNormRectCW);
  }
}

function setPageOrientation(p, targetOrientation) {
  const info = getEffectiveDimensions(p);
  if (info.orientation !== targetOrientation) {
    rotatePageBy(p, 90);
  }
}

/* ============================================================================
 * DOM Bindings & Initialization
 * ========================================================================== */

export function initPdfEditor() {
  const el = {
    dropzone: document.getElementById('editor-dropzone'),
    fileInput: document.getElementById('editor-file-input'),
    alert: document.getElementById('editor-alert'),
    alertTitle: document.getElementById('editor-alert-title'),
    alertMsg: document.getElementById('editor-alert-msg'),
    alertClose: document.getElementById('editor-alert-close'),
    workspace: document.getElementById('editor-workspace'),
    fileName: document.getElementById('editor-filename'),
    pageSummary: document.getElementById('editor-page-summary'),
    btnAllPortrait: document.getElementById('btn-all-portrait'),
    btnAllLandscape: document.getElementById('btn-all-landscape'),
    btnRotateAll: document.getElementById('btn-rotate-all'),
    btnResetPages: document.getElementById('btn-reset-pages'),
    btnChangePdf: document.getElementById('btn-change-pdf'),
    btnSavePdf: document.getElementById('btn-save-pdf'),
    btnSaveLabel: document.getElementById('btn-save-label'),
    grid: document.getElementById('editor-pages-grid'),
    loading: document.getElementById('editor-loading'),
    loadingText: document.getElementById('editor-loading-text'),
    // Modal elements
    modal: document.getElementById('erase-modal'),
    modalTitle: document.getElementById('erase-modal-title'),
    modalCanvas: document.getElementById('erase-canvas'),
    modalCount: document.getElementById('erase-area-count'),
    btnEraseUndo: document.getElementById('btn-erase-undo'),
    btnEraseClear: document.getElementById('btn-erase-clear'),
    btnEraseCancel: document.getElementById('btn-erase-cancel'),
    btnEraseApply: document.getElementById('btn-erase-apply'),
    btnEraseCloseX: document.getElementById('btn-erase-close-x'),
  };

  if (!el.dropzone) return;

  function showAlert(title, msg) {
    el.alertTitle.textContent = title;
    el.alertMsg.textContent = msg;
    el.alert.classList.remove('hidden');
  }

  function hideAlert() {
    el.alert.classList.add('hidden');
  }

  function setLoading(active, text = 'Memuat halaman PDF...') {
    editorState.isBusy = active;
    el.loading.classList.toggle('hidden', !active);
    el.loadingText.textContent = text;
    el.btnSavePdf.disabled = active || editorState.pages.length === 0;
  }

  async function renderThumbnail(pdfJsDoc, pageNumber) {
    const page = await pdfJsDoc.getPage(pageNumber);
    const vp1 = page.getViewport({ scale: 1.0 });
    const targetMax = 300;
    const scale = Math.min(1.2, targetMax / Math.max(vp1.width, vp1.height));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const url = canvas.toDataURL('image/jpeg', 0.85);
    canvas.width = 0;
    canvas.height = 0;
    return {
      url,
      // Intrinsic unrotated dimensions from PDF viewBox/mediaBox
      baseRotation: normRot(page.rotate || 0),
      baseWidth: (normRot(page.rotate || 0) === 90 || normRot(page.rotate || 0) === 270) ? vp1.height : vp1.width,
      baseHeight: (normRot(page.rotate || 0) === 90 || normRot(page.rotate || 0) === 270) ? vp1.width : vp1.height,
    };
  }

  async function loadPdfFile(file) {
    hideAlert();
    if (!file) return;
    const isPdf =
      (file.name || '').toLowerCase().endsWith('.pdf') ||
      (file.type || '').toLowerCase() === 'application/pdf';
    if (!isPdf) {
      showAlert('Format tidak didukung', 'Pilih file PDF (.pdf) untuk mengedit atau mengatur halaman.');
      return;
    }

    el.dropzone.classList.add('hidden');
    el.workspace.classList.remove('hidden');
    el.grid.innerHTML = '';
    el.fileName.textContent = file.name;
    setLoading(true, 'Membaca dokumen PDF...');

    try {
      const pdfjsLib = await getPdfJs();
      const buffer = await file.arrayBuffer();
      const bytesCopy = new Uint8Array(buffer.slice(0));
      const pdfJsDoc = await pdfjsLib.getDocument({ data: buffer }).promise;

      editorState.file = file;
      editorState.originalBytes = bytesCopy;
      editorState.pdfJsDoc = pdfJsDoc;
      editorState.totalOriginalPages = pdfJsDoc.numPages;
      editorState.pages = [];

      for (let i = 1; i <= pdfJsDoc.numPages; i++) {
        setLoading(true, `Merender pratinjau halaman ${i} dari ${pdfJsDoc.numPages}...`);
        const info = await renderThumbnail(pdfJsDoc, i);
        editorState.pages.push({
          uid: editorState.nextUid++,
          origIndex: i - 1,
          baseWidth: info.baseWidth,
          baseHeight: info.baseHeight,
          baseRotation: info.baseRotation,
          extraRotation: 0,
          thumbDataUrl: info.url,
          erases: [],
        });
      }

      setLoading(false);
      renderGrid();
    } catch (err) {
      console.error('Failed to load PDF in editor:', err);
      setLoading(false);
      el.workspace.classList.add('hidden');
      el.dropzone.classList.remove('hidden');
      showAlert('Gagal membuka PDF', err.message || 'Pastikan file PDF tidak rusak atau terkunci kata sandi.');
    }
  }

  function renderGrid() {
    const pages = editorState.pages;
    el.pageSummary.textContent = `${pages.length} dari ${editorState.totalOriginalPages} halaman aktif`;
    el.btnSavePdf.disabled = editorState.isBusy || pages.length === 0;
    el.grid.innerHTML = '';

    if (pages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'editor-empty';
      empty.innerHTML = `<p>Semua halaman telah dihapus. Klik <strong>Reset Semua</strong> untuk mengembalikan halaman asli.</p>`;
      el.grid.appendChild(empty);
      return;
    }

    pages.forEach((p, idx) => {
      const info = getEffectiveDimensions(p);
      const card = document.createElement('div');
      card.className = 'page-card';
      card.draggable = true;
      card.dataset.uid = String(p.uid);

      // Drag & drop reorder events
      card.addEventListener('dragstart', (e) => {
        editorState.dragSrcUid = p.uid;
        card.classList.add('is-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(p.uid));
      });
      card.addEventListener('dragend', () => {
        editorState.dragSrcUid = null;
        card.classList.remove('is-dragging');
        el.grid.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
      });
      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (editorState.dragSrcUid !== null && editorState.dragSrcUid !== p.uid) {
          card.classList.add('drag-over');
        }
      });
      card.addEventListener('dragleave', () => {
        card.classList.remove('drag-over');
      });
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        const srcUid = editorState.dragSrcUid;
        if (srcUid === null || srcUid === p.uid) return;
        const fromIdx = editorState.pages.findIndex((x) => x.uid === srcUid);
        const toIdx = editorState.pages.findIndex((x) => x.uid === p.uid);
        if (fromIdx === -1 || toIdx === -1) return;
        const [moved] = editorState.pages.splice(fromIdx, 1);
        editorState.pages.splice(toIdx, 0, moved);
        renderGrid();
      });

      // Thumbnail preview stage
      const stage = document.createElement('div');
      stage.className = 'page-thumb-stage';

      const thumbBox = document.createElement('div');
      thumbBox.className = 'page-thumb-box';
      const fitScale = Math.min(148 / info.width, 168 / info.height);
      const boxW = Math.max(40, Math.round(info.width * fitScale));
      const boxH = Math.max(40, Math.round(info.height * fitScale));
      thumbBox.style.width = `${boxW}px`;
      thumbBox.style.height = `${boxH}px`;

      const img = document.createElement('img');
      img.src = p.thumbDataUrl;
      img.alt = `Pratinjau halaman ${idx + 1}`;
      img.draggable = false;
      img.className = 'page-thumb-img';
      // Apply user extraRotation visually
      if (p.extraRotation === 90 || p.extraRotation === 270) {
        img.style.width = `${boxH}px`;
        img.style.height = `${boxW}px`;
        img.style.transform = `translate(-50%, -50%) rotate(${p.extraRotation}deg)`;
        img.classList.add('is-rotated-90');
      } else if (p.extraRotation === 180) {
        img.style.transform = 'rotate(180deg)';
      }

      thumbBox.appendChild(img);

      // Render live whiteout overlays on thumbnail
      for (const rect of p.erases) {
        const mask = document.createElement('div');
        mask.className = 'thumb-erase-mask';
        mask.style.left = `${rect.nx * 100}%`;
        mask.style.top = `${rect.ny * 100}%`;
        mask.style.width = `${rect.nw * 100}%`;
        mask.style.height = `${rect.nh * 100}%`;
        thumbBox.appendChild(mask);
      }

      stage.appendChild(thumbBox);

      // Meta row: page number + orientation badge
      const meta = document.createElement('div');
      meta.className = 'page-card-meta';

      const numSpan = document.createElement('span');
      numSpan.className = 'page-num';
      numSpan.textContent = `Hal. ${idx + 1}`;
      if (p.origIndex !== idx) {
        const origNote = document.createElement('span');
        origNote.className = 'page-orig-note';
        origNote.textContent = ` (asli #${p.origIndex + 1})`;
        numSpan.appendChild(origNote);
      }

      const orientBadge = document.createElement('span');
      orientBadge.className = `orient-badge ${info.orientation}`;
      orientBadge.textContent = info.orientation === 'landscape' ? 'Landscape' : 'Portrait';

      meta.append(numSpan, orientBadge);

      // Erase badge if any areas erased
      if (p.erases.length > 0) {
        const eraseNote = document.createElement('div');
        eraseNote.className = 'page-erase-note';
        eraseNote.textContent = `${p.erases.length} bagian dihapus`;
        card.append(stage, meta, eraseNote);
      } else {
        card.append(stage, meta);
      }

      // Controls row 1: Move Left/Right + Rotate 90° + Portrait/Landscape toggle
      const controls = document.createElement('div');
      controls.className = 'page-card-controls';

      const btnLeft = document.createElement('button');
      btnLeft.type = 'button';
      btnLeft.className = 'pg-btn';
      btnLeft.title = 'Geser ke kiri';
      btnLeft.setAttribute('aria-label', `Geser halaman ${idx + 1} ke kiri`);
      btnLeft.disabled = idx === 0;
      btnLeft.innerHTML = '←';
      btnLeft.addEventListener('click', () => {
        if (idx === 0) return;
        const [item] = editorState.pages.splice(idx, 1);
        editorState.pages.splice(idx - 1, 0, item);
        renderGrid();
      });

      const btnRight = document.createElement('button');
      btnRight.type = 'button';
      btnRight.className = 'pg-btn';
      btnRight.title = 'Geser ke kanan';
      btnRight.setAttribute('aria-label', `Geser halaman ${idx + 1} ke kanan`);
      btnRight.disabled = idx === pages.length - 1;
      btnRight.innerHTML = '→';
      btnRight.addEventListener('click', () => {
        if (idx >= pages.length - 1) return;
        const [item] = editorState.pages.splice(idx, 1);
        editorState.pages.splice(idx + 1, 0, item);
        renderGrid();
      });

      const btnRotate = document.createElement('button');
      btnRotate.type = 'button';
      btnRotate.className = 'pg-btn';
      btnRotate.title = 'Putar 90° (ubah Portrait / Landscape)';
      btnRotate.setAttribute('aria-label', `Putar halaman ${idx + 1} 90 derajat`);
      btnRotate.innerHTML = '↻ 90°';
      btnRotate.addEventListener('click', () => {
        rotatePageBy(p, 90);
        renderGrid();
      });

      const btnErase = document.createElement('button');
      btnErase.type = 'button';
      btnErase.className = 'pg-btn pg-btn-erase';
      btnErase.title = 'Hapus bagian tertentu di dalam halaman ini';
      btnErase.textContent = 'Hapus Bagian';
      btnErase.addEventListener('click', () => openEraseModal(p.uid));

      const btnDelete = document.createElement('button');
      btnDelete.type = 'button';
      btnDelete.className = 'pg-btn pg-btn-danger';
      btnDelete.title = 'Hapus halaman ini';
      btnDelete.setAttribute('aria-label', `Hapus halaman ${idx + 1}`);
      btnDelete.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`;
      btnDelete.addEventListener('click', () => {
        editorState.pages.splice(idx, 1);
        renderGrid();
      });

      controls.append(btnLeft, btnRight, btnRotate, btnDelete);
      const secondaryRow = document.createElement('div');
      secondaryRow.className = 'page-card-secondary';
      secondaryRow.appendChild(btnErase);

      card.append(controls, secondaryRow);
      el.grid.appendChild(card);
    });
  }

  /* ==========================================================================
   * Interactive Area Eraser Modal (Hapus Bagian di Dalam Halaman)
   * ======================================================================== */

  async function openEraseModal(uid) {
    const p = editorState.pages.find((x) => x.uid === uid);
    if (!p || !editorState.pdfJsDoc) return;

    const idx = editorState.pages.indexOf(p);
    editorState.modal.open = true;
    editorState.modal.pageUid = uid;
    editorState.modal.draftErases = p.erases.map((r) => ({ ...r }));
    editorState.modal.drawing = false;

    el.modalTitle.textContent = `Hapus Bagian — Halaman ${idx + 1}`;
    el.modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    // Render high-res page onto offscreen base canvas at current effective rotation
    const page = await editorState.pdfJsDoc.getPage(p.origIndex + 1);
    const totalRot = normRot(p.baseRotation + p.extraRotation);
    const vp1 = page.getViewport({ scale: 1.0, rotation: totalRot });
    const maxW = Math.min(760, window.innerWidth - 64);
    const maxH = Math.min(620, window.innerHeight - 240);
    const scale = Math.min(2.0, maxW / vp1.width, maxH / vp1.height);
    const vp = page.getViewport({ scale, rotation: totalRot });

    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = Math.max(1, Math.round(vp.width));
    baseCanvas.height = Math.max(1, Math.round(vp.height));
    const bctx = baseCanvas.getContext('2d', { alpha: false });
    bctx.fillStyle = '#ffffff';
    bctx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
    await page.render({ canvasContext: bctx, viewport: vp }).promise;

    editorState.modal.baseImage = baseCanvas;
    el.modalCanvas.width = baseCanvas.width;
    el.modalCanvas.height = baseCanvas.height;
    redrawEraseCanvas();
  }

  function closeEraseModal() {
    editorState.modal.open = false;
    editorState.modal.pageUid = null;
    editorState.modal.baseImage = null;
    el.modal.classList.add('hidden');
    document.body.style.overflow = '';
  }

  function redrawEraseCanvas() {
    const m = editorState.modal;
    if (!m.baseImage) return;
    const canvas = el.modalCanvas;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(m.baseImage, 0, 0);

    // Draw saved whiteout boxes with subtle dashed red guide border (border is preview-only, not saved in PDF)
    for (const r of m.draftErases) {
      const x = r.nx * canvas.width;
      const y = r.ny * canvas.height;
      const w = r.nw * canvas.width;
      const h = r.nh * canvas.height;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, w, h);
      ctx.save();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
      ctx.restore();
    }

    // Draw live selection rectangle while dragging
    if (m.drawing) {
      const x = Math.min(m.startX, m.curX);
      const y = Math.min(m.startY, m.curY);
      const w = Math.abs(m.curX - m.startX);
      const h = Math.abs(m.curY - m.startY);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#1d4ed8';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);
    }

    el.modalCount.textContent = `${m.draftErases.length} area dipilih`;
    el.btnEraseUndo.disabled = m.draftErases.length === 0;
    el.btnEraseClear.disabled = m.draftErases.length === 0;
  }

  function getCanvasCoords(e) {
    const rect = el.modalCanvas.getBoundingClientRect();
    const scaleX = el.modalCanvas.width / rect.width;
    const scaleY = el.modalCanvas.height / rect.height;
    return {
      x: Math.max(0, Math.min(el.modalCanvas.width, (e.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(el.modalCanvas.height, (e.clientY - rect.top) * scaleY)),
    };
  }

  el.modalCanvas.addEventListener('pointerdown', (e) => {
    if (!editorState.modal.open) return;
    el.modalCanvas.setPointerCapture(e.pointerId);
    const pt = getCanvasCoords(e);
    editorState.modal.drawing = true;
    editorState.modal.startX = pt.x;
    editorState.modal.startY = pt.y;
    editorState.modal.curX = pt.x;
    editorState.modal.curY = pt.y;
    redrawEraseCanvas();
  });

  el.modalCanvas.addEventListener('pointermove', (e) => {
    if (!editorState.modal.drawing) return;
    const pt = getCanvasCoords(e);
    editorState.modal.curX = pt.x;
    editorState.modal.curY = pt.y;
    redrawEraseCanvas();
  });

  el.modalCanvas.addEventListener('pointerup', () => {
    if (!editorState.modal.drawing) return;
    editorState.modal.drawing = false;
    const x = Math.min(editorState.modal.startX, editorState.modal.curX);
    const y = Math.min(editorState.modal.startY, editorState.modal.curY);
    const w = Math.abs(editorState.modal.curX - editorState.modal.startX);
    const h = Math.abs(editorState.modal.curY - editorState.modal.startY);
    if (w >= 6 && h >= 6) {
      editorState.modal.draftErases.push({
        nx: x / el.modalCanvas.width,
        ny: y / el.modalCanvas.height,
        nw: w / el.modalCanvas.width,
        nh: h / el.modalCanvas.height,
      });
    }
    redrawEraseCanvas();
  });

  el.btnEraseUndo.addEventListener('click', () => {
    editorState.modal.draftErases.pop();
    redrawEraseCanvas();
  });

  el.btnEraseClear.addEventListener('click', () => {
    editorState.modal.draftErases = [];
    redrawEraseCanvas();
  });

  el.btnEraseCancel.addEventListener('click', closeEraseModal);
  el.btnEraseCloseX.addEventListener('click', closeEraseModal);

  el.btnEraseApply.addEventListener('click', () => {
    const p = editorState.pages.find((x) => x.uid === editorState.modal.pageUid);
    if (p) {
      p.erases = editorState.modal.draftErases.map((r) => ({ ...r }));
    }
    closeEraseModal();
    renderGrid();
  });

  /* ==========================================================================
   * Export Edited PDF via pdf-lib (Lossless, Exact Coordinates)
   * ======================================================================== */

  function mapDisplayRectToPdfCoords(rect, pageWidth, pageHeight, totalRot) {
    // Convert top-left normalized display rect (nx, ny, nw, nh) into unrotated PDF bottom-left (x, y, w, h)
    const corners = [
      { u: rect.nx, v: rect.ny },
      { u: rect.nx + rect.nw, v: rect.ny },
      { u: rect.nx, v: rect.ny + rect.nh },
      { u: rect.nx + rect.nw, v: rect.ny + rect.nh },
    ];

    const mapped = corners.map(({ u, v }) => {
      // Unrotated PDF normalized coords (px in [0..1] left->right, py in [0..1] bottom->top)
      let px, py;
      if (totalRot === 0) {
        px = u;
        py = 1 - v;
      } else if (totalRot === 90) {
        px = v;
        py = u;
      } else if (totalRot === 180) {
        px = 1 - u;
        py = v;
      } else {
        // 270
        px = 1 - v;
        py = 1 - u;
      }
      return { x: px * pageWidth, y: py * pageHeight };
    });

    const xs = mapped.map((m) => m.x);
    const ys = mapped.map((m) => m.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  async function saveEditedPdf() {
    if (editorState.isBusy || !editorState.originalBytes || editorState.pages.length === 0) return;
    const PDFLib = window.PDFLib;
    if (!PDFLib) {
      showAlert('Library tidak tersedia', 'Library pdf-lib belum dimuat.');
      return;
    }

    hideAlert();
    editorState.isBusy = true;
    el.btnSavePdf.disabled = true;
    el.btnSaveLabel.textContent = 'Menyimpan PDF...';

    try {
      const srcDoc = await PDFLib.PDFDocument.load(editorState.originalBytes, {
        ignoreEncryption: true,
      });
      const outDoc = await PDFLib.PDFDocument.create();
      outDoc.setCreator('SEMUA BISA DI PDF IN MAS JAR');

      const indices = editorState.pages.map((p) => p.origIndex);
      const copiedPages = await outDoc.copyPages(srcDoc, indices);

      for (let i = 0; i < editorState.pages.length; i++) {
        const meta = editorState.pages[i];
        const page = copiedPages[i];
        const totalRot = normRot(meta.baseRotation + meta.extraRotation);
        page.setRotation(PDFLib.degrees(totalRot));

        // Draw opaque white rectangles for any erased areas
        if (meta.erases.length > 0) {
          const { width, height } = page.getSize();
          for (const rect of meta.erases) {
            const box = mapDisplayRectToPdfCoords(rect, width, height, totalRot);
            page.drawRectangle({
              x: box.x,
              y: box.y,
              width: box.width,
              height: box.height,
              color: PDFLib.rgb(1, 1, 1),
              opacity: 1,
            });
          }
        }

        outDoc.addPage(page);
      }

      const pdfBytes = await outDoc.save();
      const blob = new Blob([pdfBytes], { type: 'application/pdf' });
      const filename = `${stripExtension(editorState.file.name)}_diedit.pdf`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      console.error('Failed to save edited PDF:', err);
      showAlert('Gagal menyimpan PDF', err.message || 'Terjadi kesalahan saat menyusun PDF baru.');
    } finally {
      editorState.isBusy = false;
      el.btnSaveLabel.textContent = 'Simpan & Download PDF';
      el.btnSavePdf.disabled = editorState.pages.length === 0;
    }
  }

  /* ==========================================================================
   * Event Listeners
   * ======================================================================== */

  el.alertClose.addEventListener('click', hideAlert);

  el.dropzone.addEventListener('click', () => el.fileInput.click());
  el.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.fileInput.click();
    }
  });

  el.fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      loadPdfFile(e.target.files[0]);
    }
    e.target.value = '';
  });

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
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      loadPdfFile(e.dataTransfer.files[0]);
    }
  });

  el.btnAllPortrait.addEventListener('click', () => {
    for (const p of editorState.pages) setPageOrientation(p, 'portrait');
    renderGrid();
  });

  el.btnAllLandscape.addEventListener('click', () => {
    for (const p of editorState.pages) setPageOrientation(p, 'landscape');
    renderGrid();
  });

  el.btnRotateAll.addEventListener('click', () => {
    for (const p of editorState.pages) rotatePageBy(p, 90);
    renderGrid();
  });

  el.btnResetPages.addEventListener('click', () => {
    if (editorState.file) loadPdfFile(editorState.file);
  });

  el.btnChangePdf.addEventListener('click', () => el.fileInput.click());
  el.btnSavePdf.addEventListener('click', saveEditedPdf);
}
