import jsPDF from 'jspdf';

/**
 * Drawlead Leads Report PDF — A4 PORTRAIT, drawn with real text and vector
 * shapes (not a screenshot), in the same payslip/offer-letter letterhead style:
 * coloured top bar, logo + address, faint DRAWLEAD watermark, green rounded
 * footer band, Montserrat. The body is black & white; colour is reserved for the
 * letterhead, the highlighted report date and the footer band.
 *
 * Content is built from the Leads page's current filters: who ran it, the
 * filters applied, the date range (All Time or a specific window), the ACTIVE
 * stage counts (only stages that currently hold at least one lead) and the grand
 * total. The report timestamp is highlighted in the header and repeated in the
 * footer band.
 */

const PAGE_W = 595.28;            // A4 portrait
const PAGE_H = 841.89;
const L = 42;
const R = PAGE_W - L;
const CW = R - L;
const TEXT = '#201504';
const INK = '#111111';
const FILL = '#f1f1f1';
const MUTED = '#6b6b6b';
const LINE = '#dcdcdc';

// ------------------------------------------------------------------ assets
const PUBLIC = process.env.PUBLIC_URL || '';
const FONT_FILES = { regular: 'Montserrat-Regular.ttf', semibold: 'Montserrat-SemiBold.ttf', bold: 'Montserrat-Bold.ttf' };
let fontCache = null;
const toBase64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const loadFonts = async () => {
  if (!fontCache) {
    fontCache = Promise.all(Object.entries(FONT_FILES).map(async ([k, f]) => {
      const res = await fetch(`${PUBLIC}/fonts/${f}`);
      if (!res.ok) throw new Error(`font ${f}`);
      return [k, toBase64(await res.arrayBuffer())];
    })).then(Object.fromEntries).catch((e) => { fontCache = null; throw e; });
  }
  return fontCache;
};

const imageCache = new Map();
const loadImage = (src) => {
  if (!src) return Promise.resolve(null);
  if (!imageCache.has(src)) {
    imageCache.set(src, new Promise((resolve) => {
      const img = new Image();
      if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const w = img.naturalWidth; const h = img.naturalHeight;
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0);
          resolve({ data: c.toDataURL('image/png'), w, h });
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    }));
  }
  return imageCache.get(src);
};

const formatStamp = (d) => d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
  .replace(' am', ' AM').replace(' pm', ' PM');
const formatDay = (d) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

