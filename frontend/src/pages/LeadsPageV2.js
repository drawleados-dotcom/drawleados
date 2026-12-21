import React, { useState, useEffect, useCallback } from 'react';
import Layout from '../components/Layout';
import { useTheme } from '../contexts/ThemeContext';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Badge } from '../components/ui/badge';
import { Textarea } from '../components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Calendar as CalendarPicker } from '../components/ui/calendar';
import { toast } from 'sonner';
import axios from 'axios';
import SheetConnectModal from '../components/SheetConnectModal';
import LeadInvoiceRaiseModal from '../components/finance/LeadInvoiceRaiseModal';
import LeadQuotationModal from '../components/leads/LeadQuotationModal';
import ViewQuotationModal from '../components/leads/ViewQuotationModal';
import WebsiteIntegrationPanel from '../components/leads/WebsiteIntegrationPanel';
import Boss2026RoundRobinModal from '../components/leads/Boss2026RoundRobinModal';
import LeadsReportDialog from '../components/leads/LeadsReportDialog';
import { useAuth } from '../contexts/AuthContext';
import useAutoRefresh from '../hooks/useAutoRefresh';
import {
  Plus,
  Search,
  Filter,
  Users,
  Phone,
  Mail,
  Calendar,
  Edit2,
  Trash2,
  Eye,
  EyeOff,
  MoreHorizontal,
  Table2,
  LayoutGrid,
  Columns3,
  Settings,
  Link2,
  RefreshCw,
  FileSpreadsheet,
  X,
  ChevronDown,
  ChevronUp,
  GripVertical,
  ExternalLink,
  Clock,
  MessageSquare,
  ArrowUp,
  ArrowDown,
  Download,
  Upload,
  FileText,
  IndianRupee,
  Tag,
  History,
  PhoneMissed,
  Lock,
  Pin,
  PinOff,
} from 'lucide-react';

const API = process.env.REACT_APP_BACKEND_URL;

const STAGE_COLORS = [
  '#3b82f6', '#8b5cf6', '#f59e0b', '#ef4444', '#10b981', '#22c55e',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316'
];

// Sales pipeline stage grouping — Appointment/Discovery, Proposal, Invoice —
// by keyword match on stage name rather than exact names, since stage names
// get typo'd/edited over time (e.g. "appoinment", "follwup rnr" elsewhere).
// Shared by the Stage Summary Cards row and the Move to Stage buttons in the
// Edit Lead popup so both split into the same three lines.
const classifySalesStageGroup = (stage) => {
  // Synthetic quick-action cards (see stageCards/renderStageButton) carry a
  // fixed stage_id rather than a configurable name — match those directly
  // instead of by substring, which is what real stages get matched by below.
  if (stage.stage_id === '__apt_followup__' || stage.stage_id === '__apt_rnr__') return 'appointment';
  if (stage.stage_id === '__proposal_followup__' || stage.stage_id === '__proposal_rnr__') return 'proposal';
  if (stage.stage_id === '__invoice_followup__' || stage.stage_id === '__invoice_rnr__') return 'invoice';
  const n = (stage.name || '').toLowerCase().trim();
  if (n.includes('invoice')) return 'invoice';
  if (n.includes('proposal') || n.includes('quot')) return 'proposal';
  if (n.includes('appoint') || n.includes('discovery') || n.includes('requirement')) return 'appointment';
  return 'other';
};

// Red tag beside the name of a lead that came from the BOSS 2026 event
// registrations (Marketing > BNI Outreach > Campaigns > Boss2026). Stays on
// the lead whichever stage it moves to.
// "5 - Harish": the app.drawlead.com host who registered a Boss2026 lead.
// Main industry for filtering: "Manufacturing (Furniture manufacture)" -> "Manufacturing".
const industryGroup = (lead) => (lead?.industry || '').split(' (')[0].trim();

// Sources the user pinned to the top of the Source filter (per browser).
// A pinned source is also auto-applied when the Leads page first loads.
const PINNED_SOURCES_KEY = 'leads_pinned_sources';

const registeredHostLabel = (lead) => (lead?.registered_host
  ? (lead.registered_host_no ? `${lead.registered_host_no} - ${lead.registered_host}` : lead.registered_host)
  : '');

// True below Tailwind's `md` breakpoint (768px) — for the few things that
// can't be switched with CSS classes alone (e.g. calendar month count).
const useIsMobile = () => {
  const query = '(max-width: 767px)';
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener ? mq.addEventListener('change', onChange) : mq.addListener(onChange);
    return () => (mq.removeEventListener ? mq.removeEventListener('change', onChange) : mq.removeListener(onChange));
  }, []);
  return isMobile;
};

const Boss2026Tag = ({ lead }) => (lead?.is_boss2026 ? (
  <span
    className="flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none bg-red-500/15 text-red-500 border border-red-500/30"
    data-testid="boss2026-tag"
  >
    Boss2026
  </span>
) : null);

const TIMELINE_TYPE_META = {
  stage_change: { icon: Tag, color: 'text-blue-400' },
  rnr: { icon: PhoneMissed, color: 'text-red-400' },
  apt_followup: { icon: MessageSquare, color: 'text-blue-400' },
  apt_rnr: { icon: PhoneMissed, color: 'text-orange-400' },
  appointment: { icon: Calendar, color: 'text-purple-400' },
};

