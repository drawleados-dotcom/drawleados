import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, forwardRef, useImperativeHandle } from 'react';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';

/*
 * Offer letter renderer — draws the Drawlead letterhead (dark top bar, logo +
 * address header, faint logo watermark, green bottom band) on true A4 pages
 * (794 × 1123 px = 210 × 297 mm at 96 dpi) and flows the pasted letter body
 * across as many pages as it needs. The PDF and the printout are made from
 * these same page elements, so they match the preview exactly.
 *
 * Everything is styled inline so the pages print/export the same outside the
 * app (no Tailwind needed in the print iframe).
 */

export const PAGE_W = 794;
export const PAGE_H = 1123;
// Geometry measured from the original Drawlead offer letter PDF (px at 96 dpi).
const M_LEFT = 79;
const M_RIGHT = 67;
// body text wraps a little before the header's right edge, like the reference letter
const BODY_RIGHT = 94;
const CONTENT_W = PAGE_W - M_LEFT - BODY_RIGHT;
const FIRST_TOP = 149;   // page 1: "TO:" line
const NEXT_TOP = 185;    // later pages: first heading
const CONTENT_BOTTOM = 1044;
const FONT = "'Montserrat', 'Segoe UI', Arial, sans-serif";
const TEXT = '#201504';
const BODY_SIZE = 16.3;
const LINE = 22;

const FONT_HREF = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&display=swap';
export const ensureLetterFont = () => {
  if (typeof document === 'undefined' || document.getElementById('offer-letter-font')) return;
  const link = document.createElement('link');
  link.id = 'offer-letter-font';
  link.rel = 'stylesheet';
  link.href = FONT_HREF;
  document.head.appendChild(link);
};

export const formatLetterDate = (iso) => {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
};

// ---------------------------------------------------------------- parsing
const BULLET_RE = /^\s*([•●▪◦·○■□➢➤►✓✔*–-]|\d{1,2}[.)])\s+/;
const SIGNOFF_RE = /^(regards|warm regards|best regards|kind regards|thanks (and|&) regards|sincerely|yours (sincerely|faithfully|truly))\b/i;
const LABEL_RE = /^([A-Z][^:]{1,38}):\s+(\S.*)$/;

/**
 * Turns the pasted text ("Dear …" to the last line) into blocks:
 *  greeting · heading · paragraph · bullet. Rules:
 *  - "Dear …" first line -> big greeting
 *  - lines starting with •, -, *, ➢, 1. … -> bullets
 *  - "Label: value" lines (e.g. "Job Title: Graphic Designer") -> bullets with a bold label
 *  - short lines without ending punctuation (e.g. "Salary & Benefits") -> section headings
 *    ("## " forces a heading)
 *  - a line starting in lowercase continues the previous line (text wrapped when copied)
 *  - **text** is bold
 *  - a trailing "Regards, …" sign-off is dropped: the signature block is added automatically
 */
export const parseLetterBody = (text) => {
  let lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''));
  // Drop the sign-off the letterhead adds itself.
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 10; i--) {
    if (!lines[i].trim()) continue;
    seen += 1;
    if (SIGNOFF_RE.test(lines[i].trim())) { lines = lines.slice(0, i); break; }
  }
  const blocks = [];
  const nextNonEmpty = (i) => { for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) return lines[j].trim(); return null; };
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line) { blocks.push({ type: 'break' }); return; }
    const prev = blocks[blocks.length - 1];
    if (/^[a-z]/.test(line) && prev && (prev.type === 'paragraph' || prev.type === 'bullet')) {
      prev.text += ` ${line}`;
      return;
    }
    if (!blocks.some((b) => b.type !== 'break') && /^(dear\b|to whom it may concern)/i.test(line)) {
      blocks.push({ type: 'greeting', text: line.replace(/[,:]$/, '') });
      return;
    }
    if (line.startsWith('## ')) { blocks.push({ type: 'heading', text: line.slice(3).trim() }); return; }
    const bullet = line.match(BULLET_RE);
    if (bullet) {
      const marker = /\d/.test(bullet[1]) ? bullet[1].replace(')', '.') : '•';
      blocks.push({ type: 'bullet', marker, text: line.slice(bullet[0].length), autoLabel: true });
      return;
    }
    if (LABEL_RE.test(line) && !/[:]$/.test(line)) {
      blocks.push({ type: 'bullet', marker: '•', text: line, autoLabel: true });
      return;
    }
    const words = line.split(/\s+/).length;
    if (line.length <= 45 && words <= 6 && !/[.,;:!?)]$/.test(line) && /^[A-Z0-9&]/.test(line) && nextNonEmpty(i)) {
      blocks.push({ type: 'heading', text: line });
      return;
    }
    blocks.push({ type: 'paragraph', text: line });
  });
  // Collapse breaks; they only separate paragraphs, spacing comes from styles.
  return blocks.filter((b) => b.type !== 'break');
};

