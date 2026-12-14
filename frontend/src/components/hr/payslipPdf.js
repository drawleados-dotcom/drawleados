import jsPDF from 'jspdf';

/**
 * Drawlead payslip PDF — A4 landscape, drawn with real text and vector shapes
 * (not a screenshot), on the offer-letter letterhead: top bar, logo + address,
 * faint watermark, green rounded bottom band, Montserrat. The body is black &
 * white; colour is used only in the letterhead and the footer band.
 * The View Payslip dialog shows this exact PDF, so preview = download = email.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PAGE_W = 841.89;           // A4 landscape
const PAGE_H = 595.28;
const L = 42;
const R = PAGE_W - L;
const CW = R - L;
const TEXT = '#201504';
const INK = '#111111';
const FILL = '#f1f1f1';
const MUTED = '#6b6b6b';
const LINE = '#dcdcdc';

// ------------------------------------------------------------------ data helpers
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
export const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const days = (v) => { const n = num(v); return Number.isInteger(n) ? String(n) : n.toFixed(1); };

/** "10/09/2025" from DD/MM/YYYY, YYYY-MM-DD or ISO. */
export const fmtSalaryDate = (v) => {
  if (!v) return '--';
  const s = String(v).trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};

/** All the numbers the payslip shows, derived once from the stored payslip (manual or auto-generated). */
export const payslipFigures = (p = {}) => {
  const a = p.attendance || {};
  const totalWD = num(a.total_working_days ?? p.total_working_days);
  const absent = num(a.absent_days ?? p.days_absent);
  const paidLeave = num(a.paid_leaves ?? (a.casual_leaves != null || a.sick_leaves != null ? num(a.casual_leaves) + num(a.sick_leaves) : p.paid_leaves));
  const extra = num(a.extra_days ?? p.extra_days);
  const gross = num(p.gross_salary ?? p.base_salary);
  const perDay = num(p.per_day_salary ?? p.calculation?.per_day_salary) || (totalWD ? gross / totalWD : 0);
  const netWD = Math.max(0, totalWD - absent);
  return {
    totalWD, absent, paidLeave, extra, gross, perDay, netWD,
    // exact share of the gross (avoids 26 x 1,346.15 = 34,999.90)
    workTotal: totalWD ? (gross * netWD) / totalWD : perDay * netWD,
    extraTotal: perDay * extra,
    net: num(p.net_salary),
  };
};

export const payslipCodeOf = (p = {}) => p.payslip_code || '';

export const payslipFileName = (p = {}) =>
  `Payslip - ${(p.employee_name || 'Employee').replace(/[\\/:*?"<>|]/g, '')} - ${MONTHS[(p.month || 1) - 1]} ${p.year || ''}.pdf`;

const FINAL = ['generated', 'paid', 'partially_paid', 'acknowledged', 'pending_finance'];
export const isFinalPayslip = (p = {}) => FINAL.includes(p.status);

