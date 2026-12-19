/**
 * Sales Master — a LAPS performance tracker (Lead -> Appointment -> Proposal
 * -> Sales) with Day / Week (Mon–Sun) / Month views. Numbers are auto-filled
 * from the CRM via /api/leads-v2/overview-series (one call per visible range),
 * styled after the green "Performance Tracker" sheet. Read-only.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import html2canvas from 'html2canvas';
import Layout from '../components/Layout';
import { useTheme } from '../contexts/ThemeContext';
import { Card } from '../components/ui/card';
import { Button } from '../components/ui/button';
import {
  Users, Calendar as CalendarIcon, FileText, Handshake,
  ChevronLeft, ChevronRight, Camera, Download, Loader2, TrendingUp,
} from 'lucide-react';
import axios from 'axios';
import { toast } from 'sonner';

const API = process.env.REACT_APP_BACKEND_URL;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// LAPS rows, in funnel order, with the icon + the series field each maps to.
const METRICS = [
  { key: 'leads', label: 'Lead', Icon: Users },
  { key: 'appointment', label: 'Appointment', Icon: CalendarIcon },
  { key: 'proposal_shared', label: 'Proposal', Icon: FileText },
  { key: 'sales', label: 'Sales', Icon: Handshake },
];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const endOfDay = (d) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };

// Monday that starts the Mon–Sun week containing `d`.
const mondayOf = (d) => {
  const x = startOfDay(d);
  const day = x.getDay(); // 0=Sun..6=Sat
  const back = day === 0 ? 6 : day - 1; // Sunday → 6 days back to Monday
  x.setDate(x.getDate() - back);
  return x;
};

export default function SalesMasterPage() {
  const { isDark } = useTheme();
  const token = localStorage.getItem('session_token');
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);

  const [view, setView] = useState('week'); // 'day' | 'week' | 'month'
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const [series, setSeries] = useState({ days: [], totals: null });
  const [loading, setLoading] = useState(true);

  // The [from, to] window for the current view.
  const range = useMemo(() => {
    if (view === 'day') return { from: startOfDay(anchor), to: endOfDay(anchor) };
    if (view === 'month') {
      const from = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
      const to = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
      return { from: startOfDay(from), to: endOfDay(to) };
    }
    const from = mondayOf(anchor);
    const to = new Date(from);
    to.setDate(from.getDate() + 6);
    return { from: startOfDay(from), to: endOfDay(to) };
  }, [view, anchor]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${API}/api/leads-v2/overview-series`, {
        headers, params: { date_from: range.from.toISOString(), date_to: range.to.toISOString() },
      });
      setSeries(res.data || { days: [], totals: null });
    } catch (e) {
      toast.error('Could not load Sales Master data');
      setSeries({ days: [], totals: null });
    } finally {
      setLoading(false);
    }
  }, [headers, range]);

  useEffect(() => { load(); }, [load]);

  // Quick lookup: "YYYY-MM-DD" -> that day's counts.
  const byDate = useMemo(() => {
    const m = new Map();
    (series.days || []).forEach((d) => m.set(d.date, d));
    return m;
  }, [series]);

  const stepAnchor = (delta) => {
    const d = new Date(anchor);
    if (view === 'day') d.setDate(d.getDate() + delta);
    else if (view === 'week') d.setDate(d.getDate() + delta * 7);
    else d.setMonth(d.getMonth() + delta);
    setAnchor(startOfDay(d));
  };

  const goToday = () => setAnchor(startOfDay(new Date()));

  // The columns for the week grid (7 Mon–Sun days).
  const weekDays = useMemo(() => {
    const from = mondayOf(anchor);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(from);
      d.setDate(from.getDate() + i);
      return d;
    });
  }, [anchor]);

  const totals = series.totals || { leads: 0, appointment: 0, proposal_shared: 0, sales: 0, sales_value: 0 };
  const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

  // Header label for the current range.
  const rangeLabel = useMemo(() => {
    if (view === 'day') {
      return anchor.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' });
    }
    if (view === 'month') return `${MONTHS[anchor.getMonth()]} ${anchor.getFullYear()}`;
    const from = weekDays[0], to = weekDays[6];
    const sameMonth = from.getMonth() === to.getMonth();
    const l = from.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    const r = to.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    return sameMonth ? `${from.getDate()} – ${r}` : `${l} – ${r}`;
  }, [view, anchor, weekDays]);

  // ---- image capture (copy / download), same approach as the Calendar page ----
  const sheetRef = useRef(null);
  const [capturing, setCapturing] = useState(false);
  const captureSheet = async () => {
    const el = sheetRef.current;
    if (!el) throw new Error('Not ready');
    return html2canvas(el, {
      scale: 2, useCORS: true,
      backgroundColor: isDark ? '#09090b' : '#ffffff',
      onclone: (doc) => doc.querySelectorAll('[data-capture-hide]').forEach((n) => { n.style.visibility = 'hidden'; }),
    });
  };
  const fileName = `sales-master-${view}-${ymd(range.from)}.png`;
  const handleCopy = async () => {
    setCapturing(true);
    try {
      const canvas = await captureSheet();
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      if (blob && navigator.clipboard && window.ClipboardItem) {
        try {
          await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
          toast.success('Tracker copied — paste it anywhere');
          return;
        } catch (_) { /* fall through to download */ }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = fileName; a.click();
      URL.revokeObjectURL(url);
      toast.success('Tracker image downloaded');
    } catch (_) {
      toast.error('Could not copy the tracker');
    } finally { setCapturing(false); }
  };
  const handleDownload = async () => {
    setCapturing(true);
    try {
      const canvas = await captureSheet();
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png'); a.download = fileName; a.click();
      toast.success('Tracker image downloaded');
    } catch (_) {
      toast.error('Could not download the tracker');
    } finally { setCapturing(false); }
  };

  // ----- theming -----
  const pageBg = isDark ? 'bg-[#09090b]' : 'bg-gray-50';
  const textPrimary = isDark ? 'text-[#fafafa]' : 'text-gray-900';
  const textSecondary = isDark ? 'text-[#a1a1aa]' : 'text-gray-500';
  const bgCard = isDark ? 'bg-[#18181b] border-[#27272a]' : 'bg-white border-gray-200';
  const bgSecondary = isDark ? 'bg-[#27272a]' : 'bg-gray-100';

  // Green palette (matches the template sheet).
  const GREEN = '#2f7d32';
  const GREEN_DARK = '#1f5c22';
  const GREEN_SOFT = isDark ? 'rgba(47,125,50,0.18)' : '#eaf4ea';
  const GREEN_SOFT2 = isDark ? 'rgba(47,125,50,0.28)' : '#dcecdc';

  const VIEWS = [
    { key: 'day', label: 'Day' },
    { key: 'week', label: 'Week (Mon–Sun)' },
    { key: 'month', label: 'Month' },
  ];

  // Build the cell value for a metric on a given date.
  const cell = (dateStr, metricKey) => {
    const d = byDate.get(dateStr);
    return d ? (d[metricKey] || 0) : 0;
  };

  return (
    <Layout>
      <div className={`min-h-screen ${pageBg} p-4 md:p-6`} data-testid="sales-master-page">
        {/* Title + view toggle + range nav */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-5">
          <div>
            <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
              <TrendingUp className="h-7 w-7" style={{ color: GREEN }} />
              <span style={{ color: GREEN }}>Sales Master</span>
            </h1>
            <p className={textSecondary}>LAPS Performance Tracker · Lead → Appointment → Proposal → Sales</p>
          </div>

          <div className="flex flex-wrap items-center gap-2" data-capture-hide>
            {/* View toggle */}
            <div className={`inline-flex rounded-lg p-0.5 ${bgSecondary}`}>
              {VIEWS.map((v) => (
                <button
                  key={v.key}
                  onClick={() => setView(v.key)}
                  data-testid={`sales-master-view-${v.key}`}
                  className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                    view === v.key ? 'text-white' : textSecondary
                  }`}
                  style={view === v.key ? { backgroundColor: GREEN } : {}}
                >
                  {v.label}
                </button>
              ))}
            </div>
            {/* Copy / download */}
            <Button variant="outline" size="sm" disabled={capturing} onClick={handleCopy}
              className="gap-1.5" data-testid="sales-master-copy">
              {capturing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
              <span className="hidden sm:inline">Copy</span>
            </Button>
            <Button variant="outline" size="sm" disabled={capturing} onClick={handleDownload}
              className="h-8 w-8 p-0" title="Download image" data-testid="sales-master-download">
              <Download className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Range navigator */}
        <div className="flex items-center justify-between gap-2 mb-4" data-capture-hide>
          <Button variant="ghost" size="sm" onClick={() => stepAnchor(-1)} data-testid="sales-master-prev">
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <div className="flex items-center gap-2">
            <span className={`text-base font-semibold ${textPrimary}`}>{rangeLabel}</span>
            <Button variant="outline" size="sm" onClick={goToday} className="text-xs">Today</Button>
          </div>
          <Button variant="ghost" size="sm" onClick={() => stepAnchor(1)} data-testid="sales-master-next">
            <ChevronRight className="h-5 w-5" />
          </Button>
        </div>

        {/* The tracker sheet */}
        <Card ref={sheetRef} className={`${bgCard} border overflow-hidden`}>
          {/* Sheet header band */}
          <div className="px-4 md:px-6 py-4 flex items-center justify-between flex-wrap gap-2"
            style={{ background: GREEN_SOFT }}>
            <div className="flex items-center gap-2">
              <TrendingUp className="h-6 w-6" style={{ color: GREEN }} />
              <div>
                <p className="text-lg font-extrabold leading-tight" style={{ color: GREEN_DARK }}>LAPS</p>
                <p className={`text-[11px] font-medium ${textSecondary}`}>Lead → Appointment → Proposal → Sales</p>
              </div>
            </div>
            <div className="px-4 py-2 rounded-lg font-bold text-sm" style={{ background: '#fff', color: GREEN_DARK, border: `2px solid ${GREEN}` }}>
              {loading ? 'Loading…' : rangeLabel}
            </div>
          </div>

          {loading ? (
            <div className={`text-center py-16 ${textSecondary}`}>Loading tracker…</div>
          ) : view === 'week' ? (
            <WeekGrid
              weekDays={weekDays} cell={cell} totals={totals}
              GREEN={GREEN} GREEN_DARK={GREEN_DARK} GREEN_SOFT={GREEN_SOFT} GREEN_SOFT2={GREEN_SOFT2}
            />
          ) : view === 'month' ? (
            <MonthGrid
              anchor={anchor} byDate={byDate}
              GREEN={GREEN} GREEN_DARK={GREEN_DARK} GREEN_SOFT={GREEN_SOFT}
            />
          ) : (
            <DayCard
              anchor={anchor} cell={cell} byDate={byDate}
              GREEN={GREEN} GREEN_DARK={GREEN_DARK} GREEN_SOFT={GREEN_SOFT}
              money={money}
            />
          )}

          {/* Weekly/period totals footer (shared across views) */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 p-3 md:p-4" style={{ background: GREEN_SOFT }}>
            {[
              { label: 'Total Leads', value: totals.leads, Icon: Users },
              { label: 'Total Appointments', value: totals.appointment, Icon: CalendarIcon },
              { label: 'Total Proposals', value: totals.proposal_shared, Icon: FileText },
              { label: 'Total Sales', value: totals.sales, sub: money(totals.sales_value), Icon: Handshake },
            ].map((t) => (
              <div key={t.label} className="rounded-lg bg-white border px-3 py-2 flex items-center gap-2"
                style={{ borderColor: GREEN }}>
                <t.Icon className="h-5 w-5 shrink-0" style={{ color: GREEN }} />
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold truncate" style={{ color: GREEN_DARK }}>{t.label}</p>
                  <p className="text-xl font-extrabold leading-tight" style={{ color: GREEN_DARK }}>
                    {t.value}{t.sub && <span className="text-[11px] font-semibold ml-1">{t.sub}</span>}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <p className={`text-xs ${textSecondary} mt-3`}>
          Figures are pulled live from your leads. A lead counts on the day it came in (its lead date),
          and flows into Appointment, Proposal and Sales as it progresses.
        </p>
      </div>
    </Layout>
  );
}

/* ---------------- Week (Mon–Sun) grid — the template layout ---------------- */
function WeekGrid({ weekDays, cell, totals, GREEN, GREEN_DARK, GREEN_SOFT, GREEN_SOFT2 }) {
  const metricTotal = (key) => totals[key] || 0;
  return (
    <div className="overflow-x-auto p-3 md:p-4">
      <table className="w-full border-separate" style={{ borderSpacing: '4px' }}>
        <thead>
          <tr>
            <th className="text-left px-3 py-2 rounded-lg text-white font-bold text-sm" style={{ background: GREEN_DARK, minWidth: 120 }}>
              Metric
            </th>
            {weekDays.map((d) => (
              <th key={ymd(d)} className="px-2 py-2 rounded-lg text-white font-bold text-xs text-center" style={{ background: GREEN }}>
                <div>{d.getDate()} {d.toLocaleDateString('en-GB', { month: 'short' })}</div>
                <div className="opacity-90 font-semibold">{DOW_SHORT[d.getDay()]}</div>
              </th>
            ))}
            <th className="px-2 py-2 rounded-lg text-white font-bold text-sm text-center" style={{ background: GREEN_DARK }}>
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {METRICS.map((m) => (
            <tr key={m.key}>
              <td className="px-3 py-2 rounded-lg font-bold text-sm" style={{ background: GREEN_SOFT, color: GREEN_DARK }}>
                <span className="inline-flex items-center gap-2">
                  <m.Icon className="h-4 w-4" style={{ color: GREEN }} /> {m.label}
                </span>
              </td>
              {weekDays.map((d) => (
                <td key={ymd(d)} className="text-center font-bold text-base rounded-lg border-2 py-2"
                  style={{ borderColor: GREEN, color: GREEN_DARK, background: '#fff' }}>
                  {cell(ymd(d), m.key)}
                </td>
              ))}
              <td className="text-center font-extrabold text-base rounded-lg py-2" style={{ background: GREEN_SOFT2, color: GREEN_DARK }}>
                {metricTotal(m.key)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------- Month calendar view — LAPS per day ---------------- */
function MonthGrid({ anchor, byDate, GREEN, GREEN_DARK, GREEN_SOFT }) {
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  const firstDow = new Date(year, month, 1).getDay(); // 0=Sun
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  // Lead off on Monday to match the Mon–Sun week convention.
  const lead = (firstDow + 6) % 7; // blanks before day 1
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const dayData = (d) => byDate.get(`${year}-${pad(month + 1)}-${pad(d)}`) || { leads: 0, appointment: 0, proposal_shared: 0, sales: 0 };
  const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  return (
    <div className="p-3 md:p-4">
      <div className="grid grid-cols-7 gap-1 mb-1">
        {DOW.map((d) => (
          <div key={d} className="text-center text-xs font-bold py-1" style={{ color: GREEN_DARK }}>{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((d, i) => {
          if (!d) return <div key={`e${i}`} />;
          const dd = dayData(d);
          const any = dd.leads || dd.appointment || dd.proposal_shared || dd.sales;
          return (
            <div key={d} className="rounded-lg border p-1.5 min-h-[88px] flex flex-col"
              style={{ borderColor: GREEN, background: any ? GREEN_SOFT : 'transparent' }}>
              <div className="text-xs font-bold mb-1" style={{ color: GREEN_DARK }}>{d}</div>
              <div className="flex flex-col gap-0.5 text-[10px] font-semibold mt-auto" style={{ color: GREEN_DARK }}>
                <Row label="L" v={dd.leads} GREEN={GREEN} />
                <Row label="A" v={dd.appointment} GREEN={GREEN} />
                <Row label="P" v={dd.proposal_shared} GREEN={GREEN} />
                <Row label="S" v={dd.sales} GREEN={GREEN} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-3 mt-3 text-[11px] font-medium" style={{ color: GREEN_DARK }}>
        <span>L = Lead</span><span>A = Appointment</span><span>P = Proposal</span><span>S = Sales</span>
      </div>
    </div>
  );
}

function Row({ label, v, GREEN }) {
  return (
    <div className="flex items-center justify-between">
      <span className="opacity-70">{label}</span>
      <span style={{ color: v ? GREEN : 'inherit' }}>{v}</span>
    </div>
  );
}

/* ---------------- Single day view ---------------- */
function DayCard({ anchor, cell, byDate, GREEN, GREEN_DARK, GREEN_SOFT, money }) {
  const dateStr = ymd(anchor);
  const d = byDate.get(dateStr) || { leads: 0, appointment: 0, proposal_shared: 0, sales: 0, sales_value: 0 };
  return (
    <div className="p-4 md:p-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {METRICS.map((m) => (
          <div key={m.key} className="rounded-xl border-2 p-4 flex flex-col items-center justify-center text-center"
            style={{ borderColor: GREEN, background: GREEN_SOFT }}>
            <m.Icon className="h-7 w-7 mb-2" style={{ color: GREEN }} />
            <p className="text-sm font-semibold" style={{ color: GREEN_DARK }}>{m.label}</p>
            <p className="text-4xl font-extrabold mt-1" style={{ color: GREEN_DARK }}>{cell(dateStr, m.key)}</p>
            {m.key === 'sales' && (
              <p className="text-xs font-semibold mt-1" style={{ color: GREEN_DARK }}>{money(d.sales_value)}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
