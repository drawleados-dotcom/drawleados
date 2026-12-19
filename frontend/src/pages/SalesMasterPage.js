/**
 * Sales Master — a LAPS performance tracker (Lead -> Appointment -> Proposal
 * -> Sales) with Day / Week (Mon–Sun) / Month views. Numbers are auto-filled
 * from the CRM via /api/leads-v2/overview-series (one call per visible range),
 * styled after the green "Performance Tracker" sheet.
 *
 * Sub-tabs: Overview (the LAPS grid) and record lists for Appointments /
 * Proposals / Sales — each listing the actual leads behind the LAPS counts
 * for the selected range, with status and a full-detail popup.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import html2canvas from 'html2canvas';
import Layout from '../components/Layout';
import { useTheme } from '../contexts/ThemeContext';
import { Card } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Calendar as CalendarPicker } from '../components/ui/calendar';
import {
  Users, Calendar as CalendarIcon, FileText, Handshake,
  ChevronLeft, ChevronRight, Camera, Download, Loader2, TrendingUp,
  Phone, Briefcase, User, X, IndianRupee, LayoutGrid, Mail, MapPin,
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

  const [view, setView] = useState('week'); // 'day' | 'week' | 'month' | 'custom'
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const [customRange, setCustomRange] = useState({ from: undefined, to: undefined });
  const [showDatePopover, setShowDatePopover] = useState(false);
  const [series, setSeries] = useState({ days: [], totals: null });
  const [loading, setLoading] = useState(true);

  // Sub-tab: the LAPS grid ('overview') or a record list.
  const [tab, setTab] = useState('overview'); // 'overview' | 'appointment' | 'proposal' | 'sales'
  const [rows, setRows] = useState([]);        // lead rows (both pipelines) in range
  const [stages, setStages] = useState([]);    // combined stages, for status badges
  const [rowsLoading, setRowsLoading] = useState(false);
  const [detailLead, setDetailLead] = useState(null); // lead shown in the popup

  // The [from, to] window for the current view.
  const range = useMemo(() => {
    if (view === 'custom') {
      const from = customRange.from ? startOfDay(customRange.from) : startOfDay(anchor);
      const to = customRange.to ? endOfDay(customRange.to) : endOfDay(customRange.from || anchor);
      return { from, to };
    }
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
  }, [view, anchor, customRange]);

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

  // Combined stages (both pipelines) — for status badges. Loaded once.
  useEffect(() => {
    let alive = true;
    axios.get(`${API}/api/leads-v2/stages`, { headers, params: { pipeline: 'all' } })
      .then((res) => { if (alive) setStages(res.data || []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [headers]);

  // Lead rows in the current range (both pipelines) — only fetched when a
  // record tab is open, and refreshed when the range changes.
  const loadRows = useCallback(async () => {
    setRowsLoading(true);
    try {
      const res = await axios.get(`${API}/api/leads-v2/leads`, {
        headers, params: { pipeline: 'all', date_from: range.from.toISOString(), date_to: range.to.toISOString() },
      });
      setRows(res.data || []);
    } catch (e) {
      toast.error('Could not load records');
      setRows([]);
    } finally {
      setRowsLoading(false);
    }
  }, [headers, range]);

  useEffect(() => {
    if (tab !== 'overview') loadRows();
  }, [tab, loadRows]);

  // Stage helpers for status badges.
  const stageById = useMemo(() => {
    const m = new Map();
    stages.forEach((s) => m.set(s.stage_id, s));
    return m;
  }, [stages]);
  const invoiceStageId = useMemo(
    () => stages.find((s) => /invoice.?rais/i.test(s.name || ''))?.stage_id || null, [stages]);
  const proposalSentStageId = useMemo(
    () => stages.find((s) => /proposal.?sent/i.test(s.name || ''))?.stage_id || null, [stages]);
  // Deal Closed is the terminal "won" signal — the primary sale, alongside
  // legacy Invoice Raise closes.
  const dealClosedStageId = useMemo(
    () => stages.find((s) => /^deal closed$/i.test((s.name || '').trim()))?.stage_id || null, [stages]);

  // The record list for the active record tab, by the same funnel signals as
  // the LAPS counts, newest first.
  const records = useMemo(() => {
    if (tab === 'appointment') return rows.filter((l) => l.appointment_at);
    if (tab === 'proposal') return rows.filter((l) => l.quotation_id || (proposalSentStageId && l.stage_id === proposalSentStageId));
    if (tab === 'sales') return rows.filter((l) => (dealClosedStageId && l.stage_id === dealClosedStageId) || (invoiceStageId && l.stage_id === invoiceStageId));
    return [];
  }, [tab, rows, proposalSentStageId, invoiceStageId, dealClosedStageId]);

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

  const totals = series.totals || { leads: 0, appointment: 0, proposal_shared: 0, sales: 0, sales_value: 0, advance_value: 0 };
  const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

  // Header label for the current range.
  const rangeLabel = useMemo(() => {
    const fmt = (d) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    if (view === 'custom') {
      if (!customRange.from) return 'Pick a date range';
      return customRange.to && +customRange.to !== +customRange.from
        ? `${fmt(customRange.from)} – ${fmt(customRange.to)}`
        : fmt(customRange.from);
    }
    if (view === 'day') {
      return anchor.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' });
    }
    if (view === 'month') return `${MONTHS[anchor.getMonth()]} ${anchor.getFullYear()}`;
    const from = weekDays[0], to = weekDays[6];
    const sameMonth = from.getMonth() === to.getMonth();
    const l = from.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    const r = to.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    return sameMonth ? `${from.getDate()} – ${r}` : `${l} – ${r}`;
  }, [view, anchor, weekDays, customRange]);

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

  // Accent palette — matches the rest of the product (indigo / neutral).
  // (Kept the GREEN_* names to limit churn; values are now indigo.)
  const GREEN = '#6366f1';          // primary accent
  const GREEN_DARK = isDark ? '#a5b4fc' : '#4f46e5'; // readable accent text per theme
  const GREEN_SOFT = isDark ? 'rgba(99,102,241,0.16)' : '#eef2ff';
  const GREEN_SOFT2 = isDark ? 'rgba(99,102,241,0.26)' : '#e0e7ff';
  const tileBg = isDark ? '#18181b' : '#ffffff'; // card/tile surface per theme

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
            {/* View toggle (Day / Week / Month) + Custom — on every tab */}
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
              <Popover open={showDatePopover} onOpenChange={setShowDatePopover}>
                <PopoverTrigger asChild>
                  <button
                    data-testid="sales-master-view-custom"
                    className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                      view === 'custom' ? 'text-white' : textSecondary
                    }`}
                    style={view === 'custom' ? { backgroundColor: GREEN } : {}}
                  >
                    Custom
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="end">
                  <CalendarPicker
                    mode="range"
                    numberOfMonths={1}
                    selected={customRange}
                    onSelect={(r) => { setCustomRange(r || { from: undefined, to: undefined }); setView('custom'); }}
                    initialFocus
                  />
                  <div className="flex items-center justify-end gap-1 p-2 border-t">
                    <Button size="sm" variant="ghost"
                      onClick={() => { setCustomRange({ from: undefined, to: undefined }); setView('week'); setShowDatePopover(false); }}>
                      Clear
                    </Button>
                    <Button size="sm" style={{ backgroundColor: GREEN }} className="text-white"
                      onClick={() => setShowDatePopover(false)}>
                      Apply
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
            {/* Copy / download — Overview only */}
            {tab === 'overview' && (
              <>
                <Button variant="outline" size="sm" disabled={capturing} onClick={handleCopy}
                  className="gap-1.5" data-testid="sales-master-copy">
                  {capturing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
                  <span className="hidden sm:inline">Copy</span>
                </Button>
                <Button variant="outline" size="sm" disabled={capturing} onClick={handleDownload}
                  className="h-8 w-8 p-0" title="Download image" data-testid="sales-master-download">
                  <Download className="h-4 w-4" />
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Sub-tabs: Overview (LAPS grid) + record lists */}
        <div className="flex items-center gap-2 mb-4 overflow-x-auto no-scrollbar" data-testid="sales-master-tabs">
          {[
            { key: 'overview', label: 'Overview', Icon: LayoutGrid },
            { key: 'appointment', label: 'Appointments', Icon: CalendarIcon, n: totals.appointment },
            { key: 'proposal', label: 'Proposals', Icon: FileText, n: totals.proposal_shared },
            { key: 'sales', label: 'Sales', Icon: Handshake, n: totals.sales },
          ].map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              data-testid={`sales-master-tab-${t.key}`}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors border ${
                tab === t.key ? 'text-white border-transparent' : `${bgSecondary} ${textSecondary} border-transparent`
              }`}
              style={tab === t.key ? { backgroundColor: GREEN } : {}}
            >
              <t.Icon className="h-4 w-4" />
              {t.label}
              {t.key !== 'overview' && (
                <span className={`text-[11px] font-bold px-1.5 rounded-full ${tab === t.key ? 'bg-white/25' : ''}`}
                  style={tab === t.key ? {} : { background: GREEN_SOFT, color: GREEN_DARK }}>
                  {t.n ?? 0}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Range navigator — prev/next step the Day/Week/Month window; hidden
            for a Custom range (which is set in the picker). */}
        <div className="flex items-center justify-between gap-2 mb-4" data-capture-hide>
          <Button variant="ghost" size="sm" onClick={() => stepAnchor(-1)} disabled={view === 'custom'}
            className={view === 'custom' ? 'opacity-0 pointer-events-none' : ''} data-testid="sales-master-prev">
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <div className="flex items-center gap-2">
            <span className={`text-base font-semibold ${textPrimary}`}>{rangeLabel}</span>
            <Button variant="outline" size="sm" onClick={() => { setView('week'); goToday(); }} className="text-xs">Today</Button>
          </div>
          <Button variant="ghost" size="sm" onClick={() => stepAnchor(1)} disabled={view === 'custom'}
            className={view === 'custom' ? 'opacity-0 pointer-events-none' : ''} data-testid="sales-master-next">
            <ChevronRight className="h-5 w-5" />
          </Button>
        </div>

        {tab !== 'overview' ? (
          <RecordList
            tab={tab} records={records} loading={rowsLoading}
            stageById={stageById} onOpen={setDetailLead} money={money}
            textPrimary={textPrimary} textSecondary={textSecondary}
            bgCard={bgCard} isDark={isDark}
            GREEN={GREEN} GREEN_DARK={GREEN_DARK} GREEN_SOFT={GREEN_SOFT}
          />
        ) : (
        /* The tracker sheet */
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
            <div className="px-4 py-2 rounded-lg font-bold text-sm" style={{ background: tileBg, color: GREEN_DARK, border: `2px solid ${GREEN}` }}>
              {loading ? 'Loading…' : rangeLabel}
            </div>
          </div>

          {loading ? (
            <div className={`text-center py-16 ${textSecondary}`}>Loading tracker…</div>
          ) : view === 'week' ? (
            <WeekGrid
              weekDays={weekDays} cell={cell} totals={totals}
              GREEN={GREEN} GREEN_DARK={GREEN_DARK} GREEN_SOFT={GREEN_SOFT} GREEN_SOFT2={GREEN_SOFT2} tileBg={tileBg}
            />
          ) : view === 'month' ? (
            <MonthGrid
              anchor={anchor} byDate={byDate}
              GREEN={GREEN} GREEN_DARK={GREEN_DARK} GREEN_SOFT={GREEN_SOFT}
            />
          ) : view === 'custom' ? (
            <div className={`text-center py-10 text-sm ${textSecondary}`}>
              Totals for {rangeLabel} are shown below.
            </div>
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
              { label: 'Total Sales', value: totals.sales, sub: money(totals.sales_value), sub2: `Collected ${money(totals.advance_value)}`, Icon: Handshake },
            ].map((t) => (
              <div key={t.label} className="rounded-lg border px-3 py-2 flex items-center gap-2"
                style={{ borderColor: GREEN, background: tileBg }}>
                <t.Icon className="h-5 w-5 shrink-0" style={{ color: GREEN }} />
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold truncate" style={{ color: GREEN_DARK }}>{t.label}</p>
                  <p className="text-xl font-extrabold leading-tight" style={{ color: GREEN_DARK }}>
                    {t.value}{t.sub && <span className="text-[11px] font-semibold ml-1">{t.sub}</span>}
                  </p>
                  {t.sub2 && <p className="text-[10px] font-medium truncate" style={{ color: GREEN }}>{t.sub2}</p>}
                </div>
              </div>
            ))}
          </div>
        </Card>
        )}

        <p className={`text-xs ${textSecondary} mt-3`}>
          Figures are pulled live from your leads. A lead counts on the day it came in (its lead date),
          and flows into Appointment, Proposal and Sales as it progresses.
        </p>

        {/* Full-detail popup for a clicked record */}
        {detailLead && (
          <LeadDetailModal
            lead={detailLead} stageById={stageById} onClose={() => setDetailLead(null)}
            money={money} isDark={isDark} textPrimary={textPrimary} textSecondary={textSecondary}
            bgCard={bgCard} bgSecondary={bgSecondary} GREEN={GREEN}
          />
        )}
      </div>
    </Layout>
  );
}