// **bold** segments; bullets also bold an auto "Label:" prefix.
const renderInline = (text, autoLabel) => {
  const out = [];
  let rest = text;
  if (autoLabel && !rest.includes('**')) {
    const m = rest.match(LABEL_RE);
    if (m) {
      out.push(<strong key="l" style={{ fontWeight: 600 }}>{m[1]}:</strong>, ' ');
      rest = m[2];
    }
  }
  rest.split(/(\*\*[^*]+\*\*)/g).forEach((seg, i) => {
    if (!seg) return;
    if (/^\*\*[^*]+\*\*$/.test(seg)) out.push(<strong key={i} style={{ fontWeight: 600 }}>{seg.slice(2, -2)}</strong>);
    else out.push(<React.Fragment key={i}>{seg}</React.Fragment>);
  });
  return out;
};

// ---------------------------------------------------------------- blocks
// Space above a block depends on what comes before it (measured from the
// original letter); the first block on a page gets none.
export const gapBefore = (block, prev) => {
  if (!prev) return 0;
  switch (block.type) {
    case 'heading': return prev.type === 'bullet' ? 21 : 13;
    case 'bullet':
      if (prev.type === 'bullet') return 0;
      if (prev.type === 'heading') return 14;
      if (prev.type === 'paragraph') return /:$/.test(prev.text) ? 0 : 8;
      return 10;
    case 'paragraph':
      if (prev.type === 'greeting') return 11;
      if (prev.type === 'heading') return 18;
      return 13;
    default: return 0;
  }
};

const blockStyle = {
  greeting: { fontSize: 20.3, fontWeight: 600, lineHeight: '25px' },
  heading: { fontSize: BODY_SIZE, fontWeight: 600, lineHeight: `${LINE}px` },
  paragraph: { fontSize: BODY_SIZE, fontWeight: 400, lineHeight: `${LINE}px` },
  bullet: { fontSize: BODY_SIZE, fontWeight: 400, lineHeight: `${LINE}px`, paddingLeft: 21, position: 'relative' },
};

const Block = ({ block, gap = 0 }) => {
  const style = { ...blockStyle[block.type], paddingTop: gap, color: TEXT, fontFamily: FONT, margin: 0 };
  if (block.type === 'bullet') {
    return (
      <div style={style}>
        {block.marker === '•' ? (
          <span style={{ position: 'absolute', left: 4, top: gap + 8.5, width: 5, height: 5, borderRadius: '50%', background: TEXT }} />
        ) : (
          <span style={{ position: 'absolute', left: 0, top: gap, fontWeight: 600 }}>{block.marker}</span>
        )}
        {renderInline(block.text, block.autoLabel)}
      </div>
    );
  }
  return <div style={style}>{renderInline(block.text, false)}</div>;
};

const ToBlock = ({ letter }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', fontFamily: FONT, color: TEXT, paddingBottom: 27, marginRight: M_RIGHT - BODY_RIGHT }}>
    <div style={{ maxWidth: 400 }}>
      <div style={{ fontSize: 16, fontWeight: 600, lineHeight: '19.5px', color: '#000' }}>TO:</div>
      <div style={{ fontSize: 16, fontWeight: 600, lineHeight: '19.5px', marginTop: 6 }}>{letter.recipient_name || 'Recipient name'}</div>
      {letter.recipient_address && (
        <div style={{ fontSize: 11.3, lineHeight: '13.2px', marginTop: 3, whiteSpace: 'pre-line' }}>{letter.recipient_address}</div>
      )}
    </div>
    <div style={{ fontSize: 16, fontWeight: 600, lineHeight: '19.5px', marginTop: 16, whiteSpace: 'nowrap' }}>{formatLetterDate(letter.letter_date)}</div>
  </div>
);

const TitleBlock = ({ title }) => (
  <div style={{ textAlign: 'center', fontFamily: FONT, color: TEXT, fontSize: 28.1, lineHeight: '34px', fontWeight: 600, letterSpacing: 1.2, paddingBottom: 94 }}>
    {title}
  </div>
);

