/**
 * PDF Converter Mas Jar — Core Client-Side Conversion Engine
 * Supports 6 true bidirectional conversions 100% locally in the browser:
 *  1. PDF  -> Word (DOCX)    [pdf.js + docx]
 *  2. PDF  -> Excel (XLSX)   [pdf.js + SheetJS]
 *  3. PDF  -> Image (JPG)    [pdf.js + Canvas]
 *  4. Word (DOCX) -> PDF     [docx-preview / mammoth + html2canvas + jsPDF]
 *  5. Excel (XLSX/XLS/CSV) -> PDF [SheetJS + jsPDF + jsPDF-AutoTable]
 *  6. Image (JPG/PNG/WEBP) -> PDF [pdf-lib]
 */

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

export function stripExtension(filename) {
  const idx = filename.lastIndexOf('.');
  return idx > 0 ? filename.slice(0, idx) : filename;
}

export function getFileCategory(file) {
  const name = (file.name || '').toLowerCase();
  const type = (file.type || '').toLowerCase();
  if (name.endsWith('.pdf') || type === 'application/pdf') return 'pdf';
  if (
    name.endsWith('.docx') ||
    type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  if (
    name.endsWith('.xlsx') ||
    name.endsWith('.xls') ||
    name.endsWith('.csv') ||
    type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    type === 'application/vnd.ms-excel' ||
    type === 'text/csv'
  ) {
    return 'xlsx';
  }
  if (
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.png') ||
    name.endsWith('.webp') ||
    type.startsWith('image/')
  ) {
    return 'image';
  }
  return 'unsupported';
}

export function getAllowedTargets(category) {
  switch (category) {
    case 'pdf':
      return [
        { value: 'docx', label: 'Word (DOCX)' },
        { value: 'xlsx', label: 'Excel (XLSX)' },
        { value: 'jpg', label: 'Gambar (JPG)' },
      ];
    case 'docx':
    case 'xlsx':
    case 'image':
      return [{ value: 'pdf', label: 'PDF (.pdf)' }];
    default:
      return [];
  }
}

/* ============================================================================
 * Helpers for PDF Text & Layout Extraction
 * ========================================================================== */

function extractTextItems(textContent) {
  const items = [];
  for (const item of textContent.items) {
    if (!item || typeof item.str !== 'string') continue;
    const str = item.str;
    if (!str.trim()) continue;
    const tx = item.transform || [1, 0, 0, 1, 0, 0];
    const scaleX = Math.hypot(tx[0], tx[1]);
    const scaleY = Math.hypot(tx[2], tx[3]);
    const fontSize = Math.max(6, Math.round((scaleY || scaleX || item.height || 10) * 10) / 10);
    const x = tx[4];
    const y = tx[5];
    const width = item.width || str.length * fontSize * 0.5;
    const fontName = item.fontName || '';
    items.push({ str, x, y, width, height: fontSize, fontSize, fontName });
  }
  return items;
}

function groupItemsIntoLines(items) {
  if (!items.length) return [];
  // Sort top-to-bottom (higher y first in PDF coordinate space), then left-to-right
  const sorted = [...items].sort((a, b) => {
    const dy = b.y - a.y;
    const tol = Math.max(3, Math.min(a.fontSize, b.fontSize) * 0.45);
    if (Math.abs(dy) > tol) return dy;
    return a.x - b.x;
  });

  const lines = [];
  for (const item of sorted) {
    let placed = false;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 5); i--) {
      const line = lines[i];
      const tol = Math.max(3, Math.min(line.avgFontSize, item.fontSize) * 0.48);
      if (Math.abs(line.y - item.y) <= tol) {
        line.items.push(item);
        line.y = (line.y * (line.items.length - 1) + item.y) / line.items.length;
        line.maxFontSize = Math.max(line.maxFontSize, item.fontSize);
        line.avgFontSize =
          (line.avgFontSize * (line.items.length - 1) + item.fontSize) / line.items.length;
        placed = true;
        break;
      }
    }
    if (!placed) {
      lines.push({
        y: item.y,
        avgFontSize: item.fontSize,
        maxFontSize: item.fontSize,
        items: [item],
      });
    }
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    line.minX = line.items[0].x;
    const last = line.items[line.items.length - 1];
    line.maxX = last.x + last.width;
  }

  lines.sort((a, b) => b.y - a.y);
  return lines;
}