// Indian-system amount in words: 125000.5 -> "Rupees One Lakh Twenty Five Thousand and Fifty Paise Only"
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const three = (n) => `${n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ' ' : ''}` : ''}${n % 100 ? two(n % 100) : ''}`;
export const amountInWords = (amount) => {
  const total = Math.round(num(amount) * 100);
  let r = Math.floor(total / 100);
  const paise = total % 100;
  if (!r && !paise) return 'Rupees Zero Only';
  const parts = [];
  [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand']].forEach(([d, name]) => {
    if (r >= d) { parts.push(`${d === 10000000 ? amountInWords(Math.floor(r / d)).replace(/^Rupees |\sOnly$/g, '') : two(Math.floor(r / d))} ${name}`); r %= d; }
  });
  if (r) parts.push(three(r));
  return `Rupees ${parts.join(' ').trim() || 'Zero'}${paise ? ` and ${two(paise)} Paise` : ''} Only`;
};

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

/** Loads an image as PNG data (optionally trimmed of white/transparent margins, or greyscale). Resolves null if unreadable. */
const imageCache = new Map();
const loadImage = (src, { trim = false, gray = false } = {}) => {
  if (!src) return Promise.resolve(null);
  const key = `${trim}|${gray}|${src}`;
  if (!imageCache.has(key)) {
    imageCache.set(key, new Promise((resolve) => {
      const img = new Image();
      if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          let w = img.naturalWidth; let h = img.naturalHeight;
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
          if (gray) {
            const data = ctx.getImageData(0, 0, w, h);
            const d = data.data;
            for (let i = 0; i < d.length; i += 4) {
              const g = Math.round(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]);
              d[i] = g; d[i + 1] = g; d[i + 2] = g;
            }
            ctx.putImageData(data, 0, 0);
          }
          let out = c;
          if (trim) {
            const d = ctx.getImageData(0, 0, w, h).data;
            let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
              const i = (y * w + x) * 4;
              if (d[i + 3] > 20 && (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235)) {
                if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
              }
            }
            if (x1 >= 0) {
              const pad = 4; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
              x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
              w = x1 - x0 + 1; h = y1 - y0 + 1;
              out = document.createElement('canvas'); out.width = w; out.height = h;
              out.getContext('2d').drawImage(c, x0, y0, w, h, 0, 0, w, h);
            }
          }
          resolve({ data: out.toDataURL('image/png'), w, h });
        } catch { resolve(null); }   // cross-origin image without CORS
      };
      img.onerror = () => resolve(null);
      img.src = src;
    }));
  }
  return imageCache.get(key);
};

const formatStamp = (d) => d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
  .replace(' am', ' AM').replace(' pm', ' PM');

// ------------------------------------------------------------------ builder
/**
 * Builds the payslip PDF. `settings` = Recruitment > Letter settings (address,
 * email, phone, logo, signature, colours) — the same letterhead as the offer letters.
 */
export const buildPayslipPdf = async (payslip, settings = {}, employee = {}) => {
  const p = payslip || {};
  const f = payslipFigures(p);
  const [fonts, logo, logoGray, sig] = await Promise.all([
    loadFonts(),
    loadImage(settings.logo_url || settings.fallback_logo_url),
    loadImage(settings.logo_url || settings.fallback_logo_url, { gray: true }),
    loadImage(settings.signature_image || settings.fallback_signature_image, { trim: true }),
  ]);
  const accent = /^#[0-9a-f]{6}$/i.test(settings.accent_color || '') ? settings.accent_color : '#32b46f';
  const topBar = /^#[0-9a-f]{6}$/i.test(settings.top_bar_color || '') ? settings.top_bar_color : '#201504';

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4', compress: true });
  pdf.addFileToVFS(FONT_FILES.regular, fonts.regular);
  pdf.addFont(FONT_FILES.regular, 'Montserrat', 'normal');
  pdf.addFileToVFS(FONT_FILES.semibold, fonts.semibold);
  pdf.addFont(FONT_FILES.semibold, 'MontserratSemi', 'normal');
  pdf.addFileToVFS(FONT_FILES.bold, fonts.bold);
  pdf.addFont(FONT_FILES.bold, 'Montserrat', 'bold');
  const title = (p.employee_name || employee.name || 'Employee').trim();
  const monthLabel = `${MONTHS[(p.month || 1) - 1] || ''} ${p.year || ''}`.trim();
  pdf.setProperties({ title: `Payslip - ${title} - ${monthLabel}`, subject: 'Payslip', author: settings.company_name || 'Drawlead', creator: 'Drawlead OS' });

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
  const spaced = (text, cx, y, charSpace) => {   // centred text with letter spacing
    const w = pdf.getTextWidth(text) + charSpace * (text.length - 1);
    pdf.text(text, cx - w / 2, y, { charSpace });
  };
  const opacity = (o) => pdf.setGState(new pdf.GState({ opacity: o }));
  const fitBox = (img, x, y, bw, bh) => {
    const s = Math.min(bw / img.w, bh / img.h);
    const w = img.w * s; const h = img.h * s;
    return { x, y: y + (bh - h) / 2, w, h };
  };
  const box = (x, y, w, h) => {               // thin-ruled rectangle
    pdf.setDrawColor(LINE); pdf.setLineWidth(0.7); pdf.rect(x, y, w, h);
  };

  // ---------- letterhead (offer-letter style, in colour) ----------
  pdf.setFillColor(topBar);
  pdf.rect(0, 0, PAGE_W, 12, 'F');
  if (logo) {
    const b = fitBox(logo, L, 30, 170, 52);
    pdf.addImage(logo.data, 'PNG', b.x, b.y, b.w, b.h, 'logo', 'FAST');
  } else {
    font('bold', 22, TEXT);
    pdf.text(settings.company_name || 'Drawlead', L, 64);
  }
  if (settings.show_watermark !== false && (logoGray || logo)) {
    const wmImg = logoGray || logo;
    opacity(0.05);
    const wm = fitBox(wmImg, 0, 300, 360, 108);
    pdf.addImage(wmImg.data, 'PNG', (PAGE_W - wm.w) / 2, wm.y, wm.w, wm.h, 'logo-wm', 'FAST');
    opacity(1);
  }
  // Address wraps into a right-aligned block that stays clear of the logo and the title.
  let hy = 38;
  font('normal', 9.4, '#000000');
  (settings.company_address || '').split('\n').map((t) => t.trim()).filter(Boolean)
    .flatMap((line) => pdf.splitTextToSize(line, 250)).slice(0, 3)
    .forEach((line) => { pdf.text(line, R, hy, { align: 'right' }); hy += 12.2; });
  if (settings.company_email) {
    font('bold', 11.5, TEXT);
    pdf.text(settings.company_email, R, hy + 2, { align: 'right' });
    hy += 14;
  }
  if (settings.company_phone) {
    font('normal', 9.4, '#000000');
    pdf.text(settings.company_phone, R, hy + 1, { align: 'right' });
  }

  // ---------- title (centre of the header) ----------
  font('bold', 22);
  spaced('PAYSLIP', PAGE_W / 2, 58, 1.4);
  font('semibold', 10.5, '#333333');
  spaced(monthLabel.toUpperCase(), PAGE_W / 2, 75, 1.6);

  // ---------- employee details: one row of six ----------
  const code = payslipCodeOf(p) || '—';
  const details = [
    ['Employee Name', p.employee_name || employee.name || '--'],
    ['Employee ID', p.employee_id || employee.employee_id || '--'],
    ['Department', p.department || employee.department || '--'],
    ['Designation', p.designation || p.employee_designation || employee.designation || '--'],
    ['Salary Date', fmtSalaryDate(p.salary_date)],
    ['Payslip ID', code],
  ];
  const widths = [1.2, 0.85, 0.95, 1.3, 0.8, 1.35];
  const unit = CW / widths.reduce((a, b) => a + b, 0);
  const cardY = 104;
  pdf.setFillColor('#f7f7f7');
  pdf.setDrawColor('#e0e0e0');
  pdf.setLineWidth(0.8);
  pdf.roundedRect(L, cardY, CW, 56, 7, 7, 'FD');
  let dx = L;
  details.forEach(([label, value], i) => {
    const w = widths[i] * unit;
    font('normal', 7.2, MUTED);
    pdf.text(label.toUpperCase(), dx + 14, cardY + 22, { charSpace: 0.4 });
    // shrink long values (down to 8pt) before trimming them
    let size = 10.4;
    font(label === 'Payslip ID' ? 'bold' : 'semibold', size, INK);
    while (size > 8 && pdf.getTextWidth(String(value)) > w - 22) { size -= 0.4; pdf.setFontSize(size); }
    pdf.text(fit(value, w - 22), dx + 14, cardY + 39);
    if (i < details.length - 1) {
      pdf.setDrawColor('#e0e0e0'); pdf.setLineWidth(0.6);
      pdf.line(dx + w, cardY + 12, dx + w, cardY + 44);
    }
    dx += w;
  });

  const heading = (text, x, y) => {
    pdf.setFillColor(INK);
    pdf.rect(x, y - 10, 3, 13, 'F');
    font('bold', 12);
    pdf.text(text, x + 10, y);
  };

  // ---------- left: attendance summary ----------
  const top = 196;
  const leftW = 268;
  heading('Attendance Summary', L, top);
  const att = [
    ['Total No. of Working Days', days(f.totalWD)],
    ['Absent', days(f.absent)],
    ['Paid Leave', days(f.paidLeave)],
    ['Total Net Working Days', days(f.netWD), true],
    ['Extra Days', days(f.extra)],
  ];
  const ay = top + 12;
  const rowH = 27;
  att.forEach(([label, value, hi], i) => {
    const y = ay + i * rowH;
    if (hi) { pdf.setFillColor(FILL); pdf.rect(L, y, leftW, rowH, 'F'); }
    font(hi ? 'bold' : 'normal', 10, INK);
    pdf.text(label, L + 12, y + 17.5);
    font(hi ? 'bold' : 'semibold', 10.5, INK);
    pdf.text(value, L + leftW - 14, y + 17.5, { align: 'right' });
  });
  box(L, ay, leftW, rowH * att.length);
  for (let i = 1; i < att.length; i++) pdf.line(L, ay + i * rowH, L + leftW, ay + i * rowH);
  pdf.line(L + leftW - 62, ay, L + leftW - 62, ay + rowH * att.length);

  // ---------- right: earnings & calculation + net pay ----------
  const rx = L + leftW + 24;
  const rw = R - rx;
  heading('Earnings & Calculation', rx, top);
  font('semibold', 9.6, '#333333');
  pdf.text(`Total Salary: ₹${money(f.gross)}`, R, top, { align: 'right' });
  const cols = [
    { h: 'Days / Extra / Overtime', w: 0.4, a: 'left' },
    { h: 'Days', w: 0.14, a: 'center' },
    { h: 'Per Day (₹)', w: 0.21, a: 'right' },
    { h: 'Total (₹)', w: 0.25, a: 'right' },
  ];
  const rows = [
    ['Working Days', days(f.netWD), money(f.perDay), money(f.workTotal)],
    ['Extra', days(f.extra), money(f.extra ? f.perDay : 0), money(f.extraTotal)],
  ];
  const ty = top + 12;
  const tx = (ci) => {
    const x0 = rx + cols.slice(0, ci).reduce((sum, c) => sum + c.w * rw, 0);
    const w = cols[ci].w * rw;
    return cols[ci].a === 'left' ? x0 + 12 : cols[ci].a === 'center' ? x0 + w / 2 : x0 + w - 12;
  };
  pdf.setFillColor(FILL);
  pdf.rect(rx, ty, rw, 25, 'F');
  cols.forEach((c, ci) => { font('semibold', 8.8, INK); pdf.text(c.h, tx(ci), ty + 16, { align: c.a }); });
  rows.forEach((r, ri) => {
    const y = ty + 25 + ri * 28;
    r.forEach((cell, ci) => { font('normal', 10, INK); pdf.text(cell, tx(ci), y + 18, { align: cols[ci].a }); });
  });
  const tableH = 25 + rows.length * 28;
  box(rx, ty, rw, tableH);
  pdf.line(rx, ty + 25, R, ty + 25);
  for (let ri = 1; ri < rows.length; ri++) pdf.line(rx, ty + 25 + ri * 28, R, ty + 25 + ri * 28);
  let cx = rx;
  cols.slice(0, -1).forEach((c) => { cx += c.w * rw; pdf.line(cx, ty, cx, ty + tableH); });

  const ny = ty + tableH + 12;
  pdf.setFillColor(INK);
  pdf.roundedRect(rx, ny, rw, 46, 7, 7, 'F');
  font('bold', 12.5, '#ffffff');
  pdf.text('TOTAL NET PAY', rx + 18, ny + 28.5, { charSpace: 0.8 });
  font('bold', 21, '#ffffff');
  pdf.text(`₹${money(f.net)}`, R - 18, ny + 30.5, { align: 'right' });
  font('normal', 8.6, MUTED);
  pdf.text(fit(amountInWords(f.net), rw), rx + 2, ny + 62);

  // ---------- bottom: signature (left) + note (right) ----------
  const sy = 418;
  font('bold', 9.2);
  pdf.text('Authorized Signature', L + 1.5, sy);
  if (sig) {
    const b = fitBox(sig, L, sy + 6, 160, 54);
    pdf.addImage(sig.data, 'PNG', b.x, sy + 6 + (54 - b.h), b.w, b.h, 'sig', 'FAST');
  }
  pdf.setDrawColor('#000000');
  pdf.setLineWidth(1.6);
  pdf.line(L + 1.5, sy + 66, L + 95, sy + 66);
  font('bold', 12, '#000000');
  pdf.text(p.authorized_by || settings.signer_name || 'Vinoth Kumar Babu', L + 1.5, sy + 82);
  font('normal', 10, '#000000');
  pdf.text((p.authorized_title || 'CEO & FOUNDER').toUpperCase(), L + 1.5, sy + 96);

  pdf.setFillColor(FILL);
  pdf.roundedRect(rx, sy + 66, rw, 30, 6, 6, 'F');
  font('normal', 8.6, '#333333');
  pdf.text('This is a system-generated payslip and does not require a company seal.', rx + 14, sy + 84.5);

  // ---------- draft mark ----------
  if (!isFinalPayslip(p)) {
    opacity(0.05);
    font('bold', 110, '#000000');
    pdf.text('DRAFT', PAGE_W / 2 - 190, 420, { angle: 14 });
    opacity(1);
  }

  // ---------- green band + footer (Payslip ID, generated time) ----------
  pdf.setFillColor(accent);
  pdf.roundedRect(0, PAGE_H - 34, PAGE_W, 80, 52, 52, 'F');
  font('semibold', 8.8, '#ffffff');
  pdf.text(`Payslip ID: ${code}   •   Generated: ${formatStamp(new Date())}`, PAGE_W / 2, PAGE_H - 14, { align: 'center' });

  return pdf;
};

export const payslipPdfBase64 = async (payslip, settings, employee) =>
  (await buildPayslipPdf(payslip, settings, employee)).output('datauristring').split(',')[1];