/** Crops transparent / white margins off a signature image so it renders at a natural size. */
export const useTrimmedImage = (src) => {
  const [out, setOut] = useState(src);
  useEffect(() => {
    setOut(src);
    if (!src) return undefined;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth, h = img.naturalHeight;
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, w, h).data;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (d[i + 3] > 20 && (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235)) {
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
        if (x1 < 0) return;
        const pad = 4; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
        x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
        const t = document.createElement('canvas'); t.width = x1 - x0 + 1; t.height = y1 - y0 + 1;
        t.getContext('2d').drawImage(c, x0, y0, t.width, t.height, 0, 0, t.width, t.height);
        if (alive) setOut(t.toDataURL('image/png'));
      } catch { /* cross-origin image: keep as-is */ }
    };
    img.src = src;
    return () => { alive = false; };
  }, [src]);
  return out;
};

const SignatureBlock = ({ letter, settings }) => {
  const sig = useTrimmedImage(settings.signature_image || settings.fallback_signature_image);
  const showCandidate = (letter.letter_type || 'offer') === 'offer' && letter.show_candidate_sign !== false;
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
      <CompanySignature letter={letter} settings={settings} sig={sig} />
      {showCandidate && <CandidateSignature letter={letter} />}
    </div>
  );
};

/** Right-hand acceptance block on offer letters: the candidate signs above the line. */
const CandidateSignature = ({ letter }) => (
  <div data-ol-candidate style={{ fontFamily: FONT, color: TEXT, paddingTop: 16, width: 250 }}>
    <div style={{ fontSize: 12.3, fontWeight: 600, lineHeight: '15px' }}>Accepted by,</div>
    <div style={{ height: 94, display: 'flex', alignItems: 'flex-end', paddingBottom: 6 }}>
      <span style={{ fontSize: 10.5, color: '#9a9a9a', letterSpacing: 0.3 }}>Candidate signature</span>
    </div>
    <div style={{ width: 200, borderTop: '2.5px solid #000' }} />
    <div style={{ fontSize: 16.4, fontWeight: 600, lineHeight: '20px', marginTop: 5, color: '#000' }}>{letter.recipient_name || 'Candidate name'}</div>
    {letter.position && <div style={{ fontSize: 14.4, lineHeight: '17px', color: '#000' }}>{letter.position}</div>}
    <div style={{ fontSize: 13, lineHeight: '19.5px', color: '#555', marginTop: 2 }}>Date: ____________________</div>
  </div>
);