function splitLineIntoSegments(line, gapFactor = 1.45) {
  const segments = [];
  let current = null;

  for (const item of line.items) {
    if (!current) {
      current = {
        x: item.x,
        endX: item.x + item.width,
        text: item.str,
        items: [item],
      };
      continue;
    }

    const gap = item.x - current.endX;
    const threshold = Math.max(10, line.avgFontSize * gapFactor);
    if (gap > threshold) {
      segments.push(current);
      current = {
        x: item.x,
        endX: item.x + item.width,
        text: item.str,
        items: [item],
      };
    } else {
      const needsSpace =
        gap > Math.max(1.2, item.fontSize * 0.18) &&
        !current.text.endsWith(' ') &&
        !item.str.startsWith(' ');
      current.text += (needsSpace ? ' ' : '') + item.str;
      current.endX = Math.max(current.endX, item.x + item.width);
      current.items.push(item);
    }
  }

  if (current) segments.push(current);
  return segments;
}

function getMedianFontSize(items) {
  if (!items.length) return 11;
  const sizes = items.map((i) => i.fontSize).sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] || 11;
}

function isBoldFont(fontName, styles) {
  const styleName = styles && styles[fontName] && styles[fontName].fontFamily ? styles[fontName].fontFamily : '';
  return /bold|black|heavy|semibold|demi|medi/i.test(fontName + ' ' + styleName);
}

function isItalicFont(fontName, styles) {
  const styleName = styles && styles[fontName] && styles[fontName].fontFamily ? styles[fontName].fontFamily : '';
  return /italic|oblique|slant/i.test(fontName + ' ' + styleName);
}

async function renderPdfPageToBlob(page, scale, mimeType = 'image/jpeg', quality = 0.92) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Gagal merender halaman PDF ke gambar.'))),
      mimeType,
      quality
    );
  });

  // Free canvas memory immediately
  canvas.width = 0;
  canvas.height = 0;

  return { blob, width: viewport.width, height: viewport.height };
}

/* ============================================================================
 * 1. PDF -> Word (DOCX)
 * ========================================================================== */

