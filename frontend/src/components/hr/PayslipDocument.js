import React, { forwardRef, useEffect, useState } from 'react';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { useTrimmedImage } from './OfferLetterDocument';
import { MapPin, Mail, Phone, CalendarDays, User, FileText, Coins, Wallet, Info } from 'lucide-react';

/**
 * Drawlead payslip — A4 landscape (1123 × 794 px at 96 dpi). The same DOM is
 * shown in the View Payslip dialog, captured for Download PDF / Email, and
 * printed, so all three always look identical.
 */
export const PS_W = 1123;
export const PS_H = 794;
const FONT = "'Montserrat', 'Helvetica Neue', Arial, sans-serif";
const FONT_HREF = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap';
const GREEN = '#1f5c3f';
const GREEN_DARK = '#163f2c';
const GREEN_SOFT = '#eaf5ee';
const INK = '#1b1d21';
const MUTED = '#5b6270';
const LINE = '#dfe3e8';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const ensurePayslipFont = () => {
  if (document.getElementById('payslip-font')) return;
  const link = document.createElement('link');
  link.id = 'payslip-font';
  link.rel = 'stylesheet';
  link.href = FONT_HREF;
  document.head.appendChild(link);
};

const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const days = (v) => { const n = num(v); return Number.isInteger(n) ? String(n) : n.toFixed(1); };

/** "10/09/2025" from DD/MM/YYYY, YYYY-MM-DD or ISO. */
export const fmtSalaryDate = (v) => {
  if (!v) return '--';
  const s = String(v).trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};

/** All the numbers the payslip shows, derived once from the stored payslip. */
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

export const payslipCode = (p = {}) => {
  const mon = MONTHS[(p.month || 1) - 1]?.slice(0, 3) || '';
  return `${p.employee_id || 'DL'} - ${mon} - ${p.year || ''} ${p.revision || 'A'}`.trim();
};

export const payslipFileName = (p = {}) =>
  `Payslip - ${(p.employee_name || 'Employee').replace(/[\\/:*?"<>|]/g, '')} - ${MONTHS[(p.month || 1) - 1]} ${p.year || ''}.pdf`;

/** Recolours the dark wordmark of the logo to white so it reads on the green header (the coloured mark is kept). */
const useLightLogo = (src) => {
  const [out, setOut] = useState(null);
  useEffect(() => {
    setOut(null);
    if (!src) return undefined;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height);
        const d = data.data;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 10) continue;
          const max = Math.max(d[i], d[i + 1], d[i + 2]);
          const min = Math.min(d[i], d[i + 1], d[i + 2]);
          if (max < 110 && max - min < 60) { d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; } // dark, unsaturated -> white
          else if (min > 235) d[i + 3] = 0;                                                    // white background -> transparent
        }
        ctx.putImageData(data, 0, 0);
        if (alive) setOut(c.toDataURL('image/png'));
      } catch { if (alive) setOut(src); }
    };
    img.onerror = () => { if (alive) setOut(null); };
    img.src = src;
    return () => { alive = false; };
  }, [src]);
  return out;
};

const Cell = ({ children, style }) => (
  <td style={{ padding: '0 18px', height: 50, borderBottom: `1px solid ${LINE}`, ...style }}>{children}</td>
);