const CompanySignature = ({ letter, settings, sig }) => {
  return (
    <div style={{ fontFamily: FONT, color: TEXT, paddingTop: 16, paddingLeft: 2 }}>
      <div style={{ fontSize: 12.3, fontWeight: 600, lineHeight: '15px' }}>{settings.regards_label || 'Regards,'}</div>
      <div style={{ height: 94, display: 'flex', alignItems: 'flex-end', paddingBottom: 4 }}>
        {sig && <img src={sig} alt="" style={{ maxHeight: 78, maxWidth: 240, objectFit: 'contain' }} />}
      </div>
      <div style={{ width: 125, borderTop: '2.5px solid #000' }} />
      <div style={{ fontSize: 16.4, fontWeight: 600, lineHeight: '20px', marginTop: 5, color: '#000' }}>{letter.signer_name || settings.signer_name}</div>
      {(letter.signer_title || settings.signer_title) && <div style={{ fontSize: 14.4, lineHeight: '17px', color: '#000' }}>{letter.signer_title || settings.signer_title}</div>}
      {(letter.signer_email || settings.signer_email) && (
        <div style={{ fontSize: 16, fontWeight: 600, lineHeight: '19.5px', color: '#8f8f8f', marginLeft: -2 }}>{letter.signer_email || settings.signer_email}</div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------- page
export const LETTER_TITLES = { offer: 'JOB OFFER LETTER', experience: 'EXPERIENCE LETTER', relieving: 'RELIEVING LETTER' };

/** "14 Dec 2026, 05:42 PM" from an API timestamp (naive UTC or ISO). */
export const formatStamp = (ts) => {
  if (!ts) return '';
  const iso = typeof ts === 'string' && !/(Z|[+-]\d\d:?\d\d)$/.test(ts) ? `${ts}Z` : ts;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).replace(' am', ' AM').replace(' pm', ' PM');
};

const letterFooter = (letter) => {
  const ref = letter.ref_no || 'Assigned on save';
  const stamp = formatStamp(letter.created_at);
  return `Ref No: ${ref}${stamp ? `   •   Issued: ${stamp}` : ''}`;
};

const Page = ({ settings, children, first, footer }) => {
  const logo = settings.logo_url || settings.fallback_logo_url;
  return (
    <div
      className="ol-page"
      style={{
        width: PAGE_W, height: PAGE_H, position: 'relative', overflow: 'hidden', background: '#fff',
        fontFamily: FONT, color: TEXT, boxSizing: 'border-box',
      }}
    >
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 19, background: settings.top_bar_color || '#201504' }} />
      {/* header: logo (left) + letterhead address (right) */}
      <div style={{ position: 'absolute', top: 63, left: 72, height: 67, width: 219, display: 'flex', alignItems: 'center' }}>
        {logo ? <img src={logo} alt="" style={{ maxHeight: 67, maxWidth: 219, objectFit: 'contain' }} />
          : <span style={{ fontSize: 30, fontWeight: 600, color: TEXT }}>{settings.company_name}</span>}
      </div>
      <div style={{ position: 'absolute', top: 69, right: M_RIGHT, maxWidth: 420, textAlign: 'right' }}>
        <div style={{ fontSize: 12.8, lineHeight: '17px', whiteSpace: 'pre-line', color: '#000' }}>{settings.company_address}</div>
        {settings.company_email && <div style={{ fontSize: 16, fontWeight: 600, lineHeight: '19.5px', color: TEXT }}>{settings.company_email}</div>}
      </div>
      {/* watermark */}
      {settings.show_watermark !== false && logo && (
        <img
          src={logo}
          alt=""
          style={{ position: 'absolute', left: 175, top: 530, width: 444, height: 133, opacity: 0.06, objectFit: 'contain' }}
        />
      )}
      {/* content */}
      <div
        style={{
          position: 'absolute', left: M_LEFT, width: CONTENT_W,
          top: first ? FIRST_TOP : NEXT_TOP, height: CONTENT_BOTTOM - (first ? FIRST_TOP : NEXT_TOP),
          display: 'flex', flexDirection: 'column',
        }}
      >
        {children}
      </div>
      {/* bottom band */}
      <div
        style={{
          position: 'absolute', left: 0, right: 0, top: 1080, height: 60,
          background: settings.accent_color || '#32b46f', borderTopLeftRadius: 70, borderTopRightRadius: 70,
        }}
      />
      {footer && (
        <div
          data-ol-footer
          style={{
            position: 'absolute', left: 0, right: 0, top: 1080, height: 43, display: 'flex', alignItems: 'center',
            justifyContent: 'center', color: '#fff', fontSize: 11.5, fontWeight: 600, letterSpacing: 0.4, whiteSpace: 'pre',
          }}
        >
          {footer}
        </div>
      )}
    </div>
  );
};

/**
 * Renders the letter as A4 pages. Measures every block off-screen first, then
 * packs them into pages (a heading never ends a page; the signature block
 * always sits at the bottom of the last page).
 */
const OfferLetterDocument = forwardRef(({ letter, settings, scale = 1, gap = 24 }, ref) => {
  const blocks = useMemo(() => parseLetterBody(letter.body), [letter.body]);
  const type = letter.letter_type || 'offer';
  const title = letter.letter_title || (type === 'offer' ? settings.letter_title : '') || LETTER_TITLES[type] || LETTER_TITLES.offer;
  const measureRef = useRef(null);
  const pagesRef = useRef(null);
  const [heights, setHeights] = useState(null);
  const [fontTick, setFontTick] = useState(0);

  useLayoutEffect(() => { ensureLetterFont(); }, []);
  useLayoutEffect(() => {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => setFontTick((t) => t + 1));
    }
  }, []);

  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const kids = Array.from(el.children);
    setHeights(kids.map((k) => k.getBoundingClientRect().height));
  }, [blocks, letter.recipient_name, letter.recipient_address, letter.letter_date, title,
    letter.signer_name, letter.signer_title, letter.signer_email, settings, fontTick]);

  const pages = useMemo(() => {
    if (!heights || heights.length !== blocks.length + 3) return [[...blocks.map((b, i) => i)]];
    const [toH, titleH, sigH] = heights.slice(blocks.length);
    const cap1 = CONTENT_BOTTOM - FIRST_TOP - toH - titleH;
    const capN = CONTENT_BOTTOM - NEXT_TOP;
    const out = [[]];
    let used = 0;
    let cap = cap1;
    blocks.forEach((b, i) => {
      const gap = gapBefore(b, blocks[i - 1]);
      let h = heights[i];
      // Keep a heading with the block after it.
      if (b.type === 'heading' && i + 1 < blocks.length) h += heights[i + 1];
      if (used + h > cap && out[out.length - 1].length) {
        out.push([]);
        used = 0;
        cap = capN;
      }
      out[out.length - 1].push(i);
      // A block that starts a page loses its top gap.
      used += out[out.length - 1].length === 1 ? heights[i] - gap : heights[i];
    });
    if (used + sigH > cap) out.push([]);
    return out;
  }, [heights, blocks]);

  useImperativeHandle(ref, () => ({
    pageNodes: () => Array.from(pagesRef.current?.querySelectorAll('.ol-page') || []),
  }));

  return (
    <>
      {/* off-screen measuring copy */}
      <div
        aria-hidden
        ref={measureRef}
        style={{ position: 'fixed', left: -20000, top: 0, width: CONTENT_W, visibility: 'hidden', pointerEvents: 'none' }}
      >
        {blocks.map((b, i) => <Block key={i} block={b} gap={gapBefore(b, blocks[i - 1])} />)}
        <ToBlock letter={letter} />
        <TitleBlock title={title} />
        <SignatureBlock letter={letter} settings={settings} />
      </div>

      <div style={{ width: PAGE_W * scale, height: (PAGE_H * pages.length + gap * (pages.length - 1)) * scale }}>
        <div
          ref={pagesRef}
          data-ol-scale
          style={{ width: PAGE_W, transform: `scale(${scale})`, transformOrigin: 'top left', display: 'flex', flexDirection: 'column', gap }}
        >
          {pages.map((idxs, p) => (
            <div key={p} style={{ boxShadow: '0 1px 6px rgba(0,0,0,0.18)' }}>
              <Page settings={settings} first={p === 0} footer={p === pages.length - 1 ? letterFooter(letter) : ''}>
                {p === 0 && <ToBlock letter={letter} />}
                {p === 0 && <TitleBlock title={title} />}
                {idxs.map((i, k) => <Block key={i} block={blocks[i]} gap={k === 0 && p > 0 ? 0 : gapBefore(blocks[i], blocks[i - 1])} />)}
                {p === pages.length - 1 && (
                  <div style={{ marginTop: 'auto' }}>
                    <SignatureBlock letter={letter} settings={settings} />
                  </div>
                )}
              </Page>
            </div>
          ))}
        </div>
      </div>
    </>
  );
});