export async function convertPdfToDocx(file, options = {}, onProgress = () => {}) {
  const pdfjsLib = await getPdfJs();
  const Docx = window.DocxBuilder || window.docx;
  if (!Docx) throw new Error('Library pembuat DOCX belum dimuat.');

  onProgress(5, 'Membaca struktur PDF...');
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const totalPages = pdf.numPages;

  const sections = [];

  for (let p = 1; p <= totalPages; p++) {
    const pct = 10 + Math.round(((p - 1) / totalPages) * 75);
    onProgress(pct, `Memproses halaman ${p} dari ${totalPages}...`);

    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1.0 });
    const pageWidthPt = viewport.width;
    const pageHeightPt = viewport.height;
    const isLandscape = pageWidthPt > pageHeightPt;

    const textContent = await page.getTextContent();
    const styles = textContent.styles || {};
    const items = extractTextItems(textContent);
    const totalChars = items.reduce((acc, it) => acc + it.str.trim().length, 0);

    const children = [];

    if (totalChars < 15) {
      // Scanned or image-only PDF page: embed high-resolution rendered page image
      const { blob } = await renderPdfPageToBlob(page, 2.0, 'image/png', 1.0);
      const imgBuf = new Uint8Array(await blob.arrayBuffer());
      const maxImgW = Math.round((pageWidthPt - 72) * (96 / 72));
      const maxImgH = Math.round((pageHeightPt - 72) * (96 / 72));
      const ratio = Math.min(maxImgW / pageWidthPt, maxImgH / pageHeightPt);
      const drawW = Math.max(100, Math.round(pageWidthPt * ratio));
      const drawH = Math.max(100, Math.round(pageHeightPt * ratio));

      children.push(
        new Docx.Paragraph({
          alignment: Docx.AlignmentType.CENTER,
          children: [
            new Docx.ImageRun({
              data: imgBuf,
              transformation: { width: drawW, height: drawH },
            }),
          ],
        })
      );
    } else {
      const medianSize = getMedianFontSize(items);
      const lines = groupItemsIntoLines(items);

      // Classify lines as table candidates or normal paragraphs
      const lineData = lines.map((line) => ({
        line,
        segments: splitLineIntoSegments(line, 1.8),
      }));

      let idx = 0;
      while (idx < lineData.length) {
        // Detect contiguous table block (>=2 consecutive lines with >=2 columns)
        if (lineData[idx].segments.length >= 2) {
          let endIdx = idx;
          while (
            endIdx + 1 < lineData.length &&
            lineData[endIdx + 1].segments.length >= 2 &&
            Math.abs(lineData[endIdx].line.y - lineData[endIdx + 1].line.y) <
              lineData[endIdx].line.maxFontSize * 3.2
          ) {
            endIdx++;
          }

          if (endIdx > idx) {
            // Build a structured Word Table
            const block = lineData.slice(idx, endIdx + 1);
            const colAnchors = clusterColumns(block.flatMap((b) => b.segments.map((s) => s.x)));
            const numCols = Math.max(2, colAnchors.length);

            const tableRows = block.map((rowData, rIdx) => {
              const cells = Array.from({ length: numCols }, () => []);
              for (const seg of rowData.segments) {
                const colIdx = nearestColumnIndex(seg.x, colAnchors);
                cells[colIdx].push(seg);
              }
              return new Docx.TableRow({
                tableHeader: rIdx === 0,
                children: cells.map((segs) => {
                  const text = segs.map((s) => s.text.trim()).filter(Boolean).join(' ');
                  const firstItem = segs[0]?.items[0];
                  const bold = rIdx === 0 || (firstItem && isBoldFont(firstItem.fontName, styles));
                  return new Docx.TableCell({
                    shading: rIdx === 0 ? { fill: 'F1F5F9' } : undefined,
                    margins: { top: 80, bottom: 80, left: 120, right: 120 },
                    children: [
                      new Docx.Paragraph({
                        children: [
                          new Docx.TextRun({
                            text: text || '',
                            bold,
                            size: Math.round(Math.min(11, Math.max(8, medianSize)) * 2),
                            font: 'Calibri',
                          }),
                        ],
                      }),
                    ],
                  });
                }),
              });
            });

            children.push(
              new Docx.Table({
                width: { size: 100, type: Docx.WidthType.PERCENTAGE },
                rows: tableRows,
              })
            );
            children.push(new Docx.Paragraph({ text: '', spacing: { after: 100 } }));
            idx = endIdx + 1;
            continue;
          }
        }

        // Normal paragraph: merge wrapped lines that belong to the same paragraph
        const firstLine = lineData[idx].line;
        const paraLines = [firstLine];
        while (idx + 1 < lineData.length) {
          const next = lineData[idx + 1];
          const prev = paraLines[paraLines.length - 1];
          const lineGap = prev.y - next.line.y;
          const sameSize = Math.abs(prev.avgFontSize - next.line.avgFontSize) <= 1.5;
          const similarLeft = Math.abs(prev.minX - next.line.minX) <= 18;
          const isHeadingLine = prev.maxFontSize >= medianSize * 1.25;
          const endsWithPunct = /[.!?:;]$/.test(
            prev.items.map((i) => i.str).join('').trim()
          );

          if (
            next.segments.length === 1 &&
            !isHeadingLine &&
            sameSize &&
            similarLeft &&
            lineGap > 0 &&
            lineGap <= prev.maxFontSize * 1.55 &&
            !endsWithPunct
          ) {
            paraLines.push(next.line);
            idx++;
          } else {
            break;
          }
        }

        // Build styled TextRuns
        const runs = [];
        for (let l = 0; l < paraLines.length; l++) {
          const lineItems = paraLines[l].items;
          if (l > 0) {
            runs.push(new Docx.TextRun({ text: ' ', font: 'Calibri' }));
          }
          for (let k = 0; k < lineItems.length; k++) {
            const it = lineItems[k];
            const prevIt = k > 0 ? lineItems[k - 1] : null;
            let prefix = '';
            if (prevIt) {
              const gap = it.x - (prevIt.x + prevIt.width);
              if (gap > Math.max(1.2, it.fontSize * 0.18) && !prevIt.str.endsWith(' ') && !it.str.startsWith(' ')) {
                prefix = gap > it.fontSize * 1.8 ? '\t' : ' ';
              }
            }
            runs.push(
              new Docx.TextRun({
                text: prefix + it.str,
                bold: isBoldFont(it.fontName, styles),
                italics: isItalicFont(it.fontName, styles),
                size: Math.round(Math.min(36, Math.max(8, it.fontSize)) * 2),
                font: 'Calibri',
              })
            );
          }
        }

        // Alignment inference
        const centerOfPage = pageWidthPt / 2;
        const lineCenter = (firstLine.minX + firstLine.maxX) / 2;
        const lineWidth = firstLine.maxX - firstLine.minX;
        let alignment = Docx.AlignmentType.LEFT;
        if (paraLines.length === 1 && lineWidth < pageWidthPt * 0.72) {
          if (Math.abs(lineCenter - centerOfPage) < 24 && firstLine.minX > pageWidthPt * 0.16) {
            alignment = Docx.AlignmentType.CENTER;
          } else if (pageWidthPt - firstLine.maxX < 90 && firstLine.minX > pageWidthPt * 0.45) {
            alignment = Docx.AlignmentType.RIGHT;
          }
        }

        const isH1 = firstLine.maxFontSize >= medianSize * 1.45;
        const isH2 = !isH1 && firstLine.maxFontSize >= medianSize * 1.22;

        children.push(
          new Docx.Paragraph({
            heading: isH1
              ? Docx.HeadingLevel.HEADING_1
              : isH2
              ? Docx.HeadingLevel.HEADING_2
              : undefined,
            alignment,
            spacing: {
              before: isH1 ? 200 : isH2 ? 140 : 0,
              after: isH1 || isH2 ? 100 : 120,
              line: 276,
            },
            children: runs,
          })
        );

        idx++;
      }
    }

    sections.push({
      properties: {
        page: {
          size: {
            width: Math.round(pageWidthPt * 20),
            height: Math.round(pageHeightPt * 20),
            orientation: isLandscape
              ? Docx.PageOrientation.LANDSCAPE
              : Docx.PageOrientation.PORTRAIT,
          },
          margin: { top: 1080, right: 1080, bottom: 1080, left: 1080 },
        },
      },
      children: children.length ? children : [new Docx.Paragraph({ text: '' })],
    });
  }

  onProgress(90, 'Menyusun file Word (.docx)...');
  const doc = new Docx.Document({
    creator: 'SEMUA BISA DI PDF IN MAS JAR',
    sections,
  });

  const blob = await Docx.Packer.toBlob(doc);
  onProgress(100, 'Selesai');

  return {
    blob,
    filename: `${stripExtension(file.name)}.docx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    details: `${totalPages} halaman diekstrak ke Word`,
  };
}

function clusterColumns(xValues, tolerance = 18) {
  if (!xValues.length) return [0];
  const sorted = [...xValues].sort((a, b) => a - b);
  const clusters = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const lastCluster = clusters[clusters.length - 1];
    const avg = lastCluster.reduce((a, b) => a + b, 0) / lastCluster.length;
    if (sorted[i] - avg <= tolerance) {
      lastCluster.push(sorted[i]);
    } else {
      clusters.push([sorted[i]]);
    }
  }
  return clusters.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
}

function nearestColumnIndex(x, anchors) {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < anchors.length; i++) {
    const d = Math.abs(x - anchors[i]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/* ============================================================================
 * 2. PDF -> Excel (XLSX)
 * ========================================================================== */

function parseCellValue(raw) {
  const s = (raw || '').trim();
  if (!s) return '';
  // Preserve leading-zero codes (phone numbers, postal codes, IDs)
  if (/^0\d+/.test(s)) return s;
  // Standard number (e.g. 1234, -45.67, 1,234.56)
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
    const num = Number(s.replace(/,/g, ''));
    if (Number.isFinite(num)) return num;
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (Number.isFinite(num)) return num;
  }
  return s;
}

export async function convertPdfToXlsx(file, options = {}, onProgress = () => {}) {
  const pdfjsLib = await getPdfJs();
  const XLSX = window.XLSX;
  if (!XLSX) throw new Error('Library SheetJS (XLSX) belum dimuat.');

  onProgress(5, 'Membaca dokumen PDF...');
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const totalPages = pdf.numPages;

  const wb = XLSX.utils.book_new();
  let totalRowsExtracted = 0;

  for (let p = 1; p <= totalPages; p++) {
    const pct = 10 + Math.round(((p - 1) / totalPages) * 75);
    onProgress(pct, `Mengekstrak tabel halaman ${p} dari ${totalPages}...`);

    const page = await pdf.getPage(p);
    const textContent = await page.getTextContent();
    const items = extractTextItems(textContent);
    const lines = groupItemsIntoLines(items);

    const rowSegments = lines.map((line) => splitLineIntoSegments(line, 1.25));
    const allX = rowSegments.flatMap((segs) => segs.map((s) => s.x));
    const colAnchors = clusterColumns(allX, 20);
    const numCols = Math.max(1, colAnchors.length);

    const aoa = [];
    for (const segs of rowSegments) {
      const row = new Array(numCols).fill('');
      for (const seg of segs) {
        const colIdx = nearestColumnIndex(seg.x, colAnchors);
        if (row[colIdx] !== '') {
          row[colIdx] = `${row[colIdx]} ${seg.text.trim()}`;
        } else {
          row[colIdx] = parseCellValue(seg.text);
        }
      }
      if (row.some((cell) => cell !== '')) {
        aoa.push(row);
      }
    }

    if (!aoa.length) {
      aoa.push(['(Halaman ini tidak mengandung teks yang dapat diekstrak)']);
    }

    totalRowsExtracted += aoa.length;
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Auto-fit column widths
    const colWidths = [];
    for (let c = 0; c < numCols; c++) {
      let maxLen = 10;
      for (const row of aoa) {
        const val = row[c] != null ? String(row[c]) : '';
        if (val.length > maxLen) maxLen = val.length;
      }
      colWidths.push({ wch: Math.min(55, maxLen + 3) });
    }
    ws['!cols'] = colWidths;

    const sheetName = `Halaman ${p}`.slice(0, 31);
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }

  onProgress(92, 'Menyusun workbook Excel (.xlsx)...');
  const xlsxArray = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([xlsxArray], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  onProgress(100, 'Selesai');

  return {
    blob,
    filename: `${stripExtension(file.name)}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    details: `${totalPages} sheet, ${totalRowsExtracted} baris`,
  };
}

