import React, { useEffect, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { toast } from 'sonner';
import { CreditCard, Download, Loader2 } from 'lucide-react';
import PayslipViewDialog from './PayslipViewDialog';
import { payslipFigures, fmtSalaryDate, money } from './payslipPdf';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// Employees see a payslip once it is approved (never drafts or ones under review).
const RELEASED = ['generated', 'paid', 'partially_paid', 'acknowledged', 'pending_finance'];

/** The signed-in employee's own payslips: view, print and download only. */
export default function MyPayslips({ user = {}, profile = {}, bgCard, textPrimary, textSecondary, borderColor }) {
  const [payslips, setPayslips] = useState(null);     // null = loading
  const [viewing, setViewing] = useState(null);

  useEffect(() => {
    api.get('/hr/payslips')
      .then((res) => setPayslips((res.data || []).filter((p) => RELEASED.includes(p.status))))
      .catch(() => { setPayslips([]); toast.error('Could not load your payslips'); });
  }, []);

  return (
    <Card className={`${bgCard} border ${borderColor}`} data-testid="my-payslips">
      <CardHeader>
        <CardTitle className={textPrimary}>My Payslips</CardTitle>
        <p className={`text-sm ${textSecondary}`}>View and download your approved payslips.</p>
      </CardHeader>
      <CardContent>
        {payslips === null ? (
          <div className={`py-10 text-center ${textSecondary}`}><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Loading…</div>
        ) : payslips.length === 0 ? (
          <div className={`py-10 text-center ${textSecondary}`}>
            <CreditCard className="h-10 w-10 mx-auto mb-2 opacity-40" />
            No payslips yet. They appear here once HR releases them.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className={`text-xs uppercase ${textSecondary} border-b ${borderColor}`}>
                  <th className="px-3 py-2 text-left font-medium">Month</th>
                  <th className="px-3 py-2 text-left font-medium">Payslip ID</th>
                  <th className="px-3 py-2 text-left font-medium">Salary date</th>
                  <th className="px-3 py-2 text-right font-medium">Net pay</th>
                  <th className="px-3 py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {payslips.map((p) => (
                  <tr key={p.payslip_id} className={`border-b ${borderColor} last:border-0`}>
                    <td className={`px-3 py-3 font-medium ${textPrimary}`}>{MONTH_NAMES[(p.month || 1) - 1]} {p.year}</td>
                    <td className={`px-3 py-3 font-mono text-xs ${textSecondary}`}>{p.payslip_code || '—'}</td>
                    <td className={`px-3 py-3 ${textSecondary}`}>{fmtSalaryDate(p.salary_date)}</td>
                    <td className="px-3 py-3 text-right font-semibold text-[#10b981]">₹{money(payslipFigures(p).net)}</td>
                    <td className="px-3 py-3 text-right">
                      <Button size="sm" variant="outline" onClick={() => setViewing(p)} data-testid={`my-payslip-view-${p.payslip_id}`}>
                        <Download className="h-4 w-4 mr-1" /> View / Download
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
      {viewing && (
        <PayslipViewDialog
          readOnly
          payslip={viewing}
          employee={{ name: user.name, email: user.email, department: profile?.department, employee_id: profile?.employee_id, designation: profile?.designation }}
          onClose={() => setViewing(null)}
          onChanged={(u) => setPayslips((list) => (list || []).map((x) => (x.payslip_id === u.payslip_id ? u : x)))}
        />
      )}
    </Card>
  );
}
