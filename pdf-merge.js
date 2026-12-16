/**
 * SEMUA BISA DI PDF IN MAS JAR — Multi-PDF Merger
 * Combines 2 or more PDF files into a single PDF 100% locally in the browser:
 *  - Upload multiple PDFs via click or drag & drop
 *  - Reads exact page count of each PDF via pdf-lib
 *  - Reorder PDFs via drag & drop or Up / Down buttons
 *  - Remove individual PDFs or clear all
 *  - Custom output filename & real-time progress bar
 *  - Lossless copyPages merge via pdf-lib (zero watermark)
 */

const mergeState = {
  items: [], // { uid, file, bytes, pageCount }
  nextUid: 1,
  isBusy: false,
  dragSrcUid: null,
};

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function initPdfMerger() {
  const el = {
    alert: document.getElementById('merge-alert'),
    alertTitle: document.getElementById('merge-alert-title'),
    alertMsg: document.getElementById('merge-alert-msg'),
    alertClose: document.getElementById('merge-alert-close'),
    dropzone: document.getElementById('merge-dropzone'),
    dropzoneTitle: document.getElementById('merge-dropzone-title'),
    dropzoneSub: document.getElementById('merge-dropzone-sub'),
    dropzoneAddBtn: document.getElementById('merge-dropzone-add-btn'),
    fileInput: document.getElementById('merge-file-input'),
    card: document.getElementById('merge-card'),
    summaryCount: document.getElementById('merge-summary-count'),
    summaryMeta: document.getElementById('merge-summary-meta'),
    list: document.getElementById('merge-file-list'),
    outputName: document.getElementById('merge-output-name'),
    progressWrap: document.getElementById('merge-progress-wrap'),
    progressFill: document.getElementById('merge-progress-fill'),
    progressText: document.getElementById('merge-progress-text'),
    progressPct: document.getElementById('merge-progress-pct'),
    btnClear: document.getElementById('btn-merge-clear'),
    btnMerge: document.getElementById('btn-merge-run'),
    btnMergeLabel: document.getElementById('btn-merge-run-label'),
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

  function setProgress(pct, text, stateClass = '') {
    el.progressWrap.classList.remove('hidden');
    el.progressFill.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
    el.progressFill.classList.toggle('is-done', stateClass === 'done');
    el.progressFill.classList.toggle('is-error', stateClass === 'error');
    el.progressText.textContent = text;
    el.progressText.classList.toggle('is-done', stateClass === 'done');
    el.progressText.classList.toggle('is-error', stateClass === 'error');
    el.progressPct.textContent = `${Math.round(pct)}%`;
  }

  async function addPdfFiles(fileList) {
    hideAlert();
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const PDFLib = window.PDFLib;
    if (!PDFLib) {
      showAlert('Library tidak tersedia', 'Library pdf-lib belum dimuat.');
      return;
    }

    const rejected = [];
    const failed = [];

    for (const file of files) {
      const isPdf =
        (file.name || '').toLowerCase().endsWith('.pdf') ||
        (file.type || '').toLowerCase() === 'application/pdf';
      if (!isPdf) {
        rejected.push(file.name);
        continue;
      }

      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
        const pageCount = doc.getPageCount();
        mergeState.items.push({
          uid: mergeState.nextUid++,
          file,
          bytes,
          pageCount,
        });
      } catch (err) {
        console.error('Failed to read PDF for merge:', file.name, err);
        failed.push(file.name);
      }
    }

    if (rejected.length || failed.length) {
      const parts = [];
      if (rejected.length) parts.push(`Bukan file PDF: ${rejected.slice(0, 3).join(', ')}`);
      if (failed.length) parts.push(`Gagal dibaca/rusak: ${failed.slice(0, 3).join(', ')}`);
      showAlert('Sebagian file dilewati', parts.join(' • '));
    }

    el.progressWrap.classList.add('hidden');
    renderList();
  }

  function renderList() {
    const items = mergeState.items;
    const hasItems = items.length > 0;

    el.card.classList.toggle('hidden', !hasItems);
    el.dropzone.classList.toggle('compact', hasItems);
    el.dropzoneAddBtn.classList.toggle('hidden', !hasItems);
    el.dropzoneTitle.textContent = hasItems
      ? 'Tambah file PDF lain untuk digabungkan'
      : 'Seret & lepas 2 atau lebih file PDF di sini, atau klik untuk memilih';
    el.dropzoneSub.textContent = hasItems
      ? 'Seret & lepas atau klik untuk menambahkan lebih banyak PDF ke daftar gabungan'
      : 'Gabungkan banyak file PDF menjadi satu dokumen secara berurutan tanpa batas & tanpa watermark';

    if (!hasItems) {
      el.list.innerHTML = '';
      el.progressWrap.classList.add('hidden');
      return;
    }

    const totalPages = items.reduce((sum, it) => sum + it.pageCount, 0);
    const totalBytes = items.reduce((sum, it) => sum + (it.file.size || 0), 0);

    el.summaryCount.textContent = `${items.length} file PDF`;
    el.summaryMeta.textContent = `Total ${totalPages} halaman • ${formatBytes(totalBytes)}`;

    el.list.innerHTML = '';
    items.forEach((item, idx) => {
      const li = document.createElement('li');
      li.className = 'merge-item';
      li.draggable = !mergeState.isBusy;
      li.dataset.uid = String(item.uid);

      li.addEventListener('dragstart', (e) => {
        if (mergeState.isBusy) return;
        mergeState.dragSrcUid = item.uid;
        li.classList.add('is-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(item.uid));
      });
      li.addEventListener('dragend', () => {
        mergeState.dragSrcUid = null;
        li.classList.remove('is-dragging');
        el.list.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
      });
      li.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (mergeState.dragSrcUid !== null && mergeState.dragSrcUid !== item.uid) {
          li.classList.add('drag-over');
        }
      });
      li.addEventListener('dragleave', () => {
        li.classList.remove('drag-over');
      });
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        li.classList.remove('drag-over');
        const srcUid = mergeState.dragSrcUid;
        if (srcUid === null || srcUid === item.uid) return;
        const fromIdx = mergeState.items.findIndex((x) => x.uid === srcUid);
        const toIdx = mergeState.items.findIndex((x) => x.uid === item.uid);
        if (fromIdx === -1 || toIdx === -1) return;
        const [moved] = mergeState.items.splice(fromIdx, 1);
        mergeState.items.splice(toIdx, 0, moved);
        renderList();
      });

      const left = document.createElement('div');
      left.className = 'merge-item-left';

      const orderBadge = document.createElement('span');
      orderBadge.className = 'merge-order-badge';
      orderBadge.textContent = String(idx + 1);

      const fmtBadge = document.createElement('span');
      fmtBadge.className = 'fmt-badge fmt-pdf';
      fmtBadge.textContent = 'PDF';

      const textWrap = document.createElement('div');
      textWrap.className = 'file-text';

      const nameEl = document.createElement('p');
      nameEl.className = 'file-name';
      nameEl.textContent = item.file.name;

      const subEl = document.createElement('p');
      subEl.className = 'file-sub';
      subEl.innerHTML = `<span class="mono">${item.pageCount} halaman</span><span>•</span><span class="mono">${formatBytes(item.file.size)}</span>`;

      textWrap.append(nameEl, subEl);
      left.append(orderBadge, fmtBadge, textWrap);

      const right = document.createElement('div');
      right.className = 'merge-item-actions';

      const btnUp = document.createElement('button');
      btnUp.type = 'button';
      btnUp.className = 'pg-btn';
      btnUp.title = 'Geser ke atas';
      btnUp.setAttribute('aria-label', `Geser ${item.file.name} ke atas`);
      btnUp.disabled = mergeState.isBusy || idx === 0;
      btnUp.textContent = '↑';
      btnUp.addEventListener('click', () => {
        if (idx === 0) return;
        const [moved] = mergeState.items.splice(idx, 1);
        mergeState.items.splice(idx - 1, 0, moved);
        renderList();
      });

      const btnDown = document.createElement('button');
      btnDown.type = 'button';
      btnDown.className = 'pg-btn';
      btnDown.title = 'Geser ke bawah';
      btnDown.setAttribute('aria-label', `Geser ${item.file.name} ke bawah`);
      btnDown.disabled = mergeState.isBusy || idx === items.length - 1;
      btnDown.textContent = '↓';
      btnDown.addEventListener('click', () => {
        if (idx >= mergeState.items.length - 1) return;
        const [moved] = mergeState.items.splice(idx, 1);
        mergeState.items.splice(idx + 1, 0, moved);
        renderList();
      });

      const btnRemove = document.createElement('button');
      btnRemove.type = 'button';
      btnRemove.className = 'btn-remove';
      btnRemove.title = 'Hapus file';
      btnRemove.setAttribute('aria-label', `Hapus ${item.file.name}`);
      btnRemove.disabled = mergeState.isBusy;
      btnRemove.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      btnRemove.addEventListener('click', () => {
        mergeState.items.splice(idx, 1);
        renderList();
      });

      right.append(btnUp, btnDown, btnRemove);
      li.append(left, right);
      el.list.appendChild(li);
    });

    el.btnClear.disabled = mergeState.isBusy;
    el.btnMerge.disabled = mergeState.isBusy || items.length < 2;
    if (mergeState.isBusy) {
      el.btnMergeLabel.textContent = 'Menggabungkan...';
    } else if (items.length < 2) {
      el.btnMergeLabel.textContent = 'Tambahkan minimal 2 PDF';
    } else {
      el.btnMergeLabel.textContent = `Gabungkan ${items.length} PDF (${totalPages} Hal.)`;
    }
  }

  async function runMerge() {
    if (mergeState.isBusy || mergeState.items.length < 2) return;
    const PDFLib = window.PDFLib;
    if (!PDFLib) {
      showAlert('Library tidak tersedia', 'Library pdf-lib belum dimuat.');
      return;
    }

    hideAlert();
    mergeState.isBusy = true;
    renderList();
    setProgress(5, 'Menyiapkan dokumen PDF gabungan...');

    try {
      const mergedPdf = await PDFLib.PDFDocument.create();
      mergedPdf.setCreator('SEMUA BISA DI PDF IN MAS JAR');

      const total = mergeState.items.length;
      for (let i = 0; i < total; i++) {
        const item = mergeState.items[i];
        const pct = 10 + Math.round((i / total) * 75);
        setProgress(pct, `Menggabungkan file ${i + 1} dari ${total}: ${item.file.name}...`);

        const srcDoc = await PDFLib.PDFDocument.load(item.bytes, { ignoreEncryption: true });
        const copiedPages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
        for (const page of copiedPages) {
          mergedPdf.addPage(page);
        }

        // Yield to UI paint
        await new Promise((r) => setTimeout(r, 15));
      }

      setProgress(92, 'Menyimpan file PDF gabungan...');
      const mergedBytes = await mergedPdf.save();
      const blob = new Blob([mergedBytes], { type: 'application/pdf' });

      const customName = (el.outputName.value || '').trim().replace(/[\\/:*?"<>|]/g, '');
      let filename = customName || `pdf-gabungan-${total}-file.pdf`;
      if (!filename.toLowerCase().endsWith('.pdf')) filename += '.pdf';

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      setProgress(
        100,
        `Berhasil! ${mergedPdf.getPageCount()} halaman digabung → ${filename} (${formatBytes(blob.size)})`,
        'done'
      );
    } catch (err) {
      console.error('Merge PDF failed:', err);
      setProgress(0, err.message || 'Gagal menggabungkan file PDF.', 'error');
      showAlert('Gagal menggabungkan PDF', err.message || 'Pastikan semua file PDF tidak rusak.');
    } finally {
      mergeState.isBusy = false;
      renderList();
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
    addPdfFiles(e.target.files);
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
    if (e.dataTransfer && e.dataTransfer.files) {
      addPdfFiles(e.dataTransfer.files);
    }
  });

  el.btnClear.addEventListener('click', () => {
    if (mergeState.isBusy) return;
    mergeState.items = [];
    hideAlert();
    renderList();
  });

  el.btnMerge.addEventListener('click', runMerge);
}