/* ============================================================================
 * 3. PDF -> Gambar (JPG)
 * ========================================================================== */

export async function convertPdfToJpg(file, options = {}, onProgress = () => {}) {
  const pdfjsLib = await getPdfJs();
  const JSZip = window.JSZip;

  const dpi = Number(options.dpi) || 200;
  const scale = dpi / 72;
  const quality = Number(options.jpgQuality) || 0.92;

  onProgress(5, 'Membuka dokumen PDF...');
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const totalPages = pdf.numPages;
  const baseName = stripExtension(file.name);

  const pageImages = [];
  for (let p = 1; p <= totalPages; p++) {
    const pct = 10 + Math.round(((p - 1) / totalPages) * 80);
    onProgress(pct, `Merender halaman ${p} dari ${totalPages} (${dpi} DPI)...`);
    const page = await pdf.getPage(p);
    const { blob } = await renderPdfPageToBlob(page, scale, 'image/jpeg', quality);
    const pad = totalPages >= 10 ? String(p).padStart(2, '0') : String(p);
    pageImages.push({
      filename: totalPages === 1 ? `${baseName}.jpg` : `${baseName}_hal_${pad}.jpg`,
      blob,
    });
  }

  if (pageImages.length === 1) {
    onProgress(100, 'Selesai');
    return {
      blob: pageImages[0].blob,
      filename: pageImages[0].filename,
      mimeType: 'image/jpeg',
      details: `1 gambar JPG (${dpi} DPI)`,
      zipEntries: [{ path: pageImages[0].filename, blob: pageImages[0].blob }],
    };
  }

  onProgress(92, 'Mengemas gambar ke arsip ZIP...');
  const zip = new JSZip();
  for (const img of pageImages) {
    zip.file(img.filename, img.blob);
  }
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  onProgress(100, 'Selesai');

  return {
    blob: zipBlob,
    filename: `${baseName}_jpg.zip`,
    mimeType: 'application/zip',
    details: `${totalPages} gambar JPG dalam ZIP (${dpi} DPI)`,
    zipEntries: pageImages.map((img) => ({
      path: `${baseName}/${img.filename}`,
      blob: img.blob,
    })),
  };
}

