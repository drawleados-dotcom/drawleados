import React, { useEffect, useRef, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { toast } from 'sonner';
import { FileText, Download, Printer, Loader2 } from 'lucide-react';
import { buildLeadsReportPdf, leadsReportFileName, buildLeadsListPdf, leadsListFileName } from './leadsReportPdf';

// Letterhead (address, email, phone, logo, colours) — same source as the
// payslip / offer letters, so the report matches them.
let settingsCache = null;
const useLetterhead = () => {
  const [s, setS] = useState(settingsCache);
  useEffect(() => {
    if (settingsCache) return;
    api.get('/recruitment/letterhead')
      .then((r) => { settingsCache = r.data; setS(r.data); })
      .catch(() => setS({ company_name: 'Drawlead' }));
  }, []);
  return s;
};

/**
 * Preview + download the leads report PDF (A4 portrait, payslip theme).
 * `report` is the already-assembled data (reportedBy, filters, dateLabel,
 * stages, total) collected from the Leads page's current filters.
 */
export default function LeadsReportDialog({ report, onClose }) {
  const settings = useLetterhead();
  const [pdfUrl, setPdfUrl] = useState(null);
  const [pdfError, setPdfError] = useState(false);
  const [busy, setBusy] = useState(false);
  const pdfRef = useRef(null);
  const frameRef = useRef(null);

  // 'list' = one row per lead (paginated), else the summary report.
  const isList = report?.kind === 'list';
  const build = (r, s) => (isList ? buildLeadsListPdf(r, s) : buildLeadsReportPdf(r, s));
  const fileName = (r) => (isList ? leadsListFileName(r) : leadsReportFileName(r));
  const title = isList ? 'Leads List Report' : 'Leads Report';

  useEffect(() => {
    if (!report || !settings) return undefined;
    let alive = true;
    (async () => {
      try {
        const pdf = await build(report, settings);
        if (!alive) return;
        pdfRef.current = pdf;
        const url = URL.createObjectURL(pdf.output('blob'));
        setPdfUrl((old) => { if (old) URL.revokeObjectURL(old); return url; });
        setPdfError(false);
      } catch (e) {
        console.error(e);
        if (alive) setPdfError(true);
      }
    })();
    return () => { alive = false; };
  }, [report, settings]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { setPdfUrl((old) => { if (old) URL.revokeObjectURL(old); return null; }); }, []);

  const download = async () => {
    setBusy(true);
    try {
      const pdf = pdfRef.current || await build(report, settings);
      pdf.save(fileName(report));
      toast.success('Report downloaded');
    } catch (e) {
      console.error(e);
      toast.error('Could not create the PDF — please try again');
    } finally {
      setBusy(false);
    }
  };
  const print = () => {
    try {
      frameRef.current.contentWindow.focus();
      frameRef.current.contentWindow.print();
    } catch {
      if (pdfUrl) window.open(pdfUrl, '_blank', 'noopener');
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-[820px] w-[96vw] max-h-[96vh] overflow-y-auto" data-testid="leads-report-modal">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-[#32b46f]" />
            {title}
          </DialogTitle>
        </DialogHeader>

        <div className="rounded-lg bg-gray-200 dark:bg-[#09090b] p-2">
          {pdfUrl ? (
            <iframe
              ref={frameRef}
              title="Leads Report PDF"
              src={`${pdfUrl}#toolbar=0&navpanes=0&view=FitH`}
              className="w-full rounded bg-white"
              style={{ aspectRatio: '210 / 297', maxHeight: '78vh', border: 0 }}
              data-testid="leads-report-pdf-preview"
            />
          ) : (
            <div className="h-64 flex items-center justify-center text-sm text-gray-500">
              {pdfError
                ? 'Could not build the report PDF — please refresh and try again.'
                : <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Preparing report…</>}
            </div>
          )}
        </div>

        <DialogFooter className="mt-2 flex-wrap gap-2 sm:justify-start">
          <Button onClick={download} disabled={!pdfUrl || busy} data-testid="leads-report-download" className="gap-2">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download PDF
          </Button>
          <Button onClick={print} disabled={!pdfUrl} variant="outline" className="gap-2" data-testid="leads-report-print">
            <Printer className="h-4 w-4" /> Print
          </Button>
          <Button onClick={onClose} variant="ghost">Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