export default OfferLetterDocument;

// ---------------------------------------------------------------- export
const waitForImages = (root) => Promise.all(
  Array.from(root.querySelectorAll('img')).map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r; }))),
);

/** Renders the letter pages to a jsPDF document (same output as Download PDF). */
export const buildLetterPdf = async (nodes) => {
  if (document.fonts?.ready) await document.fonts.ready;
  // Capture full-size copies of the pages (the preview is zoomed out and
  // sits in a scrolling dialog), in a temporary host behind the app.
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:0;top:${window.scrollY}px;width:${PAGE_W}px;z-index:-9999;pointer-events:none;`;
  const copies = nodes.map((n) => host.appendChild(n.cloneNode(true)));
  document.body.appendChild(host);
  try {
    await waitForImages(host);
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    for (let i = 0; i < copies.length; i++) {
      const canvas = await html2canvas(copies[i], {
        scale: 2, useCORS: true, backgroundColor: '#ffffff', width: PAGE_W, height: PAGE_H,
      });
      if (i > 0) pdf.addPage();
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    }
    return pdf;
  } finally {
    host.remove();
  }
};

export const downloadLetterPdf = async (nodes, fileName) => {
  const pdf = await buildLetterPdf(nodes);
  pdf.save(fileName);
};

/** The PDF as a base64 string (no data: prefix), for email attachments. */
export const letterPdfBase64 = async (nodes) => {
  const pdf = await buildLetterPdf(nodes);
  return pdf.output('datauristring').split(',')[1];
};

export const printLetter = (nodes, title) => {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(iframe);
  const idoc = iframe.contentWindow.document;
  idoc.open();
  idoc.write(`<!DOCTYPE html><html><head><title>${(title || 'Offer letter').replace(/</g, '')}</title>
    <link rel="stylesheet" href="${FONT_HREF}">
    <style>
      @page { size: A4; margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; }
      * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      .ol-page { page-break-after: always; break-after: page; }
      .ol-page:last-child { page-break-after: auto; break-after: auto; }
    </style></head><body>${nodes.map((n) => n.outerHTML).join('')}</body></html>`);
  idoc.close();
  const go = async () => {
    try {
      if (iframe.contentWindow.document.fonts?.ready) await iframe.contentWindow.document.fonts.ready;
      await waitForImages(idoc);
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } finally {
      setTimeout(() => iframe.remove(), 1000);
    }
  };
  if (idoc.readyState === 'complete') setTimeout(go, 400); else iframe.onload = () => setTimeout(go, 400);
};