/* ============================================================================
 * 4. Word (DOCX) -> PDF
 * ========================================================================== */

export async function convertDocxToPdf(file, options = {}, onProgress = () => {}) {
  const { jsPDF } = window.jspdf || {};
  const html2canvas = window.html2canvas;
  if (!jsPDF || !html2canvas) throw new Error('Library jsPDF / html2canvas belum dimuat.');

  onProgress(10, 'Membaca dokumen Word (.docx)...');
  const arrayBuffer = await file.arrayBuffer();

  // Create hidden off-screen rendering sandbox
  const sandbox = document.createElement('div');
  sandbox.style.cssText =
    'position:fixed;left:-12000px;top:0;width:820px;background:#ffffff;color:#0f172a;z-index:-1;pointer-events:none;';
  document.body.appendChild(sandbox);

  try {
    let pageNodes = [];

    if (window.DocxPreview && typeof window.DocxPreview.renderAsync === 'function') {
      try {
        onProgress(25, 'Merender tata letak dokumen Word...');
        await window.DocxPreview.renderAsync(arrayBuffer, sandbox, null, {
          className: 'docx',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          useBase64URL: true,
        });
        const sections = Array.from(sandbox.querySelectorAll('section.docx'));
        if (sections.length > 0) {
          pageNodes = sections;
        }
      } catch (err) {
        console.warn('docx-preview fallback to mammoth:', err);
      }
    }

    // Fallback to mammoth if docx-preview failed or yielded no pages
    if (pageNodes.length === 0) {
      if (!window.mammoth) throw new Error('Gagal merender file DOCX.');
      onProgress(30, 'Mengekstrak konten Word (mode kompatibilitas)...');
      const result = await window.mammoth.convertToHtml({ arrayBuffer });
      sandbox.innerHTML = `
        <div class="mammoth-page" style="width:794px;min-height:1123px;padding:64px 72px;background:#fff;color:#111827;font-family:Calibri,Arial,sans-serif;font-size:14px;line-height:1.6;">
          <style>
            .mammoth-page h1{font-size:24px;margin:0 0 12px;}
            .mammoth-page h2{font-size:19px;margin:18px 0 8px;}
            .mammoth-page h3{font-size:16px;margin:14px 0 6px;}
            .mammoth-page p{margin:0 0 10px;}
            .mammoth-page table{width:100%;border-collapse:collapse;margin:12px 0;}
            .mammoth-page td,.mammoth-page th{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;}
            .mammoth-page img{max-width:100%;height:auto;}
          </style>
          ${result.value}
        </div>`;
      pageNodes = [sandbox.querySelector('.mammoth-page')];
    }

    // Wait a tick for embedded images/fonts to settle
    await new Promise((r) => setTimeout(r, 120));

    let pdf = null;
    const totalSections = pageNodes.length;

    for (let i = 0; i < totalSections; i++) {
      const pct = 35 + Math.round((i / totalSections) * 55);
      onProgress(pct, `Mengonversi halaman ${i + 1} dari ${totalSections} ke PDF...`);

      const node = pageNodes[i];
      // Ensure clean white background & no outer shadow
      node.style.boxShadow = 'none';
      node.style.margin = '0';

      const canvas = await html2canvas(node, {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
      });

      const imgW = canvas.width;
      const imgH = canvas.height;
      const isLandscape = imgW > imgH;
      const pageWmm = isLandscape ? 297 : 210;
      const pageHmm = isLandscape ? 210 : 297;

      // Slice tall non-paginated sections into A4 pages cleanly
      const slicePxH = Math.floor((imgW * pageHmm) / pageWmm);
      const numSlices = Math.max(1, Math.ceil(imgH / slicePxH));

      for (let s = 0; s < numSlices; s++) {
        const sy = s * slicePxH;
        const sh = Math.min(slicePxH, imgH - sy);
        if (sh <= 4) continue;

        let dataUrl;
        let renderHmm;
        if (numSlices === 1) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.94);
          renderHmm = (imgH * pageWmm) / imgW;
        } else {
          const sliceCanvas = document.createElement('canvas');
          sliceCanvas.width = imgW;
          sliceCanvas.height = sh;
          const sctx = sliceCanvas.getContext('2d');
          sctx.fillStyle = '#ffffff';
          sctx.fillRect(0, 0, imgW, sh);
          sctx.drawImage(canvas, 0, sy, imgW, sh, 0, 0, imgW, sh);
          dataUrl = sliceCanvas.toDataURL('image/jpeg', 0.94);
          renderHmm = (sh * pageWmm) / imgW;
          sliceCanvas.width = 0;
          sliceCanvas.height = 0;
        }

        const orientation = isLandscape ? 'landscape' : 'portrait';
        if (!pdf) {
          pdf = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
        } else {
          pdf.addPage('a4', orientation);
        }

        const drawH = Math.min(pageHmm, renderHmm);
        pdf.addImage(dataUrl, 'JPEG', 0, 0, pageWmm, drawH, undefined, 'FAST');
      }

      canvas.width = 0;
      canvas.height = 0;
    }

    if (!pdf) {
      pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    }

    onProgress(95, 'Menyimpan file PDF...');
    const blob = pdf.output('blob');
    const finalPages = pdf.getNumberOfPages();
    onProgress(100, 'Selesai');

    return {
      blob,
      filename: `${stripExtension(file.name)}.pdf`,
      mimeType: 'application/pdf',
      details: `${finalPages} halaman PDF`,
    };
  } finally {
    sandbox.remove();
  }
}

