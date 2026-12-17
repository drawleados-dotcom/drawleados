import React, { useState, useEffect, useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { Button } from '../ui/button';
import api from '../../utils/api';
import { Download, Printer, Loader2 } from 'lucide-react';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import { toast } from 'sonner';

const InvoicePreviewModal = ({ invoice, onClose }) => {
  const [companyProfile, setCompanyProfile] = useState(null);
  const [busy, setBusy] = useState(null); // 'pdf' | 'print' | null
  const previewRef = useRef(null);

  useEffect(() => {
    fetchCompanyProfile();
  }, []);

  const fetchCompanyProfile = async () => {
    try {
      const response = await api.get('/company-profile');
      setCompanyProfile(response.data);
    } catch (error) {
      console.error('Error fetching company profile:', error);
    }
  };

  // ---------- helpers ----------
  const formatCurrencyINR = (n) => {
    const v = Number(n || 0);
    return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  const formatDateDDMMYYYY = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yy = d.getFullYear();
    return `${dd}/${mm}/${yy}`;
  };

  // Indian-style number to words (e.g., 1,18,000 -> "Indian Rupee One Lakh Eighteen Thousand Only")
  const numberToWordsIndian = (num) => {
    if (num == null || isNaN(num)) return '';
    const n = Math.floor(Number(num));
    if (n === 0) return 'Indian Rupee Zero Only';
    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
      'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    const twoDigit = (x) => {
      if (x === 0) return '';
      if (x < 20) return ones[x];
      const t = Math.floor(x / 10), o = x % 10;
      return tens[t] + (o ? ' ' + ones[o] : '');
    };
    const threeDigit = (x) => {
      const h = Math.floor(x / 100), rest = x % 100;
      let s = '';
      if (h) s += ones[h] + ' Hundred';
      if (rest) s += (s ? ' ' : '') + twoDigit(rest);
      return s;
    };
    const crore = Math.floor(n / 10000000);
    const lakh = Math.floor((n / 100000) % 100);
    const thousand = Math.floor((n / 1000) % 100);
    const hundred = n % 1000;
    let words = '';
    if (crore) words += twoDigit(crore) + ' Crore ';
    if (lakh) words += twoDigit(lakh) + ' Lakh ';
    if (thousand) words += twoDigit(thousand) + ' Thousand ';
    if (hundred) words += threeDigit(hundred);
    return 'Indian Rupee ' + words.trim().replace(/\s+/g, ' ') + ' Only';
  };

  // ---------- amounts (single source for preview, PDF and print) ----------
  const num = (v) => Number(v || 0);
  const money = (v) => `₹${formatCurrencyINR(v)}`;
  const items = invoice.items || [];
  // Invoices edited before the per-item fix were saved without item GST (and
  // with a pre-tax amount) but carry invoice-level GST: show that rate per row.
  const invoiceLevelGst = (invoice.gst_type || 'gst').toLowerCase() === 'gst'
    && num(invoice.cgst) + num(invoice.sgst) + num(invoice.igst) > 0;
  const rows = items.map((it) => {
    const qty = num(it.quantity);
    const rate = num(it.rate);
    const discPct = num(it.discount_percent ?? it.discount_percentage);
    const legacy = it.gst_rate == null && it.gst_percentage == null && invoiceLevelGst;
    const gstPct = legacy ? num(invoice.gst_rate) : num(it.gst_rate ?? it.gst_percentage);
    const base = qty * rate;
    const discAmt = it.discount_amount != null ? num(it.discount_amount) : (base * discPct) / 100;
    const taxable = base - discAmt;
    const gstAmt = !legacy && it.gst_amount != null ? num(it.gst_amount) : (taxable * gstPct) / 100;
    const amount = !legacy && it.amount != null ? num(it.amount) : taxable + gstAmt;
    return { ...it, qty, rate, discPct, gstPct, discAmt, gstAmt, amount };
  });
  const itemSubtotal = rows.reduce((a, r) => a + r.qty * r.rate, 0);
  const itemDiscount = rows.reduce((a, r) => a + r.discAmt, 0);
  const itemGst = rows.reduce((a, r) => a + r.gstAmt, 0);
  const subtotal = invoice.subtotal != null ? num(invoice.subtotal) : itemSubtotal;
  const discount = num(invoice.total_discount ?? invoice.discount_amount) || itemDiscount;
  // Invoice-level GST (stored as cgst/sgst/igst) wins; otherwise per-item GST
  // split evenly into CGST/SGST.
  const invCgst = num(invoice.cgst);
  const invSgst = num(invoice.sgst);
  const invIgst = num(invoice.igst);
  const hasInvoiceGst = invCgst + invSgst + invIgst > 0;
  const cgst = hasInvoiceGst ? invCgst : itemGst / 2;
  const sgst = hasInvoiceGst ? invSgst : itemGst / 2;
  const igst = hasInvoiceGst ? invIgst : 0;
  const gstRateLabel = num(invoice.gst_rate) || (rows.find((r) => r.gstPct > 0)?.gstPct ?? 0);
  const total = invoice.total_amount != null ? num(invoice.total_amount) : subtotal - discount + cgst + sgst + igst;
  const paid = num(invoice.paid_amount);
  const balanceDue = invoice.balance_due != null && invoice.balance_due !== 0 ? num(invoice.balance_due) : total - paid;

  // Theme colour + logo size from Settings > Company > Invoice Settings.
  const theme = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(companyProfile?.invoice_theme_color || '')
    ? companyProfile.invoice_theme_color
    : '#6366f1';
  const MM_TO_PX = 794 / 210; // A4 width in px / mm
  const logoW = Number(companyProfile?.invoice_logo_width_mm) || 0;
  const logoH = Number(companyProfile?.invoice_logo_height_mm) || 0;
  const logoStyle = logoW || logoH
    ? { width: logoW ? `${logoW * MM_TO_PX}px` : 'auto', height: logoH ? `${logoH * MM_TO_PX}px` : 'auto', objectFit: 'contain' }
    : { height: '48px', width: 'auto' };

  const signatureLabel = companyProfile?.invoice_signature_label || 'Authorized Signature';
  const signatureWidthPx = (Number(companyProfile?.invoice_signature_width_mm) || 40) * MM_TO_PX;
  // null/undefined -> default; an empty string means the user hid the line.
  const footerText = companyProfile?.invoice_footer_text ?? 'Thank you for your business!';
  const footerNote = companyProfile?.invoice_footer_note ?? 'This invoice is generated by Drawlead OS';
  const signatureImage = companyProfile?.invoice_signature_image || '';
  // Registered (GST) invoices are Tax Invoices; Unregistered (no_tax /
  // non_gst) ones are Payment Receipts with no GST column.
  const isRegistered = (invoice.gst_type || 'gst').toLowerCase() === 'gst';
  const docTitle = isRegistered ? 'TAX INVOICE' : 'PAYMENT RECEIPT';
  const fileName = `${invoice.invoice_number || 'invoice'}${isRegistered ? '' : '-receipt'}.pdf`;

  // ---------- capture the preview exactly as shown ----------
  // Renders the preview at a fixed A4-like width so the PDF looks the same
  // on phone and desktop, and un-clips it from the scrolling dialog.
  const A4_PX = 794;
  const capturePreview = async () => {
    const el = previewRef.current;
    if (!el) throw new Error('Preview not ready');
    return html2canvas(el, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      windowWidth: A4_PX,
      onclone: (doc) => {
        const clone = doc.getElementById('invoice-preview');
        if (!clone) return;
        clone.style.width = `${A4_PX}px`;
        clone.style.maxWidth = 'none';
        clone.style.borderRadius = '0';
        let p = clone.parentElement;
        while (p && p !== doc.body) {
          p.style.overflow = 'visible';
          p.style.maxHeight = 'none';
          p.style.height = 'auto';
          p = p.parentElement;
        }
      },
    });
  };

  const handleDownloadPDF = async () => {
    setBusy('pdf');
    try {
      const canvas = await capturePreview();
      const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const imgH = (canvas.height * pageW) / canvas.width;
      const img = canvas.toDataURL('image/jpeg', 0.95);
      // Long invoices continue onto extra pages.
      let offset = 0;
      pdf.addImage(img, 'JPEG', 0, 0, pageW, imgH, undefined, 'FAST');
      while (imgH - offset > pageH + 1) {
        offset += pageH;
        pdf.addPage();
        pdf.addImage(img, 'JPEG', 0, -offset, pageW, imgH, undefined, 'FAST');
      }
      pdf.save(fileName);
      toast.success('Invoice PDF downloaded');
    } catch (e) {
      console.error('PDF export failed', e);
      toast.error('Could not create the PDF — please try again');
    } finally {
      setBusy(null);
    }
  };

  // Print only the invoice (not the whole app) with the same styles as the
  // preview: copy it plus the app's stylesheets into a hidden iframe.
  const handlePrint = () => {
    const el = previewRef.current;
    if (!el) return;
    setBusy('print');
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(iframe);
    const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
      .map((n) => n.outerHTML).join('\n');
    const idoc = iframe.contentWindow.document;
    idoc.open();
    idoc.write(`<!DOCTYPE html><html><head><title>${invoice.invoice_number || 'Invoice'}</title>${styles}
      <style>
        @page { size: A4; margin: 10mm; }
        html, body { background: #fff !important; margin: 0; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        #invoice-preview { width: 100% !important; border-radius: 0 !important; box-shadow: none !important; }
        #invoice-preview .overflow-x-auto { overflow: visible !important; }
      </style></head><body>${el.outerHTML}</body></html>`);
    idoc.close();
    const cleanup = () => { setBusy(null); setTimeout(() => iframe.remove(), 500); };
    const doPrint = () => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } finally {
        cleanup();
      }
    };
    // Wait for stylesheets/images inside the iframe before printing.
    const imgs = Array.from(idoc.images || []);
    Promise.all([
      new Promise((r) => (idoc.readyState === 'complete' ? r() : iframe.onload = r)),
      ...imgs.map((im) => (im.complete ? null : new Promise((r) => { im.onload = r; im.onerror = r; }))),
    ]).then(() => setTimeout(doPrint, 300));
  };

  const fullAddress = companyProfile ? [
    companyProfile.address,
    companyProfile.city,
    companyProfile.state,
    companyProfile.pincode
  ].filter(Boolean).join(', ') : '';

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className="bg-white dark:bg-[#18181b] border border-gray-200 dark:border-[#27272a] text-gray-900 dark:text-[#fafafa] max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2 pr-6">
            <span>Invoice Preview</span>
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={handlePrint}
                disabled={!!busy}
                className="bg-gray-100 dark:bg-[#27272a] hover:bg-gray-200 dark:hover:bg-[#3f3f46] text-gray-900 dark:text-[#fafafa]"
                data-testid="print-invoice"
              >
                {busy === 'print' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Printer className="h-4 w-4 mr-1" />}
                Print
              </Button>
              <Button
                size="sm"
                onClick={handleDownloadPDF}
                disabled={!!busy}
                className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                data-testid="download-invoice-pdf"
              >
                {busy === 'pdf' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Download className="h-4 w-4 mr-1" />}
                {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}
              </Button>
            </div>
          </DialogTitle>
        </DialogHeader>

        {/* Invoice — this exact block is what Print and Download PDF produce */}
        <div ref={previewRef} className="bg-white text-black p-8 rounded-lg" id="invoice-preview">
          {/* Header */}
          <div className="flex justify-between items-start gap-6 mb-8">
            <div className="min-w-0">
              {companyProfile?.logo_url && (
                <img
                  src={companyProfile.logo_url}
                  alt="Company Logo"
                  className="mb-2 max-w-full"
                  style={logoStyle}
                  onError={(e) => (e.target.style.display = 'none')}
                />
              )}
              <h1 className="text-2xl font-bold" style={{ color: theme }}>
                {companyProfile?.company_name || 'Your Company'}
              </h1>
              {fullAddress && <p className="text-sm text-gray-600 mt-1">{fullAddress}</p>}
              {companyProfile?.gst_number && (
                <p className="text-sm text-gray-600">GSTIN: {companyProfile.gst_number}</p>
              )}
              {companyProfile?.pan_number && (
                <p className="text-sm text-gray-600">PAN: {companyProfile.pan_number}</p>
              )}
              {companyProfile?.phone && (
                <p className="text-sm text-gray-600">Phone: {companyProfile.phone}</p>
              )}
              {companyProfile?.email && (
                <p className="text-sm text-gray-600">Email: {companyProfile.email}</p>
              )}
            </div>
            <div className="text-right flex-shrink-0">
              <h2 className="text-3xl font-bold" style={{ color: theme }}>{docTitle}</h2>
              <p className="text-sm text-gray-600 mt-2">#{invoice.invoice_number}</p>
              <p className="text-sm text-gray-600">Date: {formatDateDDMMYYYY(invoice.invoice_date)}</p>
              {invoice.due_date && (
                <p className="text-sm text-gray-600">Due: {formatDateDDMMYYYY(invoice.due_date)}</p>
              )}
              {(invoice.client_place_of_supply || invoice.place_of_supply) && (
                <p className="text-sm text-gray-600">Place of Supply: {invoice.client_place_of_supply || invoice.place_of_supply}</p>
              )}
              {invoice.status && (
                <span
                  className="inline-block mt-2 px-3 py-1 rounded-full text-xs font-semibold text-white"
                  style={{
                    backgroundColor:
                      invoice.status === 'paid' ? '#10b981'
                        : invoice.status === 'overdue' ? '#ef4444'
                        : invoice.status === 'sent' ? '#3b82f6'
                        : '#a1a1aa',
                  }}
                >
                  {invoice.status.toUpperCase()}
                </span>
              )}
            </div>
          </div>

          {/* Bill To */}
          <div className="mb-8">
            <p className="text-xs text-gray-500 uppercase mb-1">Bill To</p>
            <p className="font-semibold text-lg">{invoice.client_name}</p>
            {invoice.client_address && <p className="text-sm text-gray-600 whitespace-pre-line">{invoice.client_address}</p>}
            {invoice.client_gst_number && (
              <p className="text-sm text-gray-600">GSTIN: {invoice.client_gst_number}</p>
            )}
          </div>

          {/* Items Table */}
          <div className="mb-8 overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="text-white" style={{ backgroundColor: theme }}>
                  <th className="p-3 text-left text-sm">#</th>
                  <th className="p-3 text-left text-sm">Description</th>
                  <th className="p-3 text-center text-sm">Qty</th>
                  <th className="p-3 text-right text-sm">Rate</th>
                  <th className="p-3 text-center text-sm">Discount</th>
                  {isRegistered && <th className="p-3 text-center text-sm">GST</th>}
                  <th className="p-3 text-right text-sm">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={i % 2 === 0 ? 'bg-gray-50' : 'bg-white'}>
                    <td className="p-3 text-sm align-top">{i + 1}</td>
                    <td className="p-3 text-sm align-top">
                      {r.service_name || r.description}
                      {r.service_name && r.description && r.description !== r.service_name && (
                        <p className="text-xs text-gray-500 mt-0.5 whitespace-pre-line">{r.description}</p>
                      )}
                      {r.hsn_sac && <p className="text-xs text-gray-500 mt-0.5">HSN/SAC: {r.hsn_sac}</p>}
                    </td>
                    <td className="p-3 text-sm text-center align-top">{r.qty}</td>
                    <td className="p-3 text-sm text-right align-top">{money(r.rate)}</td>
                    <td className="p-3 text-sm text-center align-top">{r.discPct ? `${r.discPct}%` : '-'}</td>
                    {isRegistered && <td className="p-3 text-sm text-center align-top">{r.gstPct ? `${r.gstPct}%` : '-'}</td>}
                    <td className="p-3 text-sm text-right font-medium align-top">{money(r.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="flex justify-end">
            <div className="w-72">
              <div className="flex justify-between py-1.5 text-sm">
                <span className="text-gray-600">Subtotal:</span>
                <span>{money(subtotal)}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between py-1.5 text-sm text-red-600">
                  <span>Discount:</span>
                  <span>-{money(discount)}</span>
                </div>
              )}
              {cgst > 0 && (
                <div className="flex justify-between py-1.5 text-sm">
                  <span className="text-gray-600">CGST{gstRateLabel ? ` (${gstRateLabel / 2}%)` : ''}:</span>
                  <span>{money(cgst)}</span>
                </div>
              )}
              {sgst > 0 && (
                <div className="flex justify-between py-1.5 text-sm">
                  <span className="text-gray-600">SGST{gstRateLabel ? ` (${gstRateLabel / 2}%)` : ''}:</span>
                  <span>{money(sgst)}</span>
                </div>
              )}
              {igst > 0 && (
                <div className="flex justify-between py-1.5 text-sm">
                  <span className="text-gray-600">IGST{gstRateLabel ? ` (${gstRateLabel}%)` : ''}:</span>
                  <span>{money(igst)}</span>
                </div>
              )}
              <div className="flex justify-between py-3 text-lg font-bold border-t-2 mt-2" style={{ borderColor: theme }}>
                <span style={{ color: theme }}>TOTAL:</span>
                <span>{money(total)}</span>
              </div>
              {paid > 0 && (
                <>
                  <div className="flex justify-between py-1 text-sm">
                    <span className="text-gray-600">Paid:</span>
                    <span>-{money(paid)}</span>
                  </div>
                  <div className="flex justify-between py-1 text-sm font-semibold">
                    <span>Balance Due:</span>
                    <span>{money(balanceDue)}</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Amount in words */}
          <p className="mt-4 text-sm text-gray-600">
            <span className="font-semibold text-gray-800">Amount in words: </span>
            <span className="italic">{numberToWordsIndian(total)}</span>
          </p>

          {/* Notes */}
          {invoice.notes && (
            <div className="mt-8 pt-4 border-t border-gray-200">
              <p className="text-xs text-gray-500 uppercase mb-1">Notes</p>
              <p className="text-sm text-gray-600 whitespace-pre-line">{invoice.notes}</p>
            </div>
          )}

          {/* Bank Details & UPI */}
          {(companyProfile?.bank_details?.account_number || companyProfile?.upi_ids?.length > 0) && (
            <div className="mt-6 grid grid-cols-2 gap-4">
              {companyProfile?.bank_details?.account_number && (
                <div className="p-4 bg-gray-50 rounded-lg">
                  <p className="text-xs text-gray-500 uppercase mb-2">Bank Details</p>
                  {companyProfile.bank_details.bank_name && (
                    <p className="text-sm"><span className="text-gray-500">Bank:</span> {companyProfile.bank_details.bank_name}</p>
                  )}
                  {companyProfile.bank_details.account_name && (
                    <p className="text-sm"><span className="text-gray-500">Name:</span> {companyProfile.bank_details.account_name}</p>
                  )}
                  <p className="text-sm"><span className="text-gray-500">A/C:</span> {companyProfile.bank_details.account_number}</p>
                  {companyProfile.bank_details.ifsc_code && (
                    <p className="text-sm"><span className="text-gray-500">IFSC:</span> {companyProfile.bank_details.ifsc_code}</p>
                  )}
                </div>
              )}
              {companyProfile?.upi_ids?.length > 0 && (
                <div className="p-4 bg-gray-50 rounded-lg">
                  <p className="text-xs text-gray-500 uppercase mb-2">UPI Payment</p>
                  {companyProfile.upi_ids.map((upi, i) => (
                    <p key={i} className="text-sm font-medium" style={{ color: theme }}>{upi}</p>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Terms & Conditions */}
          {(invoice.terms_and_conditions || companyProfile?.terms_conditions) && (
            <div className="mt-6 pt-4 border-t border-gray-200">
              <p className="text-xs text-gray-500 uppercase mb-1">Terms & Conditions</p>
              <p className="text-xs text-gray-500 whitespace-pre-line">{invoice.terms_and_conditions || companyProfile.terms_conditions}</p>
            </div>
          )}

          {/* Signature */}
          <div className="mt-10 flex justify-end">
            <div className="text-right">
              {signatureImage && (
                <img src={signatureImage} alt="" style={{ width: `${signatureWidthPx}px`, maxHeight: '90px' }} className="ml-auto mb-1 object-contain" onError={(e) => (e.target.style.display = 'none')} />
              )}
              <div className="w-56 border-t border-gray-400 pt-1.5 text-sm font-semibold text-gray-800">{signatureLabel}</div>
            </div>
          </div>

          {/* Footer — two lines, editable in Settings > Company > Invoice Settings */}
          {(footerText || footerNote) && (
            <div className="mt-8 pt-4 border-t border-gray-200 text-center">
              {footerText && <p className="text-sm text-gray-600">{footerText}</p>}
              {footerNote && <p className="text-xs text-gray-400 mt-1">{footerNote}</p>}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default InvoicePreviewModal;