export const leadsReportFileName = (report = {}) => {
  const bits = (report.filters || []).map((f) => f.value).filter(Boolean).join(' - ') || 'All Leads';
  return `Leads Report - ${bits} - ${formatDay(new Date())}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
};

// ------------------------------------------------------------------ builder
/**
 * report = {
 *   reportedBy: 'Vinothkumar babu',
 *   tabLabel: 'All Leads' | 'Sales' | 'Pre-sales',
 *   filters: [{ label: 'Source', value: 'Boss 2026 / BNI' }, ...],
 *   dateLabel: 'All Time' | '01 Nov 2026 – 30 Nov 2026',
 *   stages: [{ name: 'Boss 2026', count: 5, color: '#ec4899' }, ...]  // active only
 *   total: 32,
 * }
 * settings = Recruitment > Letterhead (address, email, phone, logo, colours).
 */
export const buildLeadsReportPdf = async (report = {}, settings = {}) => {
  const [fonts, logo] = await Promise.all([
    loadFonts(),
    loadImage(settings.logo_url || settings.fallback_logo_url),
  ]);
  const accent = /^#[0-9a-f]{6}$/i.test(settings.accent_color || '') ? settings.accent_color : '#32b46f';
  const topBar = /^#[0-9a-f]{6}$/i.test(settings.top_bar_color || '') ? settings.top_bar_color : '#201504';
  const now = new Date();

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4', compress: true });
  pdf.addFileToVFS(FONT_FILES.regular, fonts.regular);
  pdf.addFont(FONT_FILES.regular, 'Montserrat', 'normal');
  pdf.addFileToVFS(FONT_FILES.semibold, fonts.semibold);
  pdf.addFont(FONT_FILES.semibold, 'MontserratSemi', 'normal');
  pdf.addFileToVFS(FONT_FILES.bold, fonts.bold);
  pdf.addFont(FONT_FILES.bold, 'Montserrat', 'bold');
  pdf.setProperties({ title: `Leads Report - ${formatDay(now)}`, subject: 'Leads Report', author: settings.company_name || 'Drawlead', creator: 'Drawlead OS' });

  const font = (weight, size, color = INK) => {
    if (weight === 'semibold') pdf.setFont('MontserratSemi', 'normal');
    else pdf.setFont('Montserrat', weight === 'bold' ? 'bold' : 'normal');
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  };
  const fit = (text, maxW) => {
    let t = String(text ?? '');
    if (pdf.getTextWidth(t) <= maxW) return t;
    while (t.length > 1 && pdf.getTextWidth(`${t}…`) > maxW) t = t.slice(0, -1);
    return `${t}…`;
  };
  const spaced = (text, cx, y, charSpace) => {
    const w = pdf.getTextWidth(text) + charSpace * (text.length - 1);
    pdf.text(text, cx - w / 2, y, { charSpace });
  };
  const opacity = (o) => pdf.setGState(new pdf.GState({ opacity: o }));
  const fitBox = (img, x, y, bw, bh) => {
    const s = Math.min(bw / img.w, bh / img.h);
    return { x, y: y + (bh - img.h * s) / 2, w: img.w * s, h: img.h * s };
  };
  const box = (x, y, w, h) => { pdf.setDrawColor(LINE); pdf.setLineWidth(0.7); pdf.rect(x, y, w, h); };

  // ---------- letterhead ----------
  pdf.setFillColor(topBar);
  pdf.rect(0, 0, PAGE_W, 10, 'F');
  if (logo) {
    const b = fitBox(logo, L, 26, 150, 46);
    pdf.addImage(logo.data, 'PNG', b.x, b.y, b.w, b.h, 'logo', 'FAST');
  } else {
    font('bold', 20, TEXT);
    pdf.text(settings.company_name || 'Drawlead', L, 56);
  }
  let hy = 32;
  font('normal', 8.6, '#000000');
  (settings.company_address || '').split('\n').map((t) => t.trim()).filter(Boolean)
    .flatMap((line) => pdf.splitTextToSize(line, 230)).slice(0, 3)
    .forEach((line) => { pdf.text(line, R, hy, { align: 'right' }); hy += 11; });
  if (settings.company_email) { font('bold', 10, TEXT); pdf.text(settings.company_email, R, hy + 2, { align: 'right' }); hy += 13; }
  if (settings.company_phone) { font('normal', 8.6, '#000000'); pdf.text(settings.company_phone, R, hy + 1, { align: 'right' }); }

  // ---------- title ----------
  font('bold', 20);
  spaced('LEADS REPORT', PAGE_W / 2, 92, 1.2);
  // Report date, highlighted under the title.
  const dateStr = `Report Date: ${formatStamp(now)}`;
  font('semibold', 9, '#ffffff');
  const dw = pdf.getTextWidth(dateStr) + 24;
  pdf.setFillColor(accent);
  pdf.roundedRect(PAGE_W / 2 - dw / 2, 100, dw, 18, 9, 9, 'F');
  pdf.text(dateStr, PAGE_W / 2, 112.5, { align: 'center' });

  // ---------- meta card: reported by / tab / filters / date range ----------
  const cardY = 132;
  const metaRows = [];
  metaRows.push(['Reported by', report.reportedBy || '--']);
  if (report.tabLabel) metaRows.push(['View', report.tabLabel]);
  const filterText = (report.filters || []).length
    ? report.filters.map((f) => `${f.label}: ${f.value}`).join('    •    ')
    : 'No filters — all leads';
  metaRows.push(['Filters', filterText]);
  metaRows.push(['Date', report.dateLabel || 'All Time']);

  const rowH = 22;
  const cardH = metaRows.length * rowH + 14;
  pdf.setFillColor('#f7f7f7');
  pdf.setDrawColor('#e0e0e0'); pdf.setLineWidth(0.8);
  pdf.roundedRect(L, cardY, CW, cardH, 7, 7, 'FD');
  metaRows.forEach(([label, value], i) => {
    const y = cardY + 10 + i * rowH + 12;
    font('normal', 7.6, MUTED);
    pdf.text(label.toUpperCase(), L + 14, y, { charSpace: 0.4 });
    font('semibold', 9.6, INK);
    pdf.text(fit(value, CW - 120), L + 108, y);
  });

  // ---------- heading ----------
  const heading = (text, x, y) => {
    pdf.setFillColor(INK); pdf.rect(x, y - 10, 3, 13, 'F');
    font('bold', 12); pdf.text(text, x + 10, y);
  };
  const top = cardY + cardH + 36;
  heading('Active Stages', L, top);
  font('normal', 8.4, MUTED);
  pdf.text('Only stages that currently hold leads are shown.', L + 120, top, { charSpace: 0.2 });

  // ---------- stage table (active only) ----------
  const stages = (report.stages || []).filter((s) => Number(s.count) > 0);
  const ty = top + 12;
  const sRowH = 26;
  // header
  pdf.setFillColor(FILL);
  pdf.rect(L, ty, CW, 24, 'F');
  font('semibold', 9, INK);
  pdf.text('STAGE', L + 14, ty + 16, { charSpace: 0.3 });
  pdf.text('COUNT', R - 16, ty + 16, { align: 'right', charSpace: 0.3 });
  // rows
  stages.forEach((s, i) => {
    const y = ty + 24 + i * sRowH;
    if (i % 2 === 1) { pdf.setFillColor('#fafafa'); pdf.rect(L, y, CW, sRowH, 'F'); }
    // colour dot
    const dot = /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '#71717a';
    pdf.setFillColor(dot);
    pdf.circle(L + 18, y + sRowH / 2, 3.2, 'F');
    font('normal', 10, INK);
    pdf.text(fit(s.name || 'Unknown', CW - 90), L + 30, y + sRowH / 2 + 3.4);
    font('semibold', 10.5, INK);
    pdf.text(String(s.count), R - 16, y + sRowH / 2 + 3.4, { align: 'right' });
  });
  const tableH = 24 + stages.length * sRowH;
  box(L, ty, CW, tableH);
  for (let i = 1; i <= stages.length; i++) { pdf.setDrawColor(LINE); pdf.line(L, ty + 24 + (i - 1) * sRowH, R, ty + 24 + (i - 1) * sRowH); }
  pdf.line(R - 70, ty, R - 70, ty + tableH);

  if (!stages.length) {
    font('normal', 10, MUTED);
    pdf.text('No active stages for this filter.', L + 14, ty + 40);
  }

  // ---------- total band ----------
  const total = Number(report.total ?? stages.reduce((a, s) => a + Number(s.count || 0), 0));
  const ny = ty + tableH + 14;
  pdf.setFillColor(INK);
  pdf.roundedRect(L, ny, CW, 42, 7, 7, 'F');
  font('bold', 12, '#ffffff');
  pdf.text('TOTAL LEADS', L + 18, ny + 26, { charSpace: 0.8 });
  font('bold', 20, '#ffffff');
  pdf.text(String(total), R - 18, ny + 28, { align: 'right' });

  // ---------- watermark ----------
  if (settings.show_watermark !== false) {
    opacity(0.045);
    font('bold', 92, '#000000');
    const wmText = (settings.company_name || 'Drawlead').toUpperCase();
    const ww = pdf.getTextWidth(wmText);
    const ang = (24 * Math.PI) / 180;
    pdf.text(wmText, PAGE_W / 2 - (ww / 2) * Math.cos(ang), PAGE_H / 2 + (ww / 2) * Math.sin(ang), { angle: 24 });
    opacity(1);
  }

  // ---------- footer band ----------
  pdf.setFillColor(accent);
  pdf.roundedRect(0, PAGE_H - 34, PAGE_W, 80, 52, 52, 'F');
  font('semibold', 8.4, '#ffffff');
  pdf.text(`Generated by ${report.reportedBy || 'Drawlead OS'}   •   ${formatStamp(now)}`, PAGE_W / 2, PAGE_H - 14, { align: 'center' });

  return pdf;
};

export const leadsReportPdfBase64 = async (report, settings) =>
  (await buildLeadsReportPdf(report, settings)).output('datauristring').split(',')[1];