/* ============================================================================
 * 5. Excel (XLSX / XLS / CSV) -> PDF
 * ========================================================================== */

export async function convertExcelToPdf(file, options = {}, onProgress = () => {}) {
  const XLSX = window.XLSX;
  const { jsPDF } = window.jspdf || {};
  if (!XLSX || !jsPDF) throw new Error('Library XLSX / jsPDF belum dimuat.');

  onProgress(10, 'Membaca workbook Excel...');
  const arrayBuffer = await file.arrayBuffer();
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: true });
  const sheetNames = wb.SheetNames || [];
  if (!sheetNames.length) throw new Error('Workbook tidak memiliki worksheet.');

  let pdf = null;
  let processedSheets = 0;

  for (let i = 0; i < sheetNames.length; i++) {
    const name = sheetNames[i];
    const pct = 15 + Math.round((i / sheetNames.length) * 75);
    onProgress(pct, `Mengonversi sheet "${name}" (${i + 1}/${sheetNames.length})...`);

    const sheet = wb.Sheets[name];
    let rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });

    // Trim completely empty rows
    rows = rows.filter((r) => Array.isArray(r) && r.some((cell) => String(cell).trim() !== ''));
    if (!rows.length) continue;

    // Normalize column count & trim trailing empty columns
    let maxCol = 0;
    for (const r of rows) {
      for (let c = r.length - 1; c >= 0; c--) {
        if (String(r[c]).trim() !== '') {
          if (c + 1 > maxCol) maxCol = c + 1;
          break;
        }
      }
    }
    if (maxCol === 0) continue;

    const cleanRows = rows.map((r) => {
      const out = [];
      for (let c = 0; c < maxCol; c++) {
        out.push(r[c] != null ? String(r[c]) : '');
      }
      return out;
    });

    const orientation = maxCol > 6 ? 'landscape' : 'portrait';
    if (!pdf) {
      pdf = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
    } else {
      pdf.addPage('a4', orientation);
    }

    // Sheet header
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12);
    pdf.setTextColor(15, 23, 42);
    pdf.text(name, 12, 13);

    const head = [cleanRows[0]];
    const body = cleanRows.slice(1);
    const fontSize = maxCol > 12 ? 6.5 : maxCol > 8 ? 7.5 : 8.5;

    if (typeof pdf.autoTable === 'function') {
      pdf.autoTable({
        startY: 17,
        head,
        body: body.length ? body : [new Array(maxCol).fill('')],
        theme: 'grid',
        margin: { top: 17, right: 10, bottom: 12, left: 10 },
        styles: {
          font: 'helvetica',
          fontSize,
          cellPadding: maxCol > 10 ? 1.5 : 2.2,
          overflow: 'linebreak',
          lineColor: [203, 213, 225],
          lineWidth: 0.2,
          textColor: [15, 23, 42],
        },
        headStyles: {
          fillColor: [15, 23, 42],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
      });
    } else {
      // Minimal fallback if autotable plugin wasn't attached
      let y = 22;
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(9);
      for (const r of cleanRows) {
        pdf.text(r.join('  |  ').slice(0, 120), 12, y);
        y += 5;
        if (y > 280) {
          pdf.addPage('a4', orientation);
          y = 15;
        }
      }
    }

    processedSheets++;
  }

  if (!pdf) {
    pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    pdf.text('(Spreadsheet kosong)', 14, 20);
  }

  onProgress(95, 'Menyimpan file PDF...');
  const blob = pdf.output('blob');
  const pageCount = pdf.getNumberOfPages();
  onProgress(100, 'Selesai');

  return {
    blob,
    filename: `${stripExtension(file.name)}.pdf`,
    mimeType: 'application/pdf',
    details: `${processedSheets} sheet, ${pageCount} halaman PDF`,
  };
}