const PayslipDocument = forwardRef(({ payslip, settings = {}, employee = {} }, ref) => {
  const p = payslip || {};
  const f = payslipFigures(p);
  const logo = useLightLogo(settings.logo_url || settings.fallback_logo_url);
  const sig = useTrimmedImage(settings.signature_image || settings.fallback_signature_image);
  const monthLabel = `${MONTHS[(p.month || 1) - 1] || ''} ${p.year || ''}`;
  const final = ['generated', 'paid', 'partially_paid', 'acknowledged', 'pending_finance'].includes(p.status);
  const address = (settings.company_address || '').trim();
  const company = settings.company_name || 'Drawlead';

  const info = [
    ['Employee Name', p.employee_name || employee.name || '--'],
    ['Employee ID', p.employee_id || employee.employee_id || '--'],
    ['Department', p.department || employee.department || '--'],
    ['Salary Date', fmtSalaryDate(p.salary_date)],
  ];

  return (
    <div
      ref={ref}
      className="ps-page"
      style={{
        width: PS_W, height: PS_H, position: 'relative', overflow: 'hidden', background: '#fff',
        fontFamily: FONT, color: INK, boxSizing: 'border-box',
      }}
    >
      {/* ---------- header ---------- */}
      <div style={{ position: 'absolute', left: 0, top: 0, width: PS_W, height: 120, background: `linear-gradient(100deg, ${GREEN_DARK} 0%, ${GREEN} 55%, #24704b 100%)`, overflow: 'hidden' }}>
        {/* swoosh */}
        <div style={{ position: 'absolute', left: 560, top: -190, width: 520, height: 300, borderRadius: '50%', border: '26px solid rgba(118, 214, 150, 0.22)', transform: 'rotate(-18deg)' }} />
        <div style={{ position: 'absolute', left: 640, top: -150, width: 440, height: 240, borderRadius: '50%', border: '6px solid rgba(140, 235, 170, 0.45)', transform: 'rotate(-18deg)' }} />

        <div style={{ position: 'absolute', left: 34, top: 24, width: 240, height: 72, display: 'flex', alignItems: 'center' }}>
          {logo ? <img src={logo} alt="" style={{ maxHeight: 70, maxWidth: 240, objectFit: 'contain' }} />
            : <span style={{ fontSize: 34, fontWeight: 800, color: '#fff' }}>{company}</span>}
        </div>
        <div style={{ position: 'absolute', left: 298, top: 26, width: 1.5, height: 68, background: 'rgba(255,255,255,0.55)' }} />
        <div style={{ position: 'absolute', left: 322, top: 24, color: '#fff', fontSize: 13, lineHeight: '19px', fontWeight: 500 }}>
          {address && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', maxWidth: 360 }}>
              <MapPin size={15} strokeWidth={2} style={{ marginTop: 2, flexShrink: 0 }} />
              <span style={{ whiteSpace: 'pre-line' }}>{address}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', marginTop: 6 }}>
            {settings.company_email && (
              <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Mail size={15} strokeWidth={2} />{settings.company_email}</span>
            )}
            {settings.company_email && settings.company_phone && <span style={{ width: 1, height: 14, background: 'rgba(255,255,255,0.5)' }} />}
            {settings.company_phone && (
              <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Phone size={15} strokeWidth={2} />{settings.company_phone}</span>
            )}
          </div>
        </div>
        <div style={{ position: 'absolute', right: 40, top: 14, textAlign: 'right', color: '#fff' }}>
          <div style={{ fontSize: 48, fontWeight: 800, lineHeight: '58px', letterSpacing: 0.5 }}>Payslip</div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'flex-end', fontSize: 19, fontWeight: 700, marginTop: 2 }}>
            <CalendarDays size={20} strokeWidth={2} /> {monthLabel}
          </div>
        </div>
      </div>

      {/* ---------- employee strip ---------- */}
      <div style={{
        position: 'absolute', left: 20, right: 20, top: 140, height: 96, borderRadius: 14, background: '#f7f8fa',
        border: `1px solid ${LINE}`, boxShadow: '0 2px 6px rgba(16,24,40,0.06)', display: 'flex', alignItems: 'center', padding: '0 12px 0 22px',
      }}>
        <div style={{ width: 58, height: 56, borderRadius: 10, background: '#dcefe3', display: 'flex', alignItems: 'center', justifyContent: 'center', marginRight: 22, flexShrink: 0 }}>
          <User size={32} strokeWidth={0} fill={GREEN_DARK} />
        </div>
        {info.map(([l, v], i) => (
          <React.Fragment key={l}>
            <div style={{ flex: i === 0 ? 1.25 : 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, color: MUTED, fontWeight: 500 }}>{l}</div>
              <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</div>
            </div>
            <div style={{ width: 1.5, height: 40, background: '#cfd4da', margin: '0 20px', flexShrink: 0 }} />
          </React.Fragment>
        ))}
        <div style={{ background: '#e3f1e8', borderRadius: 10, height: 62, display: 'flex', alignItems: 'center', gap: 14, padding: '0 18px', flexShrink: 0 }}>
          <FileText size={28} strokeWidth={1.8} color={GREEN_DARK} />
          <div>
            <div style={{ fontSize: 13.5, color: MUTED, fontWeight: 500 }}>Payslip ID</div>
            <div style={{ fontSize: 16.5, fontWeight: 700, marginTop: 3, whiteSpace: 'nowrap' }}>{payslipCode(p)}</div>
          </div>
        </div>
      </div>

      {/* ---------- attendance ---------- */}
      <div style={{ position: 'absolute', left: 20, top: 260, width: 392, height: 336, borderRadius: 14, border: `1px solid ${LINE}`, overflow: 'hidden', boxShadow: '0 2px 6px rgba(16,24,40,0.05)' }}>
        <div style={{ height: 58, background: '#f1f7f3', display: 'flex', alignItems: 'center', gap: 14, padding: '0 22px', borderBottom: `1px solid ${LINE}` }}>
          <CalendarDays size={26} strokeWidth={1.9} color={GREEN_DARK} />
          <span style={{ fontSize: 19, fontWeight: 700, color: GREEN_DARK }}>Attendance Summary</span>
        </div>
        <div style={{ padding: '16px 18px' }}>
          <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0, border: `1px solid ${LINE}`, borderRadius: 8, overflow: 'hidden', fontSize: 14.5 }}>
            <tbody>
              {[
                ['Total No. of Working Days', days(f.totalWD)],
                ['Absent', days(f.absent)],
                ['Paid Leave', days(f.paidLeave)],
                ['Total Net Working Days', days(f.netWD), true],
                ['Extra Days', days(f.extra)],
              ].map(([l, v, hi], i, arr) => (
                <tr key={l} style={{ background: hi ? GREEN_SOFT : '#fff' }}>
                  <Cell style={{ fontWeight: hi ? 700 : 500, borderRight: `1px solid ${LINE}`, borderBottom: i === arr.length - 1 ? 'none' : `1px solid ${LINE}` }}>{l}</Cell>
                  <Cell style={{ width: 70, textAlign: 'right', fontWeight: hi ? 700 : 500, borderBottom: i === arr.length - 1 ? 'none' : `1px solid ${LINE}` }}>{v}</Cell>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ---------- earnings ---------- */}
      <div style={{ position: 'absolute', left: 432, top: 260, width: 671, height: 336, borderRadius: 14, border: `1px solid ${LINE}`, overflow: 'hidden', boxShadow: '0 2px 6px rgba(16,24,40,0.05)' }}>
        <div style={{ height: 58, background: '#f1f7f3', display: 'flex', alignItems: 'center', gap: 14, padding: '0 16px 0 20px', borderBottom: `1px solid ${LINE}` }}>
          <Coins size={28} strokeWidth={1.8} color={GREEN_DARK} />
          <span style={{ fontSize: 19, fontWeight: 700, flex: 1 }}>Earnings &amp; Calculation</span>
          <span style={{ background: GREEN_DARK, color: '#fff', borderRadius: 8, padding: '7px 16px', fontSize: 15, fontWeight: 700 }}>
            Total Salary:&nbsp; ₹{money(f.gross)}
          </span>
        </div>
        <div style={{ padding: '16px 18px 0' }}>
          <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0, border: `1px solid ${LINE}`, borderRadius: 8, overflow: 'hidden', fontSize: 14.5 }}>
            <thead>
              <tr style={{ background: '#eceef2' }}>
                {['Days / Extra / Overtime', 'Days', 'Per Day (₹)', 'Total (₹)'].map((h, i) => (
                  <th key={h} style={{ height: 46, padding: '0 16px', fontWeight: 700, textAlign: i === 0 ? 'left' : i === 1 ? 'center' : 'right', borderRight: i < 3 ? `1px solid ${LINE}` : 'none' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[
                ['Working Days', days(f.netWD), money(f.perDay), money(f.workTotal)],
                ['Extra', days(f.extra), money(f.extra ? f.perDay : 0), money(f.extraTotal)],
              ].map((r, ri) => (
                <tr key={r[0]}>
                  {r.map((c, i) => (
                    <Cell key={i} style={{ textAlign: i === 0 ? 'left' : i === 1 ? 'center' : 'right', borderRight: i < 3 ? `1px solid ${LINE}` : 'none', borderBottom: ri === 1 ? 'none' : `1px solid ${LINE}`, height: 50 }}>{c}</Cell>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{
            marginTop: 18, height: 78, borderRadius: 12, background: `linear-gradient(90deg, ${GREEN_DARK}, ${GREEN})`, color: '#fff',
            display: 'flex', alignItems: 'center', padding: '0 26px',
          }}>
            <Wallet size={34} strokeWidth={1.7} />
            <span style={{ fontSize: 26, fontWeight: 800, marginLeft: 18, flex: 1 }}>Total Net Pay</span>
            <span style={{ width: 1.5, height: 38, background: 'rgba(255,255,255,0.55)', marginRight: 26 }} />
            <span style={{ fontSize: 34, fontWeight: 800, letterSpacing: 0.3 }}>₹{money(f.net)}</span>
          </div>
        </div>
      </div>

      {/* ---------- footer ---------- */}
      <div style={{ position: 'absolute', left: 22, top: 706, width: 600, height: 44, borderRadius: 10, background: '#eef6f1', display: 'flex', alignItems: 'center', gap: 12, padding: '0 18px', fontSize: 13.5, color: '#2c3a33' }}>
        <Info size={18} strokeWidth={2} />
        This is a system-generated payslip and does not require a company seal.
      </div>
      <div style={{ position: 'absolute', left: 735, top: 640, width: 1.5, height: 120, background: '#cfd4da' }} />
      <div style={{ position: 'absolute', left: 760, top: 612, width: 340, textAlign: 'center' }}>
        <div style={{ fontSize: 15, color: '#333' }}>Authorized Signature</div>
        <div style={{ height: 74, display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 4 }}>
          {sig && <img src={sig} alt="" style={{ maxHeight: 70, maxWidth: 220, objectFit: 'contain' }} />}
        </div>
        <div style={{ fontSize: 17, fontWeight: 700, marginTop: 4 }}>{p.authorized_by || settings.signer_name || 'Vinoth Kumar Babu'}</div>
        <div style={{ fontSize: 13.5, color: '#333', marginTop: 2, letterSpacing: 0.4 }}>{p.authorized_title || 'CEO & FOUNDER'}</div>
      </div>

      {!final && (
        <div style={{
          position: 'absolute', left: 0, right: 0, top: 360, textAlign: 'center', fontSize: 130, fontWeight: 800,
          color: 'rgba(200, 40, 40, 0.07)', transform: 'rotate(-12deg)', letterSpacing: 18, pointerEvents: 'none',
        }}
        >
          DRAFT
        </div>
      )}
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 8, background: `linear-gradient(90deg, ${GREEN_DARK}, ${GREEN})` }} />
    </div>
  );
});

export default PayslipDocument;

// ------------------------------------------------------------------ export
const waitForImages = (root) => Promise.all(
  Array.from(root.querySelectorAll('img')).map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r; }))),
);