/* ---------------- Week (Mon–Sun) grid — the template layout ---------------- */
function WeekGrid({ weekDays, cell, totals, GREEN, GREEN_DARK, GREEN_SOFT, GREEN_SOFT2, tileBg }) {
  const metricTotal = (key) => totals[key] || 0;
  // Solid indigo for the header band so white text is always legible,
  // regardless of light/dark theme.
  const HEADER = '#4f46e5';
  return (
    <div className="overflow-x-auto p-3 md:p-4">
      <table className="w-full border-separate" style={{ borderSpacing: '4px' }}>
        <thead>
          <tr>
            <th className="text-left px-3 py-2 rounded-lg text-white font-bold text-sm" style={{ background: HEADER, minWidth: 120 }}>
              Metric
            </th>
            {weekDays.map((d) => (
              <th key={ymd(d)} className="px-2 py-2 rounded-lg text-white font-bold text-xs text-center" style={{ background: GREEN }}>
                <div>{d.getDate()} {d.toLocaleDateString('en-GB', { month: 'short' })}</div>
                <div className="opacity-90 font-semibold">{DOW_SHORT[d.getDay()]}</div>
              </th>
            ))}
            <th className="px-2 py-2 rounded-lg text-white font-bold text-sm text-center" style={{ background: HEADER }}>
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
                  style={{ borderColor: GREEN, color: GREEN_DARK, background: tileBg }}>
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

/* ---------------- Record list (Appointments / Proposals / Sales) ---------- */
const TAB_TITLES = { appointment: 'Appointments', proposal: 'Proposals', sales: 'Sales' };
const initialsOf = (name) => {
  if (!name) return '?';
  const p = String(name).trim().split(/\s+/);
  return (p.length >= 2 ? p[0][0] + p[1][0] : name.slice(0, 2)).toUpperCase();
};
const fmtDate = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  if (isNaN(d)) return '—';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};
// The date most relevant to each tab's record.
const recordDate = (tab, lead) => {
  if (tab === 'appointment') return lead.appointment_at;
  // Sales land on their payment/collection date (what the LAPS filter buckets on).
  if (tab === 'sales') return lead.deal_payment_date || lead.updated_at || lead.date_of_lead || lead.created_at;
  return lead.updated_at || lead.date_of_lead || lead.created_at;
};
// Deal value for a sale: captured project amount, falling back to estimation
// for legacy Invoice Raise closes.
const dealValueOf = (lead) => Number(lead.deal_project_amount) || Number(lead.estimation) || 0;

function StatusBadge({ lead, stageById }) {
  const st = stageById.get(lead.stage_id);
  const color = st?.color || '#71717a';
  const name = st?.name || 'Unknown';
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium"
      style={{ background: `${color}1a`, color }}>
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
      {name}
    </span>
  );
}