const LeadsPageV2 = () => {
  const { isDark } = useTheme();
  const token = localStorage.getItem('session_token');
  const headers = { Authorization: `Bearer ${token}` };

  // Data state
  const [leads, setLeads] = useState([]);
  const [stages, setStages] = useState([]);
  // Mini popup for stages that need a date+time — Appointment / Appointment
  // Reschedule / Followup / Prospect Followup. Stores the target stage and a
  // working date+time before commit.
  const [stageDateModal, setStageDateModal] = useState(null);
  const [stageDateValue, setStageDateValue] = useState('');
  const [stageTimeValue, setStageTimeValue] = useState('');
  const [stageDateSaving, setStageDateSaving] = useState(false);
  // Lost-reason popup — Pre-sales' Move to Stage -> Lost. Stores the target
  // Lost stage plus the reason type / "Other" custom text / summary being
  // filled in before commit.
  const [lostReasonModal, setLostReasonModal] = useState(null);
  const [lostReasonType, setLostReasonType] = useState('');
  const [lostReasonOther, setLostReasonOther] = useState('');
  const [lostSummary, setLostSummary] = useState('');
  const [lostReasonSaving, setLostReasonSaving] = useState(false);
  const [lostReasons, setLostReasons] = useState([]);
  const [filterLostReasonType, setFilterLostReasonType] = useState(null);
  // Deal Closed popup — Sales' Move to Stage -> Deal Closed (terminal green
  // stage). Captures the payment details that drive the LAPS / Sales Master
  // view: 1st payment date, total project amount, advance collected, the
  // payment/collection date (what the sales filter buckets on), payer name
  // and a free note. `dealClosedModal` holds the target stage while filling in.
  const [dealClosedModal, setDealClosedModal] = useState(null);
  const todayYmd = () => new Date().toISOString().slice(0, 10);
  const emptyDealForm = () => ({ first_payment_date: todayYmd(), project_amount: '', advance_amount: '', payment_date: todayYmd(), payer_name: '', record: '' });
  const [dealForm, setDealForm] = useState(emptyDealForm());
  const [dealSaving, setDealSaving] = useState(false);
  const [customFields, setCustomFields] = useState([]);
  const [stats, setStats] = useState({ total: 0, by_stage: {} });
  const [sheetsConfig, setSheetsConfig] = useState(null);
  // New: separate Prospect & Lead sheet configs
  const [prospectCfgs, setProspectCfgs] = useState([]);
  const [leadCfgs, setLeadCfgs] = useState([]);
  const [showProspectSheetModal, setShowProspectSheetModal] = useState(false);
  const [showLeadSheetModal, setShowLeadSheetModal] = useState(false);
  const { user: currentUser, isAdmin } = useAuth();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  // Dropdown data
  const [services, setServices] = useState([]);
  const [industries, setIndustries] = useState([]);
  const [sources, setSources] = useState([]);
  const [teamMembers, setTeamMembers] = useState([]);

  // UI state
  // If the user has pinned a source, open straight into the All Leads tab
  // (pipeline='all') so the auto-applied source filter spans every stage.
  const hasPinnedSourceOnLoad = (() => {
    try {
      const raw = localStorage.getItem(PINNED_SOURCES_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) && arr.length > 0;
    } catch { return false; }
  })();
  const [pipeline, setPipeline] = useState(hasPinnedSourceOnLoad ? 'all' : 'pre_sales'); // 'pre_sales' | 'sales' | 'all'
  // Overview is a separate top-level tab (shown instead of the Pre-sales/Sales
  // stage board), so it's tracked independently of `pipeline` rather than as a
  // third pipeline value — `pipeline` still only ever drives the leads/stages/
  // stats loaders below.
  const [showOverview, setShowOverview] = useState(false);
  // Website tab: API key that connects the website's lead forms (WebsiteIntegrationPanel).
  const [showWebsite, setShowWebsite] = useState(false);
  const [overviewRange, setOverviewRange] = useState('today'); // 'today' | 'yesterday' | 'week' | 'month'
  const [overviewData, setOverviewData] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewLeads, setOverviewLeads] = useState([]); // the lead rows behind the LAPS "Leads" count
  const [overviewStages, setOverviewStages] = useState([]); // pre_sales + sales stages combined, for the rows' Status badges
  const [viewMode, setViewMode] = useState('list'); // 'list' only
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStage, setFilterStage] = useState(null); // Filter by stage when clicking stats cards
  const [filterLeadOwner, setFilterLeadOwner] = useState(null); // Filter by lead owner
  const [filterService, setFilterService] = useState(null); // Filter by service
  const [filterHost, setFilterHost] = useState(null); // Boss2026 leads: registered host label ("5 - Harish")
  const [filterIndustry, setFilterIndustry] = useState(null); // main industry ("Construction")
  // Pinned sources (this browser) float to the top of the Source dropdown.
  // The first pinned source is also auto-applied on load (see below).
  const [pinnedSources, setPinnedSources] = useState(() => {
    try {
      const raw = localStorage.getItem(PINNED_SOURCES_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  });
  // On load, land on the first pinned source (if any) so the page opens
  // pre-filtered; otherwise All Sources.
  const [filterSource, setFilterSource] = useState(() => {
    try {
      const raw = localStorage.getItem(PINNED_SOURCES_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) && arr.length > 0 ? arr[0] : null;
    } catch { return null; }
  });
  const togglePinnedSource = (value) => {
    setPinnedSources((prev) => {
      const next = prev.includes(value) ? prev.filter((s) => s !== value) : [value, ...prev];
      try { localStorage.setItem(PINNED_SOURCES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };
  const [showRoundRobin, setShowRoundRobin] = useState(false);
  const [dateRange, setDateRange] = useState({ from: undefined, to: undefined }); // Default: All Time
  const [quickRangeKey, setQuickRangeKey] = useState(null); // 'today' | 'yesterday' | 'week' | 'month' | null — highlights the quick-filter pill matching the active dateRange
  const [showDatePopover, setShowDatePopover] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  // Mobile card quick actions: Status picker + Remarks popup
  const [quickStatusLead, setQuickStatusLead] = useState(null);
  const [quickRemarkLead, setQuickRemarkLead] = useState(null);
  const [quickRemarkText, setQuickRemarkText] = useState('');
  const [quickRemarkSaving, setQuickRemarkSaving] = useState(false);
  const isMobile = useIsMobile();
  const [showAddLeadModal, setShowAddLeadModal] = useState(false);
  const [showStagesModal, setShowStagesModal] = useState(false);
  const [showFieldsModal, setShowFieldsModal] = useState(false);
  const [showSheetsModal, setShowSheetsModal] = useState(false);
  // Leads report (A4-portrait PDF, payslip theme) — holds the assembled report
  // data while the preview/download dialog is open. `reportChooser` shows the
  // small "Summary vs Lead List" picker before building.
  const [reportData, setReportData] = useState(null);
  const [reportChooser, setReportChooser] = useState(false);
  const [selectedLead, setSelectedLead] = useState(null);
  const [editingLead, setEditingLead] = useState(null);

  // Invoice Raise (Sales → Finance) modal — opens when a lead is moved into the "Invoice Raise" stage
  const [invoiceRaiseLead, setInvoiceRaiseLead] = useState(null);

  // Quotation modal — opens when a lead is moved into a "Quotation" stage
  const [quotationLead, setQuotationLead] = useState(null);
  const [viewingQuotationId, setViewingQuotationId] = useState(null);
  const isQuotationStageName = (name) => /quot/i.test(name || '');

  // Add new service/industry modal state
  const [showAddServiceModal, setShowAddServiceModal] = useState(false);
  const [showAddIndustryModal, setShowAddIndustryModal] = useState(false);
  const [newServiceName, setNewServiceName] = useState('');
  const [newIndustryName, setNewIndustryName] = useState('');

  // Lead Sources — managed via a toolbar button (list + add + delete),
  // selected from the same list when creating/editing a lead.
  const [showSourcesModal, setShowSourcesModal] = useState(false);
  const [newSourceName, setNewSourceName] = useState('');
  
  // Import/Export state
  const [showImportModal, setShowImportModal] = useState(false);
  const [importData, setImportData] = useState([]);
  const [importTemplate, setImportTemplate] = useState(null);
  const [importing, setImporting] = useState(false);

  // Form state - comprehensive lead form
  const [leadForm, setLeadForm] = useState({
    // Basic Details
    name: '',
    email: '',
    phone: '',
    location: '',
    website: '',
    social_media: '',
    company_name: '',
    what_do_you_do: '',
    // Lead Details
    source: '',
    lead_owner: '',
    service: '',
    priority: 'Medium',
    lead_type: '',
    date_of_lead: new Date().toISOString().split('T')[0],
    industry: '',
    estimation: '',
    quotation_link: '',
    proposal_link: '',
    notes: '',
    stage_id: '',
    custom_fields: {},
  });

  const [newStageName, setNewStageName] = useState('');
  const [newStageColor, setNewStageColor] = useState('#3b82f6');
  const [newFieldName, setNewFieldName] = useState('');
  const [newFieldType, setNewFieldType] = useState('text');

  const [sheetId, setSheetId] = useState('');
  const [sheetName, setSheetName] = useState('Sheet1');

  // Follow-up modal state
  const [showFollowUpModal, setShowFollowUpModal] = useState(false);
  const [followUpLead, setFollowUpLead] = useState(null);
  const [followUpRemarks, setFollowUpRemarks] = useState('');

  // Appointments tab — reschedule form state
  const [showRescheduleForm, setShowRescheduleForm] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [rescheduling, setRescheduling] = useState(false);

  // Theme classes
  const bgCard = isDark ? 'bg-[#18181b]' : 'bg-white';
  const bgSecondary = isDark ? 'bg-[#27272a]' : 'bg-gray-100';
  const borderColor = isDark ? 'border-[#3f3f46]' : 'border-gray-200';
  const textPrimary = isDark ? 'text-[#fafafa]' : 'text-gray-900';
  const textSecondary = isDark ? 'text-[#a1a1aa]' : 'text-gray-500';

  // ============== DATA LOADING ==============

  const loadLeads = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/leads`, { headers, params: { pipeline }, timeout: 12000 });
      setLeads(res.data || []);
      return true;
    } catch (error) {
      console.error('Error loading leads:', error);
      return false;
    }
  }, [pipeline]);

  const loadStages = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/stages`, { headers, params: { pipeline }, timeout: 12000 });
      setStages(res.data || []);
      return true;
    } catch (error) {
      console.error('Error loading stages:', error);
      return false;
    }
  }, [pipeline]);

  const loadCustomFields = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/custom-fields`, { headers, timeout: 12000 });
      setCustomFields(res.data || []);
    } catch (error) {
      console.error('Error loading custom fields:', error);
    }
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/stats`, { headers, params: { pipeline }, timeout: 12000 });
      setStats(res.data || { total: 0, by_stage: {} });
    } catch (error) {
      console.error('Error loading stats:', error);
    }
  }, [pipeline]);

  // LAPS funnel window for the Overview tab. "This Week" matches the
  // Tue–Mon convention already used by the date-range picker below (and by
  // Finance's Week-Wise view), for consistency across the app.
  const getOverviewDateRange = (range) => {
    const now = new Date();
    const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
    const endOfDay = (d) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };
    if (range === 'yesterday') {
      const y = new Date(now);
      y.setDate(now.getDate() - 1);
      return { from: startOfDay(y), to: endOfDay(y) };
    }
    if (range === 'week') {
      const day = now.getDay(); // 0=Sun..6=Sat, Tue=2
      const back = day >= 2 ? day - 2 : day + 5;
      const from = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back));
      return { from, to: endOfDay(now) };
    }
    if (range === 'month') {
      return { from: startOfDay(new Date(now.getFullYear(), now.getMonth(), 1)), to: endOfDay(now) };
    }
    return { from: startOfDay(now), to: endOfDay(now) }; // 'today'
  };

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const { from, to } = getOverviewDateRange(overviewRange);
      const params = { date_from: from.toISOString(), date_to: to.toISOString() };
      const [summaryRes, leadsRes] = await Promise.all([
        axios.get(`${API}/api/leads-v2/overview`, { headers, params, timeout: 12000 }),
        // pipeline=all: the row list backing "Leads" spans both pipelines,
        // same as the count itself.
        axios.get(`${API}/api/leads-v2/leads`, { headers, params: { ...params, pipeline: 'all' }, timeout: 12000 }),
      ]);
      setOverviewData(summaryRes.data);
      setOverviewLeads(leadsRes.data || []);
    } catch (error) {
      toast.error('Failed to load overview');
    } finally {
      setOverviewLoading(false);
    }
  }, [overviewRange]);

  // Stages from both pipelines, so a lead's Status badge resolves correctly
  // regardless of which pipeline it currently lives in — fetched once per
  // Overview visit rather than on every date-range change.
  const loadOverviewStages = useCallback(async () => {
    try {
      const [preRes, salesRes] = await Promise.all([
        axios.get(`${API}/api/leads-v2/stages`, { headers, params: { pipeline: 'pre_sales' } }),
        axios.get(`${API}/api/leads-v2/stages`, { headers, params: { pipeline: 'sales' } }),
      ]);
      setOverviewStages([...(preRes.data || []), ...(salesRes.data || [])]);
    } catch (error) {
      console.error('Error loading overview stages:', error);
    }
  }, []);

  useEffect(() => {
    if (showOverview) loadOverview();
  }, [showOverview, overviewRange, loadOverview]);

  useEffect(() => {
    if (showOverview) loadOverviewStages();
  }, [showOverview, loadOverviewStages]);

  const loadSheetsConfig = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/google-sheets/config`, { headers, timeout: 12000 });
      setSheetsConfig(res.data || null);
    } catch (error) {
      console.error('Error loading sheets config:', error);
    }
    // Also load the new dual-sheet (Prospect/Lead) configs
    try {
      const res2 = await axios.get(`${API}/api/sheets/configs`, { headers, timeout: 12000 });
      setProspectCfgs(res2.data?.prospect || []);
      setLeadCfgs(res2.data?.lead || []);
    } catch (e) { /* ignore */ }
  }, []);

  const loadServices = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/services`, { headers, timeout: 12000 });
      setServices(res.data || []);
    } catch (error) {
      console.error('Error loading services:', error);
    }
  }, []);

  const loadIndustries = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/industries`, { headers, timeout: 12000 });
      setIndustries(res.data || []);
    } catch (error) {
      console.error('Error loading industries:', error);
    }
  }, []);

  const loadSources = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/sources`, { headers, timeout: 12000 });
      setSources(res.data || []);
    } catch (error) {
      console.error('Error loading sources:', error);
    }
  }, []);

  const loadTeamMembers = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/team-members`, { headers, timeout: 12000 });
      setTeamMembers(res.data || []);
    } catch (error) {
      console.error('Error loading team members:', error);
    }
  }, []);

  const loadLostReasons = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/lost-reasons`, { headers, timeout: 12000 });
      setLostReasons(res.data || []);
    } catch (error) {
      console.error('Error loading lost reasons:', error);
    }
  }, []);

  // Bounded timeout + a couple of quick auto-retries (mirrors ProjectsPanel's
  // loadProjects): axios has no default timeout, so a request landing during
  // a backend restart (e.g. a deploy in flight) previously hung "Loading..."
  // forever. Leads + Stages are the two resources the page can't function
  // without, so only their failure triggers a retry / the error state — the
  // other 6 are best-effort enrichment data. Hoisted out of the effect (with
  // a `cancelled` guard param) so the Retry button can call it directly too.
  const loadAllWithRetry = useCallback(async (isCancelled = () => false) => {
    setLoading(true);
    setLoadError(false);
    const attempts = 3;
    for (let i = 0; i < attempts; i++) {
      const [stagesOk, leadsOk] = await Promise.all([
        loadStages(),
        loadLeads(),
        loadCustomFields(),
        loadStats(),
        loadSheetsConfig(),
        loadServices(),
        loadIndustries(),
        loadSources(),
        loadTeamMembers(),
        loadLostReasons(),
      ]);
      if (isCancelled()) return;
      if (stagesOk && leadsOk) {
        setLoading(false);
        return;
      }
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2500));
    }
    if (!isCancelled()) {
      setLoading(false);
      setLoadError(true);
    }
  }, [loadStages, loadLeads, loadCustomFields, loadStats, loadSheetsConfig, loadServices, loadIndustries, loadSources, loadTeamMembers, loadLostReasons]);

  useEffect(() => {
    let cancelled = false;
    loadAllWithRetry(() => cancelled);
    return () => { cancelled = true; };
  }, [loadAllWithRetry]);

  // Background polling + focus refresh — keeps leads + stats live
  useAutoRefresh([loadLeads, loadStats]);

  // Manual Refresh — pulls new leads, stage moves made by teammates and
  // updated counts without reloading the page.
  const [refreshing, setRefreshing] = useState(false);
  const refreshAll = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const tasks = [loadStages(), loadLeads(), loadStats()];
      if (showOverview) tasks.push(loadOverview(), loadOverviewStages());
      const results = await Promise.all(tasks);
      if (results[0] === false || results[1] === false) toast.error("Couldn't refresh — check your connection");
      else { setLoadError(false); toast.success('Leads refreshed'); }
    } finally {
      setRefreshing(false);
    }
  };

  // Show OAuth callback results (success / error) returned via URL params
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('sheets_connected') === '1') {
      const t = params.get('sheet_type') || 'sheet';
      toast.success(`Google ${t === 'lead' ? 'Lead' : 'Prospect'} Sheet connected!`);
      window.history.replaceState({}, '', window.location.pathname);
    }
    const err = params.get('sheets_error');
    if (err) {
      const detail = params.get('detail') || '';
      const map = {
        invalid_state: 'OAuth session expired. Please click Connect and finish in the same browser.',
        missing_scopes: `Google Sheets permission missing: ${detail}. Please grant Sheets access.`,
        callback_failed: `Sheets connection failed: ${detail || 'unknown error'}`,
      };
      toast.error(map[err] || `Sheets error: ${err}`);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  // ============== LEAD ACTIONS ==============

  const createLead = async () => {
    if (!leadForm.name.trim()) {
      toast.error('Lead name is required');
      return;
    }
    try {
      const data = { ...leadForm, pipeline, estimation: Number(leadForm.estimation) || 0 };
      if (!data.stage_id && stages.length > 0) {
        data.stage_id = stages[0].stage_id;
      }
      await axios.post(`${API}/api/leads-v2/leads`, data, { headers });
      toast.success('Lead created');
      setShowAddLeadModal(false);
      resetLeadForm();
      loadLeads();
      loadStats();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to create lead');
    }
  };

  const updateLead = async () => {
    if (!editingLead) return;
    try {
      await axios.put(`${API}/api/leads-v2/leads/${editingLead.lead_id}`, leadForm, { headers });
      toast.success('Lead updated');
      setShowAddLeadModal(false);
      setEditingLead(null);
      resetLeadForm();
      loadLeads();
      loadStats();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update lead');
    }
  };

  const deleteLead = async (leadId) => {
    if (!window.confirm('Delete this lead?')) return;
    try {
      await axios.delete(`${API}/api/leads-v2/leads/${leadId}`, { headers });
      toast.success('Lead deleted');
      loadLeads();
      loadStats();
      if (showOverview) loadOverview();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to delete lead');
    }
  };

  const updateLeadStage = async (leadId, stageId) => {
    try {
      await axios.put(`${API}/api/leads-v2/leads/${leadId}/stage`, { stage_id: stageId }, { headers });
      // Detect transition to the special "Invoice Raise" stage by name and pop the billing-request modal.
      const stageName = (stages.find(s => s.stage_id === stageId)?.name || '').toLowerCase().trim();
      if (stageName === 'invoice raise' || stageName === 'invoice_raise' || stageName === 'invoiceraise') {
        const lead = leads.find(l => l.lead_id === leadId) || (editingLead && editingLead.lead_id === leadId ? editingLead : null);
        if (lead) setInvoiceRaiseLead(lead);
      }
      if (isQuotationStageName(stageName)) {
        const lead = leads.find(l => l.lead_id === leadId) || (editingLead && editingLead.lead_id === leadId ? editingLead : null);
        if (lead) setQuotationLead(lead);
      }
      loadLeads();
      loadStats();
      if (showOverview) loadOverview();
      return true;
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update lead stage');
      return false;
    }
  };

  // ---- Mobile card quick actions ----
  // Status: same rules as the edit form's Move to Stage buttons — Lost asks
  // for a reason, Appointment/Followup/RNR ask for a date & time (both via
  // the existing popups, which act on editingLead), Discovery Call is
  // Sales-only, everything else moves straight away.
  const quickMoveStage = (lead, stage) => {
    const n = (stage.name || '').toLowerCase().trim();
    const isCurrent = lead.stage_id === stage.stage_id;
    const needsAppointment = ['appoinment', 'appointment', 'appointment reshuedule', 'appointment reschedule', 'appointment rescheule'].includes(n);
    const needsFollowup = ['followup', 'follow-up', 'prospect followup', 'follow up'].includes(n);
    const needsRnr = ['rnr', 'followup rnr', 'follwup rnr'].includes(n);
    if (n === 'discovery call' && pipeline === 'pre_sales') {
      toast.error('Discovery Call can only be set from the Sales tab');
      return;
    }
    if (isCurrent && !needsRnr) { setQuickStatusLead(null); return; }
    if (n === 'lost' && pipeline === 'pre_sales') {
      setEditingLead(lead);
      setLostReasonType(''); setLostReasonOther(''); setLostSummary('');
      setQuickStatusLead(null);
      setLostReasonModal({ stage });
      return;
    }
    if (needsAppointment || needsFollowup || needsRnr) {
      const kind = needsAppointment ? 'appointment' : needsFollowup ? 'followup' : 'rnr';
      const ex = lead[`${kind}_at`] ? new Date(lead[`${kind}_at`]) : null;
      const valid = ex && !isNaN(ex);
      setEditingLead(lead);
      setStageDateValue((valid ? ex : new Date()).toISOString().slice(0, 10));
      setStageTimeValue(valid ? `${String(ex.getHours()).padStart(2, '0')}:${String(ex.getMinutes()).padStart(2, '0')}` : '10:00');
      setQuickStatusLead(null);
      setStageDateModal({ stage, kind });
      return;
    }
    setQuickStatusLead(null);
    updateLeadStage(lead.lead_id, stage.stage_id).then(ok => { if (ok) toast.success(`Moved to ${stage.name}`); });
  };

  const openQuickRemark = (lead) => {
    setQuickRemarkText('');
    setQuickRemarkLead(lead);
  };

  // Remarks are prepended to the lead's Remarks (notes) field with a date
  // stamp and author, so they show up in the lead view's Remarks box.
  const saveQuickRemark = async () => {
    const text = quickRemarkText.trim();
    if (!quickRemarkLead || !text) { toast.error('Enter a remark'); return; }
    setQuickRemarkSaving(true);
    try {
      const current = quickRemarkLead.notes || '';
      const stamp = new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      const entry = `[${stamp}${currentUser?.name ? ` · ${currentUser.name}` : ''}] ${text}`;
      const notes = current.trim() ? `${entry}\n${current}` : entry;
      await axios.put(`${API}/api/leads-v2/leads/${quickRemarkLead.lead_id}`, { notes }, { headers });
      toast.success('Remark added');
      setQuickRemarkLead(null);
      setQuickRemarkText('');
      loadLeads();
      if (showOverview) loadOverview();
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Failed to add remark');
    } finally {
      setQuickRemarkSaving(false);
    }
  };

  const rescheduleAppointment = async () => {
    if (!editingLead) return;
    if (!rescheduleDate || !rescheduleTime) {
      toast.error('Pick a date and time');
      return;
    }
    if (!rescheduleReason.trim()) {
      toast.error('Please enter a reason for rescheduling');
      return;
    }
    setRescheduling(true);
    try {
      const appointment_at = new Date(`${rescheduleDate}T${rescheduleTime}`).toISOString();
      const res = await axios.post(
        `${API}/api/leads-v2/leads/${editingLead.lead_id}/appointments/reschedule`,
        { appointment_at, reason: rescheduleReason.trim() },
        { headers }
      );
      toast.success('Appointment rescheduled');
      setEditingLead(res.data);
      setShowRescheduleForm(false);
      setRescheduleDate('');
      setRescheduleTime('');
      setRescheduleReason('');
      loadLeads();
      loadStats();
    } catch (error) {
      toast.error('Failed to reschedule appointment');
    } finally {
      setRescheduling(false);
    }
  };

  const resetLeadForm = () => {
    setLeadForm({
      // Basic Details
      name: '',
      email: '',
      phone: '',
      location: '',
      website: '',
      social_media: '',
      company_name: '',
      what_do_you_do: '',
      // Lead Details
      source: '',
      lead_owner: currentUser?.user_id || '',
      service: '',
      priority: 'Medium',
      lead_type: '',
      date_of_lead: new Date().toISOString().split('T')[0],
      industry: '',
      estimation: '',
      quotation_link: '',
      proposal_link: '',
      notes: '',
      stage_id: stages.length > 0 ? stages[0].stage_id : '',
      custom_fields: {},
    });
  };

  const openEditLead = (lead) => {
    setEditingLead(lead);
    setLeadForm({
      // Basic Details
      name: lead.name || '',
      email: lead.email || '',
      phone: lead.phone || '',
      location: lead.location || '',
      website: lead.website || '',
      social_media: lead.social_media || '',
      company_name: lead.company_name || '',
      what_do_you_do: lead.what_do_you_do || '',
      // Lead Details
      source: lead.source || '',
      lead_owner: lead.lead_owner || '',
      service: lead.service || '',
      priority: lead.priority || 'Medium',
      lead_type: lead.lead_type || '',
      date_of_lead: lead.date_of_lead || new Date().toISOString().split('T')[0],
      industry: lead.industry || '',
      estimation: lead.estimation || '',
      quotation_link: lead.quotation_link || '',
      proposal_link: lead.proposal_link || '',
      notes: lead.notes || '',
      stage_id: lead.stage_id || '',
      custom_fields: lead.custom_fields || {},
    });
    setShowRescheduleForm(false);
    setRescheduleReason('');
    setShowAddLeadModal(true);
  };

  // ============== STAGE ACTIONS ==============

  const createStage = async () => {
    if (!newStageName.trim()) {
      toast.error('Stage name is required');
      return;
    }
    try {
      await axios.post(`${API}/api/leads-v2/stages`, {
        name: newStageName,
        color: newStageColor,
        pipeline
      }, { headers });
      toast.success('Stage created');
      setNewStageName('');
      setNewStageColor('#3b82f6');
      loadStages();
      loadStats();
    } catch (error) {
      toast.error('Failed to create stage');
    }
  };

  const deleteStage = async (stageId) => {
    if (!window.confirm('Delete this stage?')) return;
    try {
      await axios.delete(`${API}/api/leads-v2/stages/${stageId}`, { headers });
      toast.success('Stage deleted');
      loadStages();
      loadStats();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to delete stage');
    }
  };

  const moveStageUp = async (index) => {
    if (index === 0) return;
    const newStages = [...stages];
    [newStages[index - 1], newStages[index]] = [newStages[index], newStages[index - 1]];
    
    // Update orders
    const stageOrders = newStages.map((stage, i) => ({
      stage_id: stage.stage_id,
      order: i
    }));
    
    try {
      await axios.put(`${API}/api/leads-v2/stages/reorder`, { stages: stageOrders }, { headers });
      setStages(newStages);
      toast.success('Stage order updated');
    } catch (error) {
      toast.error('Failed to reorder stages');
    }
  };

  const moveStageDown = async (index) => {
    if (index === stages.length - 1) return;
    const newStages = [...stages];
    [newStages[index], newStages[index + 1]] = [newStages[index + 1], newStages[index]];
    
    // Update orders
    const stageOrders = newStages.map((stage, i) => ({
      stage_id: stage.stage_id,
      order: i
    }));
    
    try {
      await axios.put(`${API}/api/leads-v2/stages/reorder`, { stages: stageOrders }, { headers });
      setStages(newStages);
      toast.success('Stage order updated');
    } catch (error) {
      toast.error('Failed to reorder stages');
    }
  };

  // ============== FOLLOW-UP ACTIONS ==============

  const openFollowUpModal = (lead) => {
    setFollowUpLead(lead);
    setFollowUpRemarks('');
    setShowFollowUpModal(true);
  };

  const submitFollowUp = async () => {
    if (!followUpLead) return;
    if (!followUpRemarks.trim()) {
      toast.error('Please enter remarks');
      return;
    }
    
    try {
      await axios.post(`${API}/api/leads-v2/leads/${followUpLead.lead_id}/followups`, {
        remarks: followUpRemarks.trim()
      }, { headers });
      
      toast.success('Follow-up added');
      setShowFollowUpModal(false);
      setFollowUpLead(null);
      setFollowUpRemarks('');
      loadLeads();
    } catch (error) {
      toast.error('Failed to add follow-up');
    }
  };

  // ============== SERVICE & INDUSTRY ACTIONS ==============

  const addNewService = async () => {
    if (!newServiceName.trim()) {
      toast.error('Service name is required');
      return;
    }
    try {
      await axios.post(`${API}/api/leads-v2/services`, { name: newServiceName }, { headers });
      toast.success('Service added');
      setNewServiceName('');
      setShowAddServiceModal(false);
      loadServices();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to add service');
    }
  };

  const addNewIndustry = async () => {
    if (!newIndustryName.trim()) {
      toast.error('Industry name is required');
      return;
    }
    try {
      await axios.post(`${API}/api/leads-v2/industries`, { name: newIndustryName }, { headers });
      toast.success('Industry added');
      setNewIndustryName('');
      setShowAddIndustryModal(false);
      loadIndustries();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to add industry');
    }
  };

  const addNewSource = async () => {
    if (!newSourceName.trim()) {
      toast.error('Source name is required');
      return;
    }
    try {
      await axios.post(`${API}/api/leads-v2/sources`, { name: newSourceName }, { headers });
      toast.success('Source added');
      setNewSourceName('');
      loadSources();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to add source');
    }
  };

  const deleteSource = async (sourceId) => {
    if (!window.confirm('Delete this lead source?')) return;
    try {
      await axios.delete(`${API}/api/leads-v2/sources/${sourceId}`, { headers });
      toast.success('Source deleted');
      loadSources();
    } catch (error) {
      toast.error('Failed to delete source');
    }
  };

  // ============== CUSTOM FIELD ACTIONS ==============

  const createCustomField = async () => {
    if (!newFieldName.trim()) {
      toast.error('Field name is required');
      return;
    }
    try {
      await axios.post(`${API}/api/leads-v2/custom-fields`, {
        name: newFieldName,
        field_type: newFieldType
      }, { headers });
      toast.success('Custom field created');
      setNewFieldName('');
      setNewFieldType('text');
      loadCustomFields();
    } catch (error) {
      toast.error('Failed to create custom field');
    }
  };

  const deleteCustomField = async (fieldId) => {
    if (!window.confirm('Delete this custom field?')) return;
    try {
      await axios.delete(`${API}/api/leads-v2/custom-fields/${fieldId}`, { headers });
      toast.success('Custom field deleted');
      loadCustomFields();
    } catch (error) {
      toast.error('Failed to delete custom field');
    }
  };

  // ============== GOOGLE SHEETS ACTIONS ==============

  const connectGoogleSheets = async () => {
    if (!sheetId.trim()) {
      toast.error('Sheet ID is required');
      return;
    }
    try {
      await axios.post(`${API}/api/leads-v2/google-sheets/config`, {
        sheet_id: sheetId,
        sheet_name: sheetName || 'Sheet1',
        auto_sync: true
      }, { headers });
      toast.success('Google Sheets connected');
      setShowSheetsModal(false);
      loadSheetsConfig();
    } catch (error) {
      toast.error('Failed to connect Google Sheets');
    }
  };

  const disconnectSheets = async () => {
    if (!window.confirm('Disconnect Google Sheets?')) return;
    try {
      await axios.delete(`${API}/api/leads-v2/google-sheets/config`, { headers });
      toast.success('Google Sheets disconnected');
      setSheetsConfig(null);
    } catch (error) {
      toast.error('Failed to disconnect');
    }
  };

  const [syncing, setSyncing] = useState(false);
  const syncSheets = async () => {
    setSyncing(true);
    try {
      // Sync every connected sheet (Prospect + Lead, however many of each) in parallel.
      const allCfgs = [...prospectCfgs, ...leadCfgs].filter((c) => c?.sheet_id);
      const tasks = allCfgs.map((c) => axios.post(`${API}/api/sheets/sync/${c.config_id}`, {}, { headers }));
      if (tasks.length === 0) {
        toast.error('No Google Sheet connected — open Lead Sheet / Prospect Sheet first.');
        return;
      }
      const results = await Promise.all(tasks);
      const totalSynced = results.reduce((acc, r) => acc + (r.data?.synced || 0), 0);
      const totalSkipped = results.reduce((acc, r) => acc + (r.data?.skipped_blank || 0), 0);
      toast.success(
        totalSkipped > 0
          ? `Synced ${totalSynced} row(s) from Google Sheets · ignored ${totalSkipped} blank row(s)`
          : `Synced ${totalSynced} row(s) from Google Sheets`
      );
      // Reload leads + stats so the new rows show up immediately.
      await Promise.all([loadLeads(), loadStats()]);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  // Removes leads created by the sheet-sync bug (fixed) that have no name,
  // phone, or email at all — never touches a lead with any real data.
  const [cleaningDummy, setCleaningDummy] = useState(false);
  // Lead delete rights — Admin/Super Admin always; others via their
  // designation's Leads sub-options (HR Admin › Designation › Module Access).
  const [leadPerms, setLeadPerms] = useState({ can_delete: false, can_cleanup_dummy: false });
  useEffect(() => {
    axios.get(`${API}/api/leads-v2/lead-permissions`, { headers })
      .then((r) => setLeadPerms({ can_delete: !!r.data?.can_delete, can_cleanup_dummy: !!r.data?.can_cleanup_dummy }))
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cleanupDummyLeads = async () => {
    if (!window.confirm('Remove sheet-import leads with no name, phone, or email? This only affects leads with nothing filled in.')) return;
    setCleaningDummy(true);
    try {
      const res = await axios.post(`${API}/api/leads-v2/leads/cleanup-dummy-sheet-leads`, {}, { headers });
      toast.success(`Removed ${res.data?.removed ?? 0} dummy lead(s)`);
      await Promise.all([loadLeads(), loadStats()]);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Cleanup failed');
    } finally {
      setCleaningDummy(false);
    }
  };

  // ============== IMPORT/EXPORT ACTIONS ==============

  const downloadTemplate = async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/template`, { headers });
      setImportTemplate(res.data);
      
      // Generate CSV content
      const columns = res.data.columns.map(c => c.field);
      const headers_row = res.data.columns.map(c => c.label);
      const sample = res.data.sample_row;
      const sample_row = columns.map(col => sample[col] || '');
      
      const csvContent = [
        headers_row.join(','),
        sample_row.map(v => `"${v}"`).join(',')
      ].join('\n');
      
      // Download file
      const blob = new Blob([csvContent], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'leads_import_template.csv';
      a.click();
      window.URL.revokeObjectURL(url);
      
      toast.success('Template downloaded');
    } catch (error) {
      toast.error('Failed to download template');
    }
  };

  const exportLeads = async () => {
    try {
      const res = await axios.get(`${API}/api/leads-v2/export`, { headers });
      const data = res.data;
      
      if (data.length === 0) {
        toast.info('No leads to export');
        return;
      }
      
      // Generate CSV
      const columns = Object.keys(data[0]);
      const csvRows = [
        columns.join(','),
        ...data.map(row => columns.map(col => `"${row[col] || ''}"`).join(','))
      ];
      
      const csvContent = csvRows.join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `leads_export_${new Date().toISOString().split('T')[0]}.csv`;
      a.click();
      window.URL.revokeObjectURL(url);
      
      toast.success(`Exported ${data.length} leads`);
    } catch (error) {
      toast.error('Failed to export leads');
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result;
        const lines = text.split('\n').filter(line => line.trim());
        
        if (lines.length < 2) {
          toast.error('CSV file is empty or has only headers');
          return;
        }
        
        // Parse CSV
        const parseCSVLine = (line) => {
          const result = [];
          let current = '';
          let inQuotes = false;
          
          for (let i = 0; i < line.length; i++) {
            const char = line[i];
            if (char === '"') {
              inQuotes = !inQuotes;
            } else if (char === ',' && !inQuotes) {
              result.push(current.trim());
              current = '';
            } else {
              current += char;
            }
          }
          result.push(current.trim());
          return result;
        };
        
        const headers = parseCSVLine(lines[0]);
        const rows = lines.slice(1).map(line => {
          const values = parseCSVLine(line);
          const row = {};
          headers.forEach((header, idx) => {
            // Map common header names to field names
            const fieldMap = {
              'Name': 'name',
              'Email': 'email',
              'Phone': 'phone',
              'Location': 'location',
              'Website': 'website',
              'Social Media': 'social_media',
              'Source': 'source',
              'Lead Owner': 'lead_owner',
              'Service': 'service',
              'Priority': 'priority',
              'Lead Type': 'lead_type',
              'Date of Lead': 'date_of_lead',
              'Industry': 'industry',
              'Estimation (Amount)': 'estimation',
              'Quotation Link': 'quotation_link',
              'Proposal Link': 'proposal_link',
              'Notes': 'notes',
              'Stage': 'stage',
            };
            const field = fieldMap[header] || header.toLowerCase().replace(/\s+/g, '_');
            row[field] = values[idx] || '';
          });
          return row;
        }).filter(row => row.name); // Filter out empty rows
        
        setImportData(rows);
        setShowImportModal(true);
        toast.success(`Parsed ${rows.length} leads from CSV`);
      } catch (error) {
        toast.error('Failed to parse CSV file');
      }
    };
    reader.readAsText(file);
    e.target.value = ''; // Reset file input
  };

  const importLeads = async () => {
    if (importData.length === 0) {
      toast.error('No leads to import');
      return;
    }
    
    setImporting(true);
    try {
      const res = await axios.post(`${API}/api/leads-v2/import`, {
        leads: importData
      }, { headers });
      
      toast.success(`Imported ${res.data.imported} of ${res.data.total} leads`);
      if (res.data.errors?.length > 0) {
        console.error('Import errors:', res.data.errors);
      }
      
      setShowImportModal(false);
      setImportData([]);
      loadLeads();
      loadStats();
    } catch (error) {
      toast.error('Failed to import leads');
    } finally {
      setImporting(false);
    }
  };

  // ============== HELPERS ==============

  // Every filter EXCEPT stage — this is what the stage summary cards count
  // against, so every card shows its true total regardless of which stage
  // (if any) is currently selected as the table filter.
  const passesNonStageFilters = (lead, { skipIndustry = false, skipSource = false } = {}) => {
    if (!skipIndustry && filterIndustry && industryGroup(lead) !== filterIndustry) return false;
    if (!skipSource && filterSource) {
      // '__boss2026__' is a synthetic source matching the BOSS/BNI event
      // registrations (flagged is_boss2026), not a lead_sources row.
      if (filterSource === '__boss2026__') {
        if (!lead.is_boss2026) return false;
      } else if ((lead.source || '') !== filterSource) {
        return false;
      }
    }
    if (filterLeadOwner && lead.lead_owner !== filterLeadOwner) return false;
    if (filterService && lead.service !== filterService) return false;
    if (filterHost && pipeline === 'pre_sales' && registeredHostLabel(lead) !== filterHost) return false;

    // Filter by date range — match if any of date_of_lead / created_at /
    // appointment_at / followup_at falls inside the selected window. This
    // way picking "this week" surfaces leads that have meetings/follow-ups
    // scheduled there too. date_of_lead is the user-editable "when this
    // lead actually came in" date (defaults to today, but is backdatable on
    // import/manual entry) — without it, a backdated lead's real created_at
    // (DB insert time) never lines up with the date the business considers
    // it created, so it silently disappears from Today/This Week/etc.
    if (dateRange.from || dateRange.to) {
      const candidates = [lead.date_of_lead, lead.created_at, lead.appointment_at, lead.followup_at].filter(Boolean);
      const from = dateRange.from ? new Date(dateRange.from) : null;
      if (from) from.setHours(0, 0, 0, 0);
      const to = dateRange.to ? new Date(dateRange.to) : null;
      if (to) to.setHours(23, 59, 59, 999);
      const inRange = candidates.some((d) => {
        const dt = new Date(d);
        if (isNaN(dt)) return false;
        if (from && dt < from) return false;
        if (to && dt > to) return false;
        return true;
      });
      if (!inRange) return false;
    }

    if (!searchTerm) return true;
    const term = searchTerm.toLowerCase();
    return (
      lead.name?.toLowerCase().includes(term) ||
      lead.email?.toLowerCase().includes(term) ||
      lead.phone?.includes(term) ||
      lead.lead_owner_name?.toLowerCase().includes(term)
    );
  };

  const baseFilteredLeads = leads.filter((l) => passesNonStageFilters(l));
  // Industry dropdown: lead count per main industry within every other filter
  // (owner, service, host, dates and the selected stage, e.g. Boss 2026).
  const industryOptions = (() => {
    const counts = new Map();
    leads.forEach((l) => {
      const g = industryGroup(l);
      if (!g || !passesNonStageFilters(l, { skipIndustry: true })) return;
      if (filterStage && l.stage_id !== filterStage) return;
      counts.set(g, (counts.get(g) || 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  })();
  // Source dropdown: lead count per source within every other filter (so a
  // source's count reflects the active industry/owner/date/stage). Boss 2026
  // (is_boss2026) is surfaced as its own synthetic source at the top.
  const sourceOptions = (() => {
    const counts = new Map();
    let bossCount = 0;
    leads.forEach((l) => {
      if (!passesNonStageFilters(l, { skipSource: true })) return;
      if (filterStage && l.stage_id !== filterStage) return;
      if (l.is_boss2026) bossCount += 1;
      const s = (l.source || '').trim();
      if (s) counts.set(s, (counts.get(s) || 0) + 1);
    });
    const regular = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return { boss: bossCount, regular };
  })();
  const stageFilteredLeads = baseFilteredLeads.filter(lead => !filterStage || lead.stage_id === filterStage);
  const lostStageForFilter = stages.find(s => (s.name || '').toLowerCase().trim() === 'lost');
  const isViewingLostStage = pipeline === 'pre_sales' && lostStageForFilter && filterStage === lostStageForFilter.stage_id;
  const filteredLeads = stageFilteredLeads.filter(
    lead => !isViewingLostStage || !filterLostReasonType || lead.lost_reason_type === filterLostReasonType
  );

  // ============== STAGE SUMMARY CARDS ==============
  // One small clickable card per actual stage of the active pipeline
  // (Pre-sales / Sales), instead of a fixed set of keyword-matched buckets —
  // so it always reflects whatever stages are really configured.
  //  - Pre-sales: Appointment (if present) is pinned last with a highlight —
  //    it's the milestone before a lead gets promoted into Sales.
  //  - Sales: Appointment is pinned FIRST instead (leads arrive into Sales
  //    already having one booked), and Invoice Raise is pinned last with the
  //    highlight as the final, "locked" stage of the sales cycle.
  const formatCurrency = (n) => {
    const v = Number(n) || 0;
    if (v >= 10000000) return `₹${(v / 10000000).toFixed(2)}Cr`;
    if (v >= 100000) return `₹${(v / 100000).toFixed(2)}L`;
    if (v >= 1000) return `₹${(v / 1000).toFixed(1)}K`;
    return `₹${v.toLocaleString('en-IN')}`;
  };

  const sumAmount = (leadsArr) => leadsArr.reduce((acc, l) => acc + (Number(l.estimation) || 0), 0);

  const findStageByName = (re) => stages.find(s => re.test(s.name || ''));
  const appointmentStage = findStageByName(/appoin/i);

  let orderedStages = stages;
  let highlightStageId = null;
  if (pipeline === 'sales') {
    const invoiceRaiseStage = findStageByName(/invoice.?rais/i);
    const excludeIds = new Set([appointmentStage?.stage_id, invoiceRaiseStage?.stage_id].filter(Boolean));
    const middleStages = orderedStages.filter(s => !excludeIds.has(s.stage_id));
    orderedStages = [
      ...(appointmentStage ? [appointmentStage] : []),
      ...middleStages,
      ...(invoiceRaiseStage ? [invoiceRaiseStage] : []),
    ];
    highlightStageId = invoiceRaiseStage?.stage_id || null;
  } else if (appointmentStage) {
    orderedStages = [...orderedStages.filter(s => s.stage_id !== appointmentStage.stage_id), appointmentStage];
    highlightStageId = appointmentStage.stage_id;
  }

  const stageCards = orderedStages.map((s, idx) => {
    const stageLeads = baseFilteredLeads.filter(l => l.stage_id === s.stage_id);
    return {
      stage_id: s.stage_id,
      name: s.name,
      color: s.color || STAGE_COLORS[idx % STAGE_COLORS.length],
      count: stageLeads.length,
      amount: sumAmount(stageLeads),
      isHighlighted: s.stage_id === highlightStageId,
      isAppointment: appointmentStage && s.stage_id === appointmentStage.stage_id,
    };
  });

  // Apt./Proposal/Invoice Followup & RNR aren't real stages (see the
  // quick-action buttons in the Edit Lead popup — they log history without
  // moving the lead off the anchor stage), so these are synthetic cards:
  // counted straight from the anchor-stage leads already in
  // baseFilteredLeads (which, in Pre-sales, already includes the Sales-side
  // merge-back for Appointment — same source the real Appointment card
  // above uses). Each pair is inserted right after its anchor stage's card,
  // wherever that lands.
  const insertQuickActionCards = (anchorStage, idPrefix, followupLabel, rnrLabel, followupField, rnrField) => {
    if (!anchorStage) return;
    const anchorLeads = baseFilteredLeads.filter(l => l.stage_id === anchorStage.stage_id);
    const cards = [
      {
        stage_id: `__${idPrefix}_followup__`,
        name: followupLabel,
        color: '#3b82f6',
        count: anchorLeads.filter(l => (l[followupField] || []).length > 0).length,
        amount: 0,
        isHighlighted: false,
        clickable: false,
      },
      {
        stage_id: `__${idPrefix}_rnr__`,
        name: rnrLabel,
        color: '#ef4444',
        count: anchorLeads.filter(l => (l[rnrField] || []).length > 0).length,
        amount: 0,
        isHighlighted: false,
        clickable: false,
      },
    ];
    const anchorIdx = stageCards.findIndex(c => c.stage_id === anchorStage.stage_id);
    if (anchorIdx !== -1) stageCards.splice(anchorIdx + 1, 0, ...cards);
  };

  insertQuickActionCards(appointmentStage, 'apt', 'Apnt. Followup', 'Apnt RNR', 'apt_followups', 'apt_rnr_history');
  insertQuickActionCards(findStageByName(/^proposal sent$/i), 'proposal', 'Proposal Followup', 'Proposal RNR', 'proposal_followups', 'proposal_rnr_history');
  insertQuickActionCards(findStageByName(/^invoice req$/i), 'invoice', 'Invoice Followup', 'Invoice RNR', 'invoice_followups', 'invoice_rnr_history');

  const getLeadsByStage = (stageId) => {
    return filteredLeads.filter(l => l.stage_id === stageId);
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' });
  };

  // Assemble the leads report (payslip-themed A4 PDF) from the CURRENT filters
  // and the active stage counts, then open the preview/download dialog. Only
  // stages that currently hold leads (count > 0) are included. Totals and
  // per-stage counts respect every active filter (owner/service/source/
  // industry/status/date), since they come from the same stageCards the page
  // shows. Synthetic quick-action cards (Followup/RNR) are left out — they are
  // not real stages.
  const generateReport = (kind = 'summary') => {
    const fmtD = (d) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    let dateLabel = 'All Time';
    if (dateRange.from && dateRange.to) dateLabel = `${fmtD(dateRange.from)} – ${fmtD(dateRange.to)}`;
    else if (dateRange.from) dateLabel = `From ${fmtD(dateRange.from)}`;

    const filters = [];
    if (filterLeadOwner) filters.push({ label: 'Owner', value: teamMembers.find(m => m.user_id === filterLeadOwner)?.name || 'Owner' });
    if (filterService) filters.push({ label: 'Service', value: filterService });
    if (filterSource) filters.push({ label: 'Source', value: filterSource === '__boss2026__' ? 'Boss 2026 / BNI' : filterSource });
    if (filterIndustry) filters.push({ label: 'Industry', value: filterIndustry });
    if (filterStage) filters.push({ label: 'Status', value: stages.find(s => s.stage_id === filterStage)?.name || 'Status' });
    if (filterHost && pipeline === 'pre_sales') filters.push({ label: 'Host', value: filterHost });

    // Active stages only (count > 0), skipping synthetic followup/RNR cards.
    const activeStages = stageCards
      .filter(c => c.clickable !== false && Number(c.count) > 0)
      .map(c => ({ name: c.name, count: c.count, color: c.color }));

    const tabLabel = pipeline === 'all' ? 'All Leads' : pipeline === 'sales' ? 'Sales' : pipeline === 'pre_sales' ? 'Pre-sales' : 'Leads';

    const base = {
      reportedBy: currentUser?.name || 'Drawlead OS',
      tabLabel,
      filters,
      dateLabel,
      total: baseFilteredLeads.length,
    };

    if (kind === 'list') {
      // One row per lead, honouring the stage filter too (so the list matches
      // whatever rows the table currently shows). Status = the lead's stage.
      const fmtDate = (v) => {
        if (!v) return '';
        const d = new Date(v);
        return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
      };
      const rowLeads = baseFilteredLeads
        .filter(l => !filterStage || l.stage_id === filterStage)
        .map(l => {
          const st = stages.find(s => s.stage_id === l.stage_id);
          return {
            name: l.name || 'Unnamed',
            industry: industryGroup(l) || l.industry || '',
            source: l.is_boss2026 ? 'Boss2026' : (l.source || ''),
            owner: teamMembers.find(m => m.user_id === l.lead_owner)?.name || l.lead_owner_name || '',
            company: l.location || l.company_name || l.company || '',
            phone: l.phone || '',
            followup: fmtDate(l.followup_at),
            stage_name: st?.name || 'Unknown',
            stage_color: st?.color || '#71717a',
          };
        });
      // When Industry / Source is filtered, every row would repeat the same
      // value, so the PDF drops that column and shows Follow-up + Phone (and a
      // wider Company) instead. The filtered value already appears once in the
      // report's FILTERS header line.
      setReportData({
        ...base,
        kind: 'list',
        leads: rowLeads,
        total: rowLeads.length,
        industryFiltered: !!filterIndustry,
        sourceFiltered: !!filterSource,
      });
    } else {
      setReportData({ ...base, kind: 'summary', stages: activeStages });
    }
    setReportChooser(false);
  };

  // ============== RENDER ==============

  return (
    <Layout>
      <div className="flex flex-col h-full" data-testid="leads-page">
        {/* Header */}
        <div className={`px-3 py-3 md:p-4 border-b ${borderColor}`}>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 rounded-lg bg-[#3b82f6]/20 flex-shrink-0">
                <Users className="h-5 w-5 md:h-6 md:w-6 text-[#3b82f6]" />
              </div>
              <div className="min-w-0">
                <p className={`text-sm ${textSecondary} whitespace-nowrap`}>{stats.total} Total Leads</p>
              </div>
            </div>
            <div className="flex items-center gap-2 md:flex-wrap">
              {/* Two separate Google Sheets — Prospect & Lead */}
              <Button
                onClick={() => setShowProspectSheetModal(true)}
                variant="outline"
                className={`hidden md:inline-flex ${borderColor} ${bgSecondary} ${textSecondary} gap-2`}
                data-testid="prospect-sheet-btn"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Prospect Sheet
                {prospectCfgs.length > 0 && <Badge className="bg-[#10b981]/20 text-[#10b981] text-[10px] ml-1">{prospectCfgs.length}</Badge>}
              </Button>
              <Button
                onClick={() => setShowLeadSheetModal(true)}
                variant="outline"
                className={`hidden md:inline-flex ${borderColor} ${bgSecondary} ${textSecondary} gap-2`}
                data-testid="lead-sheet-btn"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Lead Sheet
                {leadCfgs.length > 0 && <Badge className="bg-[#10b981]/20 text-[#10b981] text-[10px] ml-1">{leadCfgs.length}</Badge>}
              </Button>

              {/* Refresh — reload leads, stages and counts from the server */}
              <Button
                onClick={refreshAll}
                disabled={refreshing}
                variant="outline"
                className={`${borderColor} ${bgSecondary} ${textSecondary} hover:${textPrimary} gap-2 px-3 md:px-4`}
                data-testid="leads-refresh-btn"
                title="Refresh leads and stages"
                aria-label="Refresh leads and stages"
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{refreshing ? 'Refreshing…' : 'Refresh'}</span>
              </Button>

              {/* Generate Report — opens a picker (Summary counts vs Lead List
                  rows). Both are A4-portrait PDFs in the payslip theme, built
                  from the current filters. */}
              <Button
                onClick={() => setReportChooser(true)}
                variant="outline"
                className={`${borderColor} ${bgSecondary} ${textSecondary} hover:${textPrimary} gap-2`}
                data-testid="leads-generate-report-btn"
                title="Generate a PDF report of the current filters and active stage counts"
              >
                <FileText className="h-4 w-4" />
                <span className="hidden sm:inline">Generate Report</span>
              </Button>

              {/* Sync Sheets — pulls latest rows from any connected sheet */}
              <Button
                onClick={syncSheets}
                disabled={syncing || (prospectCfgs.length === 0 && leadCfgs.length === 0)}
                variant="outline"
                className={`${borderColor} ${bgSecondary} ${textSecondary} hover:${textPrimary} gap-2`}
                data-testid="leads-sync-btn"
                title="Pull latest rows from connected Google Sheets"
              >
                <FileSpreadsheet className={`h-4 w-4 ${syncing ? 'animate-pulse' : ''}`} />
                <span className="hidden sm:inline">{syncing ? 'Syncing…' : 'Sync'}</span>
              </Button>

              {/* Cleanup — removes sheet-import leads with no name/phone/email at all */}
              {leadPerms.can_cleanup_dummy && (
                <Button
                  onClick={cleanupDummyLeads}
                  disabled={cleaningDummy}
                  variant="outline"
                  className={`hidden md:inline-flex ${borderColor} ${bgSecondary} text-red-500 hover:text-red-400 gap-2`}
                  data-testid="leads-cleanup-dummy-btn"
                  title="Remove sheet-import leads with no name, phone, or email"
                >
                  <Trash2 className="h-4 w-4" />
                  {cleaningDummy ? 'Cleaning…' : 'Clean Up Dummy Leads'}
                </Button>
              )}

              {/* View Toggle removed — List view is the only view */}

              <Button
                onClick={() => setShowStagesModal(true)}
                variant="outline"
                className={`hidden md:inline-flex ${borderColor} ${bgSecondary} ${textSecondary} hover:${textPrimary}`}
              >
                <Settings className="h-4 w-4 mr-2" />
                Stages
              </Button>

              <Button
                onClick={() => setShowFieldsModal(true)}
                variant="outline"
                className={`hidden md:inline-flex ${borderColor} ${bgSecondary} ${textSecondary} hover:${textPrimary}`}
              >
                <Plus className="h-4 w-4 mr-2" />
                Fields
              </Button>

              <Button
                onClick={() => setShowSourcesModal(true)}
                variant="outline"
                className={`hidden md:inline-flex ${borderColor} ${bgSecondary} ${textSecondary} hover:${textPrimary}`}
                data-testid="lead-sources-btn"
              >
                <Tag className="h-4 w-4 mr-2" />
                Lead Source
              </Button>

              {/* Import/Export */}
              <div className={`hidden md:flex items-center ${bgSecondary} rounded-lg p-1 border ${borderColor}`}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={downloadTemplate}
                  title="Download Import Template"
                  className={textSecondary}
                >
                  <Download className="h-4 w-4" />
                </Button>
                <label className="cursor-pointer">
                  <input
                    type="file"
                    accept=".csv"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Import Leads from CSV"
                    className={textSecondary}
                    asChild
                  >
                    <span><Upload className="h-4 w-4" /></span>
                  </Button>
                </label>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={exportLeads}
                  title="Export All Leads"
                  className={textSecondary}
                >
                  <FileSpreadsheet className="h-4 w-4" />
                </Button>
              </div>

              {/* Mobile: everything hidden above lives in this menu */}
              <Popover open={showMobileMenu} onOpenChange={setShowMobileMenu}>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={`md:hidden ${borderColor} ${bgSecondary} ${textSecondary} px-3`}
                    data-testid="leads-mobile-menu-btn"
                    title="More actions"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-60 p-1">
                  {[
                    { label: 'Prospect Sheet', icon: FileSpreadsheet, onClick: () => setShowProspectSheetModal(true), badge: prospectCfgs.length },
                    { label: 'Lead Sheet', icon: FileSpreadsheet, onClick: () => setShowLeadSheetModal(true), badge: leadCfgs.length },
                    { label: 'Stages', icon: Settings, onClick: () => setShowStagesModal(true) },
                    { label: 'Fields', icon: Plus, onClick: () => setShowFieldsModal(true) },
                    { label: 'Lead Source', icon: Tag, onClick: () => setShowSourcesModal(true) },
                    { label: 'Download import template', icon: Download, onClick: downloadTemplate },
                    { label: 'Export all leads', icon: FileSpreadsheet, onClick: exportLeads },
                    ...(leadPerms.can_cleanup_dummy ? [{ label: cleaningDummy ? 'Cleaning…' : 'Clean Up Dummy Leads', icon: Trash2, onClick: cleanupDummyLeads, danger: true }] : []),
                  ].map(item => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => { setShowMobileMenu(false); item.onClick(); }}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm text-left hover:bg-gray-500/10 ${item.danger ? 'text-red-500' : ''}`}
                      >
                        <Icon className="h-4 w-4 flex-shrink-0" />
                        <span className="flex-1">{item.label}</span>
                        {item.badge > 0 && <Badge className="bg-[#10b981]/20 text-[#10b981] text-[10px]">{item.badge}</Badge>}
                      </button>
                    );
                  })}
                  <label className="w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm cursor-pointer hover:bg-gray-500/10">
                    <input
                      type="file"
                      accept=".csv"
                      onChange={(e) => { setShowMobileMenu(false); handleFileUpload(e); }}
                      className="hidden"
                    />
                    <Upload className="h-4 w-4 flex-shrink-0" />
                    <span className="flex-1">Import leads (CSV)</span>
                  </label>
                </PopoverContent>
              </Popover>

              <Button
                onClick={() => { resetLeadForm(); setEditingLead(null); setShowAddLeadModal(true); }}
                data-testid="new-lead-btn"
                className="bg-[#3b82f6] hover:bg-[#2563eb] whitespace-nowrap"
              >
                <Plus className="h-4 w-4 mr-1 md:mr-2" /> New Lead
              </Button>
            </div>
          </div>
        </div>

        {/* Overview / Pre-sales / Sales tabs */}
        <div className={`px-3 md:px-4 pt-3 flex items-center gap-2 overflow-x-auto no-scrollbar`} data-testid="pipeline-tabs">
          {[
            { key: 'overview', label: 'Overview' },
            { key: 'all', label: 'All Leads' },
            { key: 'pre_sales', label: 'Pre-sales' },
            { key: 'sales', label: 'Sales' },
            { key: 'sales_kit', label: 'Sales Kit' },
            { key: 'website', label: 'Website' },
          ].map(tab => {
            const isActive = tab.key === 'overview' ? showOverview
              : tab.key === 'website' ? showWebsite
              : (!showOverview && !showWebsite && pipeline === tab.key);
            return (
              <button
                key={tab.key}
                onClick={() => {
                  if (tab.key === 'overview') { setShowOverview(true); setShowWebsite(false); return; }
                  if (tab.key === 'website') { setShowWebsite(true); setShowOverview(false); return; }
                  if (tab.key === 'sales_kit') { window.location.href = '/sales-kit'; return; }
                  setShowOverview(false);
                  setShowWebsite(false);
                  setPipeline(tab.key);
                  setFilterStage(null);
                }}
                data-testid={`pipeline-tab-${tab.key}`}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0 ${
                  isActive
                    ? 'bg-[#3b82f6] text-white'
                    : `${bgSecondary} ${textSecondary} hover:${textPrimary}`
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {showOverview ? (
          <OverviewPanel
            range={overviewRange}
            setRange={setOverviewRange}
            data={overviewData}
            loading={overviewLoading}
            formatCurrency={formatCurrency}
            leads={overviewLeads}
            stages={overviewStages}
            teamMembers={teamMembers}
            services={services}
            onEdit={openEditLead}
            onDelete={leadPerms.can_delete ? deleteLead : null}
            onStageChange={updateLeadStage}
            onViewQuotation={setViewingQuotationId}
            onQuickRemark={openQuickRemark}
            formatDate={formatDate}
            isDark={isDark}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
          />
        ) : showWebsite ? (
          <WebsiteIntegrationPanel
            isAdmin={isAdmin}
            isDark={isDark}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
          />
        ) : (
        <>
        {/* Quick Date Filter — same pill style as the Overview tab */}
        <div className="px-3 md:px-4 pt-3 md:pt-4 flex items-center gap-2 flex-wrap" data-testid="quick-date-filter-bar">
          <span className={`hidden md:inline text-xs ${textSecondary} uppercase tracking-wide`}>Date Filter:</span>
          <div className="flex gap-1 overflow-x-auto no-scrollbar max-w-full">
            {OVERVIEW_RANGES.map(opt => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setDateRange(getOverviewDateRange(opt.key));
                  setQuickRangeKey(opt.key);
                }}
                data-testid={`quick-date-range-${opt.key}`}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0 ${
                  quickRangeKey === opt.key ? 'bg-[#3b82f6] text-white' : `${bgSecondary} ${textSecondary} hover:${textPrimary}`
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <Popover open={showDatePopover} onOpenChange={setShowDatePopover}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                data-testid="date-range-trigger"
                className={`${bgSecondary} ${borderColor} ${textPrimary} gap-2`}
              >
                <Calendar className="h-4 w-4" />
                {dateRange.from && dateRange.to ? (
                  <span>
                    {new Date(dateRange.from).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                    {' — '}
                    {new Date(dateRange.to).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </span>
                ) : dateRange.from ? (
                  <span>
                    From {new Date(dateRange.from).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </span>
                ) : (
                  <span>All Time</span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <CalendarPicker
                mode="range"
                numberOfMonths={isMobile ? 1 : 2}
                selected={dateRange}
                onSelect={(range) => { setDateRange(range || { from: undefined, to: undefined }); setQuickRangeKey(null); }}
                initialFocus
                data-testid="date-range-calendar"
              />
              <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 border-t ${borderColor} max-w-[calc(100vw-2rem)]`}>
                <div className="flex gap-1 flex-wrap">
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="date-preset-today"
                    onClick={() => {
                      const t = new Date();
                      setDateRange({ from: t, to: t });
                      setQuickRangeKey(null);
                    }}
                  >Today</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="date-preset-this-week"
                    onClick={() => {
                      // Tuesday → Monday (matches Finance Week-Wise convention).
                      const t = new Date();
                      const day = t.getDay(); // 0=Sun..6=Sat, Tue=2
                      const back = day >= 2 ? day - 2 : day + 5;
                      const from = new Date(t);
                      from.setHours(0, 0, 0, 0);
                      from.setDate(t.getDate() - back);
                      const to = new Date(from);
                      to.setDate(from.getDate() + 6);
                      to.setHours(23, 59, 59, 999);
                      setDateRange({ from, to });
                      setQuickRangeKey(null);
                    }}
                  >This Week (Tue–Mon)</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="date-preset-week"
                    onClick={() => {
                      const t = new Date();
                      const w = new Date(t.getTime() - 6 * 24 * 60 * 60 * 1000);
                      setDateRange({ from: w, to: t });
                      setQuickRangeKey(null);
                    }}
                  >Last 7 Days</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="date-preset-month"
                    onClick={() => {
                      const t = new Date();
                      const m = new Date(t.getFullYear(), t.getMonth(), 1);
                      setDateRange({ from: m, to: t });
                      setQuickRangeKey(null);
                    }}
                  >This Month</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="date-preset-all"
                    onClick={() => { setDateRange({ from: undefined, to: undefined }); setQuickRangeKey(null); }}
                  >All Time</Button>
                </div>
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="date-clear"
                    onClick={() => { setDateRange({ from: undefined, to: undefined }); setQuickRangeKey(null); }}
                  >Clear</Button>
                  <Button
                    size="sm"
                    data-testid="date-apply"
                    className="bg-[#3b82f6] hover:bg-[#2563eb]"
                    onClick={() => {
                      // Picking just one day in the calendar leaves `to` unset,
                      // which filters "that day onward" forever — not what a
                      // single click means to most people. Treat it as a
                      // one-day filter unless a second, later day was picked.
                      if (dateRange.from && !dateRange.to) {
                        setDateRange({ from: dateRange.from, to: dateRange.from });
                      }
                      setShowDatePopover(false);
                    }}
                  >Apply</Button>
                </div>
              </div>
            </PopoverContent>
          </Popover>
          {(dateRange.from || dateRange.to) && (
            <Badge
              className="bg-[#3b82f6]/20 text-[#3b82f6] cursor-pointer gap-1"
              onClick={() => { setDateRange({ from: undefined, to: undefined }); setQuickRangeKey(null); }}
            >
              {filteredLeads.length} in range <X className="h-3 w-3" />
            </Badge>
          )}

          {/* Industry Filter moved into the main filter row (with Owners /
              Services / Source / Status) — see below. */}
        </div>

        {/* Stage Summary Cards — one small clickable card per actual stage of
            the active pipeline (Pre-sales / Sales). Click to filter the list
            below to that stage; click again to clear. Appointment (if this
            pipeline has one) always renders last with a stronger highlight.
            In Pre-sales, split into a "Pre-Sales" group and an "Appointment"
            group (Appointment, Apnt. Followup/RNR, Discovery Call) with a
            divider between — mirrors how those stages actually flow. */}
        {(() => {
          const renderStageCard = (card) => {
            const isActive = card.clickable !== false && filterStage === card.stage_id;
            return (
              <button
                type="button"
                key={card.stage_id}
                data-testid={`stage-summary-card-${card.stage_id}`}
                onClick={card.clickable === false ? undefined : () => setFilterStage(prev => prev === card.stage_id ? null : card.stage_id)}
                className={`flex-1 min-w-[96px] flex-shrink-0 md:min-w-0 md:flex-shrink text-left px-3 py-2 rounded-lg border transition-all ${
                  card.isHighlighted ? 'shadow-md' : `${bgSecondary} ${borderColor}`
                } ${card.clickable === false ? 'cursor-default' : ''}`}
                style={{
                  ...(card.isHighlighted
                    ? { backgroundColor: card.color, borderColor: card.color }
                    : { borderLeft: `4px solid ${card.color}` }),
                  ...(isActive ? { boxShadow: `0 0 0 2px ${card.color}` } : {}),
                }}
              >
                <p className={`text-[10px] uppercase tracking-wide font-medium truncate ${card.isHighlighted ? 'text-white/85' : textSecondary}`}>
                  {card.name}
                </p>
                <p
                  className="text-lg font-bold mt-0.5 truncate"
                  style={{ color: card.isHighlighted ? '#fff' : card.color }}
                >
                  {card.count}
                </p>
                {card.amount > 0 && (
                  <p className={`text-[10px] font-medium mt-0.5 truncate ${card.isHighlighted ? 'text-white/85' : textSecondary}`}>
                    {formatCurrency(card.amount)}
                  </p>
                )}
              </button>
            );
          };

          if (pipeline === 'all') {
            // All Leads: no summary-card grid — stage filtering here is done
            // via the Status dropdown and the pill row below, so the big
            // 27-card block is omitted.
            return null;
          }

          if (pipeline !== 'pre_sales') {
            // Sales: three full-width groups with dividers — Appointment
            // (Appointment, Apnt. Followup/RNR, Discovery Call), Proposal
            // (Proposal Req/Sent, Proposal Followup/RNR, Quotation) and
            // Invoice (Invoice Req, Invoice Followup/RNR, Invoice Raise).
            // Explicit order per group (not just a filter) since raw stage
            // order doesn't follow this grouping. Anything unmatched (e.g.
            // Lost) trails onto the Invoice group.
            const findSalesCard = (n) => stageCards.find(c => (c.name || '').toLowerCase().trim() === n);
            const salesAppointmentGroup = [
              stageCards.find(c => c.isAppointment),
              stageCards.find(c => c.stage_id === '__apt_followup__'),
              stageCards.find(c => c.stage_id === '__apt_rnr__'),
              findSalesCard('discovery call'),
            ].filter(Boolean);
            const salesProposalGroup = [
              findSalesCard('proposal req'),
              findSalesCard('proposal sent'),
              stageCards.find(c => c.stage_id === '__proposal_followup__'),
              stageCards.find(c => c.stage_id === '__proposal_rnr__'),
              findSalesCard('quotation'),
            ].filter(Boolean);
            // Invoice group is capped to exactly these 4 — no RNR card, no
            // other/leftover stages trailing on — per explicit request.
            const salesInvoiceGroup = [
              findSalesCard('invoice req'),
              stageCards.find(c => c.stage_id === '__invoice_followup__'),
              findSalesCard('invoice raise'),
              findSalesCard('lost'),
            ].filter(Boolean);

            const salesGroupCol = (label, items) => (
              <div className="w-full md:flex-1 min-w-0" key={label}>
                <p className={`text-[10px] uppercase tracking-wide font-semibold mb-1 ${textSecondary}`}>{label}</p>
                <div className="flex gap-2 overflow-x-auto md:overflow-visible no-scrollbar pb-1 md:pb-0">{items.map(renderStageCard)}</div>
              </div>
            );
            const salesDivider = <div className={`hidden md:block w-px self-stretch ${borderColor} border-l`} />;

            return (
              <div className="px-3 md:px-4 pt-3 md:pt-4 flex flex-col md:flex-row items-start gap-3" data-testid="stage-summary-row">
                {salesGroupCol('Appointment', salesAppointmentGroup)}
                {salesDivider}
                {salesGroupCol('Proposal', salesProposalGroup)}
                {salesDivider}
                {salesGroupCol('Invoice', salesInvoiceGroup)}
              </div>
            );
          }

          const PRESALES_GROUP_NAMES = new Set(['prospect', 'lead', 'boss 2026', 'boss2026', 'rnr', 'qualified', 'followup', 'followup rnr', 'follwup rnr']);
          // Explicit order (not just a filter) so Discovery Call — which
          // sits earlier in stageCards' underlying stage order — still
          // renders last within this group, as asked: Appointment, Appoint
          // Followup, RNR Appnt, Apnt. Followup, Apnt RNR, Discovery Call.
          const findCard = (n) => stageCards.find(c => (c.name || '').toLowerCase().trim() === n);
          const appointmentGroup = [
            stageCards.find(c => c.isAppointment),
            findCard('appoint followup'),
            findCard('rnr appnt'),
            stageCards.find(c => c.stage_id === '__apt_followup__'),
            stageCards.find(c => c.stage_id === '__apt_rnr__'),
            findCard('discovery call'),
          ].filter(Boolean);
          const appointmentGroupIds = new Set(appointmentGroup.map(c => c.stage_id));
          const presalesGroup = stageCards.filter(c => !appointmentGroupIds.has(c.stage_id) && (PRESALES_GROUP_NAMES.has((c.name || '').toLowerCase().trim()) || (c.name || '').toLowerCase().startsWith('portfolio')));
          const otherCards = stageCards.filter(c => !presalesGroup.includes(c) && !appointmentGroupIds.has(c.stage_id));

          return (
            <div className="px-3 md:px-4 pt-3 md:pt-4 flex flex-col md:flex-row items-start gap-3" data-testid="stage-summary-row">
              <div className="w-full md:flex-1 min-w-0">
                <p className={`text-[10px] uppercase tracking-wide font-semibold mb-1 ${textSecondary}`}>Pre-Sales</p>
                <div className="flex gap-2 overflow-x-auto md:overflow-visible no-scrollbar pb-1 md:pb-0">{presalesGroup.map(renderStageCard)}</div>
              </div>
              <div className={`hidden md:block w-px self-stretch ${borderColor} border-l`} />
              <div className="w-full md:flex-1 min-w-0">
                <p className={`text-[10px] uppercase tracking-wide font-semibold mb-1 ${textSecondary}`}>Appointment</p>
                <div className="flex gap-2 overflow-x-auto md:overflow-visible no-scrollbar pb-1 md:pb-0">{[...appointmentGroup, ...otherCards].map(renderStageCard)}</div>
              </div>
            </div>
          );
        })()}


        {/* Search + Active Filter */}
        <div className={`px-3 py-3 md:p-4 border-b ${borderColor}`}>
          <div className="flex items-center gap-2 md:gap-3 flex-wrap md:flex-nowrap">
            <div className="relative w-full md:w-auto md:max-w-md md:flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <Input
                placeholder="Search leads..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                data-testid="search-input"
                className={`pl-10 ${bgSecondary} border-none`}
              />
            </div>
            
            {/* Lead Owner Filter */}
            <Select
              value={filterLeadOwner || ''}
              onValueChange={(v) => setFilterLeadOwner(v === 'all' ? null : v)}
            >
              <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[180px] ${bgSecondary}`}>
                <SelectValue placeholder="All Lead Owners" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Lead Owners</SelectItem>
                {teamMembers.map(m => (
                  <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Service Filter — Pre-sales and Sales both use the same
                services list (Settings > Services), matched against the
                lead's `service` field. */}
            <Select
              value={filterService || ''}
              onValueChange={(v) => setFilterService(v === 'all' ? null : v)}
            >
              <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[180px] ${bgSecondary}`} data-testid="service-filter">
                <SelectValue placeholder="All Services" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Services</SelectItem>
                {services.map(s => (
                  <SelectItem key={s.service_id} value={s.name}>{s.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Source Filter — the lead's source (Website, etc.) plus a
                synthetic "Boss 2026" option for BOSS/BNI event registrations
                (is_boss2026). Each option carries its lead count within the
                other active filters. */}
            {(sourceOptions.regular.length > 0 || sourceOptions.boss > 0 || filterSource) && (() => {
              // Flat list of selectable sources (Boss 2026 first, then each
              // configured source), then the currently-selected one if it's
              // not otherwise present (count 0). Pinned entries float to the
              // top, in pin order.
              const entries = [];
              if (sourceOptions.boss > 0 || filterSource === '__boss2026__') {
                entries.push({ value: '__boss2026__', label: 'Boss 2026 / BNI', count: sourceOptions.boss });
              }
              sourceOptions.regular.forEach(([name, c]) => entries.push({ value: name, label: name, count: c }));
              if (filterSource && filterSource !== '__boss2026__' && !entries.some(e => e.value === filterSource)) {
                entries.push({ value: filterSource, label: filterSource, count: 0 });
              }
              const pinIndex = (v) => {
                const i = pinnedSources.indexOf(v);
                return i === -1 ? Number.MAX_SAFE_INTEGER : i;
              };
              const ordered = entries
                .map((e, i) => ({ e, i }))
                .sort((a, b) => (pinIndex(a.e.value) - pinIndex(b.e.value)) || (a.i - b.i))
                .map(({ e }) => e);
              return (
                <Select value={filterSource || ''} onValueChange={(v) => setFilterSource(v === 'all' ? null : v)}>
                  <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[200px] ${bgSecondary}`} data-testid="source-filter">
                    <SelectValue placeholder="All Sources" />
                  </SelectTrigger>
                  <SelectContent className="max-h-[360px]">
                    <SelectItem value="all">All Sources</SelectItem>
                    {ordered.map((e) => {
                      const isPinned = pinnedSources.includes(e.value);
                      return (
                        // Relative wrapper so the pin button can sit as a
                        // sibling of SelectItem (not inside its ItemText).
                        <div key={e.value} className="relative">
                          <SelectItem value={e.value} className="pr-14">
                            <span className="inline-flex items-center gap-1.5">
                              {isPinned && <Pin className="h-3 w-3 text-[#3b82f6] fill-[#3b82f6]" />}
                              {e.label} ({e.count})
                            </span>
                          </SelectItem>
                          {/* Pin / unpin — stop the pointer so clicking it
                              doesn't also select the row or close the menu. */}
                          <button
                            type="button"
                            onPointerDown={(ev) => { ev.preventDefault(); ev.stopPropagation(); }}
                            onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); togglePinnedSource(e.value); }}
                            title={isPinned ? 'Unpin source' : 'Pin source to top'}
                            data-testid={`source-pin-${e.value}`}
                            className={`absolute right-7 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-black/10 z-10 ${isPinned ? 'text-[#3b82f6]' : textSecondary}`}
                          >
                            {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      );
                    })}
                  </SelectContent>
                </Select>
              );
            })()}

            {/* Registered Host Filter — Boss2026 leads: the app.drawlead.com
                host who registered the visitor at the BOSS event. */}
            {pipeline === 'pre_sales' && (() => {
              const hostOptions = [...new Map(leads.filter(l => l.registered_host).map(l => [registeredHostLabel(l), l])).values()]
                .sort((a, b) => (Number(a.registered_host_no) || 99) - (Number(b.registered_host_no) || 99) || a.registered_host.localeCompare(b.registered_host))
                .map(registeredHostLabel);
              if (!hostOptions.length) return null;
              return (
                <Select value={filterHost || ''} onValueChange={(v) => setFilterHost(v === 'all' ? null : v)}>
                  <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[190px] ${bgSecondary}`} data-testid="registered-host-filter">
                    <SelectValue placeholder="All Registered Hosts" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Registered Hosts</SelectItem>
                    {hostOptions.map(h => (
                      <SelectItem key={h} value={h}>{h}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              );
            })()}

            {/* Industry Filter — in the main filter row with the others;
                narrows the whole page (summary cards, pill tabs, list) to one
                main industry, e.g. "Construction (50)". */}
            {(industryOptions.length > 0 || filterIndustry) && (
              <Select value={filterIndustry || ''} onValueChange={(v) => setFilterIndustry(v === 'all' ? null : v)}>
                <SelectTrigger className={`flex-1 min-w-[150px] md:flex-none md:w-[200px] ${bgSecondary}`} data-testid="industry-filter">
                  <SelectValue placeholder="All Industries" />
                </SelectTrigger>
                <SelectContent className="max-h-[360px]">
                  <SelectItem value="all">All Industries ({industryOptions.reduce((n, [, c]) => n + c, 0)})</SelectItem>
                  {filterIndustry && !industryOptions.some(([g]) => g === filterIndustry) && (
                    <SelectItem value={filterIndustry}>{filterIndustry} (0)</SelectItem>
                  )}
                  {industryOptions.map(([g, c]) => (
                    <SelectItem key={g} value={g}>{g} ({c})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* Status Filter — pick a stage from a dropdown instead of the
                summary cards; each option shows its count within the other
                active filters, e.g. "Followup (9)". Mirrors the clickable
                cards (same filterStage), so the two stay in sync. */}
            {stageCards.filter(c => c.clickable !== false).length > 0 && (
              <Select value={filterStage || ''} onValueChange={(v) => setFilterStage(v === 'all' ? null : v)}>
                <SelectTrigger className={`flex-1 min-w-[150px] md:flex-none md:w-[210px] ${bgSecondary}`} data-testid="status-filter">
                  <SelectValue placeholder={`All Status (${baseFilteredLeads.length})`} />
                </SelectTrigger>
                <SelectContent className="max-h-[360px]">
                  <SelectItem value="all">All Status ({baseFilteredLeads.length})</SelectItem>
                  {stageCards.filter(c => c.clickable !== false).map(c => (
                    <SelectItem key={c.stage_id} value={c.stage_id}>
                      <span className="inline-flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: c.color }} />
                        {c.name} ({c.count})
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {pipeline === 'pre_sales' && isAdmin && (
              <Button variant="outline" className={`${bgSecondary} gap-2 whitespace-nowrap`} onClick={() => setShowRoundRobin(true)} data-testid="boss2026-round-robin-btn">
                <Users className="h-4 w-4" /> Round robin
              </Button>
            )}

            {/* Lost Reason Type Filter — only shown while viewing the Lost stage */}
            {isViewingLostStage && (
              <Select
                value={filterLostReasonType || ''}
                onValueChange={(v) => setFilterLostReasonType(v === 'all' ? null : v)}
              >
                <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[180px] ${bgSecondary}`} data-testid="lost-reason-filter">
                  <SelectValue placeholder="All Lost Reasons" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Lost Reasons</SelectItem>
                  {lostReasons.map(r => (
                    <SelectItem key={r.reason_id} value={r.name}>{r.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* Active Filters */}
            {(filterStage || filterLeadOwner || filterService || filterIndustry || filterSource || (filterHost && pipeline === 'pre_sales')) && (
              <div className="flex items-center gap-2 flex-wrap w-full md:w-auto">
                <span className={`text-sm ${textSecondary}`}>Filters:</span>
                {filterStage && (
                  <Badge
                    className="flex items-center gap-1 cursor-pointer hover:opacity-80"
                    style={{ backgroundColor: stages.find(s => s.stage_id === filterStage)?.color || '#3b82f6' }}
                    onClick={() => setFilterStage(null)}
                  >
                    {stages.find(s => s.stage_id === filterStage)?.name}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {filterLeadOwner && (
                  <Badge
                    className="flex items-center gap-1 cursor-pointer hover:opacity-80 bg-purple-500"
                    onClick={() => setFilterLeadOwner(null)}
                  >
                    {teamMembers.find(m => m.user_id === filterLeadOwner)?.name || 'Owner'}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {filterService && (
                  <Badge
                    className="flex items-center gap-1 cursor-pointer hover:opacity-80 bg-teal-500"
                    onClick={() => setFilterService(null)}
                  >
                    {filterService}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {filterIndustry && (
                  <Badge
                    className="flex items-center gap-1 cursor-pointer hover:opacity-80 bg-indigo-500"
                    onClick={() => setFilterIndustry(null)}
                    data-testid="industry-filter-chip"
                  >
                    {filterIndustry}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {filterSource && (
                  <Badge
                    className="flex items-center gap-1 cursor-pointer hover:opacity-80 bg-emerald-600"
                    onClick={() => setFilterSource(null)}
                    data-testid="source-filter-chip"
                  >
                    {filterSource === '__boss2026__' ? 'Boss 2026 / BNI' : filterSource}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {filterHost && pipeline === 'pre_sales' && (
                  <Badge
                    className="flex items-center gap-1 cursor-pointer hover:opacity-80 bg-red-500"
                    onClick={() => setFilterHost(null)}
                  >
                    Host: {filterHost}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Main Content */}
        <div className="flex-1 overflow-auto p-3 md:p-4">
          {loading ? (
            <div className={`text-center py-12 ${textSecondary}`}>Loading...</div>
          ) : loadError ? (
            <div className={`text-center py-12 ${textSecondary}`} data-testid="leads-load-error">
              <p className={textPrimary}>Couldn't load leads — the server may be restarting</p>
              <p className="text-sm mb-3">Check your connection and try again</p>
              <Button variant="outline" onClick={() => loadAllWithRetry()} data-testid="leads-load-retry-btn">Retry</Button>
            </div>
          ) : (
            <ListView
              leads={filteredLeads}
              stageCountLeads={baseFilteredLeads}
              stageFilter={filterStage}
              onStageFilterChange={setFilterStage}
              stages={stages}
              customFields={customFields}
              onEdit={openEditLead}
              onDelete={leadPerms.can_delete ? deleteLead : null}
              onStageChange={updateLeadStage}
              onViewQuotation={setViewingQuotationId}
              onQuickStatus={setQuickStatusLead}
              onQuickRemark={openQuickRemark}
              formatDate={formatDate}
              isDark={isDark}
              textPrimary={textPrimary}
              textSecondary={textSecondary}
              borderColor={borderColor}
              bgSecondary={bgSecondary}
            />
          )}
        </div>
        </>
        )}

        {/* ============== MODALS ============== */}

        {/* Add/Edit Lead Modal - Comprehensive Form */}
        <Dialog open={showAddLeadModal} onOpenChange={setShowAddLeadModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-4xl max-h-[85vh] overflow-y-auto`}>
            <DialogHeader>
              <DialogTitle>{editingLead ? 'Edit Lead' : 'Add New Lead'}</DialogTitle>
            </DialogHeader>
            <Tabs defaultValue="lead" className="w-full">
              <TabsList className={`grid w-full grid-cols-3 ${bgSecondary}`}>
                <TabsTrigger value="lead">Lead Details</TabsTrigger>
                <TabsTrigger value="appointments" data-testid="appointments-tab-trigger">Appointments</TabsTrigger>
                <TabsTrigger value="followup" className="gap-1.5">
                  Follow-up
                  {(editingLead?.followups?.length > 0) && (
                    <span className="inline-flex items-center justify-center h-4 w-4 rounded-full bg-[#14b8a6] text-white text-[10px] font-bold">
                      {editingLead.followups.length}
                    </span>
                  )}
                </TabsTrigger>
              </TabsList>

              {/* Lead Details Tab — merged Basic Details + Lead Details into one tab */}
              <TabsContent value="lead" className="space-y-4 mt-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Name *</label>
                    <Input
                      value={leadForm.name}
                      onChange={(e) => setLeadForm({ ...leadForm, name: e.target.value })}
                      placeholder="Lead name"
                      data-testid="lead-name-input"
                      className={bgSecondary}
                    />
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Location</label>
                    <Input
                      value={leadForm.location}
                      onChange={(e) => setLeadForm({ ...leadForm, location: e.target.value })}
                      placeholder="City, State"
                      className={bgSecondary}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Email</label>
                    <Input
                      type="email"
                      value={leadForm.email}
                      onChange={(e) => setLeadForm({ ...leadForm, email: e.target.value })}
                      placeholder="email@example.com"
                      className={bgSecondary}
                    />
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Phone</label>
                    <Input
                      value={leadForm.phone}
                      onChange={(e) => setLeadForm({ ...leadForm, phone: e.target.value })}
                      placeholder="+91 98765 43210"
                      className={bgSecondary}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Website</label>
                    <Input
                      value={leadForm.website}
                      onChange={(e) => setLeadForm({ ...leadForm, website: e.target.value })}
                      placeholder="https://example.com"
                      className={bgSecondary}
                    />
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Social Media</label>
                    <Input
                      value={leadForm.social_media}
                      onChange={(e) => setLeadForm({ ...leadForm, social_media: e.target.value })}
                      placeholder="Instagram/LinkedIn URL"
                      className={bgSecondary}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Company Name</label>
                    <Input
                      value={leadForm.company_name}
                      onChange={(e) => setLeadForm({ ...leadForm, company_name: e.target.value })}
                      placeholder="Company / Business name"
                      className={bgSecondary}
                      data-testid="lead-company-name-input"
                    />
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>What do you do?</label>
                    <Input
                      value={leadForm.what_do_you_do}
                      onChange={(e) => setLeadForm({ ...leadForm, what_do_you_do: e.target.value })}
                      placeholder="e.g. Build a new website"
                      className={bgSecondary}
                      data-testid="lead-what-do-you-do-input"
                    />
                  </div>
                </div>
                {/* Quick Remarks — top-level note about anything on this lead */}
                <div>
                  <label className={`text-sm ${textSecondary} block mb-1`}>Remarks</label>
                  <textarea
                    value={leadForm.notes || ''}
                    onChange={(e) => setLeadForm({ ...leadForm, notes: e.target.value })}
                    placeholder="Write anything about this lead — call summary, blockers, next move…"
                    rows={3}
                    className={`w-full px-3 py-2 rounded-md border ${borderColor} ${bgSecondary} ${textPrimary} text-sm focus:outline-none focus:ring-2 focus:ring-[#6366f1]/40`}
                    data-testid="lead-remarks-input"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Stage</label>
                    <Select
                      value={leadForm.stage_id}
                      onValueChange={(v) => setLeadForm({ ...leadForm, stage_id: v })}
                    >
                      <SelectTrigger className={bgSecondary}><SelectValue placeholder="Select stage" /></SelectTrigger>
                      <SelectContent>
                        {/* Discovery Call is Sales-owned — hide it here in Pre-sales
                            rather than let it be picked and rejected on save. */}
                        {stages.filter(s => !(pipeline === 'pre_sales' && (s.name || '').toLowerCase().trim() === 'discovery call')).map(s => (
                          <SelectItem key={s.stage_id} value={s.stage_id}>
                            <div className="flex items-center gap-2">
                              <div className="w-3 h-3 rounded" style={{ backgroundColor: s.color }} />
                              {s.name}
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Source</label>
                    <Select
                      value={leadForm.source || ''}
                      onValueChange={(v) => {
                        if (v === '__add_new__') {
                          setShowSourcesModal(true);
                        } else {
                          setLeadForm({ ...leadForm, source: v });
                        }
                      }}
                    >
                      <SelectTrigger className={bgSecondary} data-testid="lead-source-select"><SelectValue placeholder="Select source" /></SelectTrigger>
                      <SelectContent>
                        {/* Historical/sheet-synced leads can carry a source value that
                            isn't in the curated list — keep it selectable (instead of
                            silently blanking out) until it's picked again or replaced. */}
                        {leadForm.source && !sources.some(s => s.name === leadForm.source) && (
                          <SelectItem value={leadForm.source}>{leadForm.source} (not in list)</SelectItem>
                        )}
                        {sources.map(s => (
                          <SelectItem key={s.source_id} value={s.name}>{s.name}</SelectItem>
                        ))}
                        <SelectItem value="__add_new__" className="text-blue-400">+ Add New Source</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                
                {editingLead?.is_boss2026 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className={`text-sm ${textSecondary} block mb-1`}>Registered Host</label>
                      <Input
                        value={registeredHostLabel(editingLead) || 'Not sent yet'}
                        readOnly
                        className={`${bgSecondary} border-none`}
                        data-testid="lead-registered-host"
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Lead Owner</label>
                    {(() => {
                      const canChangeOwner = !editingLead || editingLead.created_by === currentUser?.user_id || isAdmin;
                      return (
                        <>
                          <Select
                            value={leadForm.lead_owner}
                            onValueChange={(v) => setLeadForm({ ...leadForm, lead_owner: v })}
                            disabled={!canChangeOwner}
                          >
                            <SelectTrigger className={bgSecondary}><SelectValue placeholder="Select owner" /></SelectTrigger>
                            <SelectContent>
                              {teamMembers.map(m => (
                                <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {!canChangeOwner && (
                            <p className={`text-xs ${textSecondary} mt-1`}>Only the lead's creator can change the owner.</p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Services</label>
                    <div className="flex gap-2">
                      <Select
                        value={leadForm.service}
                        onValueChange={(v) => {
                          if (v === '__add_new__') {
                            setShowAddServiceModal(true);
                          } else {
                            setLeadForm({ ...leadForm, service: v });
                          }
                        }}
                      >
                        <SelectTrigger className={`${bgSecondary} flex-1`}><SelectValue placeholder="Select service" /></SelectTrigger>
                        <SelectContent>
                          {services.map(s => (
                            <SelectItem key={s.service_id} value={s.name}>{s.name}</SelectItem>
                          ))}
                          <SelectItem value="__add_new__" className="text-blue-400">+ Add New Service</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>
                
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Priority</label>
                    <Select
                      value={leadForm.priority}
                      onValueChange={(v) => setLeadForm({ ...leadForm, priority: v })}
                    >
                      <SelectTrigger className={bgSecondary}><SelectValue placeholder="Select priority" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="High">High</SelectItem>
                        <SelectItem value="Medium">Medium</SelectItem>
                        <SelectItem value="Low">Low</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Lead Type</label>
                    <Select
                      value={leadForm.lead_type}
                      onValueChange={(v) => setLeadForm({ ...leadForm, lead_type: v })}
                    >
                      <SelectTrigger className={bgSecondary}><SelectValue placeholder="Select type" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Inbound">Inbound</SelectItem>
                        <SelectItem value="Outbound">Outbound</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Date of Lead</label>
                    <Input
                      type="date"
                      value={leadForm.date_of_lead}
                      onChange={(e) => setLeadForm({ ...leadForm, date_of_lead: e.target.value })}
                      className={bgSecondary}
                    />
                  </div>
                </div>
                
                <div>
                  <label className={`text-sm ${textSecondary} block mb-1`}>Industry</label>
                  <Select
                    value={leadForm.industry}
                    onValueChange={(v) => {
                      if (v === '__add_new__') {
                        setShowAddIndustryModal(true);
                      } else {
                        setLeadForm({ ...leadForm, industry: v });
                      }
                    }}
                  >
                    <SelectTrigger className={bgSecondary}><SelectValue placeholder="Select industry" /></SelectTrigger>
                    <SelectContent>
                      {industries.map(i => (
                        <SelectItem key={i.industry_id} value={i.name}>{i.name}</SelectItem>
                      ))}
                      <SelectItem value="__add_new__" className="text-blue-400">+ Add New Industry</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                
                <div className={`p-4 rounded-lg border ${borderColor} space-y-4`}>
                  <h4 className={`text-sm font-medium ${textPrimary}`}>Documents & Estimation</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className={`text-sm ${textSecondary} block mb-1`}>Estimation Amount (₹)</label>
                      <Input
                        type="number"
                        value={leadForm.estimation}
                        onChange={(e) => setLeadForm({ ...leadForm, estimation: e.target.value })}
                        placeholder="50000"
                        className={bgSecondary}
                      />
                    </div>
                    <div>
                      <label className={`text-sm ${textSecondary} block mb-1`}>Quotation Link</label>
                      <Input
                        value={leadForm.quotation_link}
                        onChange={(e) => setLeadForm({ ...leadForm, quotation_link: e.target.value })}
                        placeholder="https://drive.google.com/..."
                        className={bgSecondary}
                      />
                    </div>
                  </div>
                  <div>
                    <label className={`text-sm ${textSecondary} block mb-1`}>Proposal Link</label>
                    <Input
                      value={leadForm.proposal_link}
                      onChange={(e) => setLeadForm({ ...leadForm, proposal_link: e.target.value })}
                      placeholder="https://drive.google.com/..."
                      className={bgSecondary}
                    />
                  </div>
                </div>
              </TabsContent>

              {/* Appointments Tab */}
              <TabsContent value="appointments" className="mt-4" data-testid="appointments-tab-content">
                {editingLead ? (
                  <div className="space-y-4">
                    <div className={`p-4 rounded-lg border ${borderColor}`}>
                      <div className="flex items-center justify-between mb-2">
                        <h4 className={`text-sm font-medium ${textPrimary}`}>Current Appointment</h4>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setShowRescheduleForm((v) => !v);
                            if (editingLead.appointment_at) {
                              const d = new Date(editingLead.appointment_at);
                              setRescheduleDate(d.toISOString().split('T')[0]);
                              setRescheduleTime(d.toTimeString().slice(0, 5));
                            }
                            setRescheduleReason('');
                          }}
                          data-testid="reschedule-appointment-btn"
                        >
                          <Calendar className="h-4 w-4 mr-1" /> Reschedule
                        </Button>
                      </div>
                      {editingLead.appointment_at ? (
                        <p className={`text-sm ${textPrimary}`}>
                          {new Date(editingLead.appointment_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                        </p>
                      ) : (
                        <p className={`text-sm ${textSecondary}`}>No appointment booked yet</p>
                      )}

                      {showRescheduleForm && (
                        <div className={`mt-3 pt-3 border-t ${borderColor} space-y-3`}>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <Label className={textSecondary}>Date</Label>
                              <Input type="date" value={rescheduleDate} onChange={(e) => setRescheduleDate(e.target.value)} className={bgSecondary} />
                            </div>
                            <div>
                              <Label className={textSecondary}>Time</Label>
                              <Input type="time" value={rescheduleTime} onChange={(e) => setRescheduleTime(e.target.value)} className={bgSecondary} />
                            </div>
                          </div>
                          <div>
                            <Label className={textSecondary}>Reason for reschedule</Label>
                            <Textarea
                              value={rescheduleReason}
                              onChange={(e) => setRescheduleReason(e.target.value)}
                              placeholder="Why is this appointment being rescheduled?"
                              className={bgSecondary}
                              rows={2}
                            />
                          </div>
                          <div className="flex gap-2">
                            <Button
                              onClick={rescheduleAppointment}
                              disabled={rescheduling}
                              className="bg-[#3b82f6] hover:bg-[#2563eb]"
                              data-testid="save-reschedule-btn"
                            >
                              {rescheduling ? 'Saving...' : 'Save New Date/Time'}
                            </Button>
                            <Button variant="ghost" onClick={() => setShowRescheduleForm(false)}>Cancel</Button>
                          </div>
                        </div>
                      )}
                    </div>

                    <div>
                      <h4 className={`text-sm font-medium ${textPrimary} mb-3`}>Appointment History</h4>
                      <div className="space-y-3 max-h-[300px] overflow-y-auto">
                        {(editingLead.appointment_history || []).length === 0 ? (
                          <p className={`text-sm ${textSecondary} text-center py-4`}>No appointment history yet</p>
                        ) : (
                          [...(editingLead.appointment_history || [])].reverse().map((h, idx) => (
                            <div key={idx} className={`p-3 rounded-lg ${bgSecondary}`}>
                              <div className="flex items-center gap-2 mb-1">
                                <Clock className="h-4 w-4 text-blue-400" />
                                <span className={`text-xs ${textSecondary}`}>
                                  {new Date(h.changed_at).toLocaleString()} by {h.changed_by_name || 'Unknown'}
                                </span>
                              </div>
                              <p className={`text-sm ${textPrimary}`}>
                                Set to {new Date(h.appointment_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                              </p>
                              {h.reason && <p className={`text-xs ${textSecondary} mt-1`}>Reason: {h.reason}</p>}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className={`text-center py-8 ${textSecondary}`}>
                    <Calendar className="h-12 w-12 mx-auto mb-3 opacity-50" />
                    <p>Save the lead first to manage appointments</p>
                  </div>
                )}
              </TabsContent>

              {/* Follow-up Tab */}
              <TabsContent value="followup" className="mt-4">
                {editingLead ? (
                  <div className="space-y-4">
                    <div className={`p-4 rounded-lg border ${borderColor}`}>
                      <h4 className={`text-sm font-medium ${textPrimary} mb-3`}>Add New Follow-up</h4>
                      <Textarea
                        value={followUpRemarks}
                        onChange={(e) => setFollowUpRemarks(e.target.value)}
                        placeholder="Enter follow-up remarks..."
                        className={`${bgSecondary} mb-3`}
                        rows={3}
                      />
                      <Button 
                        onClick={async () => {
                          if (!followUpRemarks.trim()) {
                            toast.error('Please enter remarks');
                            return;
                          }
                          try {
                            await axios.post(`${API}/api/leads-v2/leads/${editingLead.lead_id}/followups`, {
                              remarks: followUpRemarks.trim()
                            }, { headers });
                            toast.success('Follow-up added');
                            setFollowUpRemarks('');
                            loadLeads();
                            // Refresh editingLead data
                            const res = await axios.get(`${API}/api/leads-v2/leads`, { headers });
                            const updatedLead = res.data.find(l => l.lead_id === editingLead.lead_id);
                            if (updatedLead) setEditingLead(updatedLead);
                          } catch (error) {
                            toast.error('Failed to add follow-up');
                          }
                        }}
                        className="bg-[#3b82f6] hover:bg-[#2563eb]"
                      >
                        <Plus className="h-4 w-4 mr-2" /> Add Follow-up
                      </Button>
                    </div>
                    
                    <div>
                      <h4 className={`text-sm font-medium ${textPrimary} mb-3`}>Follow-up History</h4>
                      <div className="space-y-3 max-h-[300px] overflow-y-auto">
                        {(editingLead.followups || []).length === 0 ? (
                          <p className={`text-sm ${textSecondary} text-center py-4`}>No follow-ups yet</p>
                        ) : (
                          [...(editingLead.followups || [])].reverse().map((fu, idx) => (
                            <div key={fu.followup_id || idx} className={`p-3 rounded-lg ${bgSecondary}`}>
                              <div className="flex items-center gap-2 mb-2">
                                <Clock className="h-4 w-4 text-blue-400" />
                                <span className={`text-xs ${textSecondary}`}>
                                  {new Date(fu.date).toLocaleString()} by {fu.created_by_name || 'Unknown'}
                                </span>
                              </div>
                              <p className={`text-sm ${textPrimary}`}>{fu.remarks}</p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div>
                      <h4 className={`text-sm font-medium ${textPrimary} mb-3 flex items-center gap-1.5`}>
                        <PhoneMissed className="h-4 w-4 text-red-400" /> RNR History
                        <span className="inline-flex items-center justify-center h-5 min-w-[20px] px-1.5 rounded-full text-[11px] font-bold bg-red-500 text-white">
                          {(editingLead.rnr_history || []).length}
                        </span>
                        <span className={`text-xs font-normal ${textSecondary}`}>
                          — contacted {(editingLead.rnr_history || []).length} time{(editingLead.rnr_history || []).length === 1 ? '' : 's'}
                        </span>
                      </h4>
                      <div className="space-y-3 max-h-[220px] overflow-y-auto" data-testid="lead-rnr-history">
                        {(editingLead.rnr_history || []).length === 0 ? (
                          <p className={`text-sm ${textSecondary} text-center py-4`}>No RNR (ring-no-response) attempts logged yet</p>
                        ) : (
                          [...(editingLead.rnr_history || [])].reverse().map((h, idx) => (
                            <div key={idx} className={`p-3 rounded-lg ${bgSecondary}`} data-testid={`rnr-history-row-${idx}`}>
                              <div className="flex items-center gap-2 mb-1">
                                <PhoneMissed className="h-4 w-4 text-red-400" />
                                <span className={`text-xs ${textSecondary}`}>
                                  Attempt #{(editingLead.rnr_history || []).length - idx} — clicked {new Date(h.clicked_at).toLocaleString()} by {h.by_user_name || 'Unknown'}
                                </span>
                              </div>
                              <p className={`text-sm ${textPrimary}`}>
                                Retry set for {new Date(h.entered_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                              </p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div>
                      <h4 className={`text-sm font-medium ${textPrimary} mb-3 flex items-center gap-1.5`}>
                        <History className="h-4 w-4" /> Timeline
                        <span className={`text-xs font-normal ${textSecondary}`}>— every action on this lead, lead creation to invoice raise</span>
                      </h4>
                      <div className="space-y-3 max-h-[400px] overflow-y-auto" data-testid="lead-timeline">
                        {[
                          ...(editingLead.stage_history || []).map(h => ({
                            ...h, _type: 'stage_change', _at: h.changed_at, _by: h.by_user_name,
                            _text: `Moved to ${h.stage_name || 'a stage'}`,
                          })),
                          ...(editingLead.rnr_history || []).map(h => ({
                            ...h, _type: 'rnr', _at: h.clicked_at, _by: h.by_user_name,
                            _text: `RNR logged — retry set for ${new Date(h.entered_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`,
                          })),
                          ...(editingLead.apt_followups || []).map(h => ({
                            ...h, _type: 'apt_followup', _at: h.clicked_at, _by: h.by_user_name,
                            _text: `Appointment follow-up logged — next on ${new Date(h.entered_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`,
                          })),
                          ...(editingLead.apt_rnr_history || []).map(h => ({
                            ...h, _type: 'apt_rnr', _at: h.clicked_at, _by: h.by_user_name,
                            _text: `Appointment RNR logged — retry set for ${new Date(h.entered_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`,
                          })),
                          ...(editingLead.appointment_history || []).map(h => ({
                            ...h, _type: 'appointment', _at: h.changed_at || h.appointment_at, _by: h.changed_by_name,
                            _text: h.reason || 'Appointment updated',
                          })),
                        ]
                          .filter(h => h._at)
                          .sort((a, b) => new Date(b._at) - new Date(a._at))
                          .map((h, idx) => {
                            const meta = TIMELINE_TYPE_META[h._type] || TIMELINE_TYPE_META.stage_change;
                            const Icon = meta.icon;
                            return (
                              <div key={idx} className={`p-3 rounded-lg ${bgSecondary}`} data-testid={`timeline-${h._type}-${idx}`}>
                                <div className="flex items-center gap-2 mb-1">
                                  <Icon className={`h-4 w-4 ${meta.color}`} />
                                  <span className={`text-xs ${textSecondary}`}>
                                    {new Date(h._at).toLocaleString()} by {h._by || 'Unknown'}
                                  </span>
                                </div>
                                <p className={`text-sm ${textPrimary}`}>{h._text}</p>
                              </div>
                            );
                          })}
                        {editingLead.created_at && (
                          <div className={`p-3 rounded-lg ${bgSecondary}`} data-testid="timeline-created">
                            <div className="flex items-center gap-2 mb-1">
                              <Calendar className="h-4 w-4 text-green-400" />
                              <span className={`text-xs ${textSecondary}`}>{new Date(editingLead.created_at).toLocaleString()}</span>
                            </div>
                            <p className={`text-sm ${textPrimary}`}>Lead created</p>
                          </div>
                        )}
                        {(editingLead.stage_history || []).length === 0 && (editingLead.rnr_history || []).length === 0 &&
                          (editingLead.apt_followups || []).length === 0 && (editingLead.apt_rnr_history || []).length === 0 &&
                          (editingLead.appointment_history || []).length === 0 && !editingLead.created_at && (
                          <p className={`text-sm ${textSecondary} text-center py-4`}>No timeline events yet</p>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className={`text-center py-8 ${textSecondary}`}>
                    <MessageSquare className="h-12 w-12 mx-auto mb-3 opacity-50" />
                    <p>Save the lead first to add follow-ups</p>
                  </div>
                )}
              </TabsContent>
            </Tabs>
            
            {/* Stage Transition Tabs - visible only when editing existing lead */}
            {editingLead && stages.length > 0 && (
              <div className={`border-t ${borderColor} pt-3 mt-1`} data-testid="stage-transition-tabs">
                <p className={`text-xs ${textSecondary} mb-2 uppercase tracking-wide`}>Move to Stage</p>
                {editingLead.promoted_to_sales && (
                  <p className={`text-xs ${textSecondary} mb-2`} data-testid="promoted-to-sales-note">
                    This lead's appointment has been booked and it now lives in the Sales pipeline — change its stage from the Sales tab instead.
                  </p>
                )}
                {editingLead.lost_reason_type && (
                  <div className={`text-xs ${textSecondary} mb-2 p-2 rounded-lg border border-red-400/30 bg-red-400/5`} data-testid="lost-reason-note">
                    <span className="font-semibold text-red-400">Lost — {editingLead.lost_reason_type}</span>
                    {editingLead.lost_summary && <span>: {editingLead.lost_summary}</span>}
                  </div>
                )}
                {(() => {
                  // Same Pre-Sales / Appointment split as the stage summary
                  // cards row, applied to these buttons too — Pre-sales only,
                  // Sales keeps its existing single flat row.
                  const PRESALES_GROUP_NAMES = new Set(['prospect', 'lead', 'boss 2026', 'boss2026', 'rnr', 'qualified', 'followup', 'followup rnr', 'follwup rnr']);
                  const APPOINTMENT_GROUP_NAMES = new Set(['appoinment', 'appointment', 'appointment reshuedule', 'appointment reschedule', 'appointment rescheule', 'appoint followup', 'rnr appnt', 'discovery call']);
                  const classifyStageGroup = (stage) => {
                    const n = (stage.name || '').toLowerCase().trim();
                    if (APPOINTMENT_GROUP_NAMES.has(n)) return 'appointment';
                    if (PRESALES_GROUP_NAMES.has(n) || n.startsWith('portfolio')) return 'presales';
                    return 'other';
                  };

                  // Sales pipeline: same idea, split into its own three lines —
                  // Appointment/Discovery, Proposal, Invoice — via the shared
                  // classifySalesStageGroup helper (module scope, also used by
                  // the Stage Summary Cards row above). Any stage that matches
                  // none of them still shows, in a trailing "Other" line.

                  const renderStageButton = (stage) => {
                    const isCurrent = leadForm.stage_id === stage.stage_id;
                    const stageNameLower = (stage.name || '').toLowerCase().trim();
                    const needsAppointment = stageNameLower === 'appoinment' || stageNameLower === 'appointment' || stageNameLower === 'appointment reshuedule' || stageNameLower === 'appointment reschedule' || stageNameLower === 'appointment rescheule';
                    const needsFollowup = stageNameLower === 'followup' || stageNameLower === 'follow-up' || stageNameLower === 'prospect followup' || stageNameLower === 'follow up';
                    const needsRnr = stageNameLower === 'rnr' || stageNameLower === 'followup rnr' || stageNameLower === 'follwup rnr';
                    const needsDiscoveryCall = stageNameLower === 'discovery call';
                    // Discovery Call is Sales-owned — Pre-sales sees it read-only
                    // (see get_leads' merge-back) and can never move a lead there.
                    const isLockedDiscoveryCall = needsDiscoveryCall && pipeline === 'pre_sales';
                    // Moving to Lost asks why first — Pre-sales only for now.
                    const needsLostReason = stageNameLower === 'lost' && pipeline === 'pre_sales';
                    // Proposal/Invoice Followup & RNR quick actions attach to
                    // these two anchor stages the same way Apt. Followup/RNR
                    // attach to Appointment.
                    const needsProposalSent = stageNameLower === 'proposal sent';
                    const needsInvoiceReq = stageNameLower === 'invoice req';
                    // Deal Closed asks for the payment details first (popup).
                    const needsDealClosed = stageNameLower === 'deal closed';

                    const openStageDatePopup = (kind, existingISO) => {
                      const ex = existingISO ? new Date(existingISO) : null;
                      const today = new Date();
                      const initialDate = (ex && !isNaN(ex)) ? ex.toISOString().slice(0, 10) : today.toISOString().slice(0, 10);
                      const initialTime = (ex && !isNaN(ex))
                        ? `${String(ex.getHours()).padStart(2, '0')}:${String(ex.getMinutes()).padStart(2, '0')}`
                        : '10:00';
                      setStageDateValue(initialDate);
                      setStageTimeValue(initialTime);
                      setStageDateModal({ stage, kind });
                    };

                    // Renders a Followup/RNR quick-action button pair for the
                    // given anchor stage's kind prefix — click-to-log an
                    // attempt via the same date/time popup, without moving
                    // the lead off `stage`. Shared by Apt./Proposal/Invoice.
                    const renderQuickActionPair = (idPrefix, followupLabel, rnrLabel, followupField, rnrField, includeRnr = true) => (
                      <>
                        <button
                          type="button"
                          data-testid={`${idPrefix}-followup-btn`}
                          onClick={() => openStageDatePopup(`${idPrefix}_followup`, editingLead?.[`${idPrefix}_followup_at`] || '')}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium border-2 border-dashed transition-all ${textSecondary} hover:opacity-80`}
                          style={{ borderColor: stage.color, color: stage.color }}
                        >
                          {followupLabel}
                          {(editingLead?.[followupField]?.length > 0) && (
                            <span
                              className="ml-1.5 inline-flex items-center justify-center h-4 w-4 rounded-full text-[10px] font-bold"
                              style={{ backgroundColor: stage.color, color: '#ffffff' }}
                              data-testid={`${idPrefix}-followup-count-badge`}
                            >
                              {editingLead[followupField].length}
                            </span>
                          )}
                        </button>
                        {includeRnr && (
                          <button
                            type="button"
                            data-testid={`${idPrefix}-rnr-btn`}
                            onClick={() => openStageDatePopup(`${idPrefix}_rnr`, editingLead?.[`${idPrefix}_rnr_at`] || '')}
                            className={`px-3 py-1.5 rounded-full text-xs font-medium border-2 border-dashed transition-all ${textSecondary} hover:opacity-80`}
                            style={{ borderColor: stage.color, color: stage.color }}
                          >
                            {rnrLabel}
                            {(editingLead?.[rnrField]?.length > 0) && (
                              <span
                                className="ml-1.5 inline-flex items-center justify-center h-4 w-4 rounded-full text-[10px] font-bold"
                                style={{ backgroundColor: stage.color, color: '#ffffff' }}
                                data-testid={`${idPrefix}-rnr-count-badge`}
                              >
                                {editingLead[rnrField].length}
                              </span>
                            )}
                          </button>
                        )}
                      </>
                    );

                    return (
                      <React.Fragment key={stage.stage_id}>
                        <button
                          type="button"
                          data-testid={`stage-tab-${stage.stage_id}`}
                          disabled={isLockedDiscoveryCall}
                          title={isLockedDiscoveryCall ? 'Only Sales can move a lead to Discovery Call' : undefined}
                          onClick={async () => {
                            if (isLockedDiscoveryCall) {
                              toast.error('Discovery Call can only be set from the Sales tab');
                              return;
                            }
                            // RNR can be clicked again even while already on the RNR
                            // stage — every ring-no-response attempt is its own logged
                            // entry, not just the first one that moved the stage here.
                            if (isCurrent && !needsRnr) return;
                            if (needsLostReason) {
                              setLostReasonType('');
                              setLostReasonOther('');
                              setLostSummary('');
                              setLostReasonModal({ stage });
                              return;
                            }
                            // Deal Closed — open the payment-capture popup,
                            // pre-filling from any values already saved on the lead.
                            if (needsDealClosed) {
                              setDealForm({
                                first_payment_date: editingLead?.deal_first_payment_date || todayYmd(),
                                project_amount: editingLead?.deal_project_amount != null ? String(editingLead.deal_project_amount) : (editingLead?.estimation != null ? String(editingLead.estimation) : ''),
                                advance_amount: editingLead?.deal_advance_amount != null ? String(editingLead.deal_advance_amount) : '',
                                payment_date: editingLead?.deal_payment_date || todayYmd(),
                                payer_name: editingLead?.deal_payer_name || editingLead?.name || '',
                                record: editingLead?.deal_record || '',
                              });
                              setDealClosedModal({ stage });
                              return;
                            }
                            // Open mini date/time popup for Appointment, Followup & RNR stages.
                            if (needsAppointment || needsFollowup || needsRnr) {
                              const existingISO = needsAppointment
                                ? (editingLead?.appointment_at || '')
                                : needsFollowup
                                ? (editingLead?.followup_at || '')
                                : (editingLead?.rnr_at || '');
                              openStageDatePopup(needsAppointment ? 'appointment' : needsFollowup ? 'followup' : 'rnr', existingISO);
                              return;
                            }
                            try {
                              await axios.put(
                                `${API}/api/leads-v2/leads/${editingLead.lead_id}/stage`,
                                { stage_id: stage.stage_id },
                                { headers }
                              );
                              setLeadForm({ ...leadForm, stage_id: stage.stage_id });
                              setEditingLead({ ...editingLead, stage_id: stage.stage_id });
                              toast.success(`Moved to ${stage.name}`);
                              loadLeads();
                              loadStats();
                              const stageName = (stage.name || '').toLowerCase().trim();
                              if (stageName === 'invoice raise' || stageName === 'invoice_raise' || stageName === 'invoiceraise') {
                                const leadForRaise = { ...editingLead, stage_id: stage.stage_id };
                                setEditingLead(null);
                                setInvoiceRaiseLead(leadForRaise);
                              }
                              if (isQuotationStageName(stageName)) {
                                const leadForQuotation = { ...editingLead, stage_id: stage.stage_id };
                                setEditingLead(null);
                                setQuotationLead(leadForQuotation);
                              }
                            } catch (e) {
                              toast.error(e?.response?.data?.detail || 'Failed to change stage');
                            }
                          }}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium border-2 transition-all ${
                            isCurrent ? 'text-white' : `${textSecondary} hover:opacity-80`
                          } ${isLockedDiscoveryCall ? 'opacity-50 cursor-not-allowed' : ''}`}
                          style={{
                            borderColor: stage.color,
                            backgroundColor: isCurrent ? stage.color : 'transparent',
                            color: isCurrent ? '#fff' : stage.color,
                          }}
                        >
                          {isLockedDiscoveryCall && <Lock className="inline h-3 w-3 mr-1 -mt-0.5" />}
                          {stage.name}
                          {needsFollowup && (editingLead?.followups?.length > 0) && (
                            <span
                              className="ml-1.5 inline-flex items-center justify-center h-4 w-4 rounded-full text-[10px] font-bold"
                              style={{
                                backgroundColor: isCurrent ? '#ffffff' : stage.color,
                                color: isCurrent ? stage.color : '#ffffff',
                              }}
                              data-testid="followup-count-badge"
                            >
                              {editingLead.followups.length}
                            </span>
                          )}
                          {needsRnr && (editingLead?.rnr_history?.length > 0) && (
                            <span
                              className="ml-1.5 inline-flex items-center justify-center h-4 w-4 rounded-full text-[10px] font-bold"
                              style={{
                                backgroundColor: isCurrent ? '#ffffff' : stage.color,
                                color: isCurrent ? stage.color : '#ffffff',
                              }}
                              data-testid="rnr-count-badge"
                            >
                              {editingLead.rnr_history.length}
                            </span>
                          )}
                        </button>
                        {/* Followup / RNR quick actions — available once the lead is
                            actually on the relevant anchor stage (Appointment,
                            Proposal Sent, Invoice Req). Logging either keeps the
                            lead on that same stage_id; they don't move it forward. */}
                        {needsAppointment && isCurrent && renderQuickActionPair('apt', 'Apt. Followup', 'Apt. RNR', 'apt_followups', 'apt_rnr_history')}
                        {needsProposalSent && isCurrent && renderQuickActionPair('proposal', 'Proposal Followup', 'Proposal RNR', 'proposal_followups', 'proposal_rnr_history')}
                        {needsInvoiceReq && isCurrent && renderQuickActionPair('invoice', 'Invoice Followup', 'Invoice RNR', 'invoice_followups', 'invoice_rnr_history', false)}
                      </React.Fragment>
                    );
                  };

                  const presalesStages = stages.filter(s => classifyStageGroup(s) === 'presales');
                  const appointmentStages = stages.filter(s => classifyStageGroup(s) === 'appointment');
                  const otherStages = stages.filter(s => classifyStageGroup(s) === 'other');

                  if (pipeline !== 'pre_sales') {
                    // Three full-width groups matching the stage summary
                    // cards row — Appointment, Proposal, Invoice — same
                    // explicit per-group order, anything unmatched (Lost)
                    // trailing onto Invoice.
                    const findSalesStage = (n) => stages.find(s => (s.name || '').toLowerCase().trim() === n);
                    const salesAppointmentStages = [
                      stages.find(s => classifySalesStageGroup(s) === 'appointment' && (s.name || '').toLowerCase().includes('appoint')),
                      findSalesStage('discovery call'),
                    ].filter(Boolean);
                    const salesProposalStages = [
                      findSalesStage('proposal req'),
                      findSalesStage('proposal sent'),
                      findSalesStage('quotation'),
                    ].filter(Boolean);
                    // Capped to exactly these (no other/leftover stages
                    // trailing on) — per explicit request. Deal Closed is the
                    // terminal green "won" button, shown last.
                    const salesInvoiceStages = [
                      findSalesStage('invoice req'),
                      findSalesStage('invoice raise'),
                      findSalesStage('lost'),
                      findSalesStage('deal closed'),
                    ].filter(Boolean);

                    const salesStageCol = (label, items) => (
                      <div className="flex-1 min-w-0" key={label}>
                        <p className={`text-[10px] uppercase tracking-wide font-semibold mb-1 ${textSecondary}`}>{label}</p>
                        <div className="flex flex-wrap gap-2">{items.map(renderStageButton)}</div>
                      </div>
                    );
                    const salesStageDivider = <div className={`w-px self-stretch border-l ${borderColor}`} />;

                    return (
                      <div className="flex items-start gap-3">
                        {salesStageCol('Appointment', salesAppointmentStages)}
                        {salesStageDivider}
                        {salesStageCol('Proposal', salesProposalStages)}
                        {salesStageDivider}
                        {salesStageCol('Invoice', salesInvoiceStages)}
                      </div>
                    );
                  }

                  return (
                    <div className="flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <p className={`text-[10px] uppercase tracking-wide font-semibold mb-1 ${textSecondary}`}>Pre-Sales</p>
                        <div className="flex flex-wrap gap-2">{presalesStages.map(renderStageButton)}</div>
                      </div>
                      <div className={`w-px self-stretch border-l ${borderColor}`} />
                      <div className="flex-1 min-w-0">
                        <p className={`text-[10px] uppercase tracking-wide font-semibold mb-1 ${textSecondary}`}>Appointment</p>
                        <div className="flex flex-wrap gap-2">{[...appointmentStages, ...otherStages].map(renderStageButton)}</div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            <DialogFooter className="flex sm:justify-between gap-2 w-full">
              <div className="flex gap-2">
                {editingLead && leadPerms.can_delete && !editingLead.is_boss2026 && (
                  <Button
                    variant="outline"
                    onClick={async () => {
                      if (!window.confirm(`Delete "${editingLead.name}"?`)) return;
                      try {
                        await axios.delete(`${API}/api/leads-v2/leads/${editingLead.lead_id}`, { headers });
                        toast.success('Lead deleted');
                        setShowAddLeadModal(false);
                        setEditingLead(null);
                        loadLeads();
                        loadStats();
                      } catch (e) {
                        toast.error(e.response?.data?.detail || 'Failed to delete lead');
                      }
                    }}
                    className="text-red-500 border-red-500/40 hover:text-red-600"
                    data-testid="delete-lead-btn"
                  >
                    <Trash2 className="h-4 w-4 mr-1" /> Delete Lead
                  </Button>
                )}
                {editingLead && isAdmin && !editingLead.is_boss2026 && (
                  <Button
                    onClick={async () => {
                      if (!window.confirm(`Permanently delete "${editingLead.name}"? This cannot be undone.`)) return;
                      try {
                        await axios.delete(`${API}/api/leads-v2/leads/${editingLead.lead_id}/permanent`, { headers });
                        toast.success('Lead permanently deleted');
                        setShowAddLeadModal(false);
                        setEditingLead(null);
                        loadLeads();
                        loadStats();
                      } catch (e) {
                        toast.error(e.response?.data?.detail || 'Failed to permanently delete');
                      }
                    }}
                    className="bg-[#ef4444] hover:bg-[#dc2626] text-white"
                    data-testid="permanent-delete-lead-btn"
                  >
                    <Trash2 className="h-4 w-4 mr-1" /> Permanently Delete
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => { setShowAddLeadModal(false); setEditingLead(null); }}>Cancel</Button>
                <Button
                  onClick={editingLead ? updateLead : createLead}
                  data-testid="save-lead-btn"
                  className="bg-[#3b82f6] hover:bg-[#2563eb]"
                >
                  {editingLead ? 'Update Lead' : 'Create Lead'}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        
        {/* Add Service Modal */}
        <Dialog open={showAddServiceModal} onOpenChange={setShowAddServiceModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-sm`}>
            <DialogHeader>
              <DialogTitle>Add New Service</DialogTitle>
            </DialogHeader>
            <Input
              value={newServiceName}
              onChange={(e) => setNewServiceName(e.target.value)}
              placeholder="Service name"
              className={bgSecondary}
            />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setShowAddServiceModal(false)}>Cancel</Button>
              <Button onClick={addNewService} className="bg-[#3b82f6] hover:bg-[#2563eb]">Add</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        
        {/* Add Industry Modal */}
        <Dialog open={showAddIndustryModal} onOpenChange={setShowAddIndustryModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-sm`}>
            <DialogHeader>
              <DialogTitle>Add New Industry</DialogTitle>
            </DialogHeader>
            <Input
              value={newIndustryName}
              onChange={(e) => setNewIndustryName(e.target.value)}
              placeholder="Industry name"
              className={bgSecondary}
            />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setShowAddIndustryModal(false)}>Cancel</Button>
              <Button onClick={addNewIndustry} className="bg-[#3b82f6] hover:bg-[#2563eb]">Add</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Manage Lead Sources Modal */}
        <Dialog open={showSourcesModal} onOpenChange={setShowSourcesModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-sm`}>
            <DialogHeader>
              <DialogTitle>Lead Sources</DialogTitle>
            </DialogHeader>
            <div className="flex gap-2">
              <Input
                value={newSourceName}
                onChange={(e) => setNewSourceName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') addNewSource(); }}
                placeholder="e.g., Website, Referral, Meta"
                className={bgSecondary}
                data-testid="new-source-input"
              />
              <Button onClick={addNewSource} className="bg-[#3b82f6] hover:bg-[#2563eb] shrink-0" data-testid="add-source-btn">
                <Plus className="h-4 w-4 mr-1" /> Add
              </Button>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-1 mt-2">
              {sources.length === 0 ? (
                <p className={`text-sm ${textSecondary} text-center py-4`}>No lead sources yet</p>
              ) : (
                sources.map(s => (
                  <div key={s.source_id} className={`flex items-center justify-between px-3 py-2 rounded-md ${bgSecondary}`} data-testid={`source-row-${s.source_id}`}>
                    <span className="text-sm">{s.name}</span>
                    <button onClick={() => deleteSource(s.source_id)} className="text-red-400 hover:text-red-500" data-testid={`delete-source-${s.source_id}`}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setShowSourcesModal(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Import Leads Modal */}
        <Dialog open={showImportModal} onOpenChange={setShowImportModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-4xl max-h-[85vh] overflow-y-auto`}>
            <DialogHeader>
              <DialogTitle>Import Leads Preview</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className={`p-3 rounded-lg ${bgSecondary} flex items-center justify-between`}>
                <div>
                  <p className={textPrimary}><strong>{importData.length}</strong> leads ready to import</p>
                  <p className={`text-xs ${textSecondary}`}>Review the data below before importing</p>
                </div>
                <Badge className="bg-blue-500/20 text-blue-400">{importData.length} rows</Badge>
              </div>
              
              {/* Preview Table */}
              <div className={`rounded-lg border ${borderColor} overflow-hidden`}>
                <div className="overflow-x-auto max-h-[400px]">
                  <table className="w-full text-sm">
                    <thead className={`${bgSecondary} sticky top-0`}>
                      <tr>
                        <th className={`px-3 py-2 text-left ${textSecondary} font-medium`}>#</th>
                        <th className={`px-3 py-2 text-left ${textSecondary} font-medium`}>Name</th>
                        <th className={`px-3 py-2 text-left ${textSecondary} font-medium`}>Email</th>
                        <th className={`px-3 py-2 text-left ${textSecondary} font-medium`}>Phone</th>
                        <th className={`px-3 py-2 text-left ${textSecondary} font-medium`}>Stage</th>
                        <th className={`px-3 py-2 text-left ${textSecondary} font-medium`}>Lead Owner</th>
                        <th className={`px-3 py-2 text-left ${textSecondary} font-medium`}>Service</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importData.slice(0, 50).map((lead, idx) => (
                        <tr key={idx} className={`border-t ${borderColor}`}>
                          <td className={`px-3 py-2 ${textSecondary}`}>{idx + 1}</td>
                          <td className={`px-3 py-2 ${textPrimary} font-medium`}>{lead.name}</td>
                          <td className={`px-3 py-2 ${textSecondary}`}>{lead.email}</td>
                          <td className={`px-3 py-2 ${textSecondary}`}>{lead.phone}</td>
                          <td className={`px-3 py-2`}>
                            <Badge className="text-xs" style={{ backgroundColor: stages.find(s => s.name.toLowerCase() === lead.stage?.toLowerCase())?.color + '40' || '#3b82f640' }}>
                              {lead.stage || 'Default'}
                            </Badge>
                          </td>
                          <td className={`px-3 py-2 ${textSecondary}`}>{lead.lead_owner}</td>
                          <td className={`px-3 py-2 ${textSecondary}`}>{lead.service}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {importData.length > 50 && (
                  <div className={`p-2 text-center ${bgSecondary} ${textSecondary} text-xs`}>
                    Showing 50 of {importData.length} rows
                  </div>
                )}
              </div>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => { setShowImportModal(false); setImportData([]); }}>Cancel</Button>
              <Button 
                onClick={importLeads} 
                disabled={importing}
                className="bg-[#22c55e] hover:bg-[#16a34a]"
              >
                {importing ? 'Importing...' : `Import ${importData.length} Leads`}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Stages Modal */}
        <Dialog open={showStagesModal} onOpenChange={setShowStagesModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-md`}>
            <DialogHeader>
              <DialogTitle>Manage Stages</DialogTitle>
            </DialogHeader>
            <p className={`text-xs ${textSecondary} mb-2`}>Drag stages to reorder or use arrows</p>
            <div className="space-y-2 mb-4 max-h-[300px] overflow-y-auto">
              {stages.map((stage, index) => (
                <div key={stage.stage_id} className={`p-3 rounded-lg ${bgSecondary} flex items-center justify-between gap-2`}>
                  <div className="flex items-center gap-2 flex-1">
                    <div className="flex flex-col gap-0.5">
                      <button
                        onClick={() => moveStageUp(index)}
                        disabled={index === 0}
                        data-testid={`move-stage-up-${index}`}
                        className={`p-0.5 rounded hover:bg-[#3f3f46] ${index === 0 ? 'opacity-30 cursor-not-allowed' : ''}`}
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        onClick={() => moveStageDown(index)}
                        disabled={index === stages.length - 1}
                        data-testid={`move-stage-down-${index}`}
                        className={`p-0.5 rounded hover:bg-[#3f3f46] ${index === stages.length - 1 ? 'opacity-30 cursor-not-allowed' : ''}`}
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="w-4 h-4 rounded" style={{ backgroundColor: stage.color }} />
                    <span className={textPrimary}>{stage.name}</span>
                    <span className={`text-xs ${textSecondary}`}>#{index + 1}</span>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => deleteStage(stage.stage_id)} className="text-red-400 h-7 w-7 p-0">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
            <div className={`p-4 rounded-lg border ${borderColor}`}>
              <h4 className={`text-sm font-medium ${textPrimary} mb-3`}>Add New Stage</h4>
              <div className="flex gap-2 mb-3">
                <Input
                  value={newStageName}
                  onChange={(e) => setNewStageName(e.target.value)}
                  placeholder="Stage name"
                  className={`flex-1 ${bgSecondary}`}
                />
                <Input
                  type="color"
                  value={newStageColor}
                  onChange={(e) => setNewStageColor(e.target.value)}
                  className="w-12 h-10 p-1 rounded"
                />
              </div>
              <div className="flex gap-1 mb-3 flex-wrap">
                {STAGE_COLORS.map(color => (
                  <button
                    key={color}
                    onClick={() => setNewStageColor(color)}
                    className={`w-6 h-6 rounded ${newStageColor === color ? 'ring-2 ring-white' : ''}`}
                    style={{ backgroundColor: color }}
                  />
                ))}
              </div>
              <Button onClick={createStage} className="w-full bg-[#10b981] hover:bg-[#059669]">
                <Plus className="h-4 w-4 mr-2" /> Add Stage
              </Button>
            </div>
            <DialogFooter>
              <Button onClick={() => setShowStagesModal(false)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Custom Fields Modal */}
        <Dialog open={showFieldsModal} onOpenChange={setShowFieldsModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-md`}>
            <DialogHeader>
              <DialogTitle>Custom Fields</DialogTitle>
            </DialogHeader>
            <div className="space-y-3 mb-4 max-h-[300px] overflow-y-auto">
              {customFields.length === 0 ? (
                <p className={`text-sm ${textSecondary} text-center py-4`}>No custom fields yet</p>
              ) : (
                customFields.map(field => (
                  <div key={field.field_id} className={`p-3 rounded-lg ${bgSecondary} flex items-center justify-between`}>
                    <div>
                      <span className={textPrimary}>{field.name}</span>
                      <span className={`text-xs ${textSecondary} ml-2`}>({field.field_type})</span>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => deleteCustomField(field.field_id)} className="text-red-400">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))
              )}
            </div>
            <div className={`p-4 rounded-lg border ${borderColor}`}>
              <h4 className={`text-sm font-medium ${textPrimary} mb-3`}>Add New Field</h4>
              <div className="space-y-3">
                <Input
                  value={newFieldName}
                  onChange={(e) => setNewFieldName(e.target.value)}
                  placeholder="Field name"
                  className={bgSecondary}
                />
                <Select value={newFieldType} onValueChange={setNewFieldType}>
                  <SelectTrigger className={bgSecondary}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="text">Text</SelectItem>
                    <SelectItem value="number">Number</SelectItem>
                    <SelectItem value="email">Email</SelectItem>
                    <SelectItem value="phone">Phone</SelectItem>
                    <SelectItem value="url">URL</SelectItem>
                    <SelectItem value="date">Date</SelectItem>
                    <SelectItem value="textarea">Long Text</SelectItem>
                    <SelectItem value="select">Dropdown</SelectItem>
                  </SelectContent>
                </Select>
                <Button onClick={createCustomField} className="w-full bg-[#10b981] hover:bg-[#059669]">
                  <Plus className="h-4 w-4 mr-2" /> Add Field
                </Button>
              </div>
            </div>
            <DialogFooter>
              <Button onClick={() => setShowFieldsModal(false)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Boss2026RoundRobinModal
          open={showRoundRobin}
          onClose={() => setShowRoundRobin(false)}
          teamMembers={teamMembers}
          headers={headers}
          onAssigned={() => { loadLeads(); loadStats(); }}
          isDark={isDark}
        />

        {/* New Dual-Sheet Modals — Prospect & Lead */}
        <SheetConnectModal
          open={showProspectSheetModal}
          onClose={() => setShowProspectSheetModal(false)}
          onSaved={() => loadSheetsConfig()}
          sheetType="prospect"
          userId={currentUser?.user_id}
          headers={headers}
          bgCard={bgCard}
          bgSecondary={bgSecondary}
          borderColor={borderColor}
          textPrimary={textPrimary}
          textSecondary={textSecondary}
        />
        <SheetConnectModal
          open={showLeadSheetModal}
          onClose={() => setShowLeadSheetModal(false)}
          onSaved={() => loadSheetsConfig()}
          sheetType="lead"
          userId={currentUser?.user_id}
          headers={headers}
          bgCard={bgCard}
          bgSecondary={bgSecondary}
          borderColor={borderColor}
          textPrimary={textPrimary}
          textSecondary={textSecondary}
          stagesPanel={
            <div data-testid="leadsheet-stages-panel">
              <div className="flex items-center justify-between mb-2">
                <h4 className={`text-sm font-semibold ${textPrimary}`}>Lead Stages</h4>
                <span className={`text-xs ${textSecondary}`}>{stages.length} stage{stages.length === 1 ? '' : 's'}</span>
              </div>
              <p className={`text-xs ${textSecondary} mb-2`}>Reorder with ↑ / ↓ or delete a stage. New stages appear at the bottom.</p>
              <div className="space-y-1.5 mb-3 max-h-[220px] overflow-y-auto">
                {stages.length === 0 && (
                  <div className={`p-3 rounded-lg ${bgSecondary} text-xs ${textSecondary}`}>No stages yet. Create the first one below.</div>
                )}
                {stages.map((stage, index) => (
                  <div key={stage.stage_id} className={`px-2.5 py-2 rounded-lg ${bgSecondary} flex items-center justify-between gap-2`}>
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <div className="flex flex-col gap-0.5">
                        <button
                          onClick={() => moveStageUp(index)}
                          disabled={index === 0}
                          data-testid={`leadsheet-move-stage-up-${index}`}
                          className={`p-0.5 rounded hover:bg-[#3f3f46] ${index === 0 ? 'opacity-30 cursor-not-allowed' : ''}`}
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          onClick={() => moveStageDown(index)}
                          disabled={index === stages.length - 1}
                          data-testid={`leadsheet-move-stage-down-${index}`}
                          className={`p-0.5 rounded hover:bg-[#3f3f46] ${index === stages.length - 1 ? 'opacity-30 cursor-not-allowed' : ''}`}
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="w-3.5 h-3.5 rounded flex-shrink-0" style={{ backgroundColor: stage.color }} />
                      <span className={`text-sm ${textPrimary} truncate`}>{stage.name}</span>
                      <span className={`text-xs ${textSecondary} ml-auto`}>#{index + 1}</span>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => deleteStage(stage.stage_id)} className="text-red-400 h-7 w-7 p-0" data-testid={`leadsheet-delete-stage-${stage.stage_id}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
              <div className={`p-3 rounded-lg border ${borderColor}`}>
                <h5 className={`text-xs font-medium ${textPrimary} mb-2 uppercase tracking-wide`}>Add New Stage</h5>
                <div className="flex gap-2 mb-2">
                  <Input
                    value={newStageName}
                    onChange={(e) => setNewStageName(e.target.value)}
                    placeholder="Stage name"
                    className={`flex-1 ${bgSecondary} text-sm`}
                    data-testid="leadsheet-new-stage-name"
                  />
                  <input
                    type="color"
                    value={newStageColor}
                    onChange={(e) => setNewStageColor(e.target.value)}
                    className="w-10 h-9 p-0.5 rounded border-0 cursor-pointer"
                  />
                </div>
                <div className="flex gap-1 mb-2 flex-wrap">
                  {STAGE_COLORS.map(color => (
                    <button
                      key={color}
                      onClick={() => setNewStageColor(color)}
                      className={`w-5 h-5 rounded ${newStageColor === color ? 'ring-2 ring-[#6366f1]' : ''}`}
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </div>
                <Button onClick={createStage} className="w-full bg-[#10b981] hover:bg-[#059669] text-white h-8 text-sm" data-testid="leadsheet-add-stage-btn">
                  <Plus className="h-4 w-4 mr-2" /> Add Stage
                </Button>
              </div>
            </div>
          }
        />

        {/* Google Sheets Modal */}
        <Dialog open={showSheetsModal} onOpenChange={setShowSheetsModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-md`}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <FileSpreadsheet className="h-5 w-5 text-[#22c55e]" />
                Connect Google Sheets
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className={`text-sm ${textSecondary}`}>
                Connect a Google Sheet to automatically sync leads. The sheet will be checked for new leads periodically.
              </p>
              <div>
                <label className={`text-sm ${textSecondary} block mb-1`}>Google Sheet ID *</label>
                <Input
                  value={sheetId}
                  onChange={(e) => setSheetId(e.target.value)}
                  placeholder="e.g., 1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
                  className={bgSecondary}
                />
                <p className={`text-xs ${textSecondary} mt-1`}>
                  Found in the URL: docs.google.com/spreadsheets/d/<strong>[SHEET_ID]</strong>/edit
                </p>
              </div>
              <div>
                <label className={`text-sm ${textSecondary} block mb-1`}>Sheet Name</label>
                <Input
                  value={sheetName}
                  onChange={(e) => setSheetName(e.target.value)}
                  placeholder="Sheet1"
                  className={bgSecondary}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setShowSheetsModal(false)}>Cancel</Button>
              <Button onClick={connectGoogleSheets} className="bg-[#22c55e] hover:bg-[#16a34a]">
                <Link2 className="h-4 w-4 mr-2" /> Connect
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Follow-up Modal */}
        <Dialog open={showFollowUpModal} onOpenChange={setShowFollowUpModal}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-md`}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Clock className="h-5 w-5 text-[#f59e0b]" />
                Add Follow-up for {followUpLead?.name}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className={`p-3 rounded-lg ${bgSecondary} flex items-center gap-2`}>
                <Calendar className="h-4 w-4 text-[#3b82f6]" />
                <span className={`text-sm ${textPrimary}`}>
                  {new Date().toLocaleString()}
                </span>
                <span className={`text-xs ${textSecondary}`}>(Auto-captured)</span>
              </div>
              
              <div>
                <label className={`text-sm ${textSecondary} block mb-1`}>Remarks *</label>
                <Textarea
                  value={followUpRemarks}
                  onChange={(e) => setFollowUpRemarks(e.target.value)}
                  placeholder="Enter follow-up remarks..."
                  className={bgSecondary}
                  rows={4}
                  autoFocus
                />
              </div>
              
              {/* Previous follow-ups */}
              {followUpLead?.followups && followUpLead.followups.length > 0 && (
                <div className={`border-t ${borderColor} pt-4`}>
                  <h4 className={`text-sm font-medium ${textPrimary} mb-2`}>Previous Follow-ups ({followUpLead.followups.length})</h4>
                  <div className="space-y-2 max-h-[200px] overflow-y-auto">
                    {[...followUpLead.followups].reverse().map((fu, idx) => (
                      <div key={fu.followup_id || idx} className={`p-3 rounded ${bgSecondary}`}>
                        <div className="flex items-center gap-2 mb-1">
                          <Calendar className="h-3 w-3 text-[#3b82f6]" />
                          <span className={`text-xs ${textSecondary}`}>
                            {new Date(fu.date).toLocaleString()} by {fu.created_by_name || 'Unknown'}
                          </span>
                        </div>
                        <p className={`text-sm ${textPrimary}`}>{fu.remarks}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => { setShowFollowUpModal(false); setFollowUpLead(null); setFollowUpRemarks(''); }}>Cancel</Button>
              <Button onClick={submitFollowUp} className="bg-[#f59e0b] hover:bg-[#d97706]">
                <MessageSquare className="h-4 w-4 mr-2" /> Add Follow-up
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Invoice Raise (Sales → Finance) modal */}
        {invoiceRaiseLead && (
          <LeadInvoiceRaiseModal
            lead={invoiceRaiseLead}
            onClose={() => setInvoiceRaiseLead(null)}
            onSubmitted={() => { loadLeads(); }}
          />
        )}

        {/* Report type picker — Summary counts vs Lead List rows */}
        <Dialog open={reportChooser} onOpenChange={(o) => !o && setReportChooser(false)}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-md`} data-testid="report-chooser-modal">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#32b46f]" /> Generate Report
              </DialogTitle>
            </DialogHeader>
            <p className={`text-sm ${textSecondary} -mt-1`}>Both use your current filters. Choose what the PDF should contain.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 py-2">
              <button
                type="button"
                onClick={() => generateReport('summary')}
                data-testid="report-kind-summary"
                className={`text-left rounded-xl border ${borderColor} p-4 hover:border-[#32b46f] transition-colors ${bgSecondary}`}
              >
                <div className="flex items-center gap-2 mb-1"><LayoutGrid className="h-4 w-4 text-[#32b46f]" /><span className={`font-semibold ${textPrimary}`}>Summary</span></div>
                <p className={`text-xs ${textSecondary}`}>Active-stage counts and the total — one page.</p>
              </button>
              <button
                type="button"
                onClick={() => generateReport('list')}
                data-testid="report-kind-list"
                className={`text-left rounded-xl border ${borderColor} p-4 hover:border-[#32b46f] transition-colors ${bgSecondary}`}
              >
                <div className="flex items-center gap-2 mb-1"><Users className="h-4 w-4 text-[#32b46f]" /><span className={`font-semibold ${textPrimary}`}>Lead List</span></div>
                <p className={`text-xs ${textSecondary}`}>Every lead as a row (name, industry, source, owner, company, status) — paginated.</p>
              </button>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setReportChooser(false)}>Cancel</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Leads Report — PDF preview + download (A4 portrait, payslip theme) */}
        {reportData && (
          <LeadsReportDialog
            report={reportData}
            onClose={() => setReportData(null)}
          />
        )}

        {/* Quotation creation modal — opens when a lead is moved into a "Quotation" stage */}
        {quotationLead && (
          <LeadQuotationModal
            lead={quotationLead}
            onClose={() => setQuotationLead(null)}
            onCreated={() => { loadLeads(); }}
          />
        )}

        {/* View Quotation popup — opened from the "Quotation" link on a lead's row */}
        {viewingQuotationId && (
          <ViewQuotationModal
            quotationId={viewingQuotationId}
            onClose={() => setViewingQuotationId(null)}
          />
        )}

        {/* Appointment / Followup mini date+time popup — Radix Dialog so it
            sits on top of Edit Lead and doesn't get pointer-blocked. */}
        <Dialog open={!!stageDateModal} onOpenChange={(o) => !o && !stageDateSaving && setStageDateModal(null)}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-sm`} data-testid="stage-date-modal">
            {stageDateModal && (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <Calendar className="h-4 w-4" style={{ color: stageDateModal.stage.color }} />
                    {({
                      appointment: 'Set Appointment Date & Time',
                      followup: 'Set Follow-up Date & Time',
                      rnr: 'Set RNR Retry Date & Time',
                      apt_followup: 'Set Appointment Follow-up Date & Time',
                      apt_rnr: 'Set Appointment RNR Retry Date & Time',
                      proposal_followup: 'Set Proposal Follow-up Date & Time',
                      proposal_rnr: 'Set Proposal RNR Retry Date & Time',
                      invoice_followup: 'Set Invoice Follow-up Date & Time',
                      invoice_rnr: 'Set Invoice RNR Retry Date & Time',
                    })[stageDateModal.kind] || 'Set Date & Time'}
                  </DialogTitle>
                </DialogHeader>
                <div className="space-y-3 py-2">
                  <p className={`text-xs ${textSecondary}`}>
                    Moving to <b style={{ color: stageDateModal.stage.color }}>{stageDateModal.stage.name}</b>. Pick when this should happen.
                  </p>
                  <div>
                    <Label className={textPrimary}>Date</Label>
                    <Input
                      type="date"
                      value={stageDateValue}
                      onChange={(e) => setStageDateValue(e.target.value)}
                      className={bgSecondary}
                      data-testid="stage-date-input"
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Time</Label>
                    <Input
                      type="time"
                      value={stageTimeValue}
                      onChange={(e) => setStageTimeValue(e.target.value)}
                      className={bgSecondary}
                      data-testid="stage-time-input"
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setStageDateModal(null)} disabled={stageDateSaving}>Cancel</Button>
                  <Button
                    data-testid="stage-date-save"
                    disabled={!stageDateValue || !stageTimeValue || stageDateSaving}
                    onClick={async () => {
                      setStageDateSaving(true);
                      const stage = stageDateModal.stage;
                      const kind = stageDateModal.kind;
                      const iso = new Date(`${stageDateValue}T${stageTimeValue}:00`).toISOString();
                      const QUICK_ACTION_FIELD_BY_KIND = {
                        appointment: 'appointment_at', followup: 'followup_at', rnr: 'rnr_at',
                        apt_followup: 'apt_followup_at', apt_rnr: 'apt_rnr_at',
                        proposal_followup: 'proposal_followup_at', proposal_rnr: 'proposal_rnr_at',
                        invoice_followup: 'invoice_followup_at', invoice_rnr: 'invoice_rnr_at',
                      };
                      const QUICK_ACTION_LOGGED_MSG = {
                        apt_followup: 'Appointment follow-up logged', apt_rnr: 'Appointment RNR logged',
                        proposal_followup: 'Proposal follow-up logged', proposal_rnr: 'Proposal RNR logged',
                        invoice_followup: 'Invoice follow-up logged', invoice_rnr: 'Invoice RNR logged',
                      };
                      try {
                        const res = await axios.put(
                          `${API}/api/leads-v2/leads/${editingLead.lead_id}/stage`,
                          {
                            stage_id: stage.stage_id,
                            [QUICK_ACTION_FIELD_BY_KIND[kind] || 'rnr_at']: iso,
                          },
                          { headers },
                        );
                        // Trust the server's response rather than the clicked stage —
                        // booking an appointment from Pre-sales auto-promotes the lead
                        // into Sales' own Appointment stage, so the real stage_id/
                        // pipeline can differ from what was clicked.
                        setLeadForm({ ...leadForm, stage_id: res.data.stage_id });
                        setEditingLead(res.data);
                        if (res.data.pipeline === 'sales' && pipeline === 'pre_sales') {
                          toast.success(`Appointment booked — moved to Sales`);
                        } else if (QUICK_ACTION_LOGGED_MSG[kind]) {
                          toast.success(QUICK_ACTION_LOGGED_MSG[kind]);
                        } else {
                          toast.success(`Moved to ${stage.name}`);
                        }
                        setStageDateModal(null);
                        loadLeads();
                        loadStats();
                      } catch (e) {
                        toast.error(e?.response?.data?.detail || 'Failed to change stage');
                      } finally {
                        setStageDateSaving(false);
                      }
                    }}
                    className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                  >
                    {stageDateSaving ? 'Saving…' : 'Confirm & Move'}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>

        {/* Mobile quick Status picker — tap a stage to move the lead */}
        <Dialog open={!!quickStatusLead} onOpenChange={(o) => !o && setQuickStatusLead(null)}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-sm max-h-[85vh] overflow-y-auto`} data-testid="quick-status-modal">
            {quickStatusLead && (() => {
              const currentIdx = stages.findIndex(s => s.stage_id === quickStatusLead.stage_id);
              return (
                <>
                  <DialogHeader>
                    <DialogTitle className="truncate pr-6">Move {quickStatusLead.name || 'lead'}</DialogTitle>
                  </DialogHeader>
                  {quickStatusLead.promoted_to_sales && pipeline === 'pre_sales' ? (
                    <p className={`text-sm ${textSecondary}`}>This lead's appointment is booked and it now lives in Sales — change its status from the Sales tab.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {stages.map((stage, idx) => {
                        const isCurrent = stage.stage_id === quickStatusLead.stage_id;
                        const isNext = currentIdx >= 0 && idx === currentIdx + 1;
                        const locked = (stage.name || '').toLowerCase().trim() === 'discovery call' && pipeline === 'pre_sales';
                        return (
                          <button
                            key={stage.stage_id}
                            type="button"
                            disabled={locked}
                            onClick={() => quickMoveStage(quickStatusLead, stage)}
                            data-testid={`quick-status-${stage.stage_id}`}
                            className={`w-full flex items-center gap-3 px-3 py-3 rounded-lg border-2 text-left text-sm font-medium transition-all active:scale-[0.99] ${locked ? 'opacity-40' : ''}`}
                            style={{
                              borderColor: isCurrent || isNext ? stage.color : 'transparent',
                              backgroundColor: isCurrent ? stage.color : (isDark ? '#27272a' : '#f4f4f5'),
                              color: isCurrent ? '#fff' : undefined,
                            }}
                          >
                            <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: isCurrent ? '#fff' : stage.color }} />
                            <span className="flex-1">{stage.name}</span>
                            {locked && <Lock className="h-3.5 w-3.5" />}
                            {isCurrent && <span className="text-xs opacity-90">Current</span>}
                            {isNext && <span className="text-xs font-semibold" style={{ color: stage.color }}>Next →</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </DialogContent>
        </Dialog>

        {/* Mobile quick Remarks — adds a dated remark to the lead's Remarks */}
        <Dialog open={!!quickRemarkLead} onOpenChange={(o) => !o && !quickRemarkSaving && setQuickRemarkLead(null)}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-sm max-h-[85vh] overflow-y-auto`} data-testid="quick-remark-modal">
            {quickRemarkLead && (
              <>
                <DialogHeader>
                  <DialogTitle className="truncate pr-6">Remarks · {quickRemarkLead.name || 'Lead'}</DialogTitle>
                </DialogHeader>
                <Textarea
                  value={quickRemarkText}
                  onChange={(e) => setQuickRemarkText(e.target.value)}
                  placeholder="Call summary, next step…"
                  rows={4}
                  autoFocus
                  className={bgSecondary}
                  data-testid="quick-remark-input"
                />
                <Button
                  onClick={saveQuickRemark}
                  disabled={quickRemarkSaving || !quickRemarkText.trim()}
                  className="w-full bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                  data-testid="quick-remark-save"
                >
                  {quickRemarkSaving ? 'Saving…' : 'Add Remark'}
                </Button>
                {quickRemarkLead.notes ? (
                  <div>
                    <p className={`text-xs uppercase tracking-wide ${textSecondary} mb-1`}>Earlier remarks</p>
                    <div className={`text-sm whitespace-pre-wrap rounded-lg p-3 ${bgSecondary} max-h-60 overflow-y-auto`}>{quickRemarkLead.notes}</div>
                  </div>
                ) : (
                  <p className={`text-xs ${textSecondary} text-center`}>No remarks yet</p>
                )}
              </>
            )}
          </DialogContent>
        </Dialog>

        {/* Lost reason popup — Pre-sales' Move to Stage -> Lost. */}
        <Dialog open={!!lostReasonModal} onOpenChange={(o) => !o && !lostReasonSaving && setLostReasonModal(null)}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-sm`} data-testid="lost-reason-modal">
            {lostReasonModal && (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <X className="h-4 w-4 text-red-400" />
                    Why was this lead lost?
                  </DialogTitle>
                </DialogHeader>
                <div className="space-y-3 py-2">
                  <div>
                    <Label className={textPrimary}>Reason</Label>
                    <Select value={lostReasonType} onValueChange={setLostReasonType}>
                      <SelectTrigger className={bgSecondary} data-testid="lost-reason-select"><SelectValue placeholder="Select a reason" /></SelectTrigger>
                      <SelectContent>
                        {lostReasons.map(r => (
                          <SelectItem key={r.reason_id} value={r.name}>{r.name}</SelectItem>
                        ))}
                        <SelectItem value="__other__">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {lostReasonType === '__other__' && (
                    <div>
                      <Label className={textPrimary}>Enter reason type</Label>
                      <Input
                        value={lostReasonOther}
                        onChange={(e) => setLostReasonOther(e.target.value)}
                        placeholder="e.g. Went with a competitor"
                        className={bgSecondary}
                        data-testid="lost-reason-other-input"
                      />
                    </div>
                  )}
                  <div>
                    <Label className={textPrimary}>Summary of the lost (optional)</Label>
                    <Textarea
                      value={lostSummary}
                      onChange={(e) => setLostSummary(e.target.value)}
                      rows={3}
                      placeholder="Any extra context..."
                      className={bgSecondary}
                      data-testid="lost-summary-input"
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setLostReasonModal(null)} disabled={lostReasonSaving}>Cancel</Button>
                  <Button
                    data-testid="lost-reason-save"
                    disabled={lostReasonSaving || !lostReasonType || (lostReasonType === '__other__' && !lostReasonOther.trim())}
                    onClick={async () => {
                      setLostReasonSaving(true);
                      try {
                        let finalType = lostReasonType;
                        if (lostReasonType === '__other__') {
                          const res = await axios.post(`${API}/api/leads-v2/lost-reasons`, { name: lostReasonOther.trim() }, { headers });
                          finalType = res.data.name;
                          setLostReasons(prev => (prev.some(r => r.name.toLowerCase() === finalType.toLowerCase()) ? prev : [...prev, res.data]));
                        }
                        const stage = lostReasonModal.stage;
                        const res2 = await axios.put(
                          `${API}/api/leads-v2/leads/${editingLead.lead_id}/stage`,
                          { stage_id: stage.stage_id, lost_reason_type: finalType, lost_summary: lostSummary.trim() },
                          { headers },
                        );
                        setLeadForm({ ...leadForm, stage_id: res2.data.stage_id });
                        setEditingLead(res2.data);
                        toast.success(`Moved to Lost — ${finalType}`);
                        setLostReasonModal(null);
                        loadLeads();
                        loadStats();
                      } catch (e) {
                        toast.error(e?.response?.data?.detail || 'Failed to move to Lost');
                      } finally {
                        setLostReasonSaving(false);
                      }
                    }}
                    className="bg-[#ef4444] hover:bg-[#dc2626] text-white"
                  >
                    {lostReasonSaving ? 'Saving…' : 'Confirm & Move to Lost'}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>

        {/* Deal Closed popup — Sales' Move to Stage -> Deal Closed. Captures the
            payment details that flow into the LAPS tracker and Sales Master. */}
        <Dialog open={!!dealClosedModal} onOpenChange={(o) => !o && !dealSaving && setDealClosedModal(null)}>
          <DialogContent className={`${bgCard} ${textPrimary} max-w-md`} data-testid="deal-closed-modal">
            {dealClosedModal && (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <IndianRupee className="h-4 w-4 text-[#22c55e]" />
                    Close this deal
                  </DialogTitle>
                </DialogHeader>
                <div className="grid grid-cols-2 gap-3 py-2">
                  <div>
                    <Label className={textPrimary}>Total project amount (₹)</Label>
                    <Input
                      type="number" min="0"
                      value={dealForm.project_amount}
                      onChange={(e) => setDealForm(f => ({ ...f, project_amount: e.target.value }))}
                      placeholder="e.g. 200000"
                      className={bgSecondary}
                      data-testid="deal-project-amount"
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Advance amount (₹)</Label>
                    <Input
                      type="number" min="0"
                      value={dealForm.advance_amount}
                      onChange={(e) => setDealForm(f => ({ ...f, advance_amount: e.target.value }))}
                      placeholder="e.g. 50000"
                      className={bgSecondary}
                      data-testid="deal-advance-amount"
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>1st payment date</Label>
                    <Input
                      type="date"
                      value={dealForm.first_payment_date}
                      onChange={(e) => setDealForm(f => ({ ...f, first_payment_date: e.target.value }))}
                      className={bgSecondary}
                      data-testid="deal-first-payment-date"
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Payment / collection date</Label>
                    <Input
                      type="date"
                      value={dealForm.payment_date}
                      onChange={(e) => setDealForm(f => ({ ...f, payment_date: e.target.value }))}
                      className={bgSecondary}
                      data-testid="deal-payment-date"
                    />
                    <p className={`text-[10px] mt-1 ${textSecondary}`}>Deal counts on this date in LAPS / Sales Master.</p>
                  </div>
                  <div className="col-span-2">
                    <Label className={textPrimary}>Name (payer)</Label>
                    <Input
                      value={dealForm.payer_name}
                      onChange={(e) => setDealForm(f => ({ ...f, payer_name: e.target.value }))}
                      placeholder="Who is paying"
                      className={bgSecondary}
                      data-testid="deal-payer-name"
                    />
                  </div>
                  <div className="col-span-2">
                    <Label className={textPrimary}>Record (optional)</Label>
                    <Textarea
                      value={dealForm.record}
                      onChange={(e) => setDealForm(f => ({ ...f, record: e.target.value }))}
                      rows={2}
                      placeholder="Payment terms, mode, notes…"
                      className={bgSecondary}
                      data-testid="deal-record"
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setDealClosedModal(null)} disabled={dealSaving}>Cancel</Button>
                  <Button
                    data-testid="deal-closed-save"
                    disabled={dealSaving || !dealForm.project_amount || !dealForm.payment_date}
                    onClick={async () => {
                      setDealSaving(true);
                      try {
                        const stage = dealClosedModal.stage;
                        const res = await axios.put(
                          `${API}/api/leads-v2/leads/${editingLead.lead_id}/stage`,
                          {
                            stage_id: stage.stage_id,
                            deal_closed: {
                              project_amount: dealForm.project_amount,
                              advance_amount: dealForm.advance_amount || 0,
                              first_payment_date: dealForm.first_payment_date,
                              payment_date: dealForm.payment_date,
                              payer_name: dealForm.payer_name.trim(),
                              record: dealForm.record.trim(),
                            },
                          },
                          { headers },
                        );
                        setLeadForm({ ...leadForm, stage_id: res.data.stage_id });
                        setEditingLead(res.data);
                        toast.success('Deal closed 🎉');
                        setDealClosedModal(null);
                        loadLeads();
                        loadStats();
                        if (showOverview) loadOverview();
                      } catch (e) {
                        toast.error(e?.response?.data?.detail || 'Failed to close deal');
                      } finally {
                        setDealSaving(false);
                      }
                    }}
                    className="bg-[#22c55e] hover:bg-[#16a34a] text-white"
                  >
                    {dealSaving ? 'Saving…' : 'Confirm Deal Closed'}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </Layout>
  );
};

// ============== OVERVIEW (LAPS funnel) ==============
// Leads -> Appointment -> Proposal Shared -> Sales: each card's percentage is
// of the card immediately before it, not of the original Leads count, so a
// weak step downstream is visible instead of being averaged away. Card style
// matches OperationsSummaryCards (see components/operations) — a soft
// gradient blob behind the icon, uppercase label, big number, small caption.
const OVERVIEW_RANGES = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'Month' },
];

const OverviewPanel = ({
  range, setRange, data, loading, formatCurrency,
  leads, stages, teamMembers, services, onEdit, onDelete, onStageChange, onViewQuotation, onQuickStatus, onQuickRemark, formatDate,
  isDark, textPrimary, textSecondary, borderColor, bgCard, bgSecondary,
}) => {
  const [selectedStep, setSelectedStep] = useState(null); // null | 'leads' | 'appointment' | 'proposal_shared' | 'sales'
  const [selectedStageId, setSelectedStageId] = useState(null);
  const [filterSource, setFilterSource] = useState(null);
  const [filterOwner, setFilterOwner] = useState(null);
  const [filterService, setFilterService] = useState(null);

  const invoiceRaiseStage = stages.find(s => /invoice.?rais/i.test(s.name || ''));
  // Mirrors the /overview endpoint's own proposal_shared signal — quotation_id
  // OR sitting at the "Proposal Sent" stage, since that stage sits one step
  // before "Quotation" and never gets a quotation_id of its own.
  const proposalSentStage = stages.find(s => /proposal.?sent/i.test(s.name || ''));

  const cards = [
    { key: 'leads', label: 'Leads', sub: 'in this period', count: data?.leads ?? 0, icon: Users, ring: 'from-blue-500/30 to-blue-500/0', text: 'text-blue-500' },
    { key: 'appointment', label: 'Appointment', sub: `${data?.appointment?.pct ?? 0}% of Leads`, count: data?.appointment?.count ?? 0, icon: Calendar, ring: 'from-amber-500/30 to-amber-500/0', text: 'text-amber-500' },
    { key: 'proposal_shared', label: 'Proposal Shared', sub: `${data?.proposal_shared?.pct ?? 0}% of Appointment`, count: data?.proposal_shared?.count ?? 0, icon: FileText, ring: 'from-purple-500/30 to-purple-500/0', text: 'text-purple-500' },
    { key: 'sales', label: 'Sales', sub: `${formatCurrency(data?.sales?.value ?? 0)} · ${data?.sales?.pct ?? 0}% of Proposal Shared`, count: data?.sales?.count ?? 0, icon: IndianRupee, ring: 'from-emerald-500/30 to-emerald-500/0', text: 'text-emerald-500' },
  ];

  // The leads behind whichever funnel step is selected — same signal fields
  // the /overview endpoint counts by. null (nothing clicked yet) or 'leads'
  // both mean the whole cohort.
  let stepLeads = leads;
  if (selectedStep === 'appointment') stepLeads = leads.filter(l => l.appointment_at);
  else if (selectedStep === 'proposal_shared') stepLeads = leads.filter(l => l.quotation_id || (proposalSentStage && l.stage_id === proposalSentStage.stage_id));
  else if (selectedStep === 'sales') stepLeads = invoiceRaiseStage ? leads.filter(l => l.stage_id === invoiceRaiseStage.stage_id) : [];

  // Stage breakdown of stepLeads — only the stages actually present, and
  // only surfaced once a card is clicked, instead of every stage from both
  // pipelines shown up front.
  const stageCounts = {};
  stepLeads.forEach(l => { stageCounts[l.stage_id] = (stageCounts[l.stage_id] || 0) + 1; });
  const stageBreakdown = Object.keys(stageCounts)
    .map(stageId => {
      const stage = stages.find(s => s.stage_id === stageId);
      return { stage_id: stageId, name: stage?.name || 'Unknown', color: stage?.color || '#71717a', count: stageCounts[stageId] };
    })
    .sort((a, b) => b.count - a.count);

  const sourceOptions = [...new Set(leads.map(l => l.source).filter(Boolean))];

  const visibleLeads = stepLeads
    .filter(l => !selectedStageId || l.stage_id === selectedStageId)
    .filter(l => !filterSource || l.source === filterSource)
    .filter(l => !filterOwner || l.lead_owner === filterOwner)
    .filter(l => !filterService || l.service === filterService);

  const selectStep = (key) => {
    setSelectedStep(prev => (prev === key ? null : key));
    setSelectedStageId(null);
  };

  return (
    <div className="flex-1 overflow-auto p-3 md:p-4" data-testid="overview-panel">
      <div className="flex items-center gap-2 mb-4">
        <span className={`hidden md:inline text-xs ${textSecondary} uppercase tracking-wide`}>Date Filter:</span>
        <div className="flex gap-1 overflow-x-auto no-scrollbar max-w-full">
          {OVERVIEW_RANGES.map(opt => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setRange(opt.key)}
              data-testid={`overview-range-${opt.key}`}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0 ${
                range === opt.key ? 'bg-[#3b82f6] text-white' : `${bgSecondary} ${textSecondary} hover:${textPrimary}`
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <p className={`text-xs ${textSecondary} uppercase tracking-wide mb-2`}>LAPS Overview — click a card for its stage breakdown</p>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 md:gap-3 mb-3">
        {cards.map(card => {
          const Icon = card.icon;
          const isActive = selectedStep === card.key;
          return (
            <button
              type="button"
              key={card.key}
              data-testid={`overview-card-${card.key}`}
              onClick={() => selectStep(card.key)}
              className={`relative overflow-hidden rounded-xl border text-left transition-all ${
                isActive ? 'border-[#3b82f6] ring-2 ring-[#3b82f6]/40' : borderColor
              } ${bgCard} p-3 md:p-4`}
            >
              <div className={`absolute -top-8 -right-8 h-24 w-24 rounded-full bg-gradient-to-br ${card.ring}`} />
              <div className="relative">
                <div className="flex items-center justify-between mb-2">
                  <p className={`text-xs uppercase tracking-wide ${textSecondary}`}>{card.label}</p>
                  <Icon className={`h-4 w-4 ${card.text}`} />
                </div>
                <p className={`text-2xl font-bold ${textPrimary}`}>{loading ? '…' : card.count}</p>
                <p className={`text-[11px] ${textSecondary} mt-0.5`}>{card.sub}</p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Stage breakdown — dynamic to whichever card is selected, and only
          shown once one is (see selectStep above). */}
      {selectedStep && stageBreakdown.length > 0 && (
        <div className="flex items-center flex-wrap gap-2 mb-4" data-testid="overview-stage-breakdown">
          {stageBreakdown.map(s => (
            <button
              key={s.stage_id}
              type="button"
              onClick={() => setSelectedStageId(prev => (prev === s.stage_id ? null : s.stage_id))}
              data-testid={`overview-stage-chip-${s.stage_id}`}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border transition-all ${
                selectedStageId === s.stage_id ? 'text-white' : `${bgSecondary} ${textSecondary}`
              }`}
              style={{
                borderColor: s.color,
                backgroundColor: selectedStageId === s.stage_id ? s.color : undefined,
              }}
            >
              {s.name} ({s.count})
            </button>
          ))}
        </div>
      )}

      {/* Source / Lead Owner / Service filters */}
      <div className="flex items-center gap-2 flex-wrap mb-4">
        <Select value={filterSource || 'all'} onValueChange={(v) => setFilterSource(v === 'all' ? null : v)}>
          <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[160px] ${bgSecondary}`} data-testid="overview-source-select">
            <SelectValue placeholder="All Sources" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Sources</SelectItem>
            {sourceOptions.map(src => (
              <SelectItem key={src} value={src}>{src}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filterOwner || 'all'} onValueChange={(v) => setFilterOwner(v === 'all' ? null : v)}>
          <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[180px] ${bgSecondary}`} data-testid="overview-owner-select">
            <SelectValue placeholder="All Lead Owners" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Lead Owners</SelectItem>
            {(teamMembers || []).map(m => (
              <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filterService || 'all'} onValueChange={(v) => setFilterService(v === 'all' ? null : v)}>
          <SelectTrigger className={`flex-1 min-w-[140px] md:flex-none md:w-[160px] ${bgSecondary}`} data-testid="overview-service-select">
            <SelectValue placeholder="All Services" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Services</SelectItem>
            {(services || []).map(s => (
              <SelectItem key={s.service_id} value={s.name}>{s.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className={`text-center py-12 ${textSecondary}`}>Loading...</div>
      ) : visibleLeads.length === 0 ? (
        <div className={`text-center py-12 ${textSecondary}`}>
          <Users className="h-12 w-12 mx-auto mb-3 opacity-30" />
          <p>No leads match this filter</p>
        </div>
      ) : (
        <ListView
          leads={visibleLeads}
          stages={stages}
          onEdit={onEdit}
          onDelete={onDelete}
          onStageChange={onStageChange}
          onViewQuotation={onViewQuotation}
          onQuickStatus={onQuickStatus}
          onQuickRemark={onQuickRemark}
          formatDate={formatDate}
          isDark={isDark}
          textPrimary={textPrimary}
          textSecondary={textSecondary}
          borderColor={borderColor}
          bgSecondary={bgSecondary}
          hideStageTabs
        />
      )}
    </div>
  );
};

// ============== LIST VIEW ==============
const ListView = ({ leads, stageCountLeads, stageFilter, onStageFilterChange, stages, customFields, onEdit, onDelete, onStageChange, onViewQuotation, onQuickStatus, onQuickRemark, formatDate, isDark, textPrimary, textSecondary, borderColor, bgSecondary, hideStageTabs }) => {
  const [internalTab, setInternalTab] = useState('all');
  // The pill row can be driven by the parent's stage filter (so the top
  // summary cards and these pills are one and the same selector). When the
  // parent passes a controller we use it; otherwise we fall back to local
  // state (e.g. the Overview tab, which has no parent stage filter).
  const controlled = typeof onStageFilterChange === 'function';
  const activeTab = controlled ? (stageFilter || 'all') : internalTab;
  const setActiveTab = controlled
    ? (tab) => onStageFilterChange(tab === 'all' ? null : tab)
    : setInternalTab;
  // Pill-tab counts are the per-stage breakdown of every non-stage filter
  // (industry, owner, service, dates…) — NOT narrowed by the stage the top
  // summary cards may have selected — so picking an industry shows how its
  // leads split across all stages. Falls back to `leads` when not provided.
  const countLeads = stageCountLeads || leads;
  const getStage = (stageId) => stages.find(s => s.stage_id === stageId);

  // Toggle: show every stage pill, or only the "active" ones that currently
  // hold at least one lead (count > 0). Defaults to active-only so the row
  // isn't cluttered with empty stages. `visibleStages`/`hiddenStageCount`
  // are derived below, once `stageCounts` exists.
  const [showAllStages, setShowAllStages] = useState(false);

  // Phone numbers are hidden by default; the header eye reveals every row,
  // a row's own eye reveals just that one.
  const [showAllPhones, setShowAllPhones] = useState(false);
  const [revealedPhones, setRevealedPhones] = useState(() => new Set());
  const isPhoneVisible = (id) => showAllPhones || revealedPhones.has(id);
  const togglePhone = (e, id) => {
    e.stopPropagation(); // the row itself opens the lead editor
    setRevealedPhones(prev => {
      const next = new Set(prev);
      if (next.has(id) && !showAllPhones) next.delete(id); else next.add(id);
      return next;
    });
    if (showAllPhones) {
      // Hiding one row while "show all" is on: switch to per-row mode with
      // every other row still revealed.
      setShowAllPhones(false);
      setRevealedPhones(new Set(filteredLeads.map(l => l.lead_id).filter(x => x !== id)));
    }
  };
  const toggleAllPhones = () => {
    setShowAllPhones(v => !v);
    setRevealedPhones(new Set());
  };
  const maskPhone = (phone) => '•'.repeat(Math.min(Math.max(String(phone).replace(/\D/g, '').length, 8), 12));

  // Get counts per stage — from the non-stage-filtered set so every pill shows
  // its true total for the current industry/owner/date filters.
  const stageCounts = stages.reduce((acc, stage) => {
    acc[stage.stage_id] = countLeads.filter(l => l.stage_id === stage.stage_id).length;
    return acc;
  }, {});

  // Active-only view: keep the selected stage visible even at 0 leads.
  const visibleStages = showAllStages
    ? stages
    : stages.filter(s => (stageCounts[s.stage_id] || 0) > 0 || activeTab === s.stage_id);
  const hiddenStageCount = stages.length - visibleStages.length;

  // Overview passes in `leads` already filtered by its own funnel-step/stage/
  // source/owner/service pickers, and hides this component's own stage tab
  // bar (which would otherwise combine every stage from both pipelines) —
  // so there's nothing left for this tab bar to further narrow down.
  // When the pill row is controlled by the parent, the parent has already
  // applied the stage filter to `leads`, so we don't re-filter here.
  const filteredLeads = (hideStageTabs || controlled)
    ? leads
    : (activeTab === 'all' ? leads : leads.filter(l => l.stage_id === activeTab));

  // Get initials from name
  const getInitials = (name) => {
    if (!name) return '?';
    const parts = name.split(' ');
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.substring(0, 1).toUpperCase();
  };

  // Get avatar color based on first letter
  const getAvatarColor = (name) => {
    const colors = [
      '#3b82f6', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b', 
      '#10b981', '#06b6d4', '#6366f1', '#84cc16', '#f97316'
    ];
    const index = (name?.charCodeAt(0) || 0) % colors.length;
    return colors[index];
  };

  // Format date with time
  const formatDateTime = (dateStr) => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { 
      day: '2-digit',
      month: '2-digit', 
      year: 'numeric'
    }) + ' ' + date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }).toLowerCase();
  };

  return (
    <div className="space-y-4">
      {/* Tab Filters - wraps to fit the page width instead of scrolling */}
      {!hideStageTabs && (
        <div className={`flex items-center flex-nowrap md:flex-wrap overflow-x-auto md:overflow-visible no-scrollbar gap-x-4 gap-y-2 pb-3 border-b-2 ${borderColor}`}>
          <button
            onClick={() => setActiveTab('all')}
            className={`flex items-center gap-1.5 pb-2 border-b-2 transition-all whitespace-nowrap flex-shrink-0 ${
              activeTab === 'all'
                ? 'border-[#3b82f6] text-[#3b82f6]'
                : `border-transparent ${textSecondary} hover:${textPrimary}`
            }`}
          >
            <span className="font-medium text-sm">All ({countLeads.length})</span>
          </button>
          {visibleStages.map(stage => (
            <button
              key={stage.stage_id}
              onClick={() => setActiveTab(stage.stage_id)}
              className={`flex items-center gap-1.5 pb-2 border-b-2 transition-all whitespace-nowrap flex-shrink-0 ${
                activeTab === stage.stage_id
                  ? `border-current`
                  : `border-transparent ${textSecondary} hover:${textPrimary}`
              }`}
              style={{ color: activeTab === stage.stage_id ? stage.color : undefined }}
            >
              <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: stage.color }} />
              <span className="text-sm">{stage.name} ({stageCounts[stage.stage_id] || 0})</span>
            </button>
          ))}
          {(showAllStages || hiddenStageCount > 0) && (
            <button
              type="button"
              onClick={() => setShowAllStages(v => !v)}
              title={showAllStages ? 'Show only stages that have leads' : 'Show every stage'}
              className={`flex items-center gap-1.5 pb-2 border-b-2 border-transparent transition-all whitespace-nowrap flex-shrink-0 ml-auto ${textSecondary} hover:${textPrimary}`}
            >
              {showAllStages ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              <span className="text-sm">
                {showAllStages ? 'Active stages only' : `All stages${hiddenStageCount > 0 ? ` (+${hiddenStageCount})` : ''}`}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Table */}
      {filteredLeads.length === 0 ? (
        <div className={`text-center py-12 ${textSecondary}`}>
          <Users className="h-12 w-12 mx-auto mb-3 opacity-30" />
          <p>No leads found in this category</p>
        </div>
      ) : (
        <>
        {/* Phones: one card per lead instead of the 10-column table */}
        <div className="md:hidden space-y-2.5" data-testid="lead-cards-mobile">
          {filteredLeads.map(lead => {
            const stage = getStage(lead.stage_id);
            const fmtShort = (d) => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
            // One accent (brand blue) + neutrals; the stage colour only
            // appears as a small dot so cards don't turn into a rainbow.
            const neutralBg = isDark ? 'bg-[#27272a]' : 'bg-gray-100';
            const actionBtn = `flex items-center justify-center gap-1.5 h-9 rounded-lg text-sm font-medium border ${borderColor} ${textPrimary} ${isDark ? 'active:bg-[#27272a]' : 'active:bg-gray-50'}`;
            return (
              <div
                key={lead.lead_id}
                onClick={() => onEdit(lead)}
                data-testid={`lead-card-${lead.lead_id}`}
                className={`rounded-xl border ${borderColor} ${isDark ? 'bg-[#18181b] active:bg-[#1f1f23]' : 'bg-white active:bg-gray-50 shadow-sm'} p-3.5 cursor-pointer`}
              >
                <div className="flex items-start gap-3">
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center font-semibold text-sm flex-shrink-0 ${neutralBg} ${isDark ? 'text-[#d4d4d8]' : 'text-gray-600'}`}>
                    {getInitials(lead.name)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <p className={`font-semibold truncate ${textPrimary}`}>{lead.name || 'Unnamed'}</p>
                      {lead.is_boss2026 && (
                        <span className={`flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none border ${borderColor} ${textSecondary}`}>Boss2026</span>
                      )}
                    </div>
                    {(lead.industry || lead.service) && (
                      <p className={`text-xs truncate mt-0.5 ${textSecondary}`}>{[lead.service, lead.industry].filter(Boolean).join(' · ')}</p>
                    )}
                    <span className={`inline-flex items-center gap-1.5 mt-1.5 px-2 py-0.5 rounded-full text-xs font-medium max-w-full ${neutralBg} ${textPrimary}`}>
                      <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: stage?.color || '#71717a' }} />
                      <span className="truncate">{stage?.name || 'Unknown'}</span>
                    </span>
                  </div>
                  {/* One-tap call — works even while the number is hidden */}
                  {lead.phone ? (
                    <a
                      href={`tel:${String(lead.phone).replace(/[^\d+]/g, '')}`}
                      onClick={(e) => e.stopPropagation()}
                      className="w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 bg-[#3b82f6] text-white active:scale-95 transition-transform"
                      title={`Call ${lead.name || 'lead'}`}
                      aria-label={`Call ${lead.name || 'lead'}`}
                      data-testid={`lead-call-${lead.lead_id}`}
                    >
                      <Phone className="h-[18px] w-[18px]" />
                    </a>
                  ) : (
                    <span
                      className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${neutralBg} ${textSecondary} opacity-50`}
                      title="No phone number"
                    >
                      <Phone className="h-[18px] w-[18px]" />
                    </span>
                  )}
                </div>

                {(lead.phone || lead.appointment_at || lead.followup_at) && (
                  <div className={`mt-3 space-y-1 text-xs ${textSecondary}`}>
                    {lead.phone && (
                      <div className="flex items-center gap-2">
                        <Phone className="h-3.5 w-3.5 flex-shrink-0" />
                        {isPhoneVisible(lead.lead_id) ? (
                          <a href={`tel:${lead.phone}`} onClick={(e) => e.stopPropagation()} className={`text-sm ${textPrimary}`}>
                            {lead.phone}
                          </a>
                        ) : (
                          <span className="text-sm tracking-wider select-none">{maskPhone(lead.phone)}</span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => togglePhone(e, lead.lead_id)}
                          className={`p-1.5 -my-1 rounded ${isDark ? 'active:bg-[#27272a]' : 'active:bg-gray-100'}`}
                          title={isPhoneVisible(lead.lead_id) ? 'Hide phone number' : 'Show phone number'}
                        >
                          {isPhoneVisible(lead.lead_id) ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    )}
                    {lead.appointment_at && (
                      <div className="flex items-center gap-2"><Calendar className="h-3.5 w-3.5 flex-shrink-0" /> Appointment · <span className={textPrimary}>{fmtShort(lead.appointment_at)}</span></div>
                    )}
                    {lead.followup_at && (
                      <div className="flex items-center gap-2"><Clock className="h-3.5 w-3.5 flex-shrink-0" /> Follow-up · <span className={textPrimary}>{fmtShort(lead.followup_at)}</span></div>
                    )}
                  </div>
                )}

                {(onQuickStatus || onQuickRemark) && (
                  <div className={`mt-3 grid ${onQuickStatus && onQuickRemark ? 'grid-cols-2' : 'grid-cols-1'} gap-2`} onClick={(e) => e.stopPropagation()}>
                    {onQuickStatus && (
                      <button
                        type="button"
                        onClick={() => onQuickStatus(lead)}
                        className={actionBtn}
                        data-testid={`lead-quick-status-${lead.lead_id}`}
                      >
                        <ArrowUp className={`h-4 w-4 rotate-90 ${textSecondary}`} /> Status
                      </button>
                    )}
                    {onQuickRemark && (
                      <button
                        type="button"
                        onClick={() => onQuickRemark(lead)}
                        className={actionBtn}
                        data-testid={`lead-quick-remark-${lead.lead_id}`}
                      >
                        <MessageSquare className={`h-4 w-4 ${textSecondary}`} /> Remarks
                        {lead.notes && <span className="w-1.5 h-1.5 rounded-full bg-[#3b82f6]" />}
                      </button>
                    )}
                  </div>
                )}

                <div className={`mt-3 pt-2.5 border-t ${borderColor} flex items-center gap-1.5 text-xs ${textSecondary}`}>
                  {lead.source && <span className="truncate max-w-[40%]">{lead.source}</span>}
                  {lead.source && <span>·</span>}
                  <span className="truncate">{formatDateTime(lead.created_at)}</span>
                  {lead.promoted_to_sales && <span className="whitespace-nowrap">· In Sales</span>}
                  <div className="ml-auto flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
                    {lead.quotation_id && onViewQuotation && (
                      <button type="button" onClick={() => onViewQuotation(lead.quotation_id)} className="text-[#3b82f6] font-medium px-1">Quotation</button>
                    )}
                    {onDelete && !lead.is_boss2026 && (
                      <button
                        type="button"
                        onClick={() => onDelete(lead.lead_id)}
                        className={`p-1.5 rounded ${textSecondary} active:text-red-500`}
                        title="Delete lead"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full">
            {/* Table Header */}
            <thead>
              <tr className={`text-xs ${textSecondary} uppercase border-b ${borderColor}`}>
                <th className="px-4 py-3 text-left font-medium">Lead Name</th>
                <th className="px-4 py-3 text-left font-medium">
                  <button
                    type="button"
                    onClick={toggleAllPhones}
                    className="inline-flex items-center gap-1.5 uppercase hover:opacity-80"
                    title={showAllPhones ? 'Hide all phone numbers' : 'Show all phone numbers'}
                    data-testid="toggle-all-phones"
                  >
                    Phone
                    {showAllPhones ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </th>
                <th className="px-4 py-3 text-left font-medium">Service</th>
                <th className="px-4 py-3 text-left font-medium">Industry</th>
                <th className="px-4 py-3 text-left font-medium">Appointment</th>
                <th className="px-4 py-3 text-left font-medium">Followup</th>
                <th className="px-4 py-3 text-left font-medium">Source</th>
                <th className="px-4 py-3 text-left font-medium">Status</th>
                <th className="px-4 py-3 text-left font-medium">Created At</th>
                <th className="px-4 py-3 text-center font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredLeads.map(lead => {
                const stage = getStage(lead.stage_id);
                const avatarColor = getAvatarColor(lead.name);
                return (
                  <tr 
                    key={lead.lead_id} 
                    onClick={() => onEdit(lead)}
                    data-testid={`lead-row-${lead.lead_id}`}
                    className={`border-b ${borderColor} ${isDark ? 'hover:bg-[#27272a]/30' : 'hover:bg-gray-50'} transition-colors cursor-pointer`}
                  >
                    {/* Lead Name Column - Avatar + Name */}
                    <td className="px-4 py-4">
                      <div className="flex items-center gap-3">
                        <div
                          className="w-10 h-10 rounded-full flex items-center justify-center text-white font-semibold text-sm"
                          style={{ backgroundColor: avatarColor }}
                        >
                          {getInitials(lead.name)}
                        </div>
                        <p className={`font-medium ${textPrimary}`}>{lead.name}</p>
                        <Boss2026Tag lead={lead} />
                      </div>
                    </td>

                    {/* Phone Column — hidden until the eye is clicked */}
                    <td className={`px-4 py-4 ${textSecondary}`} data-testid={`lead-phone-${lead.lead_id}`}>
                      {lead.phone ? (
                        <div className="flex items-center gap-2 whitespace-nowrap">
                          {isPhoneVisible(lead.lead_id) ? (
                            <a
                              href={`tel:${lead.phone}`}
                              onClick={(e) => e.stopPropagation()}
                              className={`text-sm ${textPrimary} hover:underline`}
                            >
                              {lead.phone}
                            </a>
                          ) : (
                            <span className="text-sm tracking-wider select-none">{maskPhone(lead.phone)}</span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => togglePhone(e, lead.lead_id)}
                            className={`p-1 rounded ${isDark ? 'hover:bg-[#27272a]' : 'hover:bg-gray-100'}`}
                            title={isPhoneVisible(lead.lead_id) ? 'Hide phone number' : 'Show phone number'}
                            data-testid={`toggle-phone-${lead.lead_id}`}
                          >
                            {isPhoneVisible(lead.lead_id) ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      ) : <span>-</span>}
                    </td>

                    {/* Service Column */}
                    <td className={`px-4 py-4 ${textSecondary}`}>
                      {lead.service || '-'}
                    </td>

                    {/* Industry Column */}
                    <td className={`px-4 py-4 ${textSecondary}`}>
                      {lead.industry || '-'}
                    </td>

                    {/* Appointment Column — shown for any lead with appointment_at */}
                    <td className={`px-4 py-4 ${textSecondary}`} data-testid={`lead-appointment-${lead.lead_id}`}>
                      {lead.appointment_at ? (
                        <div>
                          <p className={`text-sm ${textPrimary}`}>
                            {new Date(lead.appointment_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                          </p>
                          <p className="text-xs">
                            {new Date(lead.appointment_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
                          </p>
                        </div>
                      ) : <span>-</span>}
                    </td>

                    {/* Followup Column */}
                    <td className={`px-4 py-4 ${textSecondary}`} data-testid={`lead-followup-${lead.lead_id}`}>
                      {lead.followup_at ? (
                        <div>
                          <p className={`text-sm ${textPrimary}`}>
                            {new Date(lead.followup_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                          </p>
                          <p className="text-xs">
                            {new Date(lead.followup_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
                          </p>
                        </div>
                      ) : <span>-</span>}
                    </td>

                    {/* Source Column */}
                    <td className="px-4 py-4">
                      {lead.source ? (
                        <span className={`px-3 py-1 rounded text-sm ${isDark ? 'bg-[#27272a] text-[#a1a1aa]' : 'bg-gray-100 text-gray-600'}`}>
                          {lead.source}
                        </span>
                      ) : (
                        <span className={textSecondary}>-</span>
                      )}
                    </td>

                    {/* Status Column */}
                    <td className="px-4 py-4">
                      <span
                        className="inline-block px-3 py-1 rounded text-sm border-2 font-medium whitespace-nowrap"
                        style={{
                          borderColor: stage?.color || '#71717a',
                          color: stage?.color || '#71717a',
                          backgroundColor: 'transparent'
                        }}
                      >
                        {stage?.name || 'Unknown'}
                      </span>
                      {lead.promoted_to_sales && (
                        <span
                          className={`block mt-1 text-xs ${textSecondary}`}
                          data-testid={`promoted-to-sales-${lead.lead_id}`}
                        >
                          Moved to Sales
                        </span>
                      )}
                      {lead.quotation_id && onViewQuotation && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); onViewQuotation(lead.quotation_id); }}
                          className="block mt-1 text-xs underline text-[#f59e0b] hover:text-[#d97706]"
                          data-testid={`view-quotation-${lead.lead_id}`}
                        >
                          View Quotation
                        </button>
                      )}
                    </td>

                    {/* Created At Column */}
                    <td className={`px-4 py-4 ${textSecondary}`}>
                      {formatDateTime(lead.created_at)}
                    </td>

                    {/* Actions Column */}
                    <td className="px-4 py-4 text-center" onClick={(e) => e.stopPropagation()}>
                      <div className="flex justify-center gap-1">
                        <Button 
                          size="sm" 
                          variant="ghost" 
                          onClick={(e) => { e.stopPropagation(); onEdit(lead); }}
                          className="h-8 w-8 p-0 rounded-full"
                        >
                          <Settings className="h-4 w-4" />
                        </Button>
                        {onDelete && !lead.is_boss2026 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(e) => { e.stopPropagation(); onDelete(lead.lead_id); }}
                            className="h-8 w-8 p-0 rounded-full text-red-400 hover:text-red-500"
                            title="Delete lead"
                            data-testid={`lead-delete-${lead.lead_id}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
};

// ============== KANBAN VIEW ==============
const KanbanView = ({ stages, getLeadsByStage, onEdit, onDelete, onStageChange, onFollowUp, formatDate, isDark, textPrimary, textSecondary, borderColor, bgSecondary }) => {
  const [draggedLead, setDraggedLead] = useState(null);
  const [dragOverStage, setDragOverStage] = useState(null);

  const handleDragStart = (e, lead) => {
    setDraggedLead(lead);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', lead.lead_id);
    // Add visual feedback
    e.currentTarget.style.opacity = '0.5';
  };

  const handleDragEnd = (e) => {
    e.currentTarget.style.opacity = '1';
    setDraggedLead(null);
    setDragOverStage(null);
  };

  const handleDragOver = (e, stageId) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverStage(stageId);
  };

  const handleDragLeave = (e) => {
    // Only clear if leaving the column entirely
    if (!e.currentTarget.contains(e.relatedTarget)) {
      setDragOverStage(null);
    }
  };

  const handleDrop = (e, stageId) => {
    e.preventDefault();
    setDragOverStage(null);
    
    if (draggedLead && draggedLead.stage_id !== stageId) {
      onStageChange(draggedLead.lead_id, stageId);
    }
    setDraggedLead(null);
  };

  return (
    <div className="flex gap-4 overflow-x-auto pb-4" data-testid="kanban-view">
      {stages.map(stage => {
        const stageLeads = getLeadsByStage(stage.stage_id);
        const isDropTarget = dragOverStage === stage.stage_id;
        
        return (
          <div
            key={stage.stage_id}
            className={`flex-shrink-0 w-72 ${isDark ? 'bg-[#18181b]' : 'bg-white'} rounded-lg border-2 transition-all duration-200 ${
              isDropTarget 
                ? 'border-[#3b82f6] bg-[#3b82f6]/5 scale-[1.02]' 
                : borderColor
            }`}
            onDragOver={(e) => handleDragOver(e, stage.stage_id)}
            onDragLeave={handleDragLeave}
            onDrop={(e) => handleDrop(e, stage.stage_id)}
          >
            {/* Column Header */}
            <div 
              className={`p-3 border-b ${borderColor} flex items-center gap-2`}
              style={{ borderBottomColor: isDropTarget ? stage.color : undefined }}
            >
              <div className="w-3 h-3 rounded" style={{ backgroundColor: stage.color }} />
              <span className={`text-sm font-medium ${textPrimary}`}>{stage.name}</span>
              <Badge className={`${bgSecondary} ${textSecondary} text-xs ml-auto`}>
                {stageLeads.length}
              </Badge>
            </div>

            {/* Cards */}
            <div className={`p-2 space-y-2 max-h-[calc(100vh-400px)] overflow-y-auto min-h-[100px] ${
              isDropTarget ? 'bg-[#3b82f6]/5' : ''
            }`}>
              {stageLeads.map(lead => (
                <LeadCard
                  key={lead.lead_id}
                  lead={lead}
                  stages={stages}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onStageChange={onStageChange}
                  onFollowUp={onFollowUp}
                  formatDate={formatDate}
                  isDark={isDark}
                  textPrimary={textPrimary}
                  textSecondary={textSecondary}
                  borderColor={borderColor}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  isDragging={draggedLead?.lead_id === lead.lead_id}
                />
              ))}
              {stageLeads.length === 0 && (
                <div className={`text-center py-8 text-xs ${textSecondary} ${isDropTarget ? 'text-[#3b82f6]' : ''}`}>
                  {isDropTarget ? 'Drop here' : 'No leads'}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

// ============== PREVIEW BOARD ==============
const PreviewBoard = ({ leads, stages, selectedLead, setSelectedLead, onEdit, onDelete, onStageChange, customFields, formatDate, isDark, textPrimary, textSecondary, borderColor, bgSecondary }) => {
  const getStage = (stageId) => stages.find(s => s.stage_id === stageId);

  return (
    <div className="flex gap-4 h-full">
      {/* Left: Lead List */}
      <div className={`w-1/2 ${isDark ? 'bg-[#18181b]' : 'bg-white'} rounded-lg border ${borderColor} overflow-hidden`}>
        <div className={`p-3 border-b ${borderColor} ${bgSecondary}`}>
          <h3 className={`text-sm font-medium ${textPrimary}`}>All Leads ({leads.length})</h3>
        </div>
        <div className="overflow-y-auto max-h-[calc(100vh-350px)]">
          {leads.map(lead => {
            const stage = getStage(lead.stage_id);
            return (
              <div
                key={lead.lead_id}
                onClick={() => setSelectedLead(lead)}
                className={`p-3 border-b ${borderColor} cursor-pointer hover:${bgSecondary} ${selectedLead?.lead_id === lead.lead_id ? bgSecondary : ''}`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className={`font-medium ${textPrimary} flex items-center gap-1.5 min-w-0`}>{lead.name}<Boss2026Tag lead={lead} /></span>
                  <Badge style={{ backgroundColor: `${stage?.color}20`, color: stage?.color }} className="text-xs">
                    {stage?.name}
                  </Badge>
                </div>
                <div className={`text-xs ${textSecondary} flex items-center gap-3`}>
                  {lead.phone && <span className="flex items-center gap-1"><Phone className="h-3 w-3" />{lead.phone}</span>}
                  {lead.email && <span className="flex items-center gap-1"><Mail className="h-3 w-3" />{lead.email}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Lead Detail */}
      <div className={`w-1/2 ${isDark ? 'bg-[#18181b]' : 'bg-white'} rounded-lg border ${borderColor} overflow-hidden`}>
        {selectedLead ? (
          <>
            <div className={`p-4 border-b ${borderColor} flex items-center justify-between`}>
              <h3 className={`text-lg font-semibold ${textPrimary}`}>{selectedLead.name}</h3>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => onEdit(selectedLead)}>
                  <Edit2 className="h-4 w-4 mr-1" /> Edit
                </Button>
                {onDelete && !selectedLead.is_boss2026 && (
                  <Button size="sm" variant="ghost" className="text-red-400" onClick={() => onDelete(selectedLead.lead_id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
            <div className="p-4 space-y-4 overflow-y-auto max-h-[calc(100vh-400px)]">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className={`text-xs ${textSecondary} block mb-1`}>Phone</label>
                  <p className={textPrimary}>{selectedLead.phone || '-'}</p>
                </div>
                <div>
                  <label className={`text-xs ${textSecondary} block mb-1`}>Email</label>
                  <p className={textPrimary}>{selectedLead.email || '-'}</p>
                </div>
                <div>
                  <label className={`text-xs ${textSecondary} block mb-1`}>Stage</label>
                  <Select value={selectedLead.stage_id} onValueChange={(v) => onStageChange(selectedLead.lead_id, v)}>
                    <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {stages.map(s => (
                        <SelectItem key={s.stage_id} value={s.stage_id}>{s.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className={`text-xs ${textSecondary} block mb-1`}>Source</label>
                  <p className={textPrimary}>{selectedLead.source || '-'}</p>
                </div>
                <div>
                  <label className={`text-xs ${textSecondary} block mb-1`}>Service</label>
                  <p className={textPrimary}>{selectedLead.service || '-'}</p>
                </div>
                <div>
                  <label className={`text-xs ${textSecondary} block mb-1`}>Created</label>
                  <p className={textPrimary}>{formatDate(selectedLead.created_at)}</p>
                </div>
              </div>
              {selectedLead.notes && (
                <div>
                  <label className={`text-xs ${textSecondary} block mb-1`}>Notes</label>
                  <p className={`${textPrimary} text-sm whitespace-pre-line`}>{selectedLead.notes}</p>
                </div>
              )}
              {customFields.length > 0 && Object.keys(selectedLead.custom_fields || {}).length > 0 && (
                <div className={`border-t ${borderColor} pt-4`}>
                  <h4 className={`text-sm font-medium ${textPrimary} mb-2`}>Custom Fields</h4>
                  <div className="grid grid-cols-2 gap-3">
                    {customFields.map(field => {
                      const value = selectedLead.custom_fields?.[field.field_id];
                      if (!value) return null;
                      return (
                        <div key={field.field_id}>
                          <label className={`text-xs ${textSecondary} block mb-1`}>{field.name}</label>
                          <p className={textPrimary}>{value}</p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className={`h-full flex items-center justify-center ${textSecondary}`}>
            <p>Select a lead to view details</p>
          </div>
        )}
      </div>
    </div>
  );
};

// ============== LEAD CARD ==============
const LeadCard = ({ lead, stages, onEdit, onDelete, onStageChange, onFollowUp, formatDate, isDark, textPrimary, textSecondary, borderColor, onDragStart, onDragEnd, isDragging }) => {
  return (
    <div
      draggable
      onDragStart={(e) => onDragStart && onDragStart(e, lead)}
      onDragEnd={onDragEnd}
      className={`p-3 ${isDark ? 'bg-[#1c1917]' : 'bg-white'} rounded-lg border ${isDark ? 'border-[#27272a]' : 'border-gray-200'} ${isDark ? 'hover:border-[#3f3f46]' : 'hover:border-gray-300'} shadow-sm group cursor-grab active:cursor-grabbing transition-all duration-200 overflow-hidden ${
        isDragging ? 'opacity-50 scale-95 rotate-2' : 'opacity-100'
      }`}
      data-testid={`lead-card-${lead.lead_id}`}
    >
      <div className="flex items-start justify-between mb-2 gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <GripVertical className={`h-4 w-4 ${textSecondary} opacity-0 group-hover:opacity-100 transition-opacity cursor-grab flex-shrink-0`} />
          <span className={`font-medium ${textPrimary} truncate`}>{lead.name}</span>
          <Boss2026Tag lead={lead} />
        </div>
        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0">
          <Button size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={(e) => { e.stopPropagation(); onEdit(lead); }}>
            <Edit2 className="h-3 w-3" />
          </Button>
          {onDelete && !lead.is_boss2026 && (
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-red-400" onClick={(e) => { e.stopPropagation(); onDelete(lead.lead_id); }}>
              <Trash2 className="h-3 w-3" />
            </Button>
          )}
        </div>
      </div>
      <div className={`text-xs ${textSecondary} space-y-1 ml-6`}>
        {lead.phone && (
          <div className="flex items-center gap-1">
            <Phone className="h-3 w-3" /> {lead.phone}
          </div>
        )}
        {lead.email && (
          <div className="flex items-center gap-1">
            <Mail className="h-3 w-3" /> {lead.email}
          </div>
        )}
        <div className="flex items-center gap-1">
          <Calendar className="h-3 w-3" /> {formatDate(lead.created_at)}
        </div>
      </div>
      
      {/* Follow-up Button */}
      <div className={`mt-2 pt-2 border-t ${isDark ? 'border-[#27272a]' : 'border-gray-100'}`}>
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => { e.stopPropagation(); onFollowUp && onFollowUp(lead); }}
          className="w-full h-7 text-xs text-[#f59e0b] hover:bg-[#f59e0b]/10 justify-start"
        >
          <Clock className="h-3 w-3 mr-1" />
          Follow-up
          {lead.followups?.length > 0 && (
            <Badge className="ml-auto bg-[#f59e0b]/20 text-[#f59e0b] text-xs px-1">
              {lead.followups.length}
            </Badge>
          )}
        </Button>
      </div>
    </div>
  );
};

export default LeadsPageV2;