/** Renders the payslip node to a landscape A4 jsPDF (the preview may be zoomed; we capture a full-size clone). */
export const buildPayslipPdf = async (node) => {
  if (document.fonts?.ready) await document.fonts.ready;
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:0;top:${window.scrollY}px;width:${PS_W}px;z-index:-9999;pointer-events:none;`;
  const copy = host.appendChild(node.cloneNode(true));
  document.body.appendChild(host);
  try {
    await waitForImages(host);
    const canvas = await html2canvas(copy, { scale: 2, useCORS: true, backgroundColor: '#ffffff', width: PS_W, height: PS_H });
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 297, 210, undefined, 'FAST');
    return pdf;
  } finally {
    host.remove();
  }
};

export const downloadPayslipPdf = async (node, fileName) => (await buildPayslipPdf(node)).save(fileName);

export const payslipPdfBase64 = async (node) => (await buildPayslipPdf(node)).output('datauristring').split(',')[1];

export const printPayslip = (node, title) => {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(iframe);
  const idoc = iframe.contentWindow.document;
  idoc.open();
  idoc.write(`<!DOCTYPE html><html><head><title>${(title || 'Payslip').replace(/</g, '')}</title>
    <link rel="stylesheet" href="${FONT_HREF}">
    <style>
      @page { size: A4 landscape; margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; }
      * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    </style></head><body>${node.outerHTML}</body></html>`);
  idoc.close();
  const go = async () => {
    try { await iframe.contentWindow.document.fonts?.ready; } catch { /* ignore */ }
    await waitForImages(iframe.contentWindow.document);
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => iframe.remove(), 1500);
  };
  setTimeout(go, 400);
};