function RecordList({ tab, records, loading, stageById, onOpen, money,
  textPrimary, textSecondary, bgCard, isDark, GREEN, GREEN_DARK, GREEN_SOFT }) {
  const title = TAB_TITLES[tab] || 'Records';
  const dateHead = tab === 'appointment' ? 'Appointment' : tab === 'sales' ? 'Sale Date' : 'Date';
  const rowHover = isDark ? 'hover:bg-[#27272a]' : 'hover:bg-gray-50';

  return (
    <Card className={`${bgCard} border overflow-hidden`}>
      <div className="px-4 py-3 flex items-center justify-between" style={{ background: GREEN_SOFT }}>
        <p className="text-sm font-bold" style={{ color: GREEN_DARK }}>{title}</p>
        <p className="text-xs font-semibold" style={{ color: GREEN_DARK }}>{records.length} in range</p>
      </div>

      {loading ? (
        <div className={`text-center py-16 ${textSecondary}`}>Loading records…</div>
      ) : records.length === 0 ? (
        <div className={`text-center py-16 ${textSecondary}`}>No {title.toLowerCase()} in this range</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className={`text-left ${textSecondary} border-b`}>
                <th className="px-4 py-2 font-medium">Lead</th>
                <th className="px-4 py-2 font-medium">Phone</th>
                <th className="px-4 py-2 font-medium">{dateHead}</th>
                <th className="px-4 py-2 font-medium">Owner</th>
                <th className="px-4 py-2 font-medium">Service</th>
                <th className="px-4 py-2 font-medium text-right">Value</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {records.map((l) => (
                <tr
                  key={l.lead_id}
                  onClick={() => onOpen(l)}
                  className={`border-b cursor-pointer ${rowHover}`}
                  data-testid={`sales-master-record-${l.lead_id}`}
                >
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="h-7 w-7 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0"
                        style={{ background: GREEN }}>{initialsOf(l.name)}</span>
                      <div className="min-w-0">
                        <p className={`font-medium truncate ${textPrimary}`}>{l.name || 'Unnamed'}</p>
                        {l.industry && <p className={`text-[11px] truncate ${textSecondary}`}>{l.industry}</p>}
                      </div>
                      {l.is_boss2026 && (
                        <span className="text-[9px] font-bold px-1 rounded bg-pink-100 text-pink-600 shrink-0">Boss2026</span>
                      )}
                    </div>
                  </td>
                  <td className={`px-4 py-2 ${textSecondary}`}>{l.phone || '—'}</td>
                  <td className={`px-4 py-2 ${textSecondary}`}>{fmtDate(recordDate(tab, l))}</td>
                  <td className={`px-4 py-2 ${textSecondary} truncate max-w-[140px]`}>{l.lead_owner_name || '—'}</td>
                  <td className={`px-4 py-2 ${textSecondary} truncate max-w-[140px]`}>{l.service || '—'}</td>
                  <td className={`px-4 py-2 text-right font-semibold ${textPrimary}`}>
                    {tab === 'sales' ? (
                      dealValueOf(l) ? (
                        <>
                          {money(dealValueOf(l))}
                          {Number(l.deal_advance_amount) > 0 && (
                            <span className="block text-[10px] font-medium" style={{ color: GREEN_DARK }}>
                              Adv {money(l.deal_advance_amount)}
                            </span>
                          )}
                        </>
                      ) : '—'
                    ) : (
                      Number(l.estimation) ? money(l.estimation) : '—'
                    )}
                  </td>
                  <td className="px-4 py-2"><StatusBadge lead={l} stageById={stageById} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/* ---------------- Full-detail popup for a record ---------------- */
function LeadDetailModal({ lead, stageById, onClose, money, isDark, textPrimary, textSecondary, bgCard, bgSecondary, GREEN }) {
  const field = (label, value, Icon) => (
    <div className="flex items-start gap-2">
      {Icon && <Icon className="h-4 w-4 mt-0.5 shrink-0" style={{ color: GREEN }} />}
      <div className="min-w-0">
        <p className={`text-[11px] uppercase tracking-wide ${textSecondary}`}>{label}</p>
        <p className={`text-sm font-medium break-words ${textPrimary}`}>{value || '—'}</p>
      </div>
    </div>
  );
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      onClick={onClose} data-testid="sales-master-detail-popup">
      <Card className={`${bgCard} border w-full max-w-lg max-h-[85vh] overflow-y-auto`} onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-4 flex items-center justify-between border-b" style={{ background: isDark ? undefined : '#f8faf8' }}>
          <div className="flex items-center gap-3 min-w-0">
            <span className="h-10 w-10 rounded-full flex items-center justify-center text-sm font-bold text-white shrink-0"
              style={{ background: GREEN }}>{initialsOf(lead.name)}</span>
            <div className="min-w-0">
              <p className={`text-lg font-bold truncate ${textPrimary}`}>{lead.name || 'Unnamed'}</p>
              <div className="mt-0.5"><StatusBadge lead={lead} stageById={stageById} /></div>
            </div>
          </div>
          <button onClick={onClose} className={`p-1 rounded hover:${bgSecondary}`} data-testid="sales-master-detail-close">
            <X className={`h-5 w-5 ${textSecondary}`} />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {field('Phone', lead.phone, Phone)}
          {field('Email', lead.email, Mail)}
          {field('Lead Owner', lead.lead_owner_name, User)}
          {field('Service', lead.service, Briefcase)}
          {field('Industry', lead.industry, LayoutGrid)}
          {field('Location', lead.location, MapPin)}
          {field('Source', lead.source, TrendingUp)}
          {field('Appointment', lead.appointment_at ? fmtDate(lead.appointment_at) : null, CalendarIcon)}
          {field('Follow-up', lead.followup_at ? fmtDate(lead.followup_at) : null, CalendarIcon)}
          {field('Value', Number(lead.estimation) ? money(lead.estimation) : null, IndianRupee)}
          {field('Lead Date', fmtDate(lead.date_of_lead || lead.created_at), CalendarIcon)}
          {lead.is_boss2026 && field('Registered Host', lead.registered_host_no ? `${lead.registered_host_no} - ${lead.registered_host}` : lead.registered_host, Users)}
        </div>

        {/* Deal Closed payment details — shown once a deal has been closed. */}
        {(Number(lead.deal_project_amount) > 0 || lead.deal_payment_date) && (
          <div className="px-5 pb-4">
            <div className="rounded-lg border p-4" style={{ borderColor: GREEN, background: `${GREEN}14` }}>
              <p className="text-xs font-bold mb-3 flex items-center gap-1.5" style={{ color: GREEN }}>
                <IndianRupee className="h-3.5 w-3.5" /> Deal Closed
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {field('Project Amount', Number(lead.deal_project_amount) ? money(lead.deal_project_amount) : null, IndianRupee)}
                {field('Advance Collected', Number(lead.deal_advance_amount) ? money(lead.deal_advance_amount) : null, IndianRupee)}
                {field('Payment Date', lead.deal_payment_date ? fmtDate(lead.deal_payment_date) : null, CalendarIcon)}
                {field('1st Payment Date', lead.deal_first_payment_date ? fmtDate(lead.deal_first_payment_date) : null, CalendarIcon)}
                {field('Payer', lead.deal_payer_name, User)}
              </div>
              {lead.deal_record && (
                <div className="mt-3">
                  <p className={`text-[11px] uppercase tracking-wide ${textSecondary} mb-1`}>Record</p>
                  <p className={`text-sm whitespace-pre-wrap ${textPrimary}`}>{lead.deal_record}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {lead.remarks && (
          <div className="px-5 pb-5">
            <p className={`text-[11px] uppercase tracking-wide ${textSecondary} mb-1`}>Remarks</p>
            <p className={`text-sm whitespace-pre-wrap ${textPrimary}`}>{lead.remarks}</p>
          </div>
        )}
      </Card>
    </div>
  );
}