/* ============================================================================
 * 6. Gambar (JPG / PNG / WEBP) -> PDF
 * ========================================================================== */

async function embedImageInPdfDoc(pdfDoc, file) {
  const name = (file.name || '').toLowerCase();
  const type = (file.type || '').toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (type === 'image/jpeg' || name.endsWith('.jpg') || name.endsWith('.jpeg')) {
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch {
      // Fallback via canvas if JPEG is CMYK or unusual encoding
    }
  } else if (type === 'image/png' || name.endsWith('.png')) {
    try {
      return await pdfDoc.embedPng(bytes);
    } catch {
      // Fallback via canvas
    }
  }

  // Convert via canvas to PNG (handles WebP, GIF, BMP, or unusual JPG/PNG)
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  bmp.close();

  const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
  return pdfDoc.embedPng(pngBytes);
}

function addEmbeddedImagePage(pdfDoc, embeddedImage, pageSizeMode = 'fit') {
  const imgW = embeddedImage.width;
  const imgH = embeddedImage.height;

  if (pageSizeMode === 'a4') {
    const isLandscape = imgW > imgH;
    const pageW = isLandscape ? 841.89 : 595.28;
    const pageH = isLandscape ? 595.28 : 841.89;
    const margin = 28;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const scale = Math.min(availW / imgW, availH / imgH);
    const drawW = imgW * scale;
    const drawH = imgH * scale;
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawImage(embeddedImage, { x, y, width: drawW, height: drawH });
  } else {
    // Fit exact image aspect ratio (scaled sensibly to PDF points)
    const maxDim = 1200;
    const scale = Math.max(imgW, imgH) > maxDim ? maxDim / Math.max(imgW, imgH) : 1;
    const pageW = Math.max(72, imgW * scale);
    const pageH = Math.max(72, imgH * scale);
    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawImage(embeddedImage, { x: 0, y: 0, width: pageW, height: pageH });
  }
}

