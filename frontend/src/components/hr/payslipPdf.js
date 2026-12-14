import jsPDF from 'jspdf';

/**
 * Drawlead payslip PDF — drawn with real text and vector shapes (not a
 * screenshot), on the same letterhead as the offer letters: dark top bar,
 * logo + address, faint logo watermark, green rounded bottom band, Montserrat.
 * The View Payslip dialog shows this exact PDF, so preview = download = email.
 *
 * Geometry mirrors OfferLetterDocument.js (px at 96 dpi x 0.75 = pt).
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PAGE_W = 595.28;
const L = 59.25;                 // 79px left margin (offer letter)
const R = PAGE_W - L;            // symmetric right edge for tables
const CW = R - L;
const HEAD_R = 545.3;            // letterhead text right edge (727px)
const TEXT = '#201504';
const MUTED = '#6b7280';
const LINE = '#dfe3e8';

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

/** Loads an image as PNG data (optionally trimming white/transparent margins). Resolves null if it cannot be read. */
const imageCache = new Map();
const loadImage = (src, { trim = false } = {}) => {
  if (!src) return Promise.resolve(null);
  const key = `${trim}|${src}`;
  if (!imageCache.has(key)) {
    imageCache.set(key, new Promise((resolve) => {
      const img = new Image();
      if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          let w = img.naturalWidth; let h = img.naturalHeight;
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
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

const tint = (hex, amount) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0x32b46f;
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (255 - c) * amount));
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
};
const shade = (hex, amount) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0x32b46f;
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c * (1 - amount)));
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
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
  const [fonts, logo, sig] = await Promise.all([
    loadFonts(),
    loadImage(settings.logo_url || settings.fallback_logo_url),
    loadImage(settings.signature_image || settings.fallback_signature_image, { trim: true }),
  ]);
  const accent = /^#[0-9a-f]{6}$/i.test(settings.accent_color || '') ? settings.accent_color : '#32b46f';
  const topBar = /^#[0-9a-f]{6}$/i.test(settings.top_bar_color || '') ? settings.top_bar_color : '#201504';
  const accentDark = shade(accent, 0.35);
  const accentSoft = tint(accent, 0.9);

  const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  pdf.addFileToVFS(FONT_FILES.regular, fonts.regular);
  pdf.addFont(FONT_FILES.regular, 'Montserrat', 'normal');
  pdf.addFileToVFS(FONT_FILES.semibold, fonts.semibold);
  pdf.addFont(FONT_FILES.semibold, 'MontserratSemi', 'normal');
  pdf.addFileToVFS(FONT_FILES.bold, fonts.bold);
  pdf.addFont(FONT_FILES.bold, 'Montserrat', 'bold');
  const title = (p.employee_name || employee.name || 'Employee').trim();
  const monthLabel = `${MONTHS[(p.month || 1) - 1] || ''} ${p.year || ''}`.trim();
  pdf.setProperties({ title: `Payslip - ${title} - ${monthLabel}`, subject: 'Payslip', author: settings.company_name || 'Drawlead', creator: 'Drawlead OS' });

  const font = (weight, size, color = TEXT) => {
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

  // ---------- letterhead (same as the offer letters) ----------
  pdf.setFillColor(topBar);
  pdf.rect(0, 0, PAGE_W, 14.25, 'F');

  const fitBox = (img, x, y, bw, bh, alignY = 'middle') => {
    const s = Math.min(bw / img.w, bh / img.h);
    const w = img.w * s; const h = img.h * s;
    return { x, y: alignY === 'middle' ? y + (bh - h) / 2 : y, w, h };
  };
  if (logo) {
    const b = fitBox(logo, 54, 47.25, 164.25, 50.25);
    pdf.addImage(logo.data, 'PNG', b.x, b.y, b.w, b.h, 'logo', 'FAST');
    if (settings.show_watermark !== false) {
      opacity(0.06);
      const wm = fitBox(logo, 131.25, 397.5, 333, 99.75);
      pdf.addImage(logo.data, 'PNG', wm.x + (333 - wm.w) / 2, wm.y, wm.w, wm.h, 'logo', 'FAST');
      opacity(1);
    }
  } else {
    font('bold', 22);
    pdf.text(settings.company_name || 'Drawlead', 54, 80);
  }

  let hy = 52 + 9.6 * 0.8;
  font('normal', 9.6, '#000000');
  (settings.company_address || '').split('\n').map((s) => s.trim()).filter(Boolean).forEach((line) => {
    pdf.text(line, HEAD_R, hy, { align: 'right' });
    hy += 12.75;
  });
  if (settings.company_email) {
    font('bold', 12);
    pdf.text(settings.company_email, HEAD_R, hy + 1.5, { align: 'right' });
    hy += 14.6;
  }
  if (settings.company_phone) {
    font('normal', 9.6, '#000000');
    pdf.text(settings.company_phone, HEAD_R, hy + 0.5, { align: 'right' });
  }

  // ---------- title ----------
  font('bold', 21);
  spaced('PAYSLIP', PAGE_W / 2, 140, 1.2);
  font('semibold', 11, accentDark);
  spaced(monthLabel.toUpperCase(), PAGE_W / 2, 158, 1.5);

  // ---------- employee details card ----------
  const code = payslipCodeOf(p) || '—';
  const details = [
    ['Employee Name', p.employee_name || employee.name || '--'],
    ['Employee ID', p.employee_id || employee.employee_id || '--'],
    ['Department', p.department || employee.department || '--'],
    ['Designation', p.designation || p.employee_designation || employee.designation || '--'],
    ['Salary Date', fmtSalaryDate(p.salary_date)],
    ['Payslip ID', code],
  ];
  const cardY = 180;
  pdf.setFillColor('#f7f9f8');
  pdf.setDrawColor('#e3e8e5');
  pdf.setLineWidth(0.8);
  pdf.roundedRect(L, cardY, CW, 96, 8, 8, 'FD');
  const colW = CW / 3;
  details.forEach(([label, value], i) => {
    const col = i % 3; const row = Math.floor(i / 3);
    const x = L + 16 + col * colW;
    const y = cardY + 26 + row * 42;
    font('normal', 7.6, MUTED);
    pdf.text(label.toUpperCase(), x, y, { charSpace: 0.4 });
    font('semibold', 10.6, label === 'Payslip ID' ? accentDark : TEXT);
    pdf.text(fit(value, colW - 24), x, y + 15);
  });
  pdf.setDrawColor('#e3e8e5');
  pdf.setLineWidth(0.6);
  [1, 2].forEach((c) => pdf.line(L + c * colW, cardY + 14, L + c * colW, cardY + 82));
  pdf.line(L + 16, cardY + 48, R - 16, cardY + 48);

  // ---------- section heading ----------
  const heading = (text, y) => {
    pdf.setFillColor(accent);
    pdf.rect(L, y - 10, 3, 13, 'F');
    font('bold', 12.2);
    pdf.text(text, L + 10, y);
  };

  // ---------- attendance summary ----------
  let y = 312;
  heading('Attendance Summary', y);
  y += 12;
  const att = [
    ['Total Working Days', days(f.totalWD)],
    ['Absent', days(f.absent)],
    ['Paid Leave', days(f.paidLeave)],
    ['Net Working Days', days(f.netWD), true],
    ['Extra Days', days(f.extra)],
  ];
  const aw = CW / att.length;
  pdf.setFillColor(accentSoft);
  pdf.rect(L, y, CW, 24, 'F');
  att.forEach(([label, value, hi], i) => {
    const cx = L + aw * i + aw / 2;
    font('semibold', 7.9, hi ? accentDark : '#374151');
    pdf.text(label, cx, y + 15.5, { align: 'center' });
    font('bold', 14, hi ? accentDark : TEXT);
    pdf.text(value, cx, y + 47, { align: 'center' });
  });
  pdf.setDrawColor(LINE);
  pdf.setLineWidth(0.7);
  pdf.rect(L, y, CW, 60);
  pdf.line(L, y + 24, R, y + 24);
  for (let i = 1; i < att.length; i++) pdf.line(L + aw * i, y, L + aw * i, y + 60);

  // ---------- earnings & calculation ----------
  y += 60 + 40;
  heading('Earnings & Calculation', y);
  font('semibold', 9.6, MUTED);
  pdf.text(`Total Salary: ₹${money(f.gross)}`, R, y, { align: 'right' });
  y += 12;
  const cols = [
    { h: 'Description', w: 0.4, a: 'left' },
    { h: 'Days', w: 0.15, a: 'center' },
    { h: 'Per Day (₹)', w: 0.2, a: 'right' },
    { h: 'Amount (₹)', w: 0.25, a: 'right' },
  ];
  const rows = [
    ['Working Days', days(f.netWD), money(f.perDay), money(f.workTotal)],
    ['Extra Days', days(f.extra), money(f.extra ? f.perDay : 0), money(f.extraTotal)],
  ];
  const tx = (ci) => {
    const x0 = L + cols.slice(0, ci).reduce((s, c) => s + c.w * CW, 0);
    const w = cols[ci].w * CW;
    return cols[ci].a === 'left' ? x0 + 12 : cols[ci].a === 'center' ? x0 + w / 2 : x0 + w - 12;
  };
  pdf.setFillColor(accentSoft);
  pdf.rect(L, y, CW, 24, 'F');
  cols.forEach((c, ci) => {
    font('semibold', 8.6, '#374151');
    pdf.text(c.h, tx(ci), y + 15.5, { align: c.a });
  });
  rows.forEach((r, ri) => {
    const ry = y + 24 + ri * 28;
    r.forEach((cell, ci) => {
      font(ci === 0 ? 'normal' : 'normal', 10, TEXT);
      pdf.text(cell, tx(ci), ry + 18, { align: cols[ci].a });
    });
  });
  const tableH = 24 + rows.length * 28;
  pdf.setDrawColor(LINE);
  pdf.setLineWidth(0.7);
  pdf.rect(L, y, CW, tableH);
  pdf.line(L, y + 24, R, y + 24);
  for (let ri = 1; ri < rows.length; ri++) pdf.line(L, y + 24 + ri * 28, R, y + 24 + ri * 28);
  let cx = L;
  cols.slice(0, -1).forEach((c) => { cx += c.w * CW; pdf.line(cx, y, cx, y + tableH); });

  // ---------- total net pay ----------
  y += tableH + 16;
  pdf.setFillColor(accent);
  pdf.roundedRect(L, y, CW, 48, 8, 8, 'F');
  font('bold', 12.5, '#ffffff');
  pdf.text('TOTAL NET PAY', L + 18, y + 29.5, { charSpace: 0.8 });
  font('bold', 21, '#ffffff');
  pdf.text(`₹${money(f.net)}`, R - 18, y + 31.5, { align: 'right' });
  font('normal', 8.8, MUTED);
  pdf.text(fit(amountInWords(f.net), CW), L + 2, y + 64);

  // ---------- signature (left, like the offer letters) + note (right) ----------
  const sy = 640;
  font('bold', 9.2);
  pdf.text('Authorized Signature', L + 1.5, sy);
  if (sig) {
    const b = fitBox(sig, L, sy + 8, 170, 58);
    pdf.addImage(sig.data, 'PNG', b.x, sy + 8 + (58 - b.h), b.w, b.h, 'sig', 'FAST');
  }
  pdf.setDrawColor('#000000');
  pdf.setLineWidth(1.9);
  pdf.line(L + 1.5, sy + 72, L + 95.25, sy + 72);
  font('bold', 12.3, '#000000');
  pdf.text(p.authorized_by || settings.signer_name || 'Vinoth Kumar Babu', L + 1.5, sy + 88);
  font('normal', 10.4, '#000000');
  pdf.text((p.authorized_title || 'CEO & FOUNDER').toUpperCase(), L + 1.5, sy + 102);

  const nx = 318;
  pdf.setFillColor(accentSoft);
  pdf.roundedRect(nx, sy + 62, R - nx, 42, 6, 6, 'F');
  font('normal', 8.4, '#2f3b35');
  pdf.text(pdf.splitTextToSize('This is a system-generated payslip and does not require a company seal.', R - nx - 24), nx + 12, sy + 79);

  // ---------- draft mark ----------
  if (!isFinalPayslip(p)) {
    opacity(0.07);
    font('bold', 96, '#c81e1e');
    pdf.text('DRAFT', PAGE_W / 2 - 150, 560, { angle: 22 });
    opacity(1);
  }

  // ---------- green band + footer (Payslip ID, generated time) ----------
  pdf.setFillColor(accent);
  pdf.roundedRect(0, 810, PAGE_W, 90, 52.5, 52.5, 'F');
  font('semibold', 8.6, '#ffffff');
  pdf.text(`Payslip ID: ${code}   •   Generated: ${formatStamp(new Date())}`, PAGE_W / 2, 829, { align: 'center' });

  return pdf;
};

export const payslipPdfBase64 = async (payslip, settings, employee) =>
  (await buildPayslipPdf(payslip, settings, employee)).output('datauristring').split(',')[1];