export async function convertImageToPdf(file, options = {}, onProgress = () => {}) {
  const PDFLib = window.PDFLib;
  if (!PDFLib) throw new Error('Library pdf-lib belum dimuat.');

  onProgress(20, 'Membaca gambar resolusi penuh...');
  const pdfDoc = await PDFLib.PDFDocument.create();
  const embedded = await embedImageInPdfDoc(pdfDoc, file);

  onProgress(65, 'Menyematkan gambar ke halaman PDF...');
  addEmbeddedImagePage(pdfDoc, embedded, options.pageSize || 'fit');

  onProgress(90, 'Menyimpan file PDF...');
  const pdfBytes = await pdfDoc.save();
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  onProgress(100, 'Selesai');

  return {
    blob,
    filename: `${stripExtension(file.name)}.pdf`,
    mimeType: 'application/pdf',
    details: `${embedded.width}×${embedded.height}px → PDF`,
  };
}

export async function mergeImagesToSinglePdf(files, options = {}, onProgress = () => {}) {
  const PDFLib = window.PDFLib;
  if (!PDFLib) throw new Error('Library pdf-lib belum dimuat.');

  const pdfDoc = await PDFLib.PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    const pct = Math.round(((i + 0.5) / files.length) * 85);
    onProgress(pct, `Menambahkan gambar ${i + 1} dari ${files.length}...`);
    const embedded = await embedImageInPdfDoc(pdfDoc, files[i]);
    addEmbeddedImagePage(pdfDoc, embedded, options.pageSize || 'a4');
  }

  onProgress(95, 'Menyimpan PDF gabungan...');
  const pdfBytes = await pdfDoc.save();
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  onProgress(100, 'Selesai');

  return {
    blob,
    filename: `gambar-gabungan-${files.length}-halaman.pdf`,
    mimeType: 'application/pdf',
    details: `${files.length} gambar digabung menjadi 1 PDF`,
  };
}

/* ============================================================================
 * Unified Router
 * ========================================================================== */

export async function convertFile(file, targetFormat, options = {}, onProgress = () => {}) {
  const category = getFileCategory(file);

  if (category === 'pdf' && targetFormat === 'docx') {
    return convertPdfToDocx(file, options, onProgress);
  }
  if (category === 'pdf' && targetFormat === 'xlsx') {
    return convertPdfToXlsx(file, options, onProgress);
  }
  if (category === 'pdf' && targetFormat === 'jpg') {
    return convertPdfToJpg(file, options, onProgress);
  }
  if (category === 'docx' && targetFormat === 'pdf') {
    return convertDocxToPdf(file, options, onProgress);
  }
  if (category === 'xlsx' && targetFormat === 'pdf') {
    return convertExcelToPdf(file, options, onProgress);
  }
  if (category === 'image' && targetFormat === 'pdf') {
    return convertImageToPdf(file, options, onProgress);
  }

  throw new Error(`Konversi dari ${category.toUpperCase()} ke ${targetFormat.toUpperCase()} tidak didukung.`);
}
