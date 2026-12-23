import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Layout from '../components/Layout';
import { useTheme } from '../contexts/ThemeContext';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Checkbox } from '../components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '../components/ui/dialog';
import { 
  Users, Clock, Calendar, CheckCircle, XCircle, 
  Home, Building, Edit, Edit2, Search, UserPlus, X, Trash2,
  AlertCircle, TrendingUp, Eye, EyeOff, FileText, Plus, User,
  Briefcase, CreditCard, FolderOpen, Shield, Mail, Key, Link, ExternalLink,
  Send, AlertTriangle, RefreshCw, Settings, Globe, Star, ClipboardList, Copy, Loader2,
  ChevronDown, ChevronRight, Layers, Check, Network, Coffee, Wallet, Handshake, UserX,
  History, DollarSign
} from 'lucide-react';
import { toast } from 'sonner';
import axios from 'axios';
import { BarChart, Bar, ComposedChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import PayrollManagementTab from '../components/hr/PayrollManagementTab';
import ClaudeAccountsTab from '../components/hr/ClaudeAccountsTab';
import { RecruitmentPanel } from './RecruitmentPage';
import useAutoRefresh from '../hooks/useAutoRefresh';

const API = process.env.REACT_APP_BACKEND_URL;

// Role options with colors
const ROLES = [
  { value: 'super_admin', label: 'Super Admin', color: '#ef4444' },
  { value: 'admin', label: 'Admin', color: '#f59e0b' },
  { value: 'project_manager', label: 'Project Manager', color: '#8b5cf6' },
  { value: 'hr_manager', label: 'HR Manager', color: '#ec4899' },
  { value: 'business_development', label: 'Business Development', color: '#3b82f6' },
  { value: 'website_developer', label: 'Website Developer', color: '#22c55e' },
  { value: 'seo_specialist', label: 'SEO Specialist', color: '#f59e0b' },
  { value: 'content_writer', label: 'Content Writer', color: '#6366f1' },
  { value: 'graphic_designer', label: 'Graphic Designer', color: '#ec4899' },
  { value: 'social_media', label: 'Social Media', color: '#14b8a6' },
  { value: 'finance', label: 'Finance', color: '#22c55e' },
  { value: 'operations', label: 'Operations', color: '#8b5cf6' },
  { value: 'employee', label: 'Employee', color: '#71717a' },
];

// Module access options
const MODULES = [
  // Core Modules
  { value: 'calendar', label: 'Calendar', icon: Calendar },
  { value: 'my_profile', label: 'My Profile', icon: User },

  // Sales
  { value: 'leads', label: 'Leads', icon: Users },

  // Operations / Web Dev
  { value: 'web_dev', label: 'Web Dev', icon: Globe },
  { value: 'operations', label: 'Operations', icon: Briefcase },

  // Admin Modules
  { value: 'hr', label: 'HR', icon: Users },
  { value: 'hr_admin', label: 'HR Admin', icon: Shield },
  { value: 'hr_manager', label: 'HR Manager', icon: Shield },
  { value: 'finance', label: 'Finance', icon: CreditCard },
  { value: 'settings', label: 'Settings', icon: Settings },
  { value: 'documentations', label: 'Documentations', icon: FileText },
  { value: 'approvals', label: 'Approvals', icon: CheckCircle, hasSubOptions: true },
];

// Departments available for Approvals module
const APPROVAL_DEPARTMENTS = [
  { value: 'website', label: 'Website', icon: Globe },
  { value: 'social_media', label: 'Social Media', icon: Users },
  { value: 'meta_ads', label: 'Meta Ads', icon: Globe },
  { value: 'seo', label: 'SEO', icon: Globe },
  { value: 'finance', label: 'Finance', icon: CreditCard },
  { value: 'hr', label: 'HR', icon: Users },
  { value: 'business_dev', label: 'Business Dev', icon: Briefcase },
  { value: 'erp', label: 'ERP', icon: Settings },
];

// Website stages for approval granularity
const WEBSITE_APPROVAL_STAGES = [
  { value: 'content', label: 'Content' },
  { value: 'wireframe', label: 'Wireframe' },
  { value: 'ui', label: 'UI Design' },
  { value: 'development', label: 'Development' },
  { value: 'responsive', label: 'Responsive' },
  { value: 'testing', label: 'Testing' },
  { value: 'delivery', label: 'Delivery' },
];

export default function HRAdminPage() {
  const { isDark } = useTheme();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('employees');
  const [othersSubTab, setOthersSubTab] = useState('claude');
  const token = localStorage.getItem('session_token');
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  
  // Get user's module access
  const moduleAccess = user?.module_access || [];
  
  // Check if user has HR Manager (limited) or HR Admin (full) access.
  // The account's `role` is the authoritative signal — the backend's own
  // is_hr_admin()/has_hr_access() already treat role hr_manager/hr_admin as
  // full HR access, so the frontend has to match that or those accounts see
  // a read-only page while the API happily accepts their edits (and vice
  // versa for anything still gated to super_admin only). module_access is
  // only consulted for an employee who was granted HR Admin via their
  // designation rather than through their role.
  const isHRAdmin = ['super_admin', 'admin', 'hr_manager', 'hr_admin'].includes(user?.role) || moduleAccess.includes('hr_admin');
  const isHRManager = moduleAccess.includes('hr_manager') && !isHRAdmin;
  
  // Permission checks based on role
  // HR Admin: Full access to everything
  // HR Manager: Limited access - mostly view only
  const canEdit = isHRAdmin; // Only HR Admin can edit employees, etc.
  const canViewEmployees = isHRAdmin || isHRManager; // Both can view
  const canEditEmployees = isHRAdmin; // Only HR Admin can edit/add/delete employees
  const canViewApprovals = isHRAdmin || isHRManager; // Both can view
  const canEditApprovals = isHRAdmin; // Only HR Admin can approve/reject
  const canViewReviews = isHRAdmin || isHRManager; // Both can view
  const canEditReviews = isHRAdmin || isHRManager; // HR Manager CAN edit reviews
  const canViewCalendar = isHRAdmin || isHRManager; // Both can view
  const canEditCalendar = isHRAdmin; // Only HR Admin can edit calendar
  const canViewAttendance = isHRAdmin || isHRManager; // Both can view
  
  // Theme classes
  const bgCard = isDark ? 'bg-[#18181b]' : 'bg-white';
  const bgSecondary = isDark ? 'bg-[#27272a]' : 'bg-gray-100';
  const bgInput = isDark ? 'bg-[#09090b]' : 'bg-white';
  const textPrimary = isDark ? 'text-[#fafafa]' : 'text-gray-900';
  const textSecondary = isDark ? 'text-[#a1a1aa]' : 'text-gray-600';
  const borderColor = isDark ? 'border-[#3f3f46]' : 'border-gray-200';
  const hoverBg = isDark ? 'hover:bg-[#3f3f46]' : 'hover:bg-gray-200';
  
  // Dashboard stats
  const [stats, setStats] = useState({});
  
  // Employees state
  const [employees, setEmployees] = useState([]);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  
  // Leave requests state
  const [leaveRequests, setLeaveRequests] = useState([]);
  const [leaveFilter, setLeaveFilter] = useState('pending');
  
  // Attendance state
  const [attendanceOverview, setAttendanceOverview] = useState([]);
  
  // Pending approvals state
  const [pendingApprovals, setPendingApprovals] = useState({ attendance: [], permissions: [], leaves: [] });
  
  // WFH/Remote requests state
  const [wfhRequests, setWfhRequests] = useState([]);
  const [wfhFilter, setWfhFilter] = useState('pending');
  
  // All attendance state
  const [allAttendance, setAllAttendance] = useState([]);
  const [attendanceMonth, setAttendanceMonth] = useState(new Date().getMonth() + 1);
  const [attendanceYear, setAttendanceYear] = useState(new Date().getFullYear());
  
  // Calendar/Holidays state
  const [calendar, setCalendar] = useState(null);
  const [calendarMonth, setCalendarMonth] = useState(new Date().getMonth() + 1);
  const [calendarYear, setCalendarYear] = useState(new Date().getFullYear());
  
  // Quotes state
  const [quotes, setQuotes] = useState([]);
  const [showAddQuoteModal, setShowAddQuoteModal] = useState(false);
  const [newQuoteText, setNewQuoteText] = useState('');
  const [editingQuote, setEditingQuote] = useState(null);
  
  // Payslips state
  const [payslips, setPayslips] = useState([]);
  const [payslipMonth, setPayslipMonth] = useState(new Date().getMonth() + 1);
  const [payslipYear, setPayslipYear] = useState(new Date().getFullYear());
  const [showPayslipModal, setShowPayslipModal] = useState(false);
  const [selectedPayslipEmployee, setSelectedPayslipEmployee] = useState(null);
  
  // HR Settings state
  const [hrSettings, setHrSettings] = useState(null);

  // My Profile Tab Visibility Config
  const [myProfileConfig, setMyProfileConfig] = useState({
    attendance: true, profile: true, requests: true, payslips: true,
    payroll: true, reviews: true, security: true,
  });
  const [myProfileConfigDraft, setMyProfileConfigDraft] = useState(null);
  const [myProfileConfigSaving, setMyProfileConfigSaving] = useState(false);
  
  // Designations and Departments state
  const [designations, setDesignations] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [showDesignationModal, setShowDesignationModal] = useState(false);
  const [showDepartmentModal, setShowDepartmentModal] = useState(false);
  const [newDesignation, setNewDesignation] = useState({ 
    title: '', 
    description: '', 
    roles_responsibilities: '',
    reporting_to: [],
    module_access: [],
    department_id: '',      // HR department (db.departments) this designation belongs to
    sub_department_id: '',  // Optional sub-department within that department
    approval_departments: [],  // Departments this designation can approve
    approval_stages: [],       // Website stages this designation can approve
    // Operations module sub-options
    operations_my_tasks: true,
    operations_assign_to_team: false,
    operations_departments: [],
    operations_management_subdepts: [],
    operations_approval_queue: null,
    operations_projects: 'none',
    operations_payment_schedule: 'visible',
    operations_departments_tab: false,
    operations_approvals_tab: false,
    operations_meetings_tab: false,
    // BNI module sub-options
    bni_tabs: [],       // which BNI sub-tabs are visible — empty means "all"
    bni_access: 'edit', // 'view' | 'edit'
  });
  const [newDepartment, setNewDepartment] = useState({ name: '', description: '' });
  const [editingDesignation, setEditingDesignation] = useState(null);
  const [editingDepartment, setEditingDepartment] = useState(null);

  // Payroll Management state
  const [payrollEmployees, setPayrollEmployees] = useState([]);
  const [selectedPayrollEmployee, setSelectedPayrollEmployee] = useState(null);
  const [showAddSalaryModal, setShowAddSalaryModal] = useState(false);
  const [newSalaryRecord, setNewSalaryRecord] = useState({
    user_id: '',
    amount: '',
    effective_from: '',
    reason: 'initial',
    notes: ''
  });
  const [hikeReasons, setHikeReasons] = useState([]);
  const [employeeSalaryHistory, setEmployeeSalaryHistory] = useState([]);
  const [payrollSearchQuery, setPayrollSearchQuery] = useState('');
  
  // Payslip workflow state (extends existing payslips state)
  const [companySettings, setCompanySettings] = useState({});

  // Reviews state
  const [reviewTab, setReviewTab] = useState('monthly'); // monthly, quarterly, yearly
  const [reviewPeriod, setReviewPeriod] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [reviewEmployees, setReviewEmployees] = useState([]);
  const [selectedReviewEmployee, setSelectedReviewEmployee] = useState(null);
  const [reviewSummary, setReviewSummary] = useState(null);
  const [reviewTasks, setReviewTasks] = useState([]);
  const [showReviewPopup, setShowReviewPopup] = useState(false);
  const [reviewerTab, setReviewerTab] = useState('hr'); // hr, operations, ceo
  const [existingReviews, setExistingReviews] = useState([]);
  const [reviewForm, setReviewForm] = useState({ rating: 0, review_text: '' });
  const [editingReview, setEditingReview] = useState(null);
  const [showTasksPopup, setShowTasksPopup] = useState(false);
  const [taskFilter, setTaskFilter] = useState('all'); // all, on_time, overdue
  
  // Real-time refresh state
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [isAutoRefresh, setIsAutoRefresh] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadStats = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/hr/admin/dashboard-stats`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setStats(res.data);
    } catch (error) {
      console.error('Error loading stats:', error);
    }
  }, [token]);

  const loadEmployees = useCallback(async () => {
    setEmployeesLoading(true);
    try {
      const res = await axios.get(`${API}/api/hr/admin/employees`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setEmployees(res.data);
    } catch (error) {
      console.error('Error loading employees:', error);
    } finally {
      setEmployeesLoading(false);
    }
  }, [token]);

  const loadLeaveRequests = useCallback(async () => {
    try {
      const url = leaveFilter === 'all' 
        ? `${API}/api/hr/admin/all-requests`
        : `${API}/api/hr/admin/all-requests?status=${leaveFilter}`;
      const res = await axios.get(url, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setLeaveRequests(res.data);
    } catch (error) {
      console.error('Error loading leave requests:', error);
    }
  }, [leaveFilter, token]);

  const loadAttendanceOverview = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/hr/team/attendance-overview`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setAttendanceOverview(res.data);
    } catch (error) {
      console.error('Error loading attendance:', error);
    }
  }, [token]);

  const loadPendingApprovals = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/hr/admin/attendance/pending-approvals`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setPendingApprovals(res.data);
    } catch (error) {
      console.error('Error loading pending approvals:', error);
    }
  }, [token]);

  const loadWfhRequests = useCallback(async () => {
    try {
      const endpoint = wfhFilter === 'pending' 
        ? `${API}/api/hr/wfh/pending`
        : `${API}/api/hr/wfh/all?status=${wfhFilter}`;
      const res = await axios.get(endpoint, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setWfhRequests(res.data);
    } catch (error) {
      console.error('Error loading WFH requests:', error);
    }
  }, [token, wfhFilter]);

  const loadAllAttendance = useCallback(async () => {
    try {
      const res = await axios.get(
        `${API}/api/hr/admin/attendance/all?month=${attendanceMonth}&year=${attendanceYear}`, 
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setAllAttendance(res.data.records || []);
    } catch (error) {
      console.error('Error loading all attendance:', error);
    }
  }, [token, attendanceMonth, attendanceYear]);

  const loadCalendar = useCallback(async () => {
    try {
      const res = await axios.get(
        `${API}/api/hr/admin/calendar/${calendarYear}/${calendarMonth}`, 
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setCalendar(res.data);
    } catch (error) {
      console.error('Error loading calendar:', error);
    }
  }, [token, calendarMonth, calendarYear]);

  const loadPayslips = useCallback(async (month, year) => {
    try {
      const m = month || payslipMonth;
      const y = year || payslipYear;
      const res = await axios.get(
        `${API}/api/payroll/payslips?month=${m}&year=${y}`, 
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setPayslips(res.data);
    } catch (error) {
      console.error('Error loading payslips:', error);
    }
  }, [token, payslipMonth, payslipYear]);

  const loadHRSettings = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/hr/admin/settings`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setHrSettings(res.data);
    } catch (error) {
      console.error('Error loading HR settings:', error);
    }
  }, [token]);

  const loadMyProfileConfig = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/hr/admin/my-profile-config`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const tabs = res.data?.tabs || {};
      setMyProfileConfig(tabs);
      setMyProfileConfigDraft(tabs);
    } catch (error) {
      console.error('Error loading my profile config:', error);
    }
  }, [token]);

  const handleSaveMyProfileConfig = useCallback(async () => {
    setMyProfileConfigSaving(true);
    try {
      const res = await axios.put(
        `${API}/api/hr/admin/my-profile-config`,
        { tabs: myProfileConfigDraft },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const tabs = res.data?.tabs || {};
      setMyProfileConfig(tabs);
      setMyProfileConfigDraft(tabs);
      toast.success('My Profile tabs configuration saved');
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to save configuration');
    } finally {
      setMyProfileConfigSaving(false);
    }
  }, [token, myProfileConfigDraft]);

  const loadDesignations = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/designations/`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setDesignations(res.data);
    } catch (error) {
      console.error('Error loading designations:', error);
    }
  }, [token]);

  const loadDepartments = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/designations/departments/list`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setDepartments(res.data);
    } catch (error) {
      console.error('Error loading departments:', error);
    }
  }, [token]);

  const loadQuotes = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/hr/admin/quotes`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setQuotes(res.data);
    } catch (error) {
      console.error('Error loading quotes:', error);
    }
  }, [token]);

  // Quote management functions
  const handleAddQuote = async () => {
    if (!newQuoteText.trim()) {
      toast.error('Please enter a quote');
      return;
    }
    try {
      await axios.post(`${API}/api/hr/admin/quotes`, { text: newQuoteText }, { headers });
      toast.success('Quote added successfully');
      setNewQuoteText('');
      setShowAddQuoteModal(false);
      loadQuotes();
    } catch (error) {
      toast.error('Failed to add quote');
    }
  };

  const handleUpdateQuote = async (quoteId, updates) => {
    try {
      await axios.put(`${API}/api/hr/admin/quotes/${quoteId}`, updates, { headers });
      toast.success('Quote updated');
      setEditingQuote(null);
      loadQuotes();
    } catch (error) {
      toast.error('Failed to update quote');
    }
  };

  const handleDeleteQuote = async (quoteId) => {
    if (!window.confirm('Delete this quote?')) return;
    try {
      await axios.delete(`${API}/api/hr/admin/quotes/${quoteId}`, { headers });
      toast.success('Quote deleted');
      loadQuotes();
    } catch (error) {
      toast.error('Failed to delete quote');
    }
  };

  // Payroll Management functions
  const loadPayrollEmployees = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/payroll/employees`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setPayrollEmployees(res.data);
    } catch (error) {
      console.error('Error loading payroll employees:', error);
    }
  }, [token]);

  const loadHikeReasons = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/payroll/hike-reasons`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setHikeReasons(res.data);
    } catch (error) {
      console.error('Error loading hike reasons:', error);
    }
  }, [token]);

  const loadEmployeeSalaryHistory = useCallback(async (userId) => {
    try {
      const res = await axios.get(`${API}/api/payroll/salary-history/${userId}`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setEmployeeSalaryHistory(res.data.salary_history || []);
    } catch (error) {
      console.error('Error loading salary history:', error);
      setEmployeeSalaryHistory([]);
    }
  }, [token]);

  const handleAddSalaryRecord = async () => {
    try {
      // If user picked "+ Add new reason…" + typed a custom label, treat as a free-text reason.
      const payload = { ...newSalaryRecord };
      if (payload.reason === '__custom__') {
        const custom = (payload.reason_custom || '').trim();
        if (!custom) {
          toast.error('Please enter the custom reason');
          return;
        }
        // Use a stable slug as id + the typed label as human label.
        payload.reason = custom.toLowerCase().replace(/\s+/g, '_').slice(0, 32) || 'other';
        payload.reason_label = custom;
      }
      delete payload.reason_custom;
      await axios.post(`${API}/api/payroll/salary/add`, payload, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      toast.success('Salary record added successfully!');
      setShowAddSalaryModal(false);
      setNewSalaryRecord({ user_id: '', amount: '', effective_from: '', reason: 'initial', notes: '' });
      loadPayrollEmployees();
      if (selectedPayrollEmployee) {
        loadEmployeeSalaryHistory(selectedPayrollEmployee.user_id);
      }
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to add salary record');
    }
  };

  const handleDeleteSalaryRecord = async (recordId) => {
    if (!window.confirm('Are you sure you want to delete this salary record?')) return;
    try {
      await axios.delete(`${API}/api/payroll/salary/${recordId}`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      toast.success('Salary record deleted');
      loadPayrollEmployees();
      if (selectedPayrollEmployee) {
        loadEmployeeSalaryHistory(selectedPayrollEmployee.user_id);
      }
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to delete salary record');
    }
  };

  // Payslip workflow functions
  const loadCompanySettings = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/payroll/company-settings`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setCompanySettings(res.data);
    } catch (error) {
      console.error('Error loading company settings:', error);
    }
  }, [token]);

  // ====== REVIEW FUNCTIONS ======
  const loadReviewEmployees = useCallback(async () => {
    try {
      const token = localStorage.getItem('session_token');
      const res = await axios.get(`${API}/api/hr/employee-reviews/employees`, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      setReviewEmployees(res.data);
    } catch (error) {
      console.error('Error loading review employees:', error);
    }
  }, []);

  const loadReviewSummary = useCallback(async (employeeId) => {
    try {
      const token = localStorage.getItem('session_token');
      const res = await axios.get(
        `${API}/api/hr/employee-reviews/employee/${employeeId}/summary?review_type=${reviewTab}&period=${reviewPeriod}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setReviewSummary(res.data);
    } catch (error) {
      console.error('Error loading review summary:', error);
      setReviewSummary(null);
    }
  }, [reviewTab, reviewPeriod]);

  const loadReviewTasks = useCallback(async (employeeId, filter = 'all') => {
    try {
      const token = localStorage.getItem('session_token');
      const res = await axios.get(
        `${API}/api/hr/employee-reviews/employee/${employeeId}/tasks?review_type=${reviewTab}&period=${reviewPeriod}&status_filter=${filter}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setReviewTasks(res.data);
    } catch (error) {
      console.error('Error loading review tasks:', error);
      setReviewTasks([]);
    }
  }, [reviewTab, reviewPeriod]);

  const loadExistingReviews = useCallback(async (employeeId) => {
    try {
      const token = localStorage.getItem('session_token');
      const res = await axios.get(
        `${API}/api/hr/performance-reviews?employee_id=${employeeId}&review_type=${reviewTab}&period=${reviewPeriod}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setExistingReviews(res.data);
    } catch (error) {
      console.error('Error loading existing reviews:', error);
      setExistingReviews([]);
    }
  }, [reviewTab, reviewPeriod]);

  const handleOpenReviewPopup = async (employee) => {
    setSelectedReviewEmployee(employee);
    setShowReviewPopup(true);
    setReviewForm({ rating: 0, review_text: '' });
    setEditingReview(null);
    await loadReviewSummary(employee.user_id);
    await loadExistingReviews(employee.user_id);
  };

  const handleSubmitReview = async () => {
    if (reviewForm.rating === 0) {
      toast.error('Please select a rating');
      return;
    }
    try {
      if (editingReview) {
        await axios.put(`${API}/api/hr/performance-reviews/${editingReview.review_id}`, {
          rating: reviewForm.rating,
          review_text: reviewForm.review_text
        }, { headers });
        toast.success('Review updated');
      } else {
        await axios.post(`${API}/api/hr/performance-reviews`, {
          employee_id: selectedReviewEmployee.user_id,
          review_type: reviewTab,
          period: reviewPeriod,
          reviewer_role: reviewerTab,
          rating: reviewForm.rating,
          review_text: reviewForm.review_text
        }, { headers });
        toast.success('Review submitted');
      }
      setReviewForm({ rating: 0, review_text: '' });
      setEditingReview(null);
      await loadExistingReviews(selectedReviewEmployee.user_id);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to submit review');
    }
  };

  const handleEditReview = (review) => {
    setReviewerTab(review.reviewer_role);
    setReviewForm({ rating: review.rating, review_text: review.review_text });
    setEditingReview(review);
  };

  const handleDeleteReview = async (reviewId) => {
    if (!window.confirm('Are you sure you want to delete this review?')) return;
    try {
      await axios.delete(`${API}/api/hr/performance-reviews/${reviewId}`, { headers });
      toast.success('Review deleted');
      await loadExistingReviews(selectedReviewEmployee.user_id);
    } catch (error) {
      toast.error('Failed to delete review');
    }
  };

  const handleViewReviewTasks = async (filter = 'all') => {
    setTaskFilter(filter);
    await loadReviewTasks(selectedReviewEmployee.user_id, filter);
    setShowTasksPopup(true);
  };

  // Get period display text
  const getPeriodDisplay = () => {
    if (reviewTab === 'monthly') {
      const [year, month] = reviewPeriod.split('-');
      const date = new Date(year, parseInt(month) - 1);
      return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    } else if (reviewTab === 'quarterly') {
      return reviewPeriod.replace('-', ' ');
    } else {
      return reviewPeriod;
    }
  };

  // Get current quarter
  const getCurrentQuarter = () => {
    const month = new Date().getMonth() + 1;
    const quarter = Math.ceil(month / 3);
    return `${new Date().getFullYear()}-Q${quarter}`;
  };

  const handleCreatePayslip = async (userId, hrRemarks = '') => {
    try {
      await axios.post(`${API}/api/payroll/payslip/create`, {
        user_id: userId,
        month: payslipMonth,
        year: payslipYear,
        hr_remarks: hrRemarks
      }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('Payslip created!');
      loadPayslips(payslipMonth, payslipYear);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to create payslip');
    }
  };

  const handleSubmitForOperations = async (payslipId) => {
    try {
      await axios.put(`${API}/api/payroll/payslip/${payslipId}/submit-for-operations`, {}, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      toast.success('Submitted for CEO review!');
      loadPayslips(payslipMonth, payslipYear);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to submit');
    }
  };

  const handleOperationsReview = async (payslipId, reviewText) => {
    try {
      await axios.put(`${API}/api/payroll/payslip/${payslipId}/operations-review`, 
        { review_text: reviewText }, 
        { headers: { Authorization: `Bearer ${token}` } }
      );
      toast.success('Operations review added!');
      loadPayslips(payslipMonth, payslipYear);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to add review');
    }
  };

  const handleCEOReview = async (payslipId, reviewText) => {
    try {
      await axios.put(`${API}/api/payroll/payslip/${payslipId}/ceo-review`, 
        { review_text: reviewText }, 
        { headers: { Authorization: `Bearer ${token}` } }
      );
      toast.success('CEO approved!');
      loadPayslips(payslipMonth, payslipYear);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to approve');
    }
  };

  const handleGeneratePayslip = async (payslipId) => {
    try {
      await axios.put(`${API}/api/payroll/payslip/${payslipId}/generate`, {}, { 
        headers: { Authorization: `Bearer ${token}` }
      });
      toast.success('Payslip generated!');
      loadPayslips(payslipMonth, payslipYear);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to generate');
    }
  };

  // Single monthly action — auto-creates a draft payslip for every employee
  // who doesn't have one yet this month, then submits the whole month as one
  // batch for CEO review (see Operations → Approvals → HR).
  const handleBulkSubmitOperations = async () => {
    try {
      const res = await axios.put(`${API}/api/payroll/payslips/bulk-send-for-approval?month=${payslipMonth}&year=${payslipYear}`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      toast.success(`Sent ${res.data?.submitted || 0} employee payslip(s) for CEO approval`);
      loadPayslips(payslipMonth, payslipYear);
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to submit payroll for approval');
    }
  };

  useEffect(() => {
    // Always load designations and departments for Add Employee form
    loadDesignations();
    loadDepartments();
  }, [loadDesignations, loadDepartments]);

  useEffect(() => {
    if (activeTab === 'attendance') {
      loadAllAttendance();
      loadEmployees();
      loadStats();
    } else if (activeTab === 'employees') {
      loadEmployees();
    } else if (activeTab === 'approvals') {
      loadPendingApprovals();
      loadLeaveRequests();
      loadWfhRequests();
    } else if (activeTab === 'calendar') {
      loadCalendar();
      loadHRSettings();
    } else if (activeTab === 'payroll') {
      loadPayrollEmployees();
      loadHikeReasons();
      loadPayslips(payslipMonth, payslipYear);
      loadCompanySettings();
      loadEmployees();
    } else if (activeTab === 'designations-depts') {
      loadDesignations();
      loadDepartments();
    } else if (activeTab === 'quotes') {
      loadQuotes();
    } else if (activeTab === 'reviews') {
      loadReviewEmployees();
    } else if (activeTab === 'my-profile-config') {
      loadMyProfileConfig();
    }
  }, [activeTab, loadStats, loadEmployees, loadLeaveRequests, loadAttendanceOverview, loadPendingApprovals, loadWfhRequests, loadAllAttendance, loadCalendar, loadPayslips, loadHRSettings, loadPayrollEmployees, loadHikeReasons, loadCompanySettings, payslipMonth, payslipYear, loadDesignations, loadDepartments, loadQuotes, loadMyProfileConfig]);

  // Background polling + tab-focus refresh — keeps active tab's data live
  useAutoRefresh(() => {
    if (activeTab === 'attendance') { loadAllAttendance(); loadEmployees(); loadStats(); }
    else if (activeTab === 'employees') { loadEmployees(); }
    else if (activeTab === 'approvals') { loadPendingApprovals(); loadLeaveRequests(); loadWfhRequests(); }
    else if (activeTab === 'calendar') { loadCalendar(); loadHRSettings(); }
    else if (activeTab === 'payroll') { loadPayrollEmployees(); loadPayslips(payslipMonth, payslipYear); loadEmployees(); }
    else if (activeTab === 'designations-depts') { loadDesignations(); loadDepartments(); }
    else if (activeTab === 'quotes') { loadQuotes(); }
    else if (activeTab === 'reviews') { loadReviewEmployees && loadReviewEmployees(); }
  }, { enabled: isAutoRefresh, interval: 30000 });

  useEffect(() => {
    if (activeTab === 'approvals') {
      loadLeaveRequests();
    }
  }, [leaveFilter, loadLeaveRequests, activeTab]);

  useEffect(() => {
    if (activeTab === 'approvals') {
      loadWfhRequests();
    }
  }, [wfhFilter, loadWfhRequests, activeTab]);

  // Auto-refresh handled by useAutoRefresh hook above (30s polling, visibility-aware).
  // The previous 10s setInterval here was a duplicate that doubled the API load.

  // Manual refresh function
  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      if (activeTab === 'attendance') {
        await Promise.all([loadAllAttendance(), loadEmployees(), loadStats()]);
      } else if (activeTab === 'employees') {
        await loadEmployees();
      } else if (activeTab === 'approvals') {
        await Promise.all([loadPendingApprovals(), loadLeaveRequests(), loadWfhRequests()]);
      }
      setLastRefresh(new Date());
      toast.success('Data refreshed!');
    } catch (error) {
      toast.error('Refresh failed');
    }
    setIsRefreshing(false);
  };

  const handleApprove = async (leaveId) => {
    try {
      await axios.put(`${API}/api/hr/leave/${leaveId}/approve`, {}, { headers });
      toast.success('Leave request approved!');
      loadLeaveRequests();
      loadStats();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to approve');
    }
  };

  const handleReject = async (leaveId) => {
    const reason = window.prompt('Reason for rejection (optional):');
    try {
      await axios.put(`${API}/api/hr/leave/${leaveId}/reject?reason=${encodeURIComponent(reason || '')}`, {}, { headers });
      toast.success('Leave request rejected.');
      loadLeaveRequests();
      loadStats();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to reject');
    }
  };

  // Enhanced leave workflow functions
  const handleViewTasks = async (leaveId) => {
    try {
      const res = await axios.get(`${API}/api/hr/leave/${leaveId}/tasks`, { headers });
      return res.data;
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to load tasks');
      return null;
    }
  };

  const handleSendForVerification = async (leaveId) => {
    try {
      await axios.post(`${API}/api/hr/leave/${leaveId}/send-for-verification`, {}, { headers });
      toast.success('Leave sent to Operations Admin for task verification');
      loadLeaveRequests();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to send for verification');
    }
  };

  const handleFinalApprove = async (leaveId) => {
    try {
      await axios.put(`${API}/api/hr/leave/${leaveId}/final-approve`, {}, { headers });
      toast.success('Leave request approved!');
      loadLeaveRequests();
      loadStats();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to approve');
    }
  };

  const handleApproveAttendance = async (attendanceId, action = 'approve') => {
    try {
      await axios.post(
        `${API}/api/hr/admin/attendance/approve/${attendanceId}?action=${action}`,
        {},
        { headers }
      );
      toast.success(`Attendance ${action}d successfully`);
      loadPendingApprovals();
      loadStats();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update attendance');
    }
  };

  const handleApprovePermission = async (permissionId, action = 'approve') => {
    try {
      await axios.post(
        `${API}/api/hr/admin/permission/approve/${permissionId}?action=${action}`,
        {},
        { headers }
      );
      toast.success(`Permission ${action}d successfully`);
      loadPendingApprovals();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update permission');
    }
  };

  // WFH/Remote Work Request Handlers
  const handleApproveWfh = async (wfhId, remarks = '') => {
    try {
      await axios.post(
        `${API}/api/hr/wfh/${wfhId}/approve`,
        { remarks },
        { headers }
      );
      toast.success('WFH request approved');
      loadWfhRequests();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to approve WFH request');
    }
  };

  const handleRejectWfh = async (wfhId, reason) => {
    try {
      if (!reason) {
        toast.error('Please provide a rejection reason');
        return;
      }
      await axios.post(
        `${API}/api/hr/wfh/${wfhId}/reject`,
        { reason },
        { headers }
      );
      toast.success('WFH request rejected');
      loadWfhRequests();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to reject WFH request');
    }
  };

  const handleDeleteEmployee = async (userId) => {
    try {
      await axios.delete(
        `${API}/api/hr/admin/employee/${userId}`,
        { headers }
      );
      toast.success('Employee deleted successfully');
      loadEmployees();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to delete employee');
    }
  };

  const handleDemoteEmployee = async (emp) => {
    const name = emp?.name || emp?.email || 'this user';
    if (!window.confirm(`Demote ${name} from ${emp?.role} to employee?\n\nThey will lose admin/super_admin privileges immediately.`)) {
      return;
    }
    try {
      const res = await axios.put(
        `${API}/api/users/${emp.user_id}/demote`,
        {},
        { headers }
      );
      toast.success(res.data?.message || 'Demoted to employee');
      loadEmployees();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to demote user');
    }
  };

  const handleUpdateCalendar = async (calendarData) => {
    try {
      await axios.put(
        `${API}/api/hr/admin/calendar/${calendarYear}/${calendarMonth}`,
        calendarData,
        { headers }
      );
      toast.success('Calendar updated successfully');
      loadCalendar();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update calendar');
    }
  };

  const handleOldGeneratePayslip = async (userId) => {
    try {
      const res = await axios.post(
        `${API}/api/hr/admin/payslip/generate`,
        { user_id: userId, month: payslipMonth, year: payslipYear },
        { headers }
      );
      toast.success('Payslip generated successfully');
      loadPayslips(payslipMonth, payslipYear);
      setShowPayslipModal(false);
      return res.data;
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to generate payslip');
      return null;
    }
  };

  const handlePayslipAction = async (payslipId, action) => {
    try {
      let url = '';
      if (action === 'submit') {
        url = `${API}/api/hr/admin/payslip/${payslipId}/submit`;
      } else if (action === 'approve') {
        url = `${API}/api/hr/admin/payslip/${payslipId}/approve?action=approve`;
      } else if (action === 'send-to-finance') {
        url = `${API}/api/hr/admin/payslip/${payslipId}/send-to-finance`;
      } else if (action === 'release') {
        url = `${API}/api/hr/finance/payslip/${payslipId}/release`;
      }
      
      await axios.put(url, {}, { headers });
      toast.success(`Payslip ${action} successful`);
      loadPayslips();
    } catch (error) {
      toast.error(error.response?.data?.detail || `Failed to ${action} payslip`);
    }
  };

  const handleUpdateHRSettings = async (settingsData) => {
    try {
      await axios.put(`${API}/api/hr/admin/settings`, settingsData, { headers });
      toast.success('HR Settings updated');
      loadHRSettings();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update settings');
    }
  };

  const handleCreateEmployee = async (employeeData) => {
    try {
      console.log('Creating employee:', employeeData);
      const res = await axios.post(`${API}/api/hr/admin/create-employee`, employeeData, { headers });
      console.log('Create response:', res.data);
      toast.success(`Employee ${employeeData.full_name} created successfully!`, {
        description: 'Login credentials have been set.',
        duration: 4000,
      });
      setShowAddModal(false);
      loadEmployees();
      loadStats();
    } catch (error) {
      console.error('Create employee error:', error.response?.data || error.message);
      const errorMsg = error.response?.data?.detail || error.message || 'Failed to create employee';
      toast.error(errorMsg);
    }
  };

  const handleSaveProfile = async (profileData) => {
    try {
      await axios.put(
        `${API}/api/hr/admin/employee/${selectedEmployee.user_id}/profile`,
        profileData,
        { headers }
      );
      toast.success('Employee profile updated');
      setShowEditModal(false);
      loadEmployees();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update profile');
    }
  };

  // Designation handlers
  const handleCreateDesignation = async () => {
    if (!newDesignation.title.trim()) {
      toast.error('Designation title is required');
      return;
    }
    try {
      await axios.post(`${API}/api/designations/`, newDesignation, { headers });
      toast.success('Designation created successfully');
      setShowDesignationModal(false);
      setNewDesignation({ title: '', description: '', roles_responsibilities: '', reporting_to: [], module_access: [], department_id: '', sub_department_id: '', approval_departments: [], approval_stages: [], operations_my_tasks: true, operations_assign_to_team: false, operations_departments: [], operations_management_subdepts: [], operations_approval_queue: null, operations_projects: 'none', operations_payment_schedule: 'visible', operations_departments_tab: false, operations_approvals_tab: false, operations_meetings_tab: false, bni_tabs: [], bni_access: 'edit', leads_delete: false, leads_dummy_delete: false });
      loadDesignations();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to create designation');
    }
  };

  const handleUpdateDesignation = async () => {
    if (!editingDesignation?.title.trim()) {
      toast.error('Designation title is required');
      return;
    }
    try {
      await axios.put(`${API}/api/designations/${editingDesignation.designation_id}`, editingDesignation, { headers });
      toast.success('Designation updated successfully');
      setEditingDesignation(null);
      loadDesignations();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update designation');
    }
  };

  const handleDeleteDesignation = async (id) => {
    try {
      await axios.delete(`${API}/api/designations/${id}`, { headers });
      toast.success('Designation deleted');
      loadDesignations();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to delete designation');
    }
  };

  // Department handlers
  const handleCreateDepartment = async () => {
    if (!newDepartment.name.trim()) {
      toast.error('Department name is required');
      return;
    }
    try {
      await axios.post(`${API}/api/designations/departments`, newDepartment, { headers });
      toast.success('Department created successfully');
      setShowDepartmentModal(false);
      setNewDepartment({ name: '', description: '' });
      loadDepartments();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to create department');
    }
  };

  const handleUpdateDepartment = async () => {
    if (!editingDepartment?.name.trim()) {
      toast.error('Department name is required');
      return;
    }
    try {
      await axios.put(`${API}/api/designations/departments/${editingDepartment.department_id}`, editingDepartment, { headers });
      toast.success('Department updated successfully');
      setEditingDepartment(null);
      loadDepartments();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update department');
    }
  };

  const handleDeleteDepartment = async (id) => {
    try {
      await axios.delete(`${API}/api/designations/departments/${id}`, { headers });
      toast.success('Department deleted');
      loadDepartments();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to delete department');
    }
  };

  const handleAddSubDepartment = async (departmentId, name) => {
    try {
      await axios.post(`${API}/api/designations/departments/${departmentId}/sub-departments`, { name }, { headers });
      toast.success('Sub-department added');
      loadDepartments();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to add sub-department');
    }
  };

  const handleRenameSubDepartment = async (departmentId, subDepartmentId, name) => {
    try {
      await axios.put(`${API}/api/designations/departments/${departmentId}/sub-departments/${subDepartmentId}`, { name }, { headers });
      toast.success('Sub-department updated');
      loadDepartments();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to update sub-department');
    }
  };

  const handleDeleteSubDepartment = async (departmentId, subDepartmentId) => {
    try {
      await axios.delete(`${API}/api/designations/departments/${departmentId}/sub-departments/${subDepartmentId}`, { headers });
      toast.success('Sub-department removed');
      loadDepartments();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to remove sub-department');
    }
  };

  const formatTime = (dateStr) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const filteredEmployees = employees.filter(emp =>
    emp.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    emp.email?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const allTabs = [
    { id: 'attendance', label: 'Attendance', icon: Clock, hrManagerAccess: true },
    { id: 'employees', label: 'Employees', icon: Users, hrManagerAccess: true },
    { id: 'designations-depts', label: 'Designation & Depts', icon: Briefcase, hrManagerAccess: false },
    { id: 'approvals', label: 'Approvals', icon: CheckCircle, hrManagerAccess: true },
    { id: 'payroll', label: 'Payroll Mgmt', icon: CreditCard, hrManagerAccess: false },
    { id: 'project-wise', label: 'Project Wise', icon: FolderOpen, hrManagerAccess: true },
    { id: 'reviews', label: 'Reviews', icon: ClipboardList, hrManagerAccess: true, hrManagerCanWrite: true },
    { id: 'recruitment', label: 'Recruitment', icon: UserPlus, hrManagerAccess: true },
    { id: 'calendar', label: 'Calendar', icon: Calendar, hrManagerAccess: true },
    { id: 'quotes', label: 'Quotes', icon: FileText, hrManagerAccess: false },
    { id: 'my-profile-config', label: 'My Profile Config', icon: Settings, hrManagerAccess: false },
    { id: 'org-structure', label: 'Org Structure', icon: Network, hrManagerAccess: true },
    { id: 'others', label: 'Others', icon: Layers, hrManagerAccess: false },
  ];

  // Filter tabs based on role - HR Manager only sees specific tabs
  const tabs = isHRManager 
    ? allTabs.filter(tab => tab.hrManagerAccess)
    : allTabs;

  // Check if HR Manager can write on current tab
  const canHRManagerWrite = isHRManager && allTabs.find(t => t.id === activeTab)?.hrManagerCanWrite;

  return (
    <Layout>
      <div className={`p-6 ${isDark ? 'bg-[#09090b]' : 'bg-gray-50'} min-h-screen`} data-testid="hr-admin-page">
        {/* Header */}
        <div className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-4xl font-bold tracking-tight mb-2">
              <span className="bg-gradient-to-r from-[#6366f1] to-[#8b5cf6] bg-clip-text text-transparent">
                {isHRManager ? 'HR Manager' : 'HR Admin'}
              </span>
            </h1>
            <p className={textSecondary}>
              {isHRManager 
                ? 'View employees, attendance, and write reviews' 
                : 'Manage employees, leave requests, and attendance'}
            </p>
            {isHRManager && (
              <Badge className="mt-2 bg-[#ec4899]/20 text-[#ec4899]">View Only Mode (Reviews: Write Access)</Badge>
            )}
          </div>
          
          {/* Real-time Controls */}
          <div className="flex items-center gap-4">
            {/* Live Indicator */}
            {(activeTab === 'attendance' || activeTab === 'employees' || activeTab === 'approvals') && (
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  {isAutoRefresh && (
                    <span className="relative flex h-3 w-3">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3 w-3 bg-green-500"></span>
                    </span>
                  )}
                  <span className={`text-xs ${isAutoRefresh ? 'text-green-500' : textSecondary}`}>
                    {isAutoRefresh ? 'LIVE' : 'Paused'}
                  </span>
                </div>
                
                <div className={`text-xs ${textSecondary}`}>
                  Updated: {lastRefresh.toLocaleTimeString()}
                </div>
                
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing}
                  className={`${borderColor} ${textSecondary} hover:bg-[#6366f1] hover:text-white`}
                >
                  <RefreshCw className={`h-4 w-4 mr-1 ${isRefreshing ? 'animate-spin' : ''}`} />
                  Refresh
                </Button>
                
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setIsAutoRefresh(!isAutoRefresh)}
                  className={`${borderColor} ${isAutoRefresh ? 'bg-green-500/20 text-green-500 border-green-500' : textSecondary}`}
                >
                  {isAutoRefresh ? 'Pause' : 'Resume'} Auto
                </Button>
              </div>
            )}
            
            {activeTab === 'employees' && canEditEmployees && (
              <Button 
                onClick={() => setShowAddModal(true)}
                className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
              >
                <UserPlus className="h-4 w-4 mr-2" />
                Add Employee
              </Button>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 mb-6 overflow-x-auto pb-2">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <Button
                key={tab.id}
                onClick={() => {
                  if (tab.id === 'org-structure') {
                    window.location.href = '/org-structure';
                  } else {
                    setActiveTab(tab.id);
                  }
                }}
                data-testid={`hr-admin-tab-${tab.id}`}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-all whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-[#6366f1] !text-white font-medium'
                    : `${bgSecondary} ${textSecondary} ${hoverBg}`
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
                {tab.id === 'requests' && stats.pending_leaves > 0 && (
                  <Badge className="ml-1 bg-red-500 text-white text-xs">{stats.pending_leaves}</Badge>
                )}
              </Button>
            );
          })}
        </div>

        {/* Tab Content */}
        {activeTab === 'attendance' && (
          <EnhancedAttendanceTab
            records={allAttendance}
            employees={employees}
            stats={stats}
            month={attendanceMonth}
            year={attendanceYear}
            setMonth={setAttendanceMonth}
            setYear={setAttendanceYear}
            onRefresh={loadAllAttendance}
            formatDate={formatDate}
            formatTime={formatTime}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
            token={token}
            isDark={isDark}
            hoverBg={hoverBg}
          />
        )}

        {activeTab === 'employees' && (
          <EmployeesTab
            employees={filteredEmployees}
            loading={employeesLoading}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            onEdit={(emp) => { setSelectedEmployee(emp); setShowEditModal(true); }}
            onDelete={handleDeleteEmployee}
            onDemote={handleDemoteEmployee}
            currentUserEmail={user?.email}
            canEdit={canEditEmployees}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
          />
        )}

        {activeTab === 'designations-depts' && (
          <DesignationsDeptsTab
            designations={designations}
            departments={departments}
            editingDesignation={editingDesignation}
            setEditingDesignation={setEditingDesignation}
            showDesignationModal={showDesignationModal}
            setShowDesignationModal={setShowDesignationModal}
            showDepartmentModal={showDepartmentModal}
            setShowDepartmentModal={setShowDepartmentModal}
            newDesignation={newDesignation}
            setNewDesignation={setNewDesignation}
            newDepartment={newDepartment}
            setNewDepartment={setNewDepartment}
            onCreateDesignation={handleCreateDesignation}
            onUpdateDesignation={handleUpdateDesignation}
            onDeleteDesignation={handleDeleteDesignation}
            onCreateDepartment={handleCreateDepartment}
            onDeleteDepartment={handleDeleteDepartment}
            editingDepartment={editingDepartment}
            setEditingDepartment={setEditingDepartment}
            onUpdateDepartment={handleUpdateDepartment}
            onAddSubDepartment={handleAddSubDepartment}
            onRenameSubDepartment={handleRenameSubDepartment}
            onDeleteSubDepartment={handleDeleteSubDepartment}
            canEdit={canEdit}
            isDark={isDark}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
          />
        )}

        {activeTab === 'approvals' && (
          <EnhancedApprovalsTab
            pendingApprovals={pendingApprovals}
            leaveRequests={leaveRequests}
            leaveFilter={leaveFilter}
            setLeaveFilter={setLeaveFilter}
            wfhRequests={wfhRequests}
            wfhFilter={wfhFilter}
            setWfhFilter={setWfhFilter}
            onApproveAttendance={handleApproveAttendance}
            onApprovePermission={handleApprovePermission}
            onApproveLeave={handleApprove}
            onRejectLeave={handleReject}
            onApproveWfh={handleApproveWfh}
            onRejectWfh={handleRejectWfh}
            onViewTasks={handleViewTasks}
            onSendForVerification={handleSendForVerification}
            onFinalApprove={handleFinalApprove}
            canEdit={canEditApprovals}
            formatDate={formatDate}
            formatTime={formatTime}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
            isDark={isDark}
          />
        )}

        {/* Payroll Management Tab - with Payslips inside */}
        {activeTab === 'payroll' && (
          <PayrollManagementTab
            employees={payrollEmployees}
            selectedEmployee={selectedPayrollEmployee}
            setSelectedEmployee={setSelectedPayrollEmployee}
            salaryHistory={employeeSalaryHistory}
            loadSalaryHistory={loadEmployeeSalaryHistory}
            hikeReasons={hikeReasons}
            showAddModal={showAddSalaryModal}
            setShowAddModal={setShowAddSalaryModal}
            newSalaryRecord={newSalaryRecord}
            setNewSalaryRecord={setNewSalaryRecord}
            onAddSalary={handleAddSalaryRecord}
            onDeleteSalary={handleDeleteSalaryRecord}
            searchQuery={payrollSearchQuery}
            setSearchQuery={setPayrollSearchQuery}
            payslips={payslips}
            payslipMonth={payslipMonth}
            payslipYear={payslipYear}
            setPayslipMonth={setPayslipMonth}
            setPayslipYear={setPayslipYear}
            onCreatePayslip={handleCreatePayslip}
            onSubmitForOperations={handleSubmitForOperations}
            onOperationsReview={handleOperationsReview}
            onCEOReview={handleCEOReview}
            onGeneratePayslip={handleGeneratePayslip}
            onBulkSubmitOperations={handleBulkSubmitOperations}
            currentUserRole={user?.role}
            currentUserModules={user?.module_access}
            onRefreshPayslips={() => loadPayslips(payslipMonth, payslipYear)}
            companySettings={companySettings}
            canEdit={canEdit}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            bgInput={bgInput}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
          />
        )}

        {activeTab === 'project-wise' && (
          <ProjectWiseTab
            headers={headers}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
            isDark={isDark}
          />
        )}

        {activeTab === 'recruitment' && <RecruitmentPanel embedded />}

        {activeTab === 'calendar' && (
          <EnhancedCalendarTab
            calendar={calendar}
            hrSettings={hrSettings}
            month={calendarMonth}
            year={calendarYear}
            setMonth={setCalendarMonth}
            setYear={setCalendarYear}
            onUpdateCalendar={handleUpdateCalendar}
            onUpdateSettings={handleUpdateHRSettings}
            onRefresh={loadCalendar}
            loadHRSettings={loadHRSettings}
            canEdit={canEditCalendar}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
          />
        )}

        {/* Quotes Tab */}
        {activeTab === 'quotes' && (
          <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
              <div>
                <h2 className={`text-xl font-bold ${textPrimary}`}>Motivational Quotes</h2>
                <p className={textSecondary}>Manage daily quotes shown to employees on their task dashboard</p>
              </div>
              {canEdit && (
                <Button onClick={() => setShowAddQuoteModal(true)} className="bg-[#6366f1] hover:bg-[#4f46e5]">
                  <Plus className="h-4 w-4 mr-2" />
                  Add Quote
                </Button>
              )}
            </div>

            {/* Quotes List */}
            <Card className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-0">
                <div className="divide-y divide-[#3f3f46]">
                  {quotes.length === 0 ? (
                    <div className="p-8 text-center">
                      <FileText className={`h-12 w-12 mx-auto mb-4 ${textSecondary}`} />
                      <p className={textPrimary}>No quotes added yet</p>
                      <p className={`text-sm ${textSecondary}`}>Add motivational quotes to inspire your team</p>
                    </div>
                  ) : quotes.map((quote, index) => (
                    <div 
                      key={quote.quote_id} 
                      className={`p-4 flex items-center justify-between gap-4 ${!quote.active ? 'opacity-50' : ''}`}
                    >
                      <div className="flex items-center gap-4">
                        <div className={`h-8 w-8 rounded-full ${bgSecondary} flex items-center justify-center text-sm font-medium ${textPrimary}`}>
                          {index + 1}
                        </div>
                        {editingQuote === quote.quote_id ? (
                          <Input
                            defaultValue={quote.text}
                            onBlur={(e) => handleUpdateQuote(quote.quote_id, { text: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleUpdateQuote(quote.quote_id, { text: e.target.value });
                              if (e.key === 'Escape') setEditingQuote(null);
                            }}
                            className={`flex-1 ${bgSecondary} ${borderColor}`}
                            autoFocus
                          />
                        ) : (
                          <p className={`${textPrimary} italic`}>"{quote.text}"</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {canEdit && (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleUpdateQuote(quote.quote_id, { active: !quote.active })}
                              className={quote.active ? 'text-[#10b981]' : textSecondary}
                            >
                              {quote.active ? 'Active' : 'Inactive'}
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => setEditingQuote(quote.quote_id)}
                              className={textSecondary}
                            >
                              <Edit2 className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => handleDeleteQuote(quote.quote_id)}
                              className="text-red-500 hover:text-red-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </>
                        )}
                        {!canEdit && (
                          <Badge className={quote.active ? 'bg-[#10b981]/20 text-[#10b981]' : 'bg-gray-500/20 text-gray-400'}>
                            {quote.active ? 'Active' : 'Inactive'}
                          </Badge>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* Quote Statistics */}
            <div className="grid grid-cols-3 gap-4">
              <Card className={`${bgCard} border ${borderColor} p-4`}>
                <p className={`text-sm ${textSecondary}`}>Total Quotes</p>
                <p className={`text-2xl font-bold ${textPrimary}`}>{quotes.length}</p>
              </Card>
              <Card className={`${bgCard} border ${borderColor} p-4`}>
                <p className={`text-sm ${textSecondary}`}>Active</p>
                <p className="text-2xl font-bold text-[#10b981]">{quotes.filter(q => q.active).length}</p>
              </Card>
              <Card className={`${bgCard} border ${borderColor} p-4`}>
                <p className={`text-sm ${textSecondary}`}>Inactive</p>
                <p className="text-2xl font-bold text-[#f59e0b]">{quotes.filter(q => !q.active).length}</p>
              </Card>
            </div>
          </div>
        )}

        {/* My Profile Tab Configuration */}
        {activeTab === 'my-profile-config' && (
          <div className="space-y-6" data-testid="my-profile-config-tab">
            <div className="flex items-center justify-between">
              <div>
                <h2 className={`text-xl font-bold ${textPrimary}`}>My Profile — Tab Configuration</h2>
                <p className={textSecondary}>
                  Toggle which tabs are visible on every employee's My Profile page. Disabled tabs are hidden across the company.
                </p>
              </div>
              <Button
                onClick={handleSaveMyProfileConfig}
                disabled={myProfileConfigSaving || !myProfileConfigDraft}
                className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                data-testid="my-profile-config-save-btn"
              >
                {myProfileConfigSaving ? (
                  <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Saving...</>
                ) : (
                  <><Check className="h-4 w-4 mr-2" /> Save Changes</>
                )}
              </Button>
            </div>

            <Card className={`${bgCard} border ${borderColor}`}>
              <CardHeader>
                <CardTitle className={textPrimary}>Visible Tabs in My Profile</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                {[
                  { id: 'attendance', label: 'Attendance', icon: Clock, desc: 'Clock-in / clock-out & monthly attendance history' },
                  { id: 'profile', label: 'My Profile', icon: User, desc: 'Personal details & documents' },
                  { id: 'requests', label: 'Requests', icon: Send, desc: 'Leave, permission and remote-work requests' },
                  { id: 'payslips', label: 'Payslips', icon: CreditCard, desc: 'Approved payslips — view & download only' },
                  { id: 'payroll', label: 'Payroll', icon: FileText, desc: 'Salary breakdown and payslips' },
                  { id: 'reviews', label: 'Reviews', icon: Star, desc: 'Performance reviews and feedback' },
                  { id: 'security', label: 'Security', icon: Shield, desc: 'Password & 2-factor authentication' },
                ].map(item => {
                  const Icon = item.icon;
                  const draft = myProfileConfigDraft || myProfileConfig;
                  const enabled = !!draft[item.id];
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center justify-between py-4 px-3 rounded-lg ${hoverBg} transition-colors`}
                      data-testid={`my-profile-config-row-${item.id}`}
                    >
                      <div className="flex items-center gap-4">
                        <div className={`h-10 w-10 rounded-lg ${bgSecondary} flex items-center justify-center`}>
                          <Icon className={`h-5 w-5 ${enabled ? 'text-[#6366f1]' : textSecondary}`} />
                        </div>
                        <div>
                          <p className={`font-semibold ${textPrimary}`}>{item.label}</p>
                          <p className={`text-xs ${textSecondary}`}>{item.desc}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        onClick={() => setMyProfileConfigDraft(prev => ({
                          ...(prev || myProfileConfig),
                          [item.id]: !enabled,
                        }))}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-[#6366f1] focus:ring-offset-2 ${
                          enabled ? 'bg-[#10b981]' : isDark ? 'bg-[#3f3f46]' : 'bg-gray-300'
                        }`}
                        data-testid={`my-profile-config-toggle-${item.id}`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                            enabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            <div className={`text-xs ${textSecondary}`}>
              <AlertCircle className="h-3 w-3 inline mr-1" />
              Changes apply to every user's My Profile page after refresh.
            </div>
          </div>
        )}

        {/* Org Structure Tab handled by separate route to keep this file lean — see /org-structure */}
        {/* Recruitment Tab handled by separate route to keep this file lean — see /recruitment */}

        {/* Others Tab */}
        {activeTab === 'others' && (
          <div className="space-y-5" data-testid="others-tab">
            <div className="flex gap-2">
              {[{ id: 'claude', label: 'Claude' }].map(t => (
                <Button
                  key={t.id}
                  size="sm"
                  onClick={() => setOthersSubTab(t.id)}
                  className={othersSubTab === t.id ? 'bg-[#6366f1] !text-white' : `${bgSecondary} ${textSecondary} ${hoverBg}`}
                  data-testid={`others-sub-tab-${t.id}`}
                >
                  {t.label}
                </Button>
              ))}
            </div>
            {othersSubTab === 'claude' && (
              <ClaudeAccountsTab
                employees={employees}
                headers={headers}
                bgCard={bgCard}
                bgSecondary={bgSecondary}
                textPrimary={textPrimary}
                textSecondary={textSecondary}
                borderColor={borderColor}
              />
            )}
          </div>
        )}

        {/* Reviews Tab */}
        {activeTab === 'reviews' && (
          <div className="space-y-6" data-testid="reviews-tab">
            {/* Header */}
            <div className="flex items-center justify-between">
              <div>
                <h2 className={`text-xl font-bold ${textPrimary}`}>Employee Reviews</h2>
                <p className={textSecondary}>Performance reviews for {getPeriodDisplay()}</p>
              </div>
            </div>

            {/* Review Type Tabs & Period Filter */}
            <Card className={`${bgCard} border ${borderColor}`}>
              <div className={`p-4 flex flex-wrap items-center justify-between gap-4`}>
                {/* Review Type Tabs */}
                <div className="flex gap-2">
                  {[
                    { id: 'monthly', label: 'Monthly Review' },
                    { id: 'quarterly', label: 'Quarterly Review' },
                    { id: 'yearly', label: 'Yearly Review' }
                  ].map((tab) => (
                    <Button
                      key={tab.id}
                      onClick={() => {
                        setReviewTab(tab.id);
                        if (tab.id === 'monthly') {
                          const now = new Date();
                          setReviewPeriod(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
                        } else if (tab.id === 'quarterly') {
                          setReviewPeriod(getCurrentQuarter());
                        } else {
                          setReviewPeriod(String(new Date().getFullYear()));
                        }
                      }}
                      data-testid={`review-tab-${tab.id}`}
                      className={`px-4 py-2 rounded-lg transition-all ${
                        reviewTab === tab.id
                          ? 'bg-[#6366f1] text-white'
                          : `${bgSecondary} ${textSecondary} ${hoverBg}`
                      }`}
                    >
                      {tab.label}
                    </Button>
                  ))}
                </div>

                {/* Period Filter */}
                <div className="flex items-center gap-2">
                  <span className={textSecondary}>Period:</span>
                  {reviewTab === 'monthly' && (
                    <Input
                      type="month"
                      value={reviewPeriod}
                      onChange={(e) => setReviewPeriod(e.target.value)}
                      className={`w-48 ${bgSecondary} ${borderColor}`}
                    />
                  )}
                  {reviewTab === 'quarterly' && (
                    <Select value={reviewPeriod} onValueChange={setReviewPeriod}>
                      <SelectTrigger className={`w-48 ${bgSecondary} ${borderColor}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[...Array(8)].map((_, i) => {
                          const year = new Date().getFullYear() - Math.floor(i / 4);
                          const quarter = 4 - (i % 4);
                          return (
                            <SelectItem key={`${year}-Q${quarter}`} value={`${year}-Q${quarter}`}>
                              {year} Q{quarter}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  )}
                  {reviewTab === 'yearly' && (
                    <Select value={reviewPeriod} onValueChange={setReviewPeriod}>
                      <SelectTrigger className={`w-48 ${bgSecondary} ${borderColor}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[...Array(5)].map((_, i) => {
                          const year = new Date().getFullYear() - i;
                          return (
                            <SelectItem key={year} value={String(year)}>
                              {year}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              </div>
            </Card>

            {/* Employee List */}
            <Card className={`${bgCard} border ${borderColor}`}>
              <CardHeader>
                <CardTitle className={`${textPrimary} text-lg`}>Employees ({reviewEmployees.length})</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <div className={`divide-y ${isDark ? 'divide-[#3f3f46]' : 'divide-gray-200'}`}>
                  {reviewEmployees.length === 0 ? (
                    <div className="p-8 text-center">
                      <Users className={`h-12 w-12 mx-auto mb-4 ${textSecondary}`} />
                      <p className={textPrimary}>No employees found</p>
                    </div>
                  ) : reviewEmployees.map((employee) => (
                    <div 
                      key={employee.user_id} 
                      onClick={() => handleOpenReviewPopup(employee)}
                      className={`p-4 flex items-center justify-between cursor-pointer hover:${isDark ? 'bg-[#27272a]' : 'bg-gray-50'} transition-colors`}
                      data-testid={`review-employee-${employee.user_id}`}
                    >
                      <div className="flex items-center gap-4">
                        <div className="h-12 w-12 rounded-full bg-gradient-to-br from-[#6366f1] to-[#8b5cf6] flex items-center justify-center text-white font-medium">
                          {employee.profile_photo ? (
                            <img src={employee.profile_photo} alt="" className="h-12 w-12 rounded-full object-cover" />
                          ) : (
                            employee.name?.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()
                          )}
                        </div>
                        <div>
                          <p className={`font-medium ${textPrimary}`}>{employee.name}</p>
                          <p className={`text-sm ${textSecondary}`}>{employee.designation || employee.department || 'Employee'}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Eye className={`h-5 w-5 ${textSecondary}`} />
                        <span className={textSecondary}>Click to Review</span>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Review Popup Modal */}
        {showReviewPopup && selectedReviewEmployee && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={() => setShowReviewPopup(false)}>
            <Card 
              className={`${bgCard} border ${borderColor} w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col`}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className={`p-4 border-b ${borderColor} flex items-center justify-between shrink-0`}>
                <div className="flex items-center gap-4">
                  <div className="h-14 w-14 rounded-full bg-gradient-to-br from-[#6366f1] to-[#8b5cf6] flex items-center justify-center text-white font-semibold text-lg">
                    {selectedReviewEmployee.profile_photo ? (
                      <img src={selectedReviewEmployee.profile_photo} alt="" className="h-14 w-14 rounded-full object-cover" />
                    ) : (
                      selectedReviewEmployee.name?.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()
                    )}
                  </div>
                  <div>
                    <h3 className={`text-xl font-bold ${textPrimary}`}>{selectedReviewEmployee.name}</h3>
                    <p className={textSecondary}>{selectedReviewEmployee.designation || selectedReviewEmployee.department || 'Employee'} • {getPeriodDisplay()}</p>
                  </div>
                </div>
                <button onClick={() => setShowReviewPopup(false)} className={textSecondary}>
                  <X className="h-6 w-6" />
                </button>
              </div>

              {/* Modal Content */}
              <div className="p-4 overflow-y-auto flex-1 space-y-6">
                {/* Summary Stats */}
                {reviewSummary && (
                  <div className="grid grid-cols-3 gap-4">
                    {/* Attendance Card */}
                    <Card className={`${bgSecondary} border-0 p-4`}>
                      <div className="flex items-center gap-2 mb-3">
                        <Calendar className="h-5 w-5 text-[#6366f1]" />
                        <h4 className={`font-semibold ${textPrimary}`}>Attendance</h4>
                      </div>
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between">
                          <span className={textSecondary}>Present</span>
                          <span className="text-[#10b981] font-medium">{reviewSummary.attendance?.present_days || 0} days</span>
                        </div>
                        <div className="flex justify-between">
                          <span className={textSecondary}>Absent</span>
                          <span className="text-red-500 font-medium">{reviewSummary.attendance?.absent_days || 0} days</span>
                        </div>
                        <div className="flex justify-between">
                          <span className={textSecondary}>Leave</span>
                          <span className="text-[#f59e0b] font-medium">{reviewSummary.attendance?.leave_days || 0} days</span>
                        </div>
                      </div>
                    </Card>

                    {/* Working Hours Card */}
                    <Card className={`${bgSecondary} border-0 p-4`}>
                      <div className="flex items-center gap-2 mb-3">
                        <Clock className="h-5 w-5 text-[#8b5cf6]" />
                        <h4 className={`font-semibold ${textPrimary}`}>Working Hours</h4>
                      </div>
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between">
                          <span className={textSecondary}>Total Hours</span>
                          <span className={`${textPrimary} font-medium`}>{reviewSummary.working_hours?.total_hours || 0}h</span>
                        </div>
                        <div className="flex justify-between">
                          <span className={textSecondary}>Extra Hours</span>
                          <span className="text-[#10b981] font-medium">+{reviewSummary.working_hours?.extra_hours || 0}h</span>
                        </div>
                        <div className="flex justify-between">
                          <span className={textSecondary}>Avg Daily</span>
                          <span className={`${textPrimary} font-medium`}>{reviewSummary.working_hours?.average_daily || 0}h</span>
                        </div>
                      </div>
                    </Card>

                    {/* Delivery Timeline Card */}
                    <Card className={`${bgSecondary} border-0 p-4`}>
                      <div className="flex items-center gap-2 mb-3">
                        <TrendingUp className="h-5 w-5 text-[#22c55e]" />
                        <h4 className={`font-semibold ${textPrimary}`}>Delivery Timeline</h4>
                      </div>
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between">
                          <span className={textSecondary}>Total Tasks</span>
                          <span className={`${textPrimary} font-medium`}>{reviewSummary.delivery_timeline?.total_tasks || 0}</span>
                        </div>
                        <div 
                          className={`flex justify-between cursor-pointer ${isDark ? 'hover:bg-[#3f3f46]/30' : 'hover:bg-gray-200/50'} p-1 rounded -mx-1`}
                          onClick={() => handleViewReviewTasks('on_time')}
                        >
                          <span className={textSecondary}>On Time</span>
                          <span className="text-[#10b981] font-medium underline">{reviewSummary.delivery_timeline?.on_time || 0}</span>
                        </div>
                        <div 
                          className={`flex justify-between cursor-pointer ${isDark ? 'hover:bg-[#3f3f46]/30' : 'hover:bg-gray-200/50'} p-1 rounded -mx-1`}
                          onClick={() => handleViewReviewTasks('overdue')}
                        >
                          <span className={textSecondary}>Overdue</span>
                          <span className="text-red-500 font-medium underline">{reviewSummary.delivery_timeline?.overdue || 0}</span>
                        </div>
                      </div>
                    </Card>
                  </div>
                )}

                {/* Review Tabs: HR | Operations | CEO - HR Manager can only use HR tab */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className={`font-semibold ${textPrimary}`}>Write Review</h4>
                    <div className="flex gap-2">
                      {(isHRManager ? ['hr'] : ['hr', 'operations', 'ceo']).map((role) => (
                        <Button
                          key={role}
                          onClick={() => {
                            setReviewerTab(role);
                            setReviewForm({ rating: 0, review_text: '' });
                            setEditingReview(null);
                          }}
                          data-testid={`reviewer-tab-${role}`}
                          className={`px-4 py-2 capitalize ${
                            reviewerTab === role
                              ? role === 'hr' ? 'bg-[#ec4899] text-white' :
                                role === 'operations' ? 'bg-[#8b5cf6] text-white' :
                                'bg-[#f59e0b] text-white'
                              : `${bgSecondary} ${textSecondary}`
                          }`}
                        >
                          {role === 'hr' ? 'HR' : role === 'operations' ? 'Operations' : 'CEO'}
                        </Button>
                      ))}
                    </div>
                  </div>

                  {/* Review Form */}
                  <Card className={`${bgSecondary} border-0 p-4`}>
                    <div className="space-y-4">
                      {/* Star Rating */}
                      <div>
                        <Label className={textPrimary}>Rating</Label>
                        <div className="flex gap-2 mt-2">
                          {[1, 2, 3, 4, 5].map((star) => (
                            <button
                              key={star}
                              onClick={() => setReviewForm({ ...reviewForm, rating: star })}
                              className="focus:outline-none"
                              data-testid={`star-rating-${star}`}
                            >
                              <Star 
                                className={`h-8 w-8 transition-colors ${
                                  star <= reviewForm.rating 
                                    ? 'fill-[#f59e0b] text-[#f59e0b]' 
                                    : `${textSecondary}`
                                }`}
                              />
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Review Text */}
                      <div>
                        <Label className={textPrimary}>Review Comments</Label>
                        <textarea
                          value={reviewForm.review_text}
                          onChange={(e) => setReviewForm({ ...reviewForm, review_text: e.target.value })}
                          placeholder={`Write your ${reviewerTab === 'hr' ? 'HR' : reviewerTab === 'operations' ? 'Operations' : 'CEO'} review...`}
                          className={`w-full h-24 mt-2 p-3 rounded-lg ${bgCard} ${borderColor} border ${textPrimary} resize-none`}
                        />
                      </div>

                      {/* Submit Button */}
                      <div className="flex justify-end">
                        <Button 
                          onClick={handleSubmitReview}
                          className={
                            reviewerTab === 'hr' ? 'bg-[#ec4899] hover:bg-[#db2777]' :
                            reviewerTab === 'operations' ? 'bg-[#8b5cf6] hover:bg-[#7c3aed]' :
                            'bg-[#f59e0b] hover:bg-[#d97706]'
                          }
                          data-testid="submit-review-btn"
                        >
                          {editingReview ? 'Update Review' : 'Submit Review'}
                        </Button>
                      </div>
                    </div>
                  </Card>
                </div>

                {/* Existing Reviews */}
                {existingReviews.length > 0 && (
                  <div className="space-y-4">
                    <h4 className={`font-semibold ${textPrimary}`}>Submitted Reviews</h4>
                    <div className="grid gap-4">
                      {existingReviews.map((review) => (
                        <Card 
                          key={review.review_id} 
                          className={`${bgSecondary} border-0 p-4`}
                        >
                          <div className="flex items-start justify-between">
                            <div className="flex items-center gap-3">
                              <Badge className={
                                review.reviewer_role === 'hr' ? 'bg-[#ec4899] text-white' :
                                review.reviewer_role === 'operations' ? 'bg-[#8b5cf6] text-white' :
                                'bg-[#f59e0b] text-white'
                              }>
                                {review.reviewer_role === 'hr' ? 'HR' : review.reviewer_role === 'operations' ? 'Operations' : 'CEO'}
                              </Badge>
                              <div className="flex">
                                {[1, 2, 3, 4, 5].map((star) => (
                                  <Star 
                                    key={star}
                                    className={`h-4 w-4 ${
                                      star <= review.rating 
                                        ? 'fill-[#f59e0b] text-[#f59e0b]' 
                                        : textSecondary
                                    }`}
                                  />
                                ))}
                              </div>
                            </div>
                            <div className="flex gap-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleEditReview(review)}
                                className={textSecondary}
                              >
                                <Edit2 className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleDeleteReview(review.review_id)}
                                className="text-red-500"
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                          <p className={`mt-3 ${textPrimary}`}>{review.review_text || 'No comments provided.'}</p>
                          <p className={`text-xs ${textSecondary} mt-2`}>
                            By {review.reviewer_name} • {new Date(review.created_at).toLocaleDateString()}
                          </p>
                        </Card>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Card>
          </div>
        )}

        {/* Tasks Popup Modal */}
        {showTasksPopup && selectedReviewEmployee && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60] p-4" onClick={() => setShowTasksPopup(false)}>
            <Card 
              className={`${bgCard} border ${borderColor} w-full max-w-2xl max-h-[80vh] overflow-hidden flex flex-col`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={`p-4 border-b ${borderColor} flex items-center justify-between shrink-0`}>
                <div>
                  <h3 className={`font-bold ${textPrimary}`}>Tasks - {selectedReviewEmployee.name}</h3>
                  <p className={`text-sm ${textSecondary}`}>
                    {taskFilter === 'all' ? 'All Tasks' : taskFilter === 'on_time' ? 'On Time Tasks' : 'Overdue Tasks'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Select value={taskFilter} onValueChange={(v) => handleViewReviewTasks(v)}>
                    <SelectTrigger className={`w-32 ${bgSecondary} ${borderColor}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All</SelectItem>
                      <SelectItem value="on_time">On Time</SelectItem>
                      <SelectItem value="overdue">Overdue</SelectItem>
                    </SelectContent>
                  </Select>
                  <button onClick={() => setShowTasksPopup(false)} className={textSecondary}>
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>
              <div className="p-4 overflow-y-auto flex-1">
                {reviewTasks.length === 0 ? (
                  <div className="text-center py-8">
                    <FileText className={`h-12 w-12 mx-auto mb-4 ${textSecondary}`} />
                    <p className={textPrimary}>No tasks found</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {reviewTasks.map((task, idx) => (
                      <div 
                        key={task.task_id || idx}
                        className={`p-3 rounded-lg ${bgSecondary} flex items-center justify-between`}
                      >
                        <div className="flex-1">
                          <p className={`font-medium ${textPrimary}`}>{task.title || task.page_name || 'Untitled Task'}</p>
                          <p className={`text-sm ${textSecondary}`}>
                            {task.project_name || task.description || 'No description'}
                          </p>
                          {task.due_date && (
                            <p className={`text-xs ${textSecondary} mt-1`}>
                              Due: {new Date(task.due_date).toLocaleDateString()}
                            </p>
                          )}
                        </div>
                        <Badge className={
                          task.delivery_status === 'on_time' 
                            ? 'bg-[#10b981] text-white' 
                            : 'bg-red-500 text-white'
                        }>
                          {task.delivery_status === 'on_time' ? 'On Time' : 'Overdue'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          </div>
        )}

        {/* Add Quote Modal */}
        {showAddQuoteModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <Card className={`${bgCard} border ${borderColor} w-full max-w-md`}>
              <CardHeader>
                <CardTitle className={textPrimary}>Add New Quote</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label className={textPrimary}>Quote Text</Label>
                  <Input
                    value={newQuoteText}
                    onChange={(e) => setNewQuoteText(e.target.value)}
                    placeholder="Enter a short motivational quote (3-5 words)"
                    className={`${bgSecondary} ${borderColor}`}
                  />
                  <p className={`text-xs ${textSecondary} mt-1`}>
                    Keep it short and positive (e.g., "Believe in yourself")
                  </p>
                </div>
              </CardContent>
              <div className={`p-4 border-t ${borderColor} flex gap-2 justify-end`}>
                <Button variant="outline" onClick={() => { setShowAddQuoteModal(false); setNewQuoteText(''); }}>
                  Cancel
                </Button>
                <Button onClick={handleAddQuote} className="bg-[#6366f1] hover:bg-[#4f46e5]">
                  Add Quote
                </Button>
              </div>
            </Card>
          </div>
        )}

        {/* Add Employee Modal */}
        {showAddModal && (
          <AddEmployeeModal
            onClose={() => setShowAddModal(false)}
            onSave={handleCreateEmployee}
            isDark={isDark}
            bgCard={bgCard}
            bgInput={bgInput}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
            designations={designations}
            departments={departments}
          />
        )}

        {/* Edit Employee Modal */}
        {showEditModal && selectedEmployee && (
          <EditEmployeeModal
            employee={selectedEmployee}
            onClose={() => setShowEditModal(false)}
            onSave={handleSaveProfile}
            onRelieved={() => {
              setShowEditModal(false);
              setSelectedEmployee(null);
              loadEmployees();
            }}
            onPermanentDelete={async (emp) => {
              if (!window.confirm(`Permanently delete ${emp.name}? This removes the user, profile, attendance, leaves, payslips, salary history. Cannot be undone.`)) return;
              try {
                await axios.delete(`${API}/api/hr/admin/employee/${emp.user_id}/permanent`, {
                  headers: { Authorization: `Bearer ${localStorage.getItem('session_token')}` }
                });
                toast.success('Employee permanently deleted');
                setShowEditModal(false);
                setSelectedEmployee(null);
                loadEmployees();
              } catch (e) {
                toast.error(e.response?.data?.detail || 'Failed to permanently delete');
              }
            }}
            isDark={isDark}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
            designations={designations}
            departments={departments}
          />
        )}
      </div>
    </Layout>
  );
}

// ============== ADD EMPLOYEE MODAL ==============
function AddEmployeeModal({ onClose, onSave, isDark, bgCard, bgInput, bgSecondary, textPrimary, textSecondary, borderColor, designations = [], departments = [] }) {
  const [activeTab, setActiveTab] = useState('basic');
  const [showPassword, setShowPassword] = useState(false);
  const [documents, setDocuments] = useState([]);
  const [showDocModal, setShowDocModal] = useState(false);
  const [newDoc, setNewDoc] = useState({ name: '', link: '', description: '' });
  const [deleteConfirm, setDeleteConfirm] = useState({ show: false, index: -1, typed: '' });
  
  const [formData, setFormData] = useState({
    // Basic Details
    full_name: '',
    email: '',
    phone: '',
    date_of_birth: '',
    gender: '',
    blood_group: '',
    // Account Details
    account_holder_name: '',
    bank_name: '',
    branch: '',
    account_number: '',
    ifsc_code: '',
    upi_id: '',
    pan_number: '',
    aadhar_number: '',
    // Employment Details
    employee_id: '',
    designation_id: '',
    department: '',
    employment_type: 'full-time',
    joining_date: '',
    reporting_manager: '',
    work_location: 'office',
    // Role & Access (simplified - based on designation)
    password: '',
    // Emergency Contact
    emergency_contact_name: '',
    emergency_contact_phone: '',
    emergency_contact_relation: '',
    // Address
    address: '',
    city: '',
    state: '',
    pincode: '',
  });

  const handleChange = (field, value) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const addDocument = () => {
    if (!newDoc.name || !newDoc.link) {
      toast.error('Document name and link are required');
      return;
    }
    setDocuments(prev => [...prev, { ...newDoc, id: Date.now() }]);
    setNewDoc({ name: '', link: '', description: '' });
    setShowDocModal(false);
  };

  const removeDocument = (index) => {
    if (deleteConfirm.typed === 'DELETE') {
      setDocuments(prev => prev.filter((_, i) => i !== index));
      setDeleteConfirm({ show: false, index: -1, typed: '' });
    }
  };

  const generatePassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    let password = '';
    for (let i = 0; i < 10; i++) {
      password += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setFormData(prev => ({ ...prev, password }));
  };

  const handleSubmit = () => {
    if (!formData.full_name || !formData.full_name.trim()) {
      toast.error('Full Name is required');
      return;
    }
    if (!formData.email || !formData.email.trim()) {
      toast.error('Email is required');
      return;
    }
    if (!formData.password || formData.password.length < 6) {
      toast.error('Password is required (minimum 6 characters)');
      return;
    }
    if (!formData.designation_id) {
      toast.error('Please select a designation');
      return;
    }
    
    // Get designation details for role and module access
    const selectedDesignation = designations.find(d => d.designation_id === formData.designation_id);
    const submitData = {
      ...formData,
      designation: selectedDesignation?.title || '',
      role: 'employee', // All employees get 'employee' role, access based on designation
      module_access: selectedDesignation?.module_access || [],
      documents: documents
    };
    
    console.log('Submitting form data:', submitData);
    onSave(submitData);
  };

  const tabConfig = [
    { id: 'basic', label: 'Basic Details', icon: Users },
    { id: 'account', label: 'Account Details', icon: CreditCard },
    { id: 'employment', label: 'Employment', icon: Briefcase },
    { id: 'documents', label: 'Documents', icon: FolderOpen },
    { id: 'access', label: 'Role & Access', icon: Shield },
  ];

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className={`${bgCard} ${textPrimary} max-w-3xl max-h-[90vh] overflow-hidden flex flex-col`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-5 w-5 text-[#6366f1]" />
            Add New Employee
          </DialogTitle>
          <DialogDescription className={textSecondary}>
            Fill in the employee details across all tabs to create a new account.
          </DialogDescription>
        </DialogHeader>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-[#3f3f46] pb-0 overflow-x-auto">
          {tabConfig.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 transition-all whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'border-[#6366f1] text-[#6366f1]'
                    : `border-transparent ${textSecondary} hover:${textPrimary}`
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto py-4 px-1">
          {/* Basic Details Tab */}
          {activeTab === 'basic' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className={textPrimary}>Full Name *</Label>
                  <Input
                    value={formData.full_name}
                    onChange={(e) => handleChange('full_name', e.target.value)}
                    placeholder="Enter full name"
                    className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                <div>
                  <Label className={textPrimary}>Personal Email</Label>
                  <Input
                    type="email"
                    value={formData.email}
                    onChange={(e) => handleChange('email', e.target.value)}
                    placeholder="personal@email.com"
                    className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                <div>
                  <Label className={textPrimary}>Phone Number</Label>
                  <Input
                    value={formData.phone}
                    onChange={(e) => handleChange('phone', e.target.value)}
                    placeholder="+91 9999999999"
                    className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                <div>
                  <Label className={textPrimary}>Date of Birth</Label>
                  <Input
                    type="date"
                    value={formData.date_of_birth}
                    onChange={(e) => handleChange('date_of_birth', e.target.value)}
                    className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                <div>
                  <Label className={textPrimary}>Gender</Label>
                  <Select value={formData.gender} onValueChange={(v) => handleChange('gender', v)}>
                    <SelectTrigger className={`${bgInput} border ${borderColor}`}>
                      <SelectValue placeholder="Select gender" />
                    </SelectTrigger>
                    <SelectContent className={`${bgCard} border ${borderColor}`}>
                      <SelectItem value="male">Male</SelectItem>
                      <SelectItem value="female">Female</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className={textPrimary}>Blood Group</Label>
                  <Select value={formData.blood_group} onValueChange={(v) => handleChange('blood_group', v)}>
                    <SelectTrigger className={`${bgInput} border ${borderColor}`}>
                      <SelectValue placeholder="Select blood group" />
                    </SelectTrigger>
                    <SelectContent className={`${bgCard} border ${borderColor}`}>
                      {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map(bg => (
                        <SelectItem key={bg} value={bg}>{bg}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className={`p-4 ${bgSecondary} rounded-lg mt-4`}>
                <h4 className={`font-medium ${textPrimary} mb-3`}>Address</h4>
                <div className="grid grid-cols-2 gap-4">
                  <div className="col-span-2">
                    <Label className={textSecondary}>Address</Label>
                    <Input
                      value={formData.address}
                      onChange={(e) => handleChange('address', e.target.value)}
                      placeholder="Street address"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>City</Label>
                    <Input
                      value={formData.city}
                      onChange={(e) => handleChange('city', e.target.value)}
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>State</Label>
                    <Input
                      value={formData.state}
                      onChange={(e) => handleChange('state', e.target.value)}
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>Pincode</Label>
                    <Input
                      value={formData.pincode}
                      onChange={(e) => handleChange('pincode', e.target.value)}
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                </div>
              </div>

              <div className={`p-4 ${bgSecondary} rounded-lg`}>
                <h4 className={`font-medium ${textPrimary} mb-3`}>Emergency Contact</h4>
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <Label className={textSecondary}>Name</Label>
                    <Input
                      value={formData.emergency_contact_name}
                      onChange={(e) => handleChange('emergency_contact_name', e.target.value)}
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>Phone</Label>
                    <Input
                      value={formData.emergency_contact_phone}
                      onChange={(e) => handleChange('emergency_contact_phone', e.target.value)}
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>Relation</Label>
                    <Input
                      value={formData.emergency_contact_relation}
                      onChange={(e) => handleChange('emergency_contact_relation', e.target.value)}
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Account Details Tab */}
          {activeTab === 'account' && (
            <div className="space-y-4">
              <div className={`p-4 ${bgSecondary} rounded-lg`}>
                <h4 className={`font-medium ${textPrimary} mb-3`}>Bank Details</h4>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className={textSecondary}>A/C Holder Name</Label>
                    <Input
                      value={formData.account_holder_name}
                      onChange={(e) => handleChange('account_holder_name', e.target.value)}
                      placeholder="Account holder name"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>Bank Name</Label>
                    <Input
                      value={formData.bank_name}
                      onChange={(e) => handleChange('bank_name', e.target.value)}
                      placeholder="e.g., HDFC Bank"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>Branch</Label>
                    <Input
                      value={formData.branch}
                      onChange={(e) => handleChange('branch', e.target.value)}
                      placeholder="Branch name"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>Account Number</Label>
                    <Input
                      value={formData.account_number}
                      onChange={(e) => handleChange('account_number', e.target.value)}
                      placeholder="Account number"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>IFSC Code</Label>
                    <Input
                      value={formData.ifsc_code}
                      onChange={(e) => handleChange('ifsc_code', e.target.value)}
                      placeholder="e.g., HDFC0001234"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>UPI ID</Label>
                    <Input
                      value={formData.upi_id}
                      onChange={(e) => handleChange('upi_id', e.target.value)}
                      placeholder="e.g., name@upi"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                </div>
              </div>

              <div className={`p-4 ${bgSecondary} rounded-lg`}>
                <h4 className={`font-medium ${textPrimary} mb-3`}>Tax & ID Details</h4>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className={textSecondary}>PAN Number</Label>
                    <Input
                      value={formData.pan_number}
                      onChange={(e) => handleChange('pan_number', e.target.value.toUpperCase())}
                      placeholder="ABCDE1234F"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textSecondary}>Aadhar Number</Label>
                    <Input
                      value={formData.aadhar_number}
                      onChange={(e) => handleChange('aadhar_number', e.target.value)}
                      placeholder="1234 5678 9012"
                      className={`${bgInput} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Employment Details Tab */}
          {activeTab === 'employment' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className={textPrimary}>Employee ID</Label>
                  <Input
                    value={formData.employee_id}
                    onChange={(e) => handleChange('employee_id', e.target.value)}
                    placeholder="e.g., EMP001"
                    className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                <div>
                  <Label className={textPrimary}>Designation *</Label>
                  <Select value={formData.designation_id} onValueChange={(v) => handleChange('designation_id', v)}>
                    <SelectTrigger className={`${bgInput} border ${borderColor}`}>
                      <SelectValue placeholder="Select designation" />
                    </SelectTrigger>
                    <SelectContent className={`${bgCard} border ${borderColor}`}>
                      {designations.map(desg => (
                        <SelectItem key={desg.designation_id} value={desg.designation_id}>
                          {desg.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className={textPrimary}>Department</Label>
                  <Select value={formData.department} onValueChange={(v) => handleChange('department', v)}>
                    <SelectTrigger className={`${bgInput} border ${borderColor}`}>
                      <SelectValue placeholder="Select department" />
                    </SelectTrigger>
                    <SelectContent className={`${bgCard} border ${borderColor}`}>
                      {departments.map(dept => (
                        <SelectItem key={dept.department_id || dept.name} value={dept.name}>
                          {dept.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className={textPrimary}>Employment Type</Label>
                  <Select value={formData.employment_type} onValueChange={(v) => handleChange('employment_type', v)}>
                    <SelectTrigger className={`${bgInput} border ${borderColor}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className={`${bgCard} border ${borderColor}`}>
                      <SelectItem value="full-time">Full-time</SelectItem>
                      <SelectItem value="part-time">Part-time</SelectItem>
                      <SelectItem value="contract">Contract</SelectItem>
                      <SelectItem value="freelancer">Freelancer</SelectItem>
                      <SelectItem value="intern">Intern</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className={textPrimary}>Joining Date</Label>
                  <Input
                    type="date"
                    value={formData.joining_date}
                    onChange={(e) => handleChange('joining_date', e.target.value)}
                    className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                <div>
                  <Label className={textPrimary}>Reporting Manager</Label>
                  <Input
                    value={formData.reporting_manager}
                    onChange={(e) => handleChange('reporting_manager', e.target.value)}
                    placeholder="Manager's name"
                    className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                <div>
                  <Label className={textPrimary}>Work Location</Label>
                  <Select value={formData.work_location} onValueChange={(v) => handleChange('work_location', v)}>
                    <SelectTrigger className={`${bgInput} border ${borderColor}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className={`${bgCard} border ${borderColor}`}>
                      <SelectItem value="office">Office</SelectItem>
                      <SelectItem value="remote">Remote</SelectItem>
                      <SelectItem value="hybrid">Hybrid</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              
              {/* Show selected designation info */}
              {formData.designation_id && (
                <div className={`p-4 ${bgSecondary} rounded-lg mt-4`}>
                  {(() => {
                    const desg = designations.find(d => d.designation_id === formData.designation_id);
                    return desg ? (
                      <>
                        <h4 className={`font-medium ${textPrimary} mb-2`}>Designation Info: {desg.title}</h4>
                        {desg.description && <p className={`text-sm ${textSecondary} mb-2`}>{desg.description}</p>}
                        {desg.module_access?.length > 0 && (
                          <div className="flex flex-wrap gap-2 mt-2">
                            <span className={`text-xs ${textSecondary}`}>Access:</span>
                            {desg.module_access.map(m => (
                              <Badge key={m} variant="secondary" className="text-xs">{m}</Badge>
                            ))}
                          </div>
                        )}
                      </>
                    ) : null;
                  })()}
                </div>
              )}
            </div>
          )}

          {/* Documents Tab */}
          {activeTab === 'documents' && (
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <p className={`text-sm ${textSecondary}`}>
                  Add employee documents with links
                </p>
                <Button 
                  onClick={() => setShowDocModal(true)}
                  className="bg-[#6366f1] hover:bg-[#4f46e5]"
                  size="sm"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add Document
                </Button>
              </div>
              
              {/* Documents List */}
              {documents.length > 0 ? (
                <div className={`rounded-lg border ${borderColor} overflow-hidden`}>
                  <table className="w-full">
                    <thead className={bgSecondary}>
                      <tr>
                        <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>S.No</th>
                        <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Document Name</th>
                        <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Link</th>
                        <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#3f3f46]">
                      {documents.map((doc, index) => (
                        <tr key={doc.id} className={bgCard}>
                          <td className={`px-4 py-3 text-sm ${textPrimary}`}>{index + 1}</td>
                          <td className={`px-4 py-3 text-sm ${textPrimary}`}>
                            {doc.name}
                            {doc.description && (
                              <p className={`text-xs ${textSecondary}`}>{doc.description}</p>
                            )}
                          </td>
                          <td className={`px-4 py-3 text-sm`}>
                            <a 
                              href={doc.link} 
                              target="_blank" 
                              rel="noopener noreferrer"
                              className="text-[#6366f1] hover:underline flex items-center gap-1"
                            >
                              <Link className="h-3 w-3" />
                              View
                            </a>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex gap-2">
                              <a 
                                href={doc.link} 
                                target="_blank" 
                                rel="noopener noreferrer"
                              >
                                <Button variant="ghost" size="sm" className="text-[#6366f1]">
                                  <ExternalLink className="h-4 w-4" />
                                </Button>
                              </a>
                              <Button 
                                variant="ghost" 
                                size="sm" 
                                className="text-[#ef4444]"
                                onClick={() => setDeleteConfirm({ show: true, index, typed: '' })}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className={`p-8 text-center ${bgSecondary} rounded-lg`}>
                  <FolderOpen className={`h-12 w-12 mx-auto mb-3 ${textSecondary}`} />
                  <p className={textSecondary}>No documents added yet</p>
                  <p className={`text-sm ${textSecondary}`}>Click "Add Document" to upload employee documents</p>
                </div>
              )}
              
              {/* Add Document Modal */}
              {showDocModal && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
                  <Card className={`${bgCard} border ${borderColor} w-full max-w-md mx-4`}>
                    <CardHeader>
                      <CardTitle className={`flex items-center gap-2 ${textPrimary}`}>
                        <Plus className="h-5 w-5 text-[#6366f1]" />
                        Add New Document
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div>
                        <Label className={textPrimary}>Document Name *</Label>
                        <Input
                          value={newDoc.name}
                          onChange={(e) => setNewDoc(prev => ({ ...prev, name: e.target.value }))}
                          placeholder="e.g., Resume, ID Proof"
                          className={`${bgInput} border ${borderColor} ${textPrimary}`}
                        />
                      </div>
                      <div>
                        <Label className={textPrimary}>Link *</Label>
                        <Input
                          value={newDoc.link}
                          onChange={(e) => setNewDoc(prev => ({ ...prev, link: e.target.value }))}
                          placeholder="https://drive.google.com/..."
                          className={`${bgInput} border ${borderColor} ${textPrimary}`}
                        />
                      </div>
                      <div>
                        <Label className={textSecondary}>Description (Optional)</Label>
                        <Input
                          value={newDoc.description}
                          onChange={(e) => setNewDoc(prev => ({ ...prev, description: e.target.value }))}
                          placeholder="Brief description"
                          className={`${bgInput} border ${borderColor} ${textPrimary}`}
                        />
                      </div>
                      <div className="flex gap-2 justify-end">
                        <Button variant="ghost" onClick={() => setShowDocModal(false)}>Cancel</Button>
                        <Button onClick={addDocument} className="bg-[#6366f1] hover:bg-[#4f46e5]">
                          Add Document
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              )}
              
              {/* Delete Confirmation Modal */}
              {deleteConfirm.show && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
                  <Card className={`${bgCard} border ${borderColor} w-full max-w-sm mx-4`}>
                    <CardHeader>
                      <CardTitle className={`text-[#ef4444] ${textPrimary}`}>Delete Document</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <p className={textSecondary}>Type "DELETE" to confirm deletion:</p>
                      <Input
                        value={deleteConfirm.typed}
                        onChange={(e) => setDeleteConfirm(prev => ({ ...prev, typed: e.target.value }))}
                        placeholder="Type DELETE"
                        className={`${bgInput} border ${borderColor} ${textPrimary}`}
                      />
                      <div className="flex gap-2 justify-end">
                        <Button variant="ghost" onClick={() => setDeleteConfirm({ show: false, index: -1, typed: '' })}>
                          Cancel
                        </Button>
                        <Button 
                          onClick={() => removeDocument(deleteConfirm.index)}
                          disabled={deleteConfirm.typed !== 'DELETE'}
                          className="bg-[#ef4444] hover:bg-[#dc2626]"
                        >
                          Delete
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              )}
            </div>
          )}

          {/* Role & Access Tab */}
          {activeTab === 'access' && (
            <div className="space-y-6">
              {/* Info about designation-based access */}
              <div className={`p-4 ${bgSecondary} rounded-lg border border-[#6366f1]/30`}>
                <div className="flex items-start gap-3">
                  <Shield className="h-5 w-5 text-[#6366f1] mt-0.5" />
                  <div>
                    <h4 className={`font-medium ${textPrimary}`}>Access Control</h4>
                    <p className={`text-sm ${textSecondary} mt-1`}>
                      Module access is determined by the selected designation. 
                      Select a designation in the Employment tab to see the assigned permissions.
                    </p>
                    {formData.designation_id && (
                      <div className="mt-3">
                        {(() => {
                          const desg = designations.find(d => d.designation_id === formData.designation_id);
                          return desg ? (
                            <div className="flex flex-wrap gap-2">
                              <span className={`text-xs ${textSecondary}`}>Modules:</span>
                              {desg.module_access?.length > 0 ? (
                                desg.module_access.map(m => (
                                  <Badge key={m} className="bg-[#6366f1]/20 text-[#6366f1] text-xs">{m}</Badge>
                                ))
                              ) : (
                                <span className={`text-xs ${textSecondary}`}>No modules assigned</span>
                              )}
                            </div>
                          ) : null;
                        })()}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Login Credentials */}
              <div className={`p-4 ${bgSecondary} rounded-lg`}>
                <h4 className={`font-medium ${textPrimary} mb-3 flex items-center gap-2`}>
                  <Key className="h-4 w-4" />
                  Login Credentials
                </h4>
                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <Label className={textSecondary}>Work Email *</Label>
                    <div className="relative">
                      <Mail className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${textSecondary}`} />
                      <Input
                        type="email"
                        value={formData.email}
                        onChange={(e) => handleChange('email', e.target.value)}
                        placeholder="employee@drawlead.com"
                        className={`pl-10 ${bgInput} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                  </div>
                  <div>
                    <Label className={textSecondary}>Password *</Label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Input
                          type={showPassword ? 'text' : 'password'}
                          value={formData.password}
                          onChange={(e) => handleChange('password', e.target.value)}
                          placeholder="Enter password"
                          className={`pr-10 ${bgInput} border ${borderColor} ${textPrimary}`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          className={`absolute right-3 top-1/2 -translate-y-1/2 ${textSecondary}`}
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                      <Button
                        type="button"
                        onClick={generatePassword}
                        variant="outline"
                        className={`border ${borderColor}`}
                      >
                        Generate
                      </Button>
                    </div>
                  </div>
                </div>
                <p className={`text-xs ${textSecondary} mt-3`}>
                  These credentials will be shared with the employee for board access. Password can be regenerated later.
                </p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="border-t border-[#3f3f46] pt-4">
          <Button variant="ghost" onClick={onClose} className={textSecondary}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} className="bg-[#6366f1] hover:bg-[#4f46e5]">
            <UserPlus className="h-4 w-4 mr-2" />
            Create Employee
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============== DASHBOARD TAB ==============
function DashboardTab({ stats, attendanceOverview, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const presentCount = attendanceOverview.filter(a => a.status === 'present').length;
  const wfhCount = attendanceOverview.filter(a => a.work_location === 'home').length;

  return (
    <div className="space-y-6">
      {/* Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 text-center">
            <Users className="h-8 w-8 text-[#6366f1] mx-auto mb-2" />
            <p className={`text-2xl font-bold ${textPrimary}`}>{stats.total_employees || 0}</p>
            <p className={`text-xs ${textSecondary}`}>Total Employees</p>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 text-center">
            <CheckCircle className="h-8 w-8 text-[#10b981] mx-auto mb-2" />
            <p className="text-2xl font-bold text-[#10b981]">{stats.present_today || presentCount}</p>
            <p className={`text-xs ${textSecondary}`}>Present Today</p>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 text-center">
            <XCircle className="h-8 w-8 text-[#ef4444] mx-auto mb-2" />
            <p className="text-2xl font-bold text-[#ef4444]">{stats.absent_today || 0}</p>
            <p className={`text-xs ${textSecondary}`}>Absent Today</p>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 text-center">
            <Home className="h-8 w-8 text-[#8b5cf6] mx-auto mb-2" />
            <p className="text-2xl font-bold text-[#8b5cf6]">{stats.wfh_today || wfhCount}</p>
            <p className={`text-xs ${textSecondary}`}>WFH Today</p>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 text-center">
            <Building className="h-8 w-8 text-[#f59e0b] mx-auto mb-2" />
            <p className="text-2xl font-bold text-[#f59e0b]">{stats.wfo_today || 0}</p>
            <p className={`text-xs ${textSecondary}`}>In Office</p>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 text-center">
            <AlertCircle className="h-8 w-8 text-[#ec4899] mx-auto mb-2" />
            <p className="text-2xl font-bold text-[#ec4899]">{stats.pending_leaves || 0}</p>
            <p className={`text-xs ${textSecondary}`}>Pending Leaves</p>
          </CardContent>
        </Card>
      </div>

      {/* Today's Attendance Overview */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardHeader>
          <CardTitle className={textPrimary}>Today's Team Status</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {attendanceOverview.slice(0, 9).map((emp) => (
              <div key={emp.user_id} className={`flex items-center gap-3 p-3 ${bgSecondary} rounded-lg`}>
                <div className={`h-10 w-10 rounded-full flex items-center justify-center text-white font-bold ${
                  emp.status === 'present' ? 'bg-[#10b981]' : 'bg-[#71717a]'
                }`}>
                  {emp.name?.charAt(0).toUpperCase()}
                </div>
                <div className="flex-1">
                  <p className={`text-sm font-medium ${textPrimary}`}>{emp.name}</p>
                  <div className="flex items-center gap-2">
                    <Badge className={`text-xs ${
                      emp.status === 'present' ? 'bg-green-500/20 text-green-400' : 'bg-gray-500/20 text-gray-400'
                    }`}>
                      {emp.status === 'present' ? 'Present' : 'Absent'}
                    </Badge>
                    {emp.work_location && (
                      <Badge className={`text-xs ${
                        emp.work_location === 'home' ? 'bg-purple-500/20 text-purple-400' : 'bg-blue-500/20 text-blue-400'
                      }`}>
                        {emp.work_location === 'home' ? 'WFH' : 'Office'}
                      </Badge>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ============== EMPLOYEES TAB ==============
function EmployeesTab({ employees, loading, searchQuery, setSearchQuery, onEdit, onDelete, onDemote, currentUserEmail, canEdit, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  // Calculate employee stats - active employees only
  const activeEmployees = employees.filter(e => e.status !== 'inactive');
  const inactiveEmployees = employees.filter(e => e.status === 'inactive');
  const officeEmployees = activeEmployees.filter(e => e.today_attendance && e.today_attendance.work_location !== 'home');
  const remoteEmployees = activeEmployees.filter(e => e.today_attendance && e.today_attendance.work_location === 'home');

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  // Active/Inactive, then within each, All/Full Time/Interns
  const [employeeStatusTab, setEmployeeStatusTab] = useState('active');
  const [employeeTypeTab, setEmployeeTypeTab] = useState('all');
  // View History — the employee whose full journey (relieving record,
  // lifetime attendance, leave, salary/payslips) is currently open.
  const [historyEmployee, setHistoryEmployee] = useState(null);

  const statusScopedEmployees = employeeStatusTab === 'active' ? activeEmployees : inactiveEmployees;
  const isEmploymentType = (e, type) => (e.profile?.employment_type || 'full-time') === type;
  const fullTimeCount = statusScopedEmployees.filter(e => isEmploymentType(e, 'full-time')).length;
  const internCount = statusScopedEmployees.filter(e => isEmploymentType(e, 'intern')).length;
  const typeScopedEmployees = employeeTypeTab === 'all'
    ? statusScopedEmployees
    : statusScopedEmployees.filter(e => isEmploymentType(e, employeeTypeTab));
  
  // Show loading skeleton
  if (loading) {
    return (
      <div className="space-y-6">
        {/* Loading Summary Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Card key={i} className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-4">
                <div className="animate-pulse">
                  <div className={`h-4 ${bgSecondary} rounded w-24 mb-2`}></div>
                  <div className={`h-8 ${bgSecondary} rounded w-16 mb-1`}></div>
                  <div className={`h-3 ${bgSecondary} rounded w-20`}></div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
        
        {/* Loading Table */}
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader className="pb-2">
            <div className="animate-pulse">
              <div className={`h-6 ${bgSecondary} rounded w-40`}></div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="animate-pulse flex items-center gap-4">
                  <div className={`h-10 w-10 ${bgSecondary} rounded-full`}></div>
                  <div className="flex-1 space-y-2">
                    <div className={`h-4 ${bgSecondary} rounded w-32`}></div>
                    <div className={`h-3 ${bgSecondary} rounded w-48`}></div>
                  </div>
                  <div className={`h-6 ${bgSecondary} rounded w-20`}></div>
                  <div className={`h-6 ${bgSecondary} rounded w-16`}></div>
                  <div className={`h-8 ${bgSecondary} rounded w-20`}></div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }
  
  return (
    <div className="space-y-6">
      {/* Summary Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${textSecondary}`}>Total Employees</p>
                <p className={`text-3xl font-bold ${textPrimary}`}>{activeEmployees.length}</p>
                <p className={`text-xs ${textSecondary}`}>Active only</p>
              </div>
              <Users className="h-10 w-10 text-[#6366f1]" />
            </div>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${textSecondary}`}>Office</p>
                <p className={`text-3xl font-bold text-[#22c55e]`}>{officeEmployees.length}</p>
                <p className={`text-xs ${textSecondary}`}>Working from office</p>
              </div>
              <Building className="h-10 w-10 text-[#22c55e]" />
            </div>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${textSecondary}`}>Remote</p>
                <p className={`text-3xl font-bold text-[#8b5cf6]`}>{remoteEmployees.length}</p>
                <p className={`text-xs ${textSecondary}`}>Working from home</p>
              </div>
              <Home className="h-10 w-10 text-[#8b5cf6]" />
            </div>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className={`text-sm ${textSecondary}`}>Inactive</p>
                <p className={`text-3xl font-bold text-red-500`}>{inactiveEmployees.length}</p>
                <p className={`text-xs ${textSecondary}`}>Deactivated employees</p>
              </div>
              <UserX className="h-10 w-10 text-red-500" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Active / Inactive */}
      <div className="flex gap-2">
        {[
          { id: 'active', label: 'Active', count: activeEmployees.length },
          { id: 'inactive', label: 'Inactive', count: inactiveEmployees.length },
        ].map((t) => (
          <Button
            key={t.id}
            size="sm"
            onClick={() => { setEmployeeStatusTab(t.id); setEmployeeTypeTab('all'); }}
            className={employeeStatusTab === t.id ? 'bg-[#6366f1] text-white' : `${bgSecondary} ${textSecondary}`}
            data-testid={`employees-status-tab-${t.id}`}
          >
            {t.label} ({t.count})
          </Button>
        ))}
      </div>

      {/* All / Full Time / Interns — scoped to the Active/Inactive tab above */}
      <div className="flex gap-2">
        {[
          { id: 'all', label: 'All', count: statusScopedEmployees.length },
          { id: 'full-time', label: 'Full Time', count: fullTimeCount },
          { id: 'intern', label: 'Interns', count: internCount },
        ].map((t) => (
          <Button
            key={t.id}
            size="sm"
            variant="outline"
            onClick={() => setEmployeeTypeTab(t.id)}
            className={employeeTypeTab === t.id ? 'border-[#6366f1] text-[#6366f1]' : `${borderColor} ${textSecondary}`}
            data-testid={`employees-type-tab-${t.id}`}
          >
            {t.label} ({t.count})
          </Button>
        ))}
      </div>

      {/* Search */}
      <div className="flex gap-4">
        <div className="relative flex-1">
          <Search className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${textSecondary}`} />
          <Input
            placeholder="Search employees..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={`pl-10 ${bgSecondary} border ${borderColor} ${textPrimary}`}
          />
        </div>
      </div>

      {/* Employees List View */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardHeader className="pb-2">
          <CardTitle className={`${textPrimary} flex items-center gap-2`}>
            <ClipboardList className="h-5 w-5" />
            Employees List
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className={`border-b ${borderColor}`}>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Employee</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Role</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Department</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Work Mode</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Status</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {typeScopedEmployees.filter(e =>
                  e.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
                  e.email?.toLowerCase().includes(searchQuery.toLowerCase())
                ).map((emp) => (
                  <tr key={emp.user_id} className={`border-b ${borderColor} hover:${bgSecondary}`}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-full bg-gradient-to-br from-[#6366f1] to-[#8b5cf6] flex items-center justify-center text-white font-bold">
                          {emp.name?.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <p className={`font-medium ${textPrimary}`}>{emp.name}</p>
                          <p className={`text-xs ${textSecondary}`}>{emp.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge className="bg-[#6366f1]/20 text-[#6366f1]">{emp.role}</Badge>
                    </td>
                    <td className={`px-4 py-3 ${textPrimary}`}>{emp.profile?.department || '-'}</td>
                    <td className="px-4 py-3">
                      {emp.profile?.work_mode === 'remote' ? (
                        <Badge className="bg-purple-500/20 text-purple-400">Remote</Badge>
                      ) : emp.profile?.work_mode === 'hybrid' ? (
                        <Badge className="bg-blue-500/20 text-blue-400">Hybrid</Badge>
                      ) : emp.profile?.work_mode === 'office' || emp.today_attendance?.work_location === 'office' ? (
                        <Badge className="bg-green-500/20 text-green-400">Office</Badge>
                      ) : emp.today_attendance?.work_location === 'home' ? (
                        <Badge className="bg-purple-500/20 text-purple-400">Remote</Badge>
                      ) : (
                        <Badge className="bg-gray-500/20 text-gray-400">-</Badge>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Badge className={emp.status === 'inactive' ? 'bg-red-500/20 text-red-400' : 'bg-green-500/20 text-green-400'}>
                        {emp.status === 'inactive' ? 'Inactive' : 'Active'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-2">
                        {canEdit ? (
                          <>
                            <Button
                              size="sm"
                              onClick={() => onEdit(emp)}
                              className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                              data-testid={`edit-employee-${emp.user_id}`}
                            >
                              <Edit className="h-4 w-4" />
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setHistoryEmployee(emp)}
                              className={`${textSecondary} border ${borderColor}`}
                              title="View relieving details & full employment history"
                              data-testid={`view-history-${emp.user_id}`}
                            >
                              <Eye className="h-4 w-4" />
                            </Button>
                            {/* Demote button — only visible when caller IS vinoth@drawlead.com
                                AND target row is NOT vinoth@drawlead.com.
                                Demotes super_admin/admin → employee. */}
                            {(currentUserEmail || '').toLowerCase() === 'vinoth@drawlead.com' &&
                              (emp.email || '').toLowerCase() !== 'vinoth@drawlead.com' && (
                              <Button
                                size="sm"
                                onClick={() => onDemote && onDemote(emp)}
                                className="bg-rose-500 hover:bg-rose-600 text-white"
                                title={`Demote ${emp.name} to employee`}
                                data-testid={`demote-employee-${emp.user_id}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onEdit(emp)}
                            className={`${textSecondary} border ${borderColor}`}
                            data-testid={`view-employee-${emp.user_id}`}
                          >
                            <Eye className="h-4 w-4 mr-1" /> View
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Delete Confirmation Modal */}
      {deleteConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className={`${bgCard} w-full max-w-md`}>
            <CardContent className="p-6">
              <div className="text-center">
                <div className="w-16 h-16 rounded-full bg-red-500/20 flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="h-8 w-8 text-red-500" />
                </div>
                <h3 className={`text-lg font-semibold ${textPrimary} mb-2`}>Delete Employee?</h3>
                <p className={`${textSecondary} mb-4`}>
                  Are you sure you want to delete <span className="font-semibold text-[#ef4444]">{deleteConfirm.name}</span>?
                </p>
                <p className={`text-sm ${textSecondary} mb-6`}>
                  This will deactivate the employee account. Their data will be preserved.
                </p>
                <div className="flex gap-3 justify-center">
                  <Button
                    variant="outline"
                    onClick={() => setDeleteConfirm(null)}
                    className={`${textSecondary}`}
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={() => {
                      onDelete(deleteConfirm.user_id);
                      setDeleteConfirm(null);
                    }}
                    className="bg-[#ef4444] hover:bg-[#dc2626] text-white"
                  >
                    <Trash2 className="h-4 w-4 mr-2" />
                    Delete
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {historyEmployee && (
        <EmployeeHistoryModal
          employee={historyEmployee}
          onClose={() => setHistoryEmployee(null)}
          bgCard={bgCard}
          bgSecondary={bgSecondary}
          textPrimary={textPrimary}
          textSecondary={textSecondary}
          borderColor={borderColor}
        />
      )}
    </div>
  );
}

// Employee History — a single read-only view of an employee's full
// journey: joining date, relieving record(s) (with the exit checklist and
// rehire call), lifetime attendance totals, leave requests, and salary/
// payslip history. Opened from the Employees List's eye icon.
function EmployeeHistoryModal({ employee, onClose, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const API = process.env.REACT_APP_BACKEND_URL;
        const token = localStorage.getItem('session_token');
        const res = await axios.get(
          `${API}/api/hr/admin/employee/${employee.user_id}/history`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (!cancelled) setData(res.data);
      } catch (e) {
        if (!cancelled) setError(e.response?.data?.detail || 'Failed to load employee history');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [employee.user_id]);

  const fmtDate = (d) => {
    if (!d) return '-';
    try { return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }); }
    catch { return String(d).split('T')[0]; }
  };

  const Section = ({ title, icon: Icon, children, testid }) => (
    <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`} data-testid={testid}>
      <h4 className={`text-sm font-medium ${textPrimary} mb-3 flex items-center gap-2`}>
        {Icon && <Icon className="h-4 w-4" />} {title}
      </h4>
      {children}
    </div>
  );

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60] p-4" onClick={onClose}>
      <Card className={`${bgCard} border ${borderColor} w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col`} onClick={(e) => e.stopPropagation()}>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className={`flex items-center gap-3 ${textPrimary}`}>
            <History className="h-5 w-5 text-[#6366f1]" />
            {employee.name} — Employment History
          </CardTitle>
          <Button variant="ghost" onClick={onClose} className={textSecondary} data-testid="employee-history-close">
            <X className="h-5 w-5" />
          </Button>
        </CardHeader>
        <CardContent className="overflow-y-auto space-y-4 pt-4">
          {loading ? (
            <p className={`text-sm ${textSecondary}`}>Loading…</p>
          ) : error ? (
            <p className="text-sm text-[#ef4444]">{error}</p>
          ) : !data ? null : (
            <>
              {/* Basics */}
              <Section title="Employment" icon={Briefcase} testid="history-employment">
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  <p className={textSecondary}>Designation: <span className={textPrimary}>{data.designation || '-'}</span></p>
                  <p className={textSecondary}>Department: <span className={textPrimary}>{data.department || '-'}</span></p>
                  <p className={textSecondary}>Employment type: <span className={textPrimary}>{data.employment_type || '-'}</span></p>
                  <p className={textSecondary}>Joining date: <span className={textPrimary}>{fmtDate(data.joining_date)}</span></p>
                  <p className={textSecondary}>Status: <span className={textPrimary}>{data.status === 'inactive' ? 'Inactive' : 'Active'}</span></p>
                </div>
              </Section>

              {/* Relieving details + journey, only if ever relieved */}
              {data.relieving_date && (
                <Section title="Relieving Details" icon={UserX} testid="history-relieving">
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm mb-2">
                    <p className={textSecondary}>Relieving date: <span className={textPrimary}>{fmtDate(data.relieving_date)}</span></p>
                    <p className={textSecondary}>Reason: <span className={textPrimary}>{data.relieving_reason || '-'}</span></p>
                    <p className={textSecondary}>Rehire eligibility: <span className={textPrimary}>{data.rehire_eligibility === 'eligible' ? 'Eligible' : data.rehire_eligibility === 'not_eligible' ? 'Not Eligible' : '-'}</span></p>
                    <p className={textSecondary}>Relieving letter sent: <span className={textPrimary}>{data.relieving_letter_sent ? 'Yes' : 'No'}</span></p>
                    <p className={textSecondary}>Full & final settlement done: <span className={textPrimary}>{data.final_settlement_done ? 'Yes' : 'No'}</span></p>
                    <p className={textSecondary}>Company assets returned: <span className={textPrimary}>{data.assets_returned ? 'Yes' : 'No'}</span></p>
                  </div>
                  {(data.relieving_history || []).length > 1 && (
                    <div className={`space-y-2 mt-3 pt-3 border-t ${borderColor}`}>
                      <p className={`text-xs font-medium ${textPrimary}`}>Full Journey ({data.relieving_history.length} relieve events)</p>
                      {data.relieving_history.map((h, i) => (
                        <div key={i} className={`p-2 rounded border ${borderColor} text-xs`} data-testid={`history-journey-${i}`}>
                          <p className={textPrimary}>{fmtDate(h.relieving_date)} — {h.relieving_reason || '-'}</p>
                          <p className={textSecondary}>
                            Rehire: {h.rehire_eligibility === 'eligible' ? 'Eligible' : h.rehire_eligibility === 'not_eligible' ? 'Not Eligible' : '-'} · By {h.relieved_by_name || '-'}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </Section>
              )}

              {/* Lifetime attendance totals */}
              <Section title="Attendance (Lifetime)" icon={Clock} testid="history-attendance">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  <p className={textSecondary}>Present days: <span className={`${textPrimary} font-medium`}>{data.attendance_summary?.present_days ?? 0}</span></p>
                  <p className={textSecondary}>Absent days: <span className={`${textPrimary} font-medium`}>{data.attendance_summary?.absent_days ?? 0}</span></p>
                  <p className={textSecondary}>Leave days: <span className={`${textPrimary} font-medium`}>{data.attendance_summary?.leave_days ?? 0}</span></p>
                  <p className={textSecondary}>Total hours: <span className={`${textPrimary} font-medium`}>{data.attendance_summary?.total_hours ?? 0}h</span></p>
                </div>
                {data.attendance_summary?.first_record_date && (
                  <p className={`text-xs ${textSecondary} mt-2`}>
                    Records from {fmtDate(data.attendance_summary.first_record_date)} to {fmtDate(data.attendance_summary.last_record_date)}
                  </p>
                )}
              </Section>

              {/* Leave requests */}
              <Section title={`Leave Requests (${(data.leave_requests || []).length})`} icon={Calendar} testid="history-leaves">
                {(data.leave_requests || []).length === 0 ? (
                  <p className={`text-sm ${textSecondary}`}>No leave requests on file.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {data.leave_requests.map((l, i) => (
                      <div key={l.leave_id || i} className="flex items-center justify-between text-xs" data-testid={`history-leave-${i}`}>
                        <span className={textPrimary}>{l.leave_type || 'Leave'} · {fmtDate(l.start_date)}{l.end_date && l.end_date !== l.start_date ? ` – ${fmtDate(l.end_date)}` : ''}</span>
                        <Badge className={
                          l.status === 'approved' ? 'bg-emerald-500/20 text-emerald-400' :
                          l.status === 'rejected' ? 'bg-red-500/20 text-red-400' :
                          'bg-amber-500/20 text-amber-400'
                        }>{l.status || 'pending'}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </Section>

              {/* Salary history (hikes) */}
              <Section title={`Salary History (${(data.salary_history || []).length})`} icon={DollarSign} testid="history-salary">
                {(data.salary_history || []).length === 0 ? (
                  <p className={`text-sm ${textSecondary}`}>No salary revisions on file.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {data.salary_history.map((s, i) => (
                      <div key={i} className="flex items-center justify-between text-xs" data-testid={`history-salary-${i}`}>
                        <span className={textPrimary}>Effective {fmtDate(s.effective_from)}</span>
                        <span className={`${textPrimary} font-medium`}>₹{Number(s.amount || 0).toLocaleString('en-IN')}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Section>

              {/* Payslips */}
              <Section title={`Payslips (${(data.payslips || []).length})`} icon={FileText} testid="history-payslips">
                {(data.payslips || []).length === 0 ? (
                  <p className={`text-sm ${textSecondary}`}>No payslips generated yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {data.payslips.map((p, i) => (
                      <div key={p.payslip_id || i} className="flex items-center justify-between text-xs" data-testid={`history-payslip-${i}`}>
                        <span className={textPrimary}>{p.month}/{p.year}</span>
                        <span className={textSecondary}>{p.status || '-'}</span>
                        <span className={`${textPrimary} font-medium`}>₹{Number(p.net_salary || 0).toLocaleString('en-IN')}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Section>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ============== LEAVE REQUESTS TAB ==============
function LeaveRequestsTab({ requests, filter, setFilter, onApprove, onReject, onViewTasks, onSendForVerification, onFinalApprove, formatDate, bgCard, bgSecondary, textPrimary, textSecondary, borderColor, isDark }) {
  const [selectedLeave, setSelectedLeave] = useState(null);
  const [leaveTasks, setLeaveTasks] = useState(null);
  const [showTasksModal, setShowTasksModal] = useState(false);
  const [loadingTasks, setLoadingTasks] = useState(false);
  
  // Compute hoverBg from isDark
  const hoverBg = isDark ? 'hover:bg-[#3f3f46]' : 'hover:bg-gray-200';

  const handleViewTasksClick = async (leaveId) => {
    setLoadingTasks(true);
    const data = await onViewTasks(leaveId);
    if (data) {
      setLeaveTasks(data);
      setSelectedLeave(leaveId);
      setShowTasksModal(true);
    }
    setLoadingTasks(false);
  };

  const getStatusBadge = (status) => {
    const statusStyles = {
      pending: 'bg-yellow-500/20 text-yellow-400',
      pending_verification: 'bg-purple-500/20 text-purple-400',
      verified_pending_approval: 'bg-blue-500/20 text-blue-400',
      verification_rejected: 'bg-orange-500/20 text-orange-400',
      approved: 'bg-green-500/20 text-green-400',
      rejected: 'bg-red-500/20 text-red-400'
    };
    const statusLabels = {
      pending: 'Pending',
      pending_verification: 'Awaiting Verification',
      verified_pending_approval: 'Verified - Pending Approval',
      verification_rejected: 'Verification Rejected',
      approved: 'Approved',
      rejected: 'Rejected'
    };
    return (
      <Badge className={statusStyles[status] || 'bg-gray-500/20 text-gray-400'}>
        {statusLabels[status] || status}
      </Badge>
    );
  };

  return (
    <div className="space-y-6">
      {/* Filter */}
      <div className="flex gap-2 flex-wrap">
        {['pending', 'pending_verification', 'verified_pending_approval', 'approved', 'rejected', 'all'].map((f) => (
          <Button
            key={f}
            onClick={() => setFilter(f)}
            size="sm"
            className={`${
              filter === f
                ? 'bg-[#6366f1] text-white'
                : `${bgSecondary} ${textSecondary} ${hoverBg}`
            }`}
          >
            {f === 'pending_verification' ? 'Verification' : 
             f === 'verified_pending_approval' ? 'Verified' : 
             f.charAt(0).toUpperCase() + f.slice(1)}
          </Button>
        ))}
      </div>

      {/* Requests List */}
      <div className="space-y-4">
        {requests.map((req) => (
          <Card key={req.leave_id} className={`${bgCard} border ${borderColor}`}>
            <CardContent className="p-4">
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <div className="h-10 w-10 rounded-full bg-[#6366f1] flex items-center justify-center text-white font-bold">
                      {req.user_name?.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <p className={`font-semibold ${textPrimary}`}>{req.user_name}</p>
                      <p className={`text-xs ${textSecondary}`}>{req.user_email}</p>
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
                    <div>
                      <p className={`text-xs ${textSecondary}`}>Type</p>
                      <Badge className={`${
                        req.leave_type === 'wfh' ? 'bg-purple-500/20 text-purple-400' :
                        req.leave_type === 'casual' ? 'bg-blue-500/20 text-blue-400' :
                        req.leave_type === 'sick' ? 'bg-orange-500/20 text-orange-400' :
                        'bg-green-500/20 text-green-400'
                      }`}>
                        {req.leave_type?.toUpperCase()}
                      </Badge>
                    </div>
                    <div>
                      <p className={`text-xs ${textSecondary}`}>Duration</p>
                      <p className={`text-sm ${textPrimary}`}>{formatDate(req.start_date)} - {formatDate(req.end_date)}</p>
                    </div>
                    <div>
                      <p className={`text-xs ${textSecondary}`}>Reason</p>
                      <p className={`text-sm ${textPrimary}`}>{req.reason}</p>
                    </div>
                    <div>
                      <p className={`text-xs ${textSecondary}`}>Status</p>
                      {getStatusBadge(req.status)}
                    </div>
                  </div>

                  {/* Verification info */}
                  {req.verified_by_name && (
                    <div className={`mt-3 p-2 rounded ${bgSecondary}`}>
                      <p className={`text-xs ${textSecondary}`}>
                        Verified by: <span className={textPrimary}>{req.verified_by_name}</span>
                        {req.verification_remarks && ` - "${req.verification_remarks}"`}
                      </p>
                    </div>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap gap-2">
                  {/* View Tasks button - always visible for pending statuses */}
                  {['pending', 'pending_verification', 'verified_pending_approval'].includes(req.status) && (
                    <Button
                      onClick={() => handleViewTasksClick(req.leave_id)}
                      disabled={loadingTasks}
                      className="bg-[#3b82f6] hover:bg-[#2563eb] text-white"
                      size="sm"
                    >
                      <Briefcase className="mr-1 h-4 w-4" />
                      View Tasks
                    </Button>
                  )}

                  {/* Pending: Send for verification or Direct approve/reject */}
                  {req.status === 'pending' && (
                    <>
                      <Button
                        onClick={() => onSendForVerification(req.leave_id)}
                        className="bg-[#8b5cf6] hover:bg-[#7c3aed] text-white"
                        size="sm"
                      >
                        <Send className="mr-1 h-4 w-4" />
                        Send for Verification
                      </Button>
                      <Button
                        onClick={() => onApprove(req.leave_id)}
                        className="bg-[#10b981] hover:bg-[#059669] text-white"
                        size="sm"
                      >
                        <CheckCircle className="mr-1 h-4 w-4" />
                        Quick Approve
                      </Button>
                      <Button
                        onClick={() => onReject(req.leave_id)}
                        className="bg-[#ef4444] hover:bg-[#dc2626] text-white"
                        size="sm"
                      >
                        <XCircle className="mr-1 h-4 w-4" />
                        Reject
                      </Button>
                    </>
                  )}

                  {/* Verified pending approval: Final approve/reject */}
                  {req.status === 'verified_pending_approval' && (
                    <>
                      <Button
                        onClick={() => onFinalApprove(req.leave_id)}
                        className="bg-[#10b981] hover:bg-[#059669] text-white"
                        size="sm"
                      >
                        <CheckCircle className="mr-1 h-4 w-4" />
                        Final Approve
                      </Button>
                      <Button
                        onClick={() => onReject(req.leave_id)}
                        className="bg-[#ef4444] hover:bg-[#dc2626] text-white"
                        size="sm"
                      >
                        <XCircle className="mr-1 h-4 w-4" />
                        Reject
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}

        {requests.length === 0 && (
          <div className="text-center py-12">
            <Calendar className="h-12 w-12 text-[#3f3f46] mx-auto mb-4" />
            <p className={textSecondary}>No {filter !== 'all' ? filter.replace('_', ' ') : ''} leave requests</p>
          </div>
        )}
      </div>

      {/* Tasks Modal */}
      {showTasksModal && leaveTasks && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className={`${bgCard} border ${borderColor} w-full max-w-2xl max-h-[80vh] overflow-hidden flex flex-col`}>
            <CardHeader className="flex-shrink-0">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className={textPrimary}>Tasks During Leave Period</CardTitle>
                  <p className={`text-sm ${textSecondary} mt-1`}>
                    {leaveTasks.user_name} | {leaveTasks.leave_dates?.start} to {leaveTasks.leave_dates?.end}
                  </p>
                </div>
                <Button variant="ghost" onClick={() => setShowTasksModal(false)}>
                  <X className="h-5 w-5" />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="flex-1 overflow-y-auto">
              {leaveTasks.tasks_count === 0 ? (
                <div className="text-center py-8">
                  <CheckCircle className="h-12 w-12 text-[#10b981] mx-auto mb-4" />
                  <p className={textPrimary}>No pending tasks during this period</p>
                  <p className={`text-sm ${textSecondary}`}>Leave can be approved safely</p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className={`p-3 rounded ${bgSecondary} mb-4`}>
                    <p className={`text-sm ${textPrimary}`}>
                      <AlertTriangle className="h-4 w-4 inline mr-2 text-[#f59e0b]" />
                      {leaveTasks.tasks_count} pending task(s) found that need attention
                    </p>
                  </div>
                  {leaveTasks.tasks?.map((task) => (
                    <div key={task.task_id} className={`p-3 rounded border ${borderColor}`}>
                      <div className="flex items-start justify-between">
                        <div>
                          <p className={`font-medium ${textPrimary}`}>{task.task_name}</p>
                          <p className={`text-xs ${textSecondary} mt-1`}>
                            Due: {task.due_date} | Priority: {task.priority || 'Normal'}
                          </p>
                          {task.description && (
                            <p className={`text-sm ${textSecondary} mt-2`}>{task.description}</p>
                          )}
                        </div>
                        <Badge className={`${
                          task.status === 'completed' ? 'bg-green-500/20 text-green-400' :
                          task.status === 'in_progress' ? 'bg-blue-500/20 text-blue-400' :
                          'bg-yellow-500/20 text-yellow-400'
                        }`}>
                          {task.status}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// ============== ATTENDANCE TAB ==============
function AttendanceTab({ overview, formatTime, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  return (
    <Card className={`${bgCard} border ${borderColor}`}>
      <CardHeader>
        <CardTitle className={textPrimary}>Today's Attendance</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className={`border-b ${borderColor}`}>
                <th className={`text-left py-3 px-4 text-xs font-medium ${textSecondary}`}>EMPLOYEE</th>
                <th className={`text-left py-3 px-4 text-xs font-medium ${textSecondary}`}>STATUS</th>
                <th className={`text-left py-3 px-4 text-xs font-medium ${textSecondary}`}>CLOCK IN</th>
                <th className={`text-left py-3 px-4 text-xs font-medium ${textSecondary}`}>CLOCK OUT</th>
                <th className={`text-left py-3 px-4 text-xs font-medium ${textSecondary}`}>LOCATION</th>
              </tr>
            </thead>
            <tbody>
              {overview.map((emp) => (
                <tr key={emp.user_id} className={`border-b ${borderColor}/50`}>
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2">
                      <div className={`h-8 w-8 rounded-full flex items-center justify-center text-white text-sm font-bold ${
                        emp.status === 'present' ? 'bg-[#10b981]' : 'bg-[#71717a]'
                      }`}>
                        {emp.name?.charAt(0).toUpperCase()}
                      </div>
                      <span className={textPrimary}>{emp.name}</span>
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={emp.status === 'present' ? 'bg-green-500/20 text-green-400' : 'bg-gray-500/20 text-gray-400'}>
                      {emp.status === 'present' ? 'Present' : 'Absent'}
                    </Badge>
                  </td>
                  <td className={`py-3 px-4 text-sm ${textPrimary}`}>{formatTime(emp.clock_in)}</td>
                  <td className={`py-3 px-4 text-sm ${textPrimary}`}>{formatTime(emp.clock_out)}</td>
                  <td className="py-3 px-4">
                    {emp.work_location ? (
                      <Badge className={emp.work_location === 'home' ? 'bg-purple-500/20 text-purple-400' : 'bg-blue-500/20 text-blue-400'}>
                        {emp.work_location === 'home' ? 'WFH' : 'Office'}
                      </Badge>
                    ) : (
                      <span className={textSecondary}>-</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

// ============== EDIT EMPLOYEE MODAL ==============
function EditEmployeeModal({ employee, onClose, onSave, onPermanentDelete, onRelieved, bgCard, bgSecondary, textPrimary, textSecondary, borderColor, isDark, designations = [], departments = [] }) {
  const [activeTab, setActiveTab] = useState('basic');
  const [profilePhotoPreview, setProfilePhotoPreview] = useState(employee.profile?.profile_picture || employee.picture || '');
  const [uploading, setUploading] = useState(false);
  const [regeneratingPassword, setRegeneratingPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [is2FAEnabled, setIs2FAEnabled] = useState(!!employee.two_factor_enabled);
  const [disabling2FA, setDisabling2FA] = useState(false);
  // Relieving — a formal, audited way to deactivate someone (date + reason
  // captured, only usable by a super admin who re-enters their password).
  const [relieveForm, setRelieveForm] = useState({
    relieving_date: new Date().toISOString().split('T')[0],
    relieving_reason: '',
    rehire_eligibility: '',
    relieving_letter_sent: false,
    final_settlement_done: false,
    assets_returned: false,
  });
  const [showRelieveConfirm, setShowRelieveConfirm] = useState(false);
  const [relievePassword, setRelievePassword] = useState('');
  const [relieving, setRelieving] = useState(false);
  const alreadyRelieved = !!employee.profile?.relieving_date;

  // Compute hoverBg from isDark
  const hoverBg = isDark ? 'hover:bg-[#3f3f46]' : 'hover:bg-gray-200';
  const bgInput = isDark ? 'bg-[#18181b]' : 'bg-white';
  
  const [formData, setFormData] = useState({
    // Basic Details
    full_name: employee.profile?.full_name || employee.name || '',
    email: employee.profile?.email || employee.email || '',
    phone: employee.profile?.phone || '',
    date_of_birth: employee.profile?.date_of_birth ? employee.profile.date_of_birth.split('T')[0] : '',
    gender: employee.profile?.gender || '',
    blood_group: employee.profile?.blood_group || '',
    profile_picture: employee.profile?.profile_picture || employee.picture || '',
    // Account Details
    account_holder_name: employee.profile?.account_holder_name || '',
    bank_name: employee.profile?.bank_name || '',
    branch: employee.profile?.branch || '',
    account_number: employee.profile?.account_number || '',
    ifsc_code: employee.profile?.ifsc_code || '',
    upi_id: employee.profile?.upi_id || '',
    pan_number: employee.profile?.pan_number || '',
    aadhar_number: employee.profile?.aadhar_number || '',
    // Employment Details
    employee_id: employee.profile?.employee_id || '',
    designation: employee.profile?.designation || employee.role || '',
    designation_id: '', // Will be set when user selects a designation from dropdown
    department: employee.profile?.department || '',
    employment_type: employee.profile?.employment_type || 'full-time',
    internship_start_date: employee.profile?.internship_start_date ? employee.profile.internship_start_date.split('T')[0] : '',
    internship_end_date: employee.profile?.internship_end_date ? employee.profile.internship_end_date.split('T')[0] : '',
    joining_date: employee.profile?.joining_date ? employee.profile.joining_date.split('T')[0] : '',
    reporting_manager: employee.profile?.reporting_manager || '',
    work_location: employee.profile?.work_location || 'office',
    work_mode: employee.profile?.work_mode || employee.profile?.work_location || 'office',
    status: employee.status || 'active',
    // Emergency Contact
    emergency_contact_name: employee.profile?.emergency_contact_name || '',
    emergency_contact_phone: employee.profile?.emergency_contact_phone || '',
    emergency_contact_relation: employee.profile?.emergency_contact_relation || '',
    // Address
    address: employee.profile?.address || '',
    city: employee.profile?.city || '',
    state: employee.profile?.state || '',
    pincode: employee.profile?.pincode || '',
    // Module access - will be updated when designation changes
    update_module_access: false,
    new_module_access: [],
  });

  const handleChange = (field, value) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    // Check file size (max 2MB)
    if (file.size > 2 * 1024 * 1024) {
      toast.error('Image size must be less than 2MB');
      return;
    }
    
    // Preview
    const reader = new FileReader();
    reader.onloadend = () => {
      setProfilePhotoPreview(reader.result);
      handleChange('profile_picture', reader.result);
    };
    reader.readAsDataURL(file);
  };

  const generateRandomPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$%';
    let password = '';
    // Ensure at least one of each required type
    password += 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]; // Uppercase
    password += 'abcdefghjkmnpqrstuvwxyz'[Math.floor(Math.random() * 23)]; // Lowercase
    password += '23456789'[Math.floor(Math.random() * 8)]; // Number
    password += '!@#$%'[Math.floor(Math.random() * 5)]; // Special
    // Fill remaining with random chars
    for (let i = 0; i < 8; i++) {
      password += chars[Math.floor(Math.random() * chars.length)];
    }
    // Shuffle the password
    return password.split('').sort(() => Math.random() - 0.5).join('');
  };

  const handleRegeneratePassword = async () => {
    if (!newPassword) {
      toast.error('Please enter or generate a password first');
      return;
    }
    
    setRegeneratingPassword(true);
    try {
      const API = process.env.REACT_APP_BACKEND_URL;
      const token = localStorage.getItem('session_token');
      
      console.log('Saving password for user:', employee.user_id);
      
      const response = await axios.put(`${API}/api/users/${employee.user_id}`, 
        { password: newPassword },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      
      console.log('Password save response:', response.data);
      
      setShowNewPassword(true);
      toast.success('Password saved successfully! Share it securely with the employee.');
    } catch (error) {
      console.error('Password save error:', error.response?.data || error);
      toast.error(error.response?.data?.detail || 'Failed to save password. Please try again.');
    } finally {
      setRegeneratingPassword(false);
    }
  };

  const copyPassword = () => {
    navigator.clipboard.writeText(newPassword);
    toast.success('Password copied to clipboard!');
  };

  const handleDisable2FA = async () => {
    if (!window.confirm(`Turn off 2FA for ${employee.name}? They'll be able to log in with just their password until they set it up again.`)) return;
    setDisabling2FA(true);
    try {
      const API = process.env.REACT_APP_BACKEND_URL;
      const token = localStorage.getItem('session_token');
      await axios.post(`${API}/api/users/${employee.user_id}/2fa/disable`, {}, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setIs2FAEnabled(false);
      toast.success('2FA turned off — no code needed at their next login');
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to turn off 2FA');
    } finally {
      setDisabling2FA(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave(formData);
  };

  const tabConfig = [
    { id: 'basic', label: 'Basic Details', icon: Users },
    { id: 'account', label: 'Account Details', icon: CreditCard },
    { id: 'employment', label: 'Employment', icon: Briefcase },
    { id: 'address', label: 'Address & Emergency', icon: Home },
    { id: 'security', label: 'Security', icon: Shield },
    { id: 'relieving', label: 'Relieving', icon: UserX },
  ];

  const handleRelieve = async () => {
    if (!relieveForm.relieving_date) {
      toast.error('Set a relieving date');
      return;
    }
    if (!relieveForm.relieving_reason.trim()) {
      toast.error('Enter a relieving reason');
      return;
    }
    if (!relieveForm.rehire_eligibility) {
      toast.error('Select Rehire Eligibility');
      return;
    }
    setShowRelieveConfirm(true);
  };

  const confirmRelieve = async () => {
    if (!relievePassword) {
      toast.error('Enter your password to confirm');
      return;
    }
    setRelieving(true);
    try {
      const API = process.env.REACT_APP_BACKEND_URL;
      const token = localStorage.getItem('session_token');
      await axios.post(
        `${API}/api/hr/admin/employee/${employee.user_id}/relieve`,
        { ...relieveForm, password: relievePassword },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      toast.success(`${employee.name} has been relieved`);
      setShowRelieveConfirm(false);
      setRelievePassword('');
      onRelieved ? onRelieved() : onClose();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'Failed to relieve employee');
    } finally {
      setRelieving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className={`${bgCard} border ${borderColor} w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col`}>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className={`flex items-center gap-3 ${textPrimary}`}>
            <Edit className="h-5 w-5 text-[#6366f1]" />
            Edit Employee Profile
          </CardTitle>
          <Button variant="ghost" onClick={onClose} className={textSecondary}>
            <X className="h-5 w-5" />
          </Button>
        </CardHeader>
        
        {/* Profile Photo Section */}
        <div className={`px-6 pb-4 flex items-center gap-6 border-b ${borderColor}`}>
          <div className="relative">
            <div className="h-20 w-20 rounded-full overflow-hidden bg-[#27272a] border-2 border-[#6366f1]">
              {profilePhotoPreview ? (
                <img src={profilePhotoPreview} alt="Profile" className="h-full w-full object-cover" />
              ) : (
                <div className="h-full w-full flex items-center justify-center text-2xl font-bold text-[#6366f1]">
                  {formData.full_name?.charAt(0)?.toUpperCase() || 'E'}
                </div>
              )}
            </div>
            <label className="absolute bottom-0 right-0 p-1 bg-[#6366f1] rounded-full cursor-pointer hover:bg-[#4f46e5] transition-colors">
              <Plus className="h-4 w-4 text-white" />
              <input
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="hidden"
                data-testid="profile-photo-input"
              />
            </label>
          </div>
          <div>
            <p className={`font-medium ${textPrimary}`}>{formData.full_name || 'Employee Name'}</p>
            <p className={`text-sm ${textSecondary}`}>{formData.designation || 'No designation'}</p>
            <p className="text-xs text-[#6366f1]">Click + to upload profile photo</p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-[#3f3f46] px-6 overflow-x-auto">
          {tabConfig.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 transition-all whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'border-[#6366f1] text-[#6366f1]'
                    : `border-transparent ${textSecondary} hover:${textPrimary}`
                }`}
                data-testid={`edit-employee-tab-${tab.id}`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto p-6">
          <form onSubmit={handleSubmit}>
            {/* Basic Details Tab */}
            {activeTab === 'basic' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className={textPrimary}>Full Name *</Label>
                    <Input
                      value={formData.full_name}
                      onChange={(e) => handleChange('full_name', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Email</Label>
                    <Input
                      type="email"
                      value={formData.email}
                      onChange={(e) => handleChange('email', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Phone</Label>
                    <Input
                      value={formData.phone}
                      onChange={(e) => handleChange('phone', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Date of Birth</Label>
                    <Input
                      type="date"
                      value={formData.date_of_birth}
                      onChange={(e) => handleChange('date_of_birth', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Gender</Label>
                    <Select value={formData.gender} onValueChange={(v) => handleChange('gender', v)}>
                      <SelectTrigger className={`${bgSecondary} border ${borderColor}`}>
                        <SelectValue placeholder="Select gender" />
                      </SelectTrigger>
                      <SelectContent className={`${bgCard} border ${borderColor}`}>
                        <SelectItem value="male">Male</SelectItem>
                        <SelectItem value="female">Female</SelectItem>
                        <SelectItem value="other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className={textPrimary}>Blood Group</Label>
                    <Select value={formData.blood_group} onValueChange={(v) => handleChange('blood_group', v)}>
                      <SelectTrigger className={`${bgSecondary} border ${borderColor}`}>
                        <SelectValue placeholder="Select blood group" />
                      </SelectTrigger>
                      <SelectContent className={`${bgCard} border ${borderColor}`}>
                        {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map(bg => (
                          <SelectItem key={bg} value={bg}>{bg}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            )}

            {/* Account Details Tab */}
            {activeTab === 'account' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className={textPrimary}>Account Holder Name</Label>
                    <Input
                      value={formData.account_holder_name}
                      onChange={(e) => handleChange('account_holder_name', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Bank Name</Label>
                    <Input
                      value={formData.bank_name}
                      onChange={(e) => handleChange('bank_name', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Branch</Label>
                    <Input
                      value={formData.branch}
                      onChange={(e) => handleChange('branch', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Account Number</Label>
                    <Input
                      value={formData.account_number}
                      onChange={(e) => handleChange('account_number', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>IFSC Code</Label>
                    <Input
                      value={formData.ifsc_code}
                      onChange={(e) => handleChange('ifsc_code', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>UPI ID</Label>
                    <Input
                      value={formData.upi_id}
                      onChange={(e) => handleChange('upi_id', e.target.value)}
                      placeholder="name@upi"
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>PAN Number</Label>
                    <Input
                      value={formData.pan_number}
                      onChange={(e) => handleChange('pan_number', e.target.value.toUpperCase())}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Aadhar Number</Label>
                    <Input
                      value={formData.aadhar_number}
                      onChange={(e) => handleChange('aadhar_number', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Employment Tab */}
            {activeTab === 'employment' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className={textPrimary}>Employee ID</Label>
                    <Input
                      value={formData.employee_id}
                      onChange={(e) => handleChange('employee_id', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Designation</Label>
                    {designations.length > 0 ? (
                      <Select 
                        value={formData.designation} 
                        onValueChange={(v) => {
                          // Find the selected designation to get its module_access
                          const selectedDes = designations.find(d => (d.title || d.name) === v);
                          handleChange('designation', v);
                          if (selectedDes) {
                            handleChange('designation_id', selectedDes.designation_id);
                            handleChange('update_module_access', true);
                            handleChange('new_module_access', selectedDes.module_access || []);
                          }
                        }}
                      >
                        <SelectTrigger className={`${bgSecondary} border ${borderColor}`}>
                          <SelectValue placeholder="Select designation">{formData.designation || 'Select designation'}</SelectValue>
                        </SelectTrigger>
                        <SelectContent className={`${bgCard} border ${borderColor}`}>
                          {designations.map((d) => (
                            <SelectItem key={d.designation_id || d.title || d.name} value={d.title || d.name}>
                              {d.title || d.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={formData.designation}
                        onChange={(e) => handleChange('designation', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                        placeholder="Enter designation"
                      />
                    )}
                    {formData.update_module_access && formData.new_module_access.length > 0 && (
                      <p className="text-xs text-[#22c55e] mt-1">
                        ✓ Module access will be updated: {formData.new_module_access.join(', ')}
                      </p>
                    )}
                  </div>
                  <div>
                    <Label className={textPrimary}>Department</Label>
                    {departments.length > 0 ? (
                      <Select value={formData.department} onValueChange={(v) => handleChange('department', v)}>
                        <SelectTrigger className={`${bgSecondary} border ${borderColor}`}>
                          <SelectValue placeholder="Select department">{formData.department || 'Select department'}</SelectValue>
                        </SelectTrigger>
                        <SelectContent className={`${bgCard} border ${borderColor}`}>
                          {departments.map((d) => (
                            <SelectItem key={d.department_id || d.title || d.name} value={d.title || d.name}>
                              {d.title || d.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={formData.department}
                        onChange={(e) => handleChange('department', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                        placeholder="Enter department"
                      />
                    )}
                  </div>
                  <div>
                    <Label className={textPrimary}>Employment Type</Label>
                    <Select value={formData.employment_type} onValueChange={(v) => handleChange('employment_type', v)}>
                      <SelectTrigger className={`${bgSecondary} border ${borderColor}`}>
                        <SelectValue placeholder="Select type" />
                      </SelectTrigger>
                      <SelectContent className={`${bgCard} border ${borderColor}`}>
                        <SelectItem value="full-time">Full Time</SelectItem>
                        <SelectItem value="part-time">Part Time</SelectItem>
                        <SelectItem value="contract">Contract</SelectItem>
                        <SelectItem value="intern">Intern</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {formData.employment_type === 'intern' && (
                    <>
                      <div>
                        <Label className={textPrimary}>Internship Start Date</Label>
                        <Input
                          type="date"
                          value={formData.internship_start_date}
                          onChange={(e) => handleChange('internship_start_date', e.target.value)}
                          className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                        />
                      </div>
                      <div>
                        <Label className={textPrimary}>Internship End Date</Label>
                        <Input
                          type="date"
                          value={formData.internship_end_date}
                          onChange={(e) => handleChange('internship_end_date', e.target.value)}
                          className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                        />
                        <p className={`text-xs ${textSecondary} mt-1`}>
                          Once this period ends, relieve them from the Relieving tab (or relieve any time before then).
                        </p>
                      </div>
                    </>
                  )}
                  <div>
                    <Label className={textPrimary}>Joining Date</Label>
                    <Input
                      type="date"
                      value={formData.joining_date}
                      onChange={(e) => handleChange('joining_date', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Reporting Manager</Label>
                    <Input
                      value={formData.reporting_manager}
                      onChange={(e) => handleChange('reporting_manager', e.target.value)}
                      className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                    />
                  </div>
                  <div>
                    <Label className={textPrimary}>Work Mode</Label>
                    <Select value={formData.work_mode} onValueChange={(v) => { handleChange('work_mode', v); handleChange('work_location', v); }}>
                      <SelectTrigger className={`${bgSecondary} border ${borderColor}`}>
                        <SelectValue placeholder="Select work mode" />
                      </SelectTrigger>
                      <SelectContent className={`${bgCard} border ${borderColor}`}>
                        <SelectItem value="office">Office</SelectItem>
                        <SelectItem value="remote">Remote</SelectItem>
                        <SelectItem value="hybrid">Hybrid</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className={textPrimary}>Status</Label>
                    <Select value={formData.status} onValueChange={(v) => handleChange('status', v)}>
                      <SelectTrigger className={`${bgSecondary} border ${borderColor}`}>
                        <SelectValue placeholder="Select status" />
                      </SelectTrigger>
                      <SelectContent className={`${bgCard} border ${borderColor}`}>
                        <SelectItem value="active">Active</SelectItem>
                        <SelectItem value="inactive">Inactive</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            )}

            {/* Address & Emergency Tab */}
            {activeTab === 'address' && (
              <div className="space-y-6">
                <div>
                  <h4 className={`font-medium ${textPrimary} mb-3`}>Address</h4>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="col-span-2">
                      <Label className={textSecondary}>Street Address</Label>
                      <Input
                        value={formData.address}
                        onChange={(e) => handleChange('address', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textSecondary}>City</Label>
                      <Input
                        value={formData.city}
                        onChange={(e) => handleChange('city', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textSecondary}>State</Label>
                      <Input
                        value={formData.state}
                        onChange={(e) => handleChange('state', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textSecondary}>Pincode</Label>
                      <Input
                        value={formData.pincode}
                        onChange={(e) => handleChange('pincode', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                  </div>
                </div>
                
                <div>
                  <h4 className={`font-medium ${textPrimary} mb-3`}>Emergency Contact</h4>
                  <div className="grid grid-cols-3 gap-4">
                    <div>
                      <Label className={textSecondary}>Name</Label>
                      <Input
                        value={formData.emergency_contact_name}
                        onChange={(e) => handleChange('emergency_contact_name', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textSecondary}>Phone</Label>
                      <Input
                        value={formData.emergency_contact_phone}
                        onChange={(e) => handleChange('emergency_contact_phone', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textSecondary}>Relation</Label>
                      <Input
                        value={formData.emergency_contact_relation}
                        onChange={(e) => handleChange('emergency_contact_relation', e.target.value)}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Security Tab */}
            {activeTab === 'security' && (
              <div className="space-y-6">
                {/* Email Change Section */}
                <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`}>
                  <h3 className={`font-medium ${textPrimary} mb-4 flex items-center gap-2`}>
                    <Mail className="h-5 w-5 text-[#6366f1]" />
                    Change Email Address
                  </h3>
                  <div className="space-y-4">
                    <div>
                      <Label className={textSecondary}>Email Address</Label>
                      <Input
                        type="email"
                        value={formData.email}
                        onChange={(e) => handleChange('email', e.target.value)}
                        className={`${bgInput} border ${borderColor} ${textPrimary} mt-1`}
                        placeholder="employee@company.com"
                      />
                      <p className={`text-xs ${textSecondary} mt-1`}>
                        Changing email will update the login credentials
                      </p>
                    </div>
                  </div>
                </div>

                {/* Password Management Section */}
                <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`}>
                  <h3 className={`font-medium ${textPrimary} mb-4 flex items-center gap-2`}>
                    <Key className="h-5 w-5 text-[#f59e0b]" />
                    Password Management
                  </h3>
                  <div className="space-y-4">
                    {/* Manual Password Input */}
                    <div>
                      <Label className={textSecondary}>Set New Password Manually</Label>
                      <div className="flex gap-2 mt-1">
                        <Input
                          type="text"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          className={`${bgInput} border ${borderColor} ${textPrimary} font-mono`}
                          placeholder="Enter new password"
                        />
                        <Button
                          type="button"
                          onClick={copyPassword}
                          disabled={!newPassword}
                          size="sm"
                          className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                        >
                          <Copy className="h-4 w-4" />
                        </Button>
                      </div>
                      <p className={`text-xs ${textSecondary} mt-1`}>
                        Enter a custom password or use auto-generate below
                      </p>
                    </div>

                    {/* Auto Generate Button */}
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        onClick={() => {
                          const password = generateRandomPassword();
                          setNewPassword(password);
                          setShowNewPassword(true);
                          toast.success(`Password generated: ${password}`);
                        }}
                        className="bg-[#27272a] hover:bg-[#3f3f46] text-white"
                      >
                        <RefreshCw className="h-4 w-4 mr-2" />
                        Auto Generate
                      </Button>
                      <Button
                        type="button"
                        onClick={handleRegeneratePassword}
                        disabled={regeneratingPassword || !newPassword}
                        className="bg-[#f59e0b] hover:bg-[#d97706] text-white"
                      >
                        {regeneratingPassword ? (
                          <>
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                            Saving...
                          </>
                        ) : (
                          <>
                            <Send className="h-4 w-4 mr-2" />
                            Save Password
                          </>
                        )}
                      </Button>
                    </div>

                    {/* Password Requirements Hint */}
                    <div className={`text-xs ${textSecondary} p-2 rounded bg-[#27272a]/50`}>
                      Password should contain: 8+ characters, uppercase, lowercase, number, special character
                    </div>
                  </div>
                </div>

                {/* Two-Factor Authentication Section — admin override, no
                    password/code needed from the employee. Login re-checks
                    two_factor_enabled fresh on every attempt, so this alone
                    is enough to skip 2FA at their next login. */}
                <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`} data-testid="admin-2fa-section">
                  <h3 className={`font-medium ${textPrimary} mb-4 flex items-center gap-2`}>
                    <Shield className="h-5 w-5 text-[#6366f1]" />
                    Two-Factor Authentication
                  </h3>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className={textPrimary}>Login 2FA</p>
                      <p className={`text-sm ${textSecondary}`}>
                        {is2FAEnabled
                          ? 'This employee needs a code from their authenticator app to log in.'
                          : "This employee can log in with just their password."}
                      </p>
                    </div>
                    {is2FAEnabled ? (
                      <Badge className="bg-[#22c55e]/20 text-[#22c55e]" data-testid="2fa-status-enabled">Enabled</Badge>
                    ) : (
                      <Badge className="bg-[#71717a]/20 text-[#71717a]" data-testid="2fa-status-disabled">Disabled</Badge>
                    )}
                  </div>
                  {is2FAEnabled && (
                    <Button
                      type="button"
                      onClick={handleDisable2FA}
                      disabled={disabling2FA}
                      className="bg-[#ef4444] hover:bg-[#dc2626] text-white mt-3"
                      data-testid="admin-disable-2fa-btn"
                    >
                      {disabling2FA ? (
                        <>
                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          Turning off…
                        </>
                      ) : (
                        <>
                          <Shield className="h-4 w-4 mr-2" />
                          Turn Off 2FA
                        </>
                      )}
                    </Button>
                  )}
                </div>

                {/* Account Status Section */}
                <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`}>
                  <h3 className={`font-medium ${textPrimary} mb-4 flex items-center gap-2`}>
                    <Shield className="h-5 w-5 text-[#22c55e]" />
                    Account Information
                  </h3>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className={textPrimary}>Employee Account</p>
                        <p className={`text-sm ${textSecondary}`}>Employee ID / User ID: <span className="font-mono text-[#6366f1]">{employee.user_id}</span></p>
                      </div>
                      <Badge className="bg-[#22c55e]/20 text-[#22c55e]">Active</Badge>
                    </div>
                    <div className={`text-xs ${textSecondary}`}>
                      This ID is used for both employee records and login authentication
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Relieving Tab */}
            {activeTab === 'relieving' && (
              <div className="space-y-6">
                {alreadyRelieved ? (
                  <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`} data-testid="already-relieved-panel">
                    <h3 className={`font-medium ${textPrimary} mb-3 flex items-center gap-2`}>
                      <UserX className="h-5 w-5 text-[#ef4444]" />
                      This employee has been relieved
                    </h3>
                    <div className="space-y-1 text-sm">
                      <p className={textSecondary}>Relieving date: <span className={textPrimary}>{employee.profile.relieving_date?.split('T')[0]}</span></p>
                      <p className={textSecondary}>Reason: <span className={textPrimary}>{employee.profile.relieving_reason || '-'}</span></p>
                      <p className={textSecondary}>Rehire eligibility: <span className={textPrimary}>{employee.profile.rehire_eligibility === 'eligible' ? 'Eligible' : employee.profile.rehire_eligibility === 'not_eligible' ? 'Not Eligible' : '-'}</span></p>
                      <p className={textSecondary}>Relieving letter sent: <span className={textPrimary}>{employee.profile.relieving_letter_sent ? 'Yes' : 'No'}</span></p>
                      <p className={textSecondary}>Full & final settlement done: <span className={textPrimary}>{employee.profile.final_settlement_done ? 'Yes' : 'No'}</span></p>
                      <p className={textSecondary}>Company assets returned: <span className={textPrimary}>{employee.profile.assets_returned ? 'Yes' : 'No'}</span></p>
                      <p className={textSecondary}>Relieved by: <span className={textPrimary}>{employee.profile.relieved_by_name || '-'}</span></p>
                    </div>

                    {/* Employment journey — every past relieve event on this
                        profile, oldest first. Only shows once there's more
                        than one (i.e. they were rehired and relieved again). */}
                    {(employee.profile.relieving_history || []).length > 1 && (
                      <div className={`mt-4 pt-4 border-t ${borderColor}`}>
                        <h4 className={`text-sm font-medium ${textPrimary} mb-2`}>Employment Journey</h4>
                        <div className="space-y-2">
                          {employee.profile.relieving_history.map((h, i) => (
                            <div key={i} className={`p-3 rounded-lg border ${borderColor} text-xs space-y-0.5`} data-testid={`relieving-history-${i}`}>
                              <p className={`font-medium ${textPrimary}`}>
                                Relieved {h.relieving_date?.split('T')[0]} — {h.relieving_reason || '-'}
                              </p>
                              <p className={textSecondary}>
                                Rehire: {h.rehire_eligibility === 'eligible' ? 'Eligible' : h.rehire_eligibility === 'not_eligible' ? 'Not Eligible' : '-'}
                                {' · '}Letter sent: {h.relieving_letter_sent ? 'Yes' : 'No'}
                                {' · '}Settlement: {h.final_settlement_done ? 'Yes' : 'No'}
                                {' · '}Assets returned: {h.assets_returned ? 'Yes' : 'No'}
                              </p>
                              <p className={textSecondary}>By {h.relieved_by_name || '-'}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`}>
                    <h3 className={`font-medium ${textPrimary} mb-1 flex items-center gap-2`}>
                      <UserX className="h-5 w-5 text-[#ef4444]" />
                      Relieve Employee
                    </h3>
                    <p className={`text-xs ${textSecondary} mb-4`}>
                      Marks {employee.name} as inactive from the relieving date onward. They stop appearing in
                      attendance, employee counts, and future payroll — the month they leave in is still paid
                      pro-rata for the days actually worked. This cannot be undone from here and requires a
                      super admin's password to confirm.
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <Label className={textSecondary}>Relieving Date</Label>
                        <Input
                          type="date"
                          value={relieveForm.relieving_date}
                          onChange={(e) => setRelieveForm((p) => ({ ...p, relieving_date: e.target.value }))}
                          className={`${bgInput} border ${borderColor} ${textPrimary} mt-1`}
                          data-testid="relieving-date-input"
                        />
                      </div>
                      <div>
                        <Label className={textSecondary}>Relieving Reason</Label>
                        <Input
                          value={relieveForm.relieving_reason}
                          onChange={(e) => setRelieveForm((p) => ({ ...p, relieving_reason: e.target.value }))}
                          className={`${bgInput} border ${borderColor} ${textPrimary} mt-1`}
                          placeholder="e.g. Resigned, End of internship, Terminated"
                          data-testid="relieving-reason-input"
                        />
                      </div>
                      <div>
                        <Label className={textSecondary}>Rehire Eligibility</Label>
                        <Select
                          value={relieveForm.rehire_eligibility}
                          onValueChange={(v) => setRelieveForm((p) => ({ ...p, rehire_eligibility: v }))}
                        >
                          <SelectTrigger className={`${bgInput} border ${borderColor} mt-1`} data-testid="rehire-eligibility-select">
                            <SelectValue placeholder="Select eligibility" />
                          </SelectTrigger>
                          <SelectContent className={`${bgCard} border ${borderColor}`}>
                            <SelectItem value="eligible">Eligible</SelectItem>
                            <SelectItem value="not_eligible">Not Eligible</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {/* Offboarding checklist — common HR exit questions alongside the rehire call */}
                    <div className="flex flex-wrap gap-4 mt-4">
                      <label className={`flex items-center gap-2 text-sm ${textPrimary} cursor-pointer`}>
                        <input
                          type="checkbox"
                          checked={relieveForm.relieving_letter_sent}
                          onChange={(e) => setRelieveForm((p) => ({ ...p, relieving_letter_sent: e.target.checked }))}
                          data-testid="relieving-letter-sent-checkbox"
                        />
                        Relieving letter sent
                      </label>
                      <label className={`flex items-center gap-2 text-sm ${textPrimary} cursor-pointer`}>
                        <input
                          type="checkbox"
                          checked={relieveForm.final_settlement_done}
                          onChange={(e) => setRelieveForm((p) => ({ ...p, final_settlement_done: e.target.checked }))}
                          data-testid="final-settlement-checkbox"
                        />
                        Full & final settlement done
                      </label>
                      <label className={`flex items-center gap-2 text-sm ${textPrimary} cursor-pointer`}>
                        <input
                          type="checkbox"
                          checked={relieveForm.assets_returned}
                          onChange={(e) => setRelieveForm((p) => ({ ...p, assets_returned: e.target.checked }))}
                          data-testid="assets-returned-checkbox"
                        />
                        Company assets returned
                      </label>
                    </div>

                    <Button
                      type="button"
                      onClick={handleRelieve}
                      className="bg-[#ef4444] hover:bg-[#dc2626] text-white mt-4"
                      data-testid="relieve-employee-btn"
                    >
                      <UserX className="h-4 w-4 mr-2" />
                      Relieve Employee
                    </Button>
                  </div>
                )}
              </div>
            )}
          </form>
        </div>

        {/* HR Admin / Super Admin password confirmation — required to actually relieve */}
        {showRelieveConfirm && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60] p-4">
            <Card className={`${bgCard} border ${borderColor} w-full max-w-sm`}>
              <CardHeader>
                <CardTitle className={`${textPrimary} flex items-center gap-2 text-base`}>
                  <Shield className="h-5 w-5 text-[#ef4444]" />
                  Confirm with your password
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className={`text-sm ${textSecondary}`}>
                  Relieving {employee.name} on {relieveForm.relieving_date} is permanent from here. Only HR Admin
                  or Super Admin can confirm this — enter your password.
                </p>
                <Input
                  type="password"
                  value={relievePassword}
                  onChange={(e) => setRelievePassword(e.target.value)}
                  placeholder="Your password"
                  className={`${bgInput} border ${borderColor} ${textPrimary}`}
                  data-testid="relieve-password-input"
                  onKeyDown={(e) => e.key === 'Enter' && confirmRelieve()}
                />
                <div className="flex gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { setShowRelieveConfirm(false); setRelievePassword(''); }}
                    className={`flex-1 ${borderColor}`}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={confirmRelieve}
                    disabled={relieving}
                    className="flex-1 bg-[#ef4444] hover:bg-[#dc2626] text-white"
                    data-testid="confirm-relieve-btn"
                  >
                    {relieving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Confirm Relieve'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Actions */}
        <div className={`flex gap-3 p-6 border-t ${borderColor} items-center`}>
          {employee?.role !== 'super_admin' && onPermanentDelete && (
            <Button
              type="button"
              onClick={() => onPermanentDelete(employee)}
              className="bg-[#ef4444] hover:bg-[#dc2626] text-white"
              data-testid="permanent-delete-employee-btn"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Permanently Delete
            </Button>
          )}
          <div className="flex-1" />
          <Button
            type="button"
            onClick={onClose}
            className={`${bgSecondary} ${hoverBg} ${textPrimary}`}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
            data-testid="save-employee-btn"
          >
            Save Changes
          </Button>
        </div>
      </Card>
    </div>
  );
}

// ============== APPROVALS TAB ==============
function ApprovalsTab({ pendingApprovals, onApproveAttendance, onApprovePermission, onApproveLeave, onRejectLeave, formatDate, formatTime, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const { attendance = [], permissions = [], leaves = [] } = pendingApprovals;
  const totalPending = attendance.length + permissions.length + leaves.length;

  return (
    <div className="space-y-6">
      {/* Summary */}
      <div className="grid grid-cols-3 gap-4">
        <Card className={`${bgCard} border ${borderColor} p-4`}>
          <p className={`text-xs ${textSecondary}`}>Attendance Approvals</p>
          <p className="text-2xl font-bold text-[#f59e0b]">{attendance.length}</p>
        </Card>
        <Card className={`${bgCard} border ${borderColor} p-4`}>
          <p className={`text-xs ${textSecondary}`}>Permission Requests</p>
          <p className="text-2xl font-bold text-[#8b5cf6]">{permissions.length}</p>
        </Card>
        <Card className={`${bgCard} border ${borderColor} p-4`}>
          <p className={`text-xs ${textSecondary}`}>Leave Requests</p>
          <p className="text-2xl font-bold text-[#3b82f6]">{leaves.length}</p>
        </Card>
      </div>

      {/* Attendance Approvals */}
      {attendance.length > 0 && (
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader>
            <CardTitle className={`${textPrimary} flex items-center gap-2`}>
              <Clock className="h-5 w-5 text-[#f59e0b]" />
              Attendance Approvals
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {attendance.map((att) => (
                <div key={att.attendance_id} className={`flex items-center justify-between p-4 ${bgSecondary} rounded-lg`}>
                  <div className="flex items-center gap-4">
                    <div className="h-10 w-10 rounded-full bg-[#f59e0b] flex items-center justify-center text-white font-bold">
                      {att.user_name?.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <p className={`font-medium ${textPrimary}`}>{att.user_name}</p>
                      <p className={`text-xs ${textSecondary}`}>{formatDate(att.date)}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <Badge className={`${
                      att.approval_status === 'pending_early_login' 
                        ? 'bg-yellow-500/20 text-yellow-400' 
                        : 'bg-orange-500/20 text-orange-400'
                    }`}>
                      {att.approval_status === 'pending_early_login' ? 'Early Login' : 'Early Logout'}
                    </Badge>
                    <div className={`text-sm ${textSecondary}`}>
                      {formatTime(att.clock_in)} - {formatTime(att.clock_out) || 'Not yet'}
                    </div>
                    <div className="flex gap-2">
                      <Button onClick={() => onApproveAttendance(att.attendance_id, 'approve')} className="bg-[#10b981] hover:bg-[#059669] text-white">
                        <CheckCircle className="h-4 w-4" />
                      </Button>
                      <Button onClick={() => onApproveAttendance(att.attendance_id, 'reject')} className="bg-[#ef4444] hover:bg-[#dc2626] text-white">
                        <XCircle className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Permission Requests */}
      {permissions.length > 0 && (
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader>
            <CardTitle className={`${textPrimary} flex items-center gap-2`}>
              <AlertCircle className="h-5 w-5 text-[#8b5cf6]" />
              Permission Requests
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {permissions.map((perm) => (
                <div key={perm.permission_id} className={`flex items-center justify-between p-4 ${bgSecondary} rounded-lg`}>
                  <div className="flex items-center gap-4">
                    <div className="h-10 w-10 rounded-full bg-[#8b5cf6] flex items-center justify-center text-white font-bold">
                      {perm.user_name?.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <p className={`font-medium ${textPrimary}`}>{perm.user_name}</p>
                      <p className={`text-xs ${textSecondary}`}>{formatDate(perm.date)}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <Badge className="bg-[#8b5cf6]/20 text-[#8b5cf6]">
                      {perm.hours_requested} hours
                    </Badge>
                    <p className={`text-sm ${textSecondary} max-w-xs truncate`}>{perm.reason}</p>
                    <div className="flex gap-2">
                      <Button onClick={() => onApprovePermission(perm.permission_id, 'approve')} className="bg-[#10b981] hover:bg-[#059669] text-white">
                        <CheckCircle className="h-4 w-4" />
                      </Button>
                      <Button onClick={() => onApprovePermission(perm.permission_id, 'reject')} className="bg-[#ef4444] hover:bg-[#dc2626] text-white">
                        <XCircle className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Leave Requests */}
      {leaves.length > 0 && (
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader>
            <CardTitle className={`${textPrimary} flex items-center gap-2`}>
              <Calendar className="h-5 w-5 text-[#3b82f6]" />
              Leave Requests
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {leaves.map((leave) => (
                <div key={leave.leave_id} className={`flex items-center justify-between p-4 ${bgSecondary} rounded-lg`}>
                  <div className="flex items-center gap-4">
                    <div className="h-10 w-10 rounded-full bg-[#3b82f6] flex items-center justify-center text-white font-bold">
                      {leave.user_name?.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <p className={`font-medium ${textPrimary}`}>{leave.user_name}</p>
                      <p className={`text-xs ${textSecondary}`}>{formatDate(leave.start_date)} - {formatDate(leave.end_date)}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <Badge className="bg-[#3b82f6]/20 text-[#3b82f6]">
                      {leave.leave_type?.toUpperCase()}
                    </Badge>
                    <p className={`text-sm ${textSecondary} max-w-xs truncate`}>{leave.reason}</p>
                    <div className="flex gap-2">
                      <Button onClick={() => onApproveLeave(leave.leave_id)} className="bg-[#10b981] hover:bg-[#059669] text-white">
                        <CheckCircle className="h-4 w-4" />
                      </Button>
                      <Button onClick={() => onRejectLeave(leave.leave_id)} className="bg-[#ef4444] hover:bg-[#dc2626] text-white">
                        <XCircle className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {totalPending === 0 && (
        <div className="text-center py-12">
          <CheckCircle className="h-12 w-12 text-[#10b981] mx-auto mb-4" />
          <p className={textPrimary}>All caught up!</p>
          <p className={textSecondary}>No pending approvals</p>
        </div>
      )}
    </div>
  );
}

// ============== ALL ATTENDANCE TAB ==============
function AllAttendanceTab({ records, month, year, setMonth, setYear, onRefresh, formatDate, formatTime, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // Segregated break details viewer — opens when user clicks the "View" link
  // in the Break Time column.
  const [breakDetail, setBreakDetail] = useState(null);
  const fmtBreakDur = (mins) => {
    const m = Number(mins || 0);
    if (m <= 0) return '0m';
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h > 0 ? `${h}h ${r}m` : `${r}m`;
  };
  const categoryLabel = (c) => ({
    lunch: 'Lunch', breakfast: 'Breakfast', tea: 'Tea Break', other: 'Other',
  })[(c || '').toLowerCase()] || (c || '—');
  const categoryColor = (c) => ({
    lunch: 'bg-[#f59e0b]/20 text-[#f59e0b]',
    breakfast: 'bg-[#10b981]/20 text-[#10b981]',
    tea: 'bg-[#6366f1]/20 text-[#6366f1]',
    other: 'bg-[#a78bfa]/20 text-[#a78bfa]',
  })[(c || '').toLowerCase()] || 'bg-gray-500/20 text-gray-400';

  return (
    <div className="space-y-6">
      {/* Filters */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          <div className="flex items-center gap-4">
            <div>
              <Label className={textSecondary}>Month</Label>
              <select 
                value={month}
                onChange={(e) => { setMonth(parseInt(e.target.value)); }}
                className={`w-40 p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
              >
                {months.map((m, idx) => (
                  <option key={idx} value={idx + 1}>{m}</option>
                ))}
              </select>
            </div>
            <div>
              <Label className={textSecondary}>Year</Label>
              <select 
                value={year}
                onChange={(e) => { setYear(parseInt(e.target.value)); }}
                className={`w-32 p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
              >
                {[2024, 2025, 2026, 2027].map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
            <Button onClick={onRefresh} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white mt-5">
              Load Data
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardHeader>
          <CardTitle className={textPrimary}>All Employees Attendance - {months[month - 1]} {year}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className={`border-b ${borderColor}`}>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Employee</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Date</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Login</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Logout</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Lunch</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Break Time</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Permission</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Work Hrs</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Extra</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Status</th>
                </tr>
              </thead>
              <tbody>
                {records.map((record, idx) => (
                  <tr key={idx} className={`border-b ${borderColor} hover:${bgSecondary}`}>
                    <td className={`p-3 ${textPrimary}`}>
                      <div className="flex items-center gap-2">
                        <div className="h-8 w-8 rounded-full bg-[#6366f1] flex items-center justify-center text-white text-xs font-bold">
                          {record.employee_name?.charAt(0) || record.user_name?.charAt(0) || '?'}
                        </div>
                        {record.employee_name || record.user_name}
                      </div>
                    </td>
                    <td className={`p-3 ${textPrimary}`}>{formatDate(record.date)}</td>
                    <td className={`p-3 ${textPrimary}`}>{formatTime(record.clock_in)}</td>
                    <td className={`p-3 ${textPrimary}`}>{formatTime(record.clock_out)}</td>
                    <td className={`p-3 ${textSecondary}`}>{record.lunch_duration ? `${record.lunch_duration}m` : '-'}</td>
                    <td className={`p-3 ${textSecondary}`}>
                      {(() => {
                        const breaks = Array.isArray(record.breaks) ? record.breaks : [];
                        const totalMin = breaks.reduce((s, b) => s + Number(b.duration_minutes || 0), 0);
                        if (breaks.length === 0) return <span>-</span>;
                        return (
                          <button
                            onClick={() => setBreakDetail({ record, breaks, total: totalMin })}
                            className="text-[#a78bfa] hover:underline inline-flex items-center gap-1"
                            data-testid={`attendance-break-view-${record.attendance_id || record._id || record.user_id}`}
                          >
                            <Coffee className="h-3 w-3" />
                            {fmtBreakDur(totalMin)} <span className="text-[10px] opacity-70">({breaks.length})</span>
                          </button>
                        );
                      })()}
                    </td>
                    <td className={`p-3 ${textSecondary}`}>{record.permission_hours ? `${record.permission_hours}h` : '-'}</td>
                    <td className={`p-3 font-medium ${textPrimary}`}>{record.total_hours?.toFixed(2) || '-'}</td>
                    <td className={`p-3 font-medium text-[#10b981]`}>{record.extra_hours?.toFixed(2) || '-'}</td>
                    <td className="p-3">
                      <Badge className={`${
                        record.approval_status === 'approved' || record.approval_status === 'auto' 
                          ? 'bg-green-500/20 text-green-400' 
                          : record.approval_status?.includes('pending')
                          ? 'bg-yellow-500/20 text-yellow-400'
                          : 'bg-gray-500/20 text-gray-400'
                      }`}>
                        {record.approval_status === 'auto' ? 'OK' : record.approval_status || 'N/A'}
                      </Badge>
                    </td>
                  </tr>
                ))}
                {records.length === 0 && (
                  <tr>
                    <td colSpan={10} className={`p-8 text-center ${textSecondary}`}>
                      No attendance records found for this month
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Segregated Breaks View Modal */}
      <Dialog open={!!breakDetail} onOpenChange={(o) => !o && setBreakDetail(null)}>
        <DialogContent className={`${bgCard} border ${borderColor} max-w-lg`}>
          {breakDetail && (
            <>
              <DialogHeader>
                <DialogTitle className={`${textPrimary} flex items-center gap-2`}>
                  <Coffee className="h-5 w-5 text-[#a78bfa]" />
                  Break Details — {breakDetail.record.employee_name || breakDetail.record.user_name}
                </DialogTitle>
                <DialogDescription className={textSecondary}>
                  {formatDate(breakDetail.record.date)} · {breakDetail.breaks.length} break{breakDetail.breaks.length === 1 ? '' : 's'} · Total {fmtBreakDur(breakDetail.total)}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2 mt-2 max-h-[60vh] overflow-y-auto">
                {breakDetail.breaks.map((b, i) => (
                  <div key={b.break_id || i} className={`p-3 rounded-lg ${bgSecondary} border ${borderColor}`} data-testid={`attendance-break-row-${i}`}>
                    <div className="flex items-center justify-between">
                      <Badge className={categoryColor(b.category)}>{categoryLabel(b.category)}</Badge>
                      <span className={`text-xs ${textPrimary} font-medium`}>{fmtBreakDur(b.duration_minutes)}</span>
                    </div>
                    <div className={`flex items-center gap-3 mt-2 text-xs ${textSecondary}`}>
                      <span>Out: <b className={textPrimary}>{formatTime(b.start_time) || '—'}</b></span>
                      <span>In: <b className={textPrimary}>{formatTime(b.end_time) || '— (in progress)'}</b></span>
                    </div>
                    {b.reason && (
                      <p className={`text-xs ${textSecondary} mt-1 italic`}>Reason: &ldquo;{b.reason}&rdquo;</p>
                    )}
                  </div>
                ))}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setBreakDetail(null)} className={borderColor}>Close</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ============== CALENDAR TAB ==============
function CalendarTab({ calendar, month, year, setMonth, setYear, onUpdate, onRefresh, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [holidays, setHolidays] = useState([]);
  const [newHoliday, setNewHoliday] = useState({ date: '', name: '' });
  const [workingDays, setWorkingDays] = useState(22);
  const [monthlyCasualLeave, setMonthlyCasualLeave] = useState(2);
  const [monthlySickLeave, setMonthlySickLeave] = useState(2);
  
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Check if the selected month is in the past (read-only)
  const currentDate = new Date();
  const currentMonth = currentDate.getMonth() + 1;
  const currentYear = currentDate.getFullYear();
  const isPastMonth = (year < currentYear) || (year === currentYear && month < currentMonth);
  const isCurrentMonth = year === currentYear && month === currentMonth;

  useEffect(() => {
    if (calendar) {
      setHolidays(calendar.holidays || []);
      setWorkingDays(calendar.working_days || 22);
      setMonthlyCasualLeave(calendar.monthly_casual_leave || 2);
      setMonthlySickLeave(calendar.monthly_sick_leave || 2);
    }
  }, [calendar]);

  const handleAddHoliday = () => {
    if (isPastMonth) return;
    if (newHoliday.date && newHoliday.name) {
      setHolidays([...holidays, newHoliday]);
      setNewHoliday({ date: '', name: '' });
    }
  };

  const handleRemoveHoliday = (index) => {
    if (isPastMonth) return;
    setHolidays(holidays.filter((_, i) => i !== index));
  };

  const handleSave = () => {
    if (isPastMonth) return;
    onUpdate({ 
      holidays, 
      working_days: workingDays,
      monthly_casual_leave: monthlyCasualLeave,
      monthly_sick_leave: monthlySickLeave
    });
  };

  return (
    <div className="space-y-6">
      {/* Month Selector */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          <div className="flex items-center gap-4 flex-wrap">
            <div>
              <Label className={textSecondary}>Month</Label>
              <select 
                value={month}
                onChange={(e) => setMonth(parseInt(e.target.value))}
                className={`w-40 p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
              >
                {months.map((m, idx) => (
                  <option key={idx} value={idx + 1}>{m}</option>
                ))}
              </select>
            </div>
            <div>
              <Label className={textSecondary}>Year</Label>
              <select 
                value={year}
                onChange={(e) => setYear(parseInt(e.target.value))}
                className={`w-32 p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
              >
                {[2024, 2025, 2026, 2027].map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
            <Button onClick={onRefresh} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white mt-5">
              Load
            </Button>
            {isPastMonth && (
              <span className="text-yellow-500 text-sm mt-5 flex items-center gap-1">
                <AlertCircle className="h-4 w-4" />
                View Only (Past Month)
              </span>
            )}
            {isCurrentMonth && (
              <span className="text-green-500 text-sm mt-5">Current Month - Editable</span>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Working Days */}
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader>
            <CardTitle className={textPrimary}>Working Days</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div>
                <Label className={textSecondary}>Total Working Days in {months[month - 1]}</Label>
                <Input 
                  type="number"
                  value={workingDays}
                  onChange={(e) => !isPastMonth && setWorkingDays(parseInt(e.target.value))}
                  disabled={isPastMonth}
                  className={`w-32 ${bgSecondary} border ${borderColor} ${textPrimary} ${isPastMonth ? 'opacity-60 cursor-not-allowed' : ''}`}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Holidays */}
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader>
            <CardTitle className={textPrimary}>Holidays</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {/* Add Holiday - only show for current/future months */}
              {!isPastMonth && (
                <div className="flex gap-2">
                  <Input 
                    type="date"
                    value={newHoliday.date}
                    onChange={(e) => setNewHoliday({...newHoliday, date: e.target.value})}
                    className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                  />
                  <Input 
                    placeholder="Holiday name"
                    value={newHoliday.name}
                    onChange={(e) => setNewHoliday({...newHoliday, name: e.target.value})}
                    className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                  />
                  <Button onClick={handleAddHoliday} className="bg-[#10b981] hover:bg-[#059669] text-white">
                    Add
                  </Button>
                </div>
              )}
              
              {/* Holiday List */}
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {holidays.map((h, idx) => (
                  <div key={idx} className={`flex items-center justify-between p-2 ${bgSecondary} rounded`}>
                    <div>
                      <span className={textPrimary}>{h.name}</span>
                      <span className={`ml-2 text-sm ${textSecondary}`}>({h.date})</span>
                    </div>
                    {!isPastMonth && (
                      <Button variant="ghost" onClick={() => handleRemoveHoliday(idx)} className="text-red-400 hover:text-red-300">
                        <XCircle className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                ))}
                {holidays.length === 0 && (
                  <p className={`text-center py-4 ${textSecondary}`}>No holidays added</p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Monthly Leave Allocation */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardHeader>
          <CardTitle className={textPrimary}>Monthly Leave Allocation</CardTitle>
        </CardHeader>
        <CardContent>
          <p className={`text-sm ${textSecondary} mb-4`}>
            Configure the number of casual and sick leaves allocated per employee for {months[month - 1]} {year}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <Label className={textSecondary}>Casual Leave (per month)</Label>
              <Input 
                type="number"
                min="0"
                max="10"
                value={monthlyCasualLeave}
                onChange={(e) => !isPastMonth && setMonthlyCasualLeave(parseInt(e.target.value) || 0)}
                disabled={isPastMonth}
                className={`w-32 ${bgSecondary} border ${borderColor} ${textPrimary} ${isPastMonth ? 'opacity-60 cursor-not-allowed' : ''}`}
                data-testid="monthly-casual-leave-input"
              />
            </div>
            <div>
              <Label className={textSecondary}>Sick Leave (per month)</Label>
              <Input 
                type="number"
                min="0"
                max="10"
                value={monthlySickLeave}
                onChange={(e) => !isPastMonth && setMonthlySickLeave(parseInt(e.target.value) || 0)}
                disabled={isPastMonth}
                className={`w-32 ${bgSecondary} border ${borderColor} ${textPrimary} ${isPastMonth ? 'opacity-60 cursor-not-allowed' : ''}`}
                data-testid="monthly-sick-leave-input"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Save Button - only show for current/future months */}
      {!isPastMonth && (
        <div className="flex justify-end">
          <Button onClick={handleSave} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white px-8">
            Save Calendar
          </Button>
        </div>
      )}
    </div>
  );
}

// ============== PAYSLIPS TAB ==============
function PayslipsTab({ payslips, employees, month, year, setMonth, setYear, onGenerate, onAction, onRefresh, formatDate, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [showGenerateModal, setShowGenerateModal] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const [existsStatus, setExistsStatus] = useState({ exists: false, mode: null });
  const [manualForm, setManualForm] = useState({
    user_id: '', employee_name: '', employee_id: '', designation: '', joining_date: '',
    total_working_days: 26, days_absent: 0, paid_leaves: 0, extra_days: 0,
    gross_salary: 0, per_day_salary: 0, net_salary: 0,
    salary_date: '', authorized_by: 'Vinoth Kumar Babu', authorized_title: 'CEO & FOUNDER',
  });
  const [busy, setBusy] = useState(false);
  const API = process.env.REACT_APP_BACKEND_URL;
  const authHeaders = { Authorization: `Bearer ${localStorage.getItem('session_token')}` };

  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Check existence whenever selected employee/month/year changes
  useEffect(() => {
    if (!selectedEmployee) { setExistsStatus({ exists: false, mode: null }); return; }
    axios.get(`${API}/api/hr/admin/payslip/exists/${selectedEmployee}/${year}/${month}`, { headers: authHeaders })
      .then(r => setExistsStatus(r.data || { exists: false, mode: null }))
      .catch(() => setExistsStatus({ exists: false, mode: null }));
  }, [selectedEmployee, month, year]);  // eslint-disable-line react-hooks/exhaustive-deps

  // When opening manual modal with an employee, pre-fill from /users + /profiles
  const openManualForEmployee = async (uid) => {
    const emp = employees.find(e => e.user_id === uid);
    let prof = {};
    try {
      const r = await axios.get(`${API}/api/hr/admin/employees/${uid}/full`, { headers: authHeaders });
      prof = r.data?.profile || {};
    } catch { /* ignore */ }
    const today = new Date();
    const salaryDate = `${String(today.getDate()).padStart(2,'0')}/${String(today.getMonth()+1).padStart(2,'0')}/${today.getFullYear()}`;
    setManualForm({
      user_id: uid,
      employee_name: emp?.name || '',
      employee_id: prof.employee_id || '',
      designation: prof.designation || emp?.role || '',
      joining_date: prof.joining_date || '',
      total_working_days: 26, days_absent: 0, paid_leaves: 0, extra_days: 0,
      gross_salary: 0, per_day_salary: 0, net_salary: 0,
      salary_date: salaryDate,
      authorized_by: 'Vinoth Kumar Babu', authorized_title: 'CEO & FOUNDER',
    });
    setShowCreateModal(true);
  };

  // Auto-compute per-day and net when working days / gross / leaves change
  useEffect(() => {
    setManualForm(prev => {
      const wd = Number(prev.total_working_days) || 0;
      const gross = Number(prev.gross_salary) || 0;
      const per_day = wd > 0 ? +(gross / wd).toFixed(2) : 0;
      const effective = wd - Number(prev.days_absent || 0);
      const net = +(per_day * effective).toFixed(2);
      return { ...prev, per_day_salary: per_day, net_salary: net };
    });
  }, [manualForm.gross_salary, manualForm.total_working_days, manualForm.days_absent]);

  const handleSubmitManual = async () => {
    if (!manualForm.user_id) { toast.error('Employee required'); return; }
    setBusy(true);
    try {
      await axios.post(`${API}/api/hr/admin/payslip/manual`, { ...manualForm, month, year }, { headers: authHeaders });
      toast.success('Payslip created');
      setShowCreateModal(false);
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to create payslip');
    } finally { setBusy(false); }
  };

  const handleDownloadPdf = async (payslip) => {
    try {
      const res = await axios.get(`${API}/api/hr/admin/payslip/${payslip.payslip_id}/pdf`, { headers: authHeaders, responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `payslip_${payslip.employee_name?.replace(/\s+/g, '_') || 'employee'}_${months[month - 1]}_${year}.pdf`;
      document.body.appendChild(a); a.click(); a.remove();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      toast.error('Failed to download PDF');
    }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'draft': return 'bg-gray-500/20 text-gray-400';
      case 'pending_super_admin': return 'bg-yellow-500/20 text-yellow-400';
      case 'approved': return 'bg-blue-500/20 text-blue-400';
      case 'acknowledged': return 'bg-purple-500/20 text-purple-400';
      case 'pending_finance': return 'bg-orange-500/20 text-orange-400';
      case 'payment_released': return 'bg-green-500/20 text-green-400';
      default: return 'bg-gray-500/20 text-gray-400';
    }
  };

  const getNextAction = (status) => {
    switch (status) {
      case 'draft': return { action: 'submit', label: 'Submit for Approval', color: 'bg-[#f59e0b]' };
      case 'pending_super_admin': return { action: 'approve', label: 'Approve', color: 'bg-[#10b981]' };
      case 'approved': return null; // Wait for employee
      case 'acknowledged': return { action: 'send-to-finance', label: 'Send to Finance', color: 'bg-[#8b5cf6]' };
      case 'pending_finance': return { action: 'release', label: 'Release Payment', color: 'bg-[#10b981]' };
      default: return null;
    }
  };

  const handleGenerate = async () => {
    if (selectedEmployee) {
      await onGenerate(selectedEmployee);
      setShowGenerateModal(false);
      setSelectedEmployee('');
    }
  };

  return (
    <div className="space-y-6">
      {/* Filters & Generate */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div>
                <Label className={textSecondary}>Month</Label>
                <select 
                  value={month}
                  onChange={(e) => setMonth(parseInt(e.target.value))}
                  className={`w-40 p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
                >
                  {months.map((m, idx) => (
                    <option key={idx} value={idx + 1}>{m}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label className={textSecondary}>Year</Label>
                <select 
                  value={year}
                  onChange={(e) => setYear(parseInt(e.target.value))}
                  className={`w-32 p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
                >
                  {[2024, 2025, 2026, 2027].map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
              <Button onClick={onRefresh} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white mt-5">
                Load
              </Button>
            </div>
            <Button onClick={() => { setShowCreateModal(true); setSelectedEmployee(''); }} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white">
              <Edit2 className="h-4 w-4 mr-2" />
              Create Payslip
            </Button>
            <Button onClick={() => setShowGenerateModal(true)} className="bg-[#10b981] hover:bg-[#059669] text-white">
              <FileText className="h-4 w-4 mr-2" />
              Generate Payslip
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Payslips Table */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardHeader>
          <CardTitle className={textPrimary}>Payslips - {months[month - 1]} {year}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className={`border-b ${borderColor}`}>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Employee</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Days Present</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Gross</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Deductions</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Net Salary</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Status</th>
                  <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Action</th>
                </tr>
              </thead>
              <tbody>
                {payslips.map((payslip) => {
                  const nextAction = getNextAction(payslip.status);
                  return (
                    <tr key={payslip.payslip_id} className={`border-b ${borderColor} hover:${bgSecondary}`}>
                      <td className={`p-3 ${textPrimary}`}>
                        <div className="flex items-center gap-2">
                          <div className="h-8 w-8 rounded-full bg-[#6366f1] flex items-center justify-center text-white text-xs font-bold">
                            {payslip.employee_name?.charAt(0)}
                          </div>
                          <div>
                            <p className="font-medium">{payslip.employee_name}</p>
                            <p className={`text-xs ${textSecondary}`}>{payslip.designation}</p>
                          </div>
                        </div>
                      </td>
                      <td className={`p-3 ${textPrimary}`}>
                        {payslip.days_present}/{payslip.total_working_days}
                      </td>
                      <td className={`p-3 ${textPrimary}`}>₹{payslip.gross_salary?.toLocaleString()}</td>
                      <td className={`p-3 text-red-400`}>
                        ₹{(payslip.pf_deduction + payslip.esi_deduction + payslip.professional_tax + payslip.other_deductions).toLocaleString()}
                      </td>
                      <td className={`p-3 font-bold text-[#10b981]`}>₹{payslip.net_salary?.toLocaleString()}</td>
                      <td className="p-3">
                        <Badge className={getStatusColor(payslip.status)}>
                          {payslip.status?.replace(/_/g, ' ')}
                        </Badge>
                      </td>
                      <td className="p-3">
                        <div className="flex gap-2 items-center">
                          {nextAction && (
                            <Button 
                              onClick={() => onAction(payslip.payslip_id, nextAction.action)}
                              className={`${nextAction.color} hover:opacity-80 text-white text-xs`}
                            >
                              {nextAction.label}
                            </Button>
                          )}
                          <Button
                            onClick={() => handleDownloadPdf(payslip)}
                            variant="outline"
                            className="text-xs"
                            data-testid={`payslip-pdf-${payslip.payslip_id}`}
                          >
                            <FileText className="h-3 w-3 mr-1" /> PDF
                          </Button>
                          {payslip.creation_mode && (
                            <Badge className={payslip.creation_mode === 'manual' ? 'bg-[#6366f1]/20 text-[#6366f1] text-xs' : 'bg-[#10b981]/20 text-[#10b981] text-xs'}>
                              {payslip.creation_mode}
                            </Badge>
                          )}
                        </div>
                        {payslip.status === 'approved' && (
                          <span className={`text-xs ${textSecondary}`}>Waiting for employee</span>
                        )}
                        {payslip.status === 'payment_released' && (
                          <span className="text-xs text-[#10b981]">✓ Completed</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {payslips.length === 0 && (
                  <tr>
                    <td colSpan={7} className={`p-8 text-center ${textSecondary}`}>
                      No payslips generated for this month yet
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Generate Modal */}
      {showGenerateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className={`w-full max-w-md ${bgCard} border ${borderColor}`}>
            <CardHeader>
              <CardTitle className={textPrimary}>Generate Payslip</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label className={textSecondary}>Select Employee</Label>
                <select 
                  value={selectedEmployee}
                  onChange={(e) => setSelectedEmployee(e.target.value)}
                  className={`w-full p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
                  data-testid="generate-select-emp"
                >
                  <option value="">Select an employee</option>
                  {employees.map((emp) => (
                    <option key={emp.user_id} value={emp.user_id}>
                      {emp.name} - {emp.email}
                    </option>
                  ))}
                </select>
              </div>
              <p className={textSecondary}>
                Generate payslip for <strong>{months[month - 1]} {year}</strong>
              </p>
              {selectedEmployee && existsStatus.exists && (
                <div className="p-3 rounded-lg bg-[#ef4444]/15 text-[#ef4444] text-sm" data-testid="generate-blocked">
                  A <strong>{existsStatus.mode}</strong> payslip already exists for this employee in {months[month - 1]} {year}. Auto-generate is disabled.
                </div>
              )}
              <div className="flex gap-3 pt-4">
                <Button onClick={() => setShowGenerateModal(false)} className={`flex-1 ${bgSecondary} ${textPrimary}`}>
                  Cancel
                </Button>
                <Button
                  onClick={handleGenerate}
                  className="flex-1 bg-[#10b981] hover:bg-[#059669] text-white"
                  disabled={!selectedEmployee || existsStatus.exists}
                  data-testid="generate-confirm-btn"
                >
                  Generate
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Create Payslip (Manual) Modal — matches the Drawlead payslip PDF design */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" data-testid="create-payslip-modal">
          <Card className={`w-full max-w-3xl max-h-[90vh] overflow-y-auto ${bgCard} border ${borderColor}`}>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className={textPrimary}>Create Payslip — Manual</CardTitle>
                <button onClick={() => setShowCreateModal(false)} className={textSecondary}><X className="h-5 w-5" /></button>
              </div>
              <p className={`text-xs ${textSecondary}`}>For {months[month - 1]} {year} — every field is editable</p>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Employee picker */}
              {!manualForm.user_id ? (
                <div>
                  <Label className={textSecondary}>Select Employee</Label>
                  <select
                    value=""
                    onChange={(e) => openManualForEmployee(e.target.value)}
                    className={`w-full p-2 rounded ${bgSecondary} border ${borderColor} ${textPrimary}`}
                    data-testid="manual-select-emp"
                  >
                    <option value="">Choose an employee…</option>
                    {employees.map(emp => (
                      <option key={emp.user_id} value={emp.user_id}>{emp.name} — {emp.email}</option>
                    ))}
                  </select>
                </div>
              ) : (
                <>
                  {/* Existence warning */}
                  {(() => {
                    const e = payslips.find(p => p.user_id === manualForm.user_id);
                    if (!e) return null;
                    return (
                      <div className="p-3 rounded-lg bg-[#ef4444]/15 text-[#ef4444] text-sm">
                        A <strong>{e.creation_mode || 'generated'}</strong> payslip already exists for {months[month - 1]} {year}. Submitting will fail until you delete that one.
                      </div>
                    );
                  })()}

                  {/* Employee info row */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <Label className={textSecondary}>Employee Name</Label>
                      <Input value={manualForm.employee_name} onChange={(e) => setManualForm(prev => ({ ...prev, employee_name: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                    <div>
                      <Label className={textSecondary}>Employee ID</Label>
                      <Input value={manualForm.employee_id} onChange={(e) => setManualForm(prev => ({ ...prev, employee_id: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                    <div>
                      <Label className={textSecondary}>Designation</Label>
                      <Input value={manualForm.designation} onChange={(e) => setManualForm(prev => ({ ...prev, designation: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                    <div>
                      <Label className={textSecondary}>Joining Month / Year</Label>
                      <Input placeholder="25th Aug 2025" value={manualForm.joining_date || ''} onChange={(e) => setManualForm(prev => ({ ...prev, joining_date: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                    <div>
                      <Label className={textSecondary}>Salary Date</Label>
                      <Input placeholder="10/06/2026" value={manualForm.salary_date} onChange={(e) => setManualForm(prev => ({ ...prev, salary_date: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                    <div>
                      <Label className={textSecondary}>Total Salary (Gross)</Label>
                      <Input type="number" value={manualForm.gross_salary} onChange={(e) => setManualForm(prev => ({ ...prev, gross_salary: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                  </div>

                  {/* Monthly summary */}
                  <div>
                    <h4 className={`text-sm font-semibold ${textPrimary} mb-2`}>Monthly Summary</h4>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div>
                        <Label className={textSecondary}>Total Working Days</Label>
                        <Input type="number" value={manualForm.total_working_days} onChange={(e) => setManualForm(prev => ({ ...prev, total_working_days: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                      </div>
                      <div>
                        <Label className={textSecondary}>Absent</Label>
                        <Input type="number" value={manualForm.days_absent} onChange={(e) => setManualForm(prev => ({ ...prev, days_absent: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                      </div>
                      <div>
                        <Label className={textSecondary}>Paid Leave</Label>
                        <Input type="number" value={manualForm.paid_leaves} onChange={(e) => setManualForm(prev => ({ ...prev, paid_leaves: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                      </div>
                      <div>
                        <Label className={textSecondary}>Extra Days</Label>
                        <Input type="number" value={manualForm.extra_days} onChange={(e) => setManualForm(prev => ({ ...prev, extra_days: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                      </div>
                    </div>
                  </div>

                  {/* Per-day / Net (auto-computed but editable) */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className={textSecondary}>Per Day Salary</Label>
                      <Input type="number" value={manualForm.per_day_salary} onChange={(e) => setManualForm(prev => ({ ...prev, per_day_salary: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                    <div>
                      <Label className={textSecondary}>Total Net Pay</Label>
                      <Input type="number" value={manualForm.net_salary} onChange={(e) => setManualForm(prev => ({ ...prev, net_salary: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                  </div>

                  {/* Authorized by */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className={textSecondary}>Authorized By</Label>
                      <Input value={manualForm.authorized_by} onChange={(e) => setManualForm(prev => ({ ...prev, authorized_by: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                    <div>
                      <Label className={textSecondary}>Authorizer Title</Label>
                      <Input value={manualForm.authorized_title} onChange={(e) => setManualForm(prev => ({ ...prev, authorized_title: e.target.value }))} className={`${bgSecondary} border ${borderColor} ${textPrimary}`} />
                    </div>
                  </div>
                </>
              )}

              <div className="flex gap-3 pt-2">
                <Button onClick={() => setShowCreateModal(false)} className={`flex-1 ${bgSecondary} ${textPrimary}`}>Cancel</Button>
                <Button
                  onClick={handleSubmitManual}
                  className="flex-1 bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                  disabled={!manualForm.user_id || busy}
                  data-testid="manual-create-submit"
                >
                  {busy ? 'Creating…' : 'Create Payslip'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// ============== WORK SETTINGS TAB ==============
function WorkSettingsTab({ settings, onUpdate, onRefresh, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [formData, setFormData] = useState({
    standard_work_hours: 9,
    standard_login_time: '09:00',
    standard_logout_time: '18:00',
    early_login_threshold_minutes: 60,
    grace_period_minutes: 15,
    default_lunch_duration: 60,
    overtime_rate_multiplier: 1.5
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) {
      setFormData({
        standard_work_hours: settings.standard_work_hours || 9,
        standard_login_time: settings.standard_login_time || '09:00',
        standard_logout_time: settings.standard_logout_time || '18:00',
        early_login_threshold_minutes: settings.early_login_threshold_minutes || 60,
        grace_period_minutes: settings.grace_period_minutes || 15,
        default_lunch_duration: settings.default_lunch_duration || 60,
        overtime_rate_multiplier: settings.overtime_rate_multiplier || 1.5
      });
    }
  }, [settings]);

  const handleChange = (field, value) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const handleSave = async () => {
    setSaving(true);
    await onUpdate(formData);
    setSaving(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h2 className={`text-xl font-semibold ${textPrimary}`}>Work Time Settings</h2>
          <p className={`text-sm ${textSecondary}`}>Configure standard work hours, login/logout times, and approval thresholds</p>
        </div>
        <Button onClick={onRefresh} variant="outline" className={`${borderColor}`}>
          Refresh
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Standard Work Hours */}
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader>
            <CardTitle className={`flex items-center gap-2 ${textPrimary}`}>
              <Clock className="h-5 w-5 text-[#6366f1]" />
              Work Hours Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className={textPrimary}>Standard Work Hours</Label>
                <Input
                  type="number"
                  step="0.5"
                  value={formData.standard_work_hours}
                  onChange={(e) => handleChange('standard_work_hours', parseFloat(e.target.value))}
                  className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                />
                <p className={`text-xs mt-1 ${textSecondary}`}>Hours per day (e.g., 9)</p>
              </div>
              <div>
                <Label className={textPrimary}>Default Lunch Duration</Label>
                <Input
                  type="number"
                  value={formData.default_lunch_duration}
                  onChange={(e) => handleChange('default_lunch_duration', parseInt(e.target.value))}
                  className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                />
                <p className={`text-xs mt-1 ${textSecondary}`}>Minutes (e.g., 60)</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className={textPrimary}>Standard Login Time</Label>
                <Input
                  type="time"
                  value={formData.standard_login_time}
                  onChange={(e) => handleChange('standard_login_time', e.target.value)}
                  className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                />
              </div>
              <div>
                <Label className={textPrimary}>Standard Logout Time</Label>
                <Input
                  type="time"
                  value={formData.standard_logout_time}
                  onChange={(e) => handleChange('standard_logout_time', e.target.value)}
                  className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Approval Thresholds */}
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardHeader>
            <CardTitle className={`flex items-center gap-2 ${textPrimary}`}>
              <AlertCircle className="h-5 w-5 text-[#f59e0b]" />
              Approval Thresholds
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label className={textPrimary}>Early Login Threshold</Label>
              <Input
                type="number"
                value={formData.early_login_threshold_minutes}
                onChange={(e) => handleChange('early_login_threshold_minutes', parseInt(e.target.value))}
                className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              />
              <p className={`text-xs mt-1 ${textSecondary}`}>
                Minutes before standard login that triggers approval (e.g., 60 = 1 hour before)
              </p>
            </div>

            <div>
              <Label className={textPrimary}>Grace Period</Label>
              <Input
                type="number"
                value={formData.grace_period_minutes}
                onChange={(e) => handleChange('grace_period_minutes', parseInt(e.target.value))}
                className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              />
              <p className={`text-xs mt-1 ${textSecondary}`}>
                Minutes of grace period for late login (e.g., 15)
              </p>
            </div>

            <div>
              <Label className={textPrimary}>Overtime Rate Multiplier</Label>
              <Input
                type="number"
                step="0.1"
                value={formData.overtime_rate_multiplier}
                onChange={(e) => handleChange('overtime_rate_multiplier', parseFloat(e.target.value))}
                className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              />
              <p className={`text-xs mt-1 ${textSecondary}`}>
                Extra hours pay multiplier (e.g., 1.5 = 1.5x)
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Info Box */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          <div className={`p-4 rounded-lg ${bgSecondary}`}>
            <h4 className={`font-medium ${textPrimary} mb-2`}>How Approvals Work</h4>
            <ul className={`text-sm ${textSecondary} space-y-2`}>
              <li>• <strong>Early Login:</strong> If an employee clocks in more than {formData.early_login_threshold_minutes} minutes before {formData.standard_login_time}, it requires HR/Admin approval.</li>
              <li>• <strong>Early Logout:</strong> If an employee clocks out with less than {formData.standard_work_hours} hours worked (after deducting lunch), it requires HR/Admin approval.</li>
              <li>• <strong>Grace Period:</strong> Employees can clock in up to {formData.grace_period_minutes} minutes late without penalty.</li>
              <li>• <strong>Overtime:</strong> Hours worked beyond {formData.standard_work_hours} hours are calculated as extra hours, multiplied by {formData.overtime_rate_multiplier}x for payroll.</li>
            </ul>
          </div>
        </CardContent>
      </Card>

      {/* Save Button */}
      <div className="flex justify-end">
        <Button 
          onClick={handleSave} 
          disabled={saving}
          className="bg-[#6366f1] hover:bg-[#4f46e5] text-white px-8"
        >
          {saving ? 'Saving...' : 'Save Settings'}
        </Button>
      </div>
    </div>
  );
}



// ============ Attendance Analytics (Attendance tab > Analytics) ============
// Present/Remote/Leave/Absent trends across a date range, bucketed by
// day, week, or month — a bar chart plus summary cards, distinct from the
// single-day/range table views the other date filters show.
const GRANULARITY_DAYS = { day: 30, week: 84, month: 365 };

function bucketAnalyticsDays(days, granularity) {
  if (granularity === 'day') {
    return days.map(d => ({
      date: d.date,
      label: new Date(d.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
      present: d.present, remote: d.remote, leave: d.leave, absent: d.absent,
      is_holiday: d.is_holiday, holiday_name: d.holiday_name, is_sunday: d.is_sunday,
    }));
  }
  if (granularity === 'week') {
    // "Week wise" aggregates by day-of-week across the whole range instead
    // of one bar per calendar week — e.g. "are Fridays worse for absences
    // than Mondays" instead of "was week 1 worse than week 2". Each bar is
    // still split into Present/Remote/Leave/Absent, plus a line for average
    // attendance % on that weekday (excluding holidays from the denominator,
    // same as the summary card's own formula).
    const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const buckets = WEEKDAY_LABELS.map((label, key) => ({ key, label, present: 0, remote: 0, leave: 0, absent: 0, workdayTotal: 0 }));
    for (const d of days) {
      const dow = (new Date(d.date).getDay() + 6) % 7; // Mon=0..Sun=6
      const b = buckets[dow];
      b.present += d.present; b.remote += d.remote; b.leave += d.leave; b.absent += d.absent;
      if (!d.is_holiday) b.workdayTotal += d.total || 0;
    }
    return buckets.map(b => ({
      ...b,
      avg_attendance_pct: b.workdayTotal ? Math.round(((b.present + b.remote) / b.workdayTotal) * 1000) / 10 : 0,
    }));
  }
  const buckets = new Map();
  for (const d of days) {
    const dt = new Date(d.date);
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const label = dt.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
    const b = buckets.get(key) || { key, label, present: 0, remote: 0, leave: 0, absent: 0 };
    b.present += d.present; b.remote += d.remote; b.leave += d.leave; b.absent += d.absent;
    buckets.set(key, b);
  }
  return Array.from(buckets.values()).sort((a, b) => a.key.localeCompare(b.key));
}

function AttendanceAnalyticsPanel({ token, bgCard, bgSecondary, textPrimary, textSecondary, borderColor, isDark }) {
  const [granularity, setGranularity] = useState('day');
  const today = new Date().toISOString().split('T')[0];
  const [startDate, setStartDate] = useState(
    new Date(Date.now() - GRANULARITY_DAYS.day * 86400000).toISOString().split('T')[0]
  );
  const [endDate, setEndDate] = useState(today);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const changeGranularity = (g) => {
    setGranularity(g);
    setStartDate(new Date(Date.now() - GRANULARITY_DAYS[g] * 86400000).toISOString().split('T')[0]);
    setEndDate(today);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    axios.get(`${API}/api/hr/admin/attendance/analytics`, {
      headers: { Authorization: `Bearer ${token}` },
      params: { start_date: startDate, end_date: endDate },
    })
      .then(res => { if (!cancelled) setData(res.data); })
      .catch(() => { if (!cancelled) toast.error('Failed to load attendance analytics'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, startDate, endDate]);

  const chartData = useMemo(() => bucketAnalyticsDays(data?.days || [], granularity), [data, granularity]);
  const summary = data?.summary || { total_present: 0, total_remote: 0, total_leave: 0, total_absent: 0, avg_attendance_pct: 0 };

  const gridColor = isDark ? '#27272a' : '#e5e7eb';
  const tickColor = isDark ? '#a1a1aa' : '#6b7280';
  const labelColor = isDark ? '#fafafa' : '#111827';

  // Adds a computed Total (Present + Remote + Leave + Absent) row below
  // the per-series values recharts' default tooltip already shows —
  // "how many were present, how many absent, and out of how many total".
  const AnalyticsTooltip = ({ active, payload, label }) => {
    if (!active || !payload || payload.length === 0) return null;
    const val = (key) => payload.find(p => p.dataKey === key)?.value ?? 0;
    const total = val('present') + val('remote') + val('leave') + val('absent');
    return (
      <div style={{ backgroundColor: isDark ? '#18181b' : '#fff', border: `1px solid ${gridColor}`, borderRadius: 6, padding: '8px 12px', fontSize: 12 }}>
        <p style={{ fontWeight: 600, marginBottom: 4, color: labelColor }}>{label}</p>
        {payload.map((p, i) => (
          <p key={i} style={{ color: p.color, margin: '2px 0' }}>{p.name} : {p.value}{p.unit || ''}</p>
        ))}
        <p style={{ marginTop: 4, paddingTop: 4, borderTop: `1px solid ${gridColor}`, fontWeight: 600, color: labelColor }}>
          Total : {total}
        </p>
      </div>
    );
  };

  // Day-wise only: label each bar with its weekday, red-highlighting
  // Sundays/declared holidays with the holiday's name underneath —
  // e.g. "Mon" in normal color for a working day, "Mon" + "Vinayagar
  // Chathurthi" in red for a holiday, "Sun" + "Sunday" in red otherwise.
  // Angled (not horizontal) so adjacent labels — e.g. a holiday Saturday
  // right next to a Sunday — don't overlap each other; each label's own
  // diagonal footprint stays within its tick's lane instead of bleeding
  // sideways into the neighbor's.
  const DayOfWeekTick = (props) => {
    const { x, y, payload } = props;
    const day = chartData[payload.index];
    if (!day) return null;
    const dow = new Date(day.date).toLocaleDateString('en-IN', { weekday: 'short' });
    const holidayColor = '#ef4444';
    const name = day.is_holiday && day.holiday_name
      ? (day.holiday_name.length > 12 ? `${day.holiday_name.slice(0, 11)}…` : day.holiday_name)
      : null;
    return (
      <g transform={`translate(${x},${y}) rotate(-45)`}>
        <text
          textAnchor="end"
          fontWeight={day.is_holiday ? 600 : 400}
          fill={day.is_holiday ? holidayColor : tickColor}
        >
          <tspan x={0} dy={10} fontSize={10}>{dow}</tspan>
          {name && <tspan x={0} dy={12} fontSize={8.5} fill={holidayColor}>{name}</tspan>}
        </text>
      </g>
    );
  };

  return (
    <div className="space-y-4">
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4 flex flex-wrap items-center gap-3">
          <div className="flex gap-2">
            {['day', 'week', 'month'].map(g => (
              <Button
                key={g}
                size="sm"
                onClick={() => changeGranularity(g)}
                className={granularity === g ? 'bg-[#6366f1]' : `${bgSecondary} ${textSecondary}`}
                data-testid={`attendance-analytics-gran-${g}`}
              >
                {g === 'day' ? 'Day wise' : g === 'week' ? 'Week wise' : 'Month wise'}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={`w-40 ${bgSecondary} ${borderColor}`} />
            <span className={textSecondary}>to</span>
            <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className={`w-40 ${bgSecondary} ${borderColor}`} />
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { label: 'Total Present', value: summary.total_present, color: '#22c55e' },
          { label: 'Total Remote', value: summary.total_remote, color: '#8b5cf6' },
          { label: 'Total Leave', value: summary.total_leave, color: '#f59e0b' },
          { label: 'Total Absent', value: summary.total_absent, color: '#ef4444' },
          { label: 'Avg Attendance', value: `${summary.avg_attendance_pct}%`, color: '#3b82f6' },
        ].map(c => (
          <Card key={c.label} className={`${bgCard} border ${borderColor}`}>
            <CardContent className="p-4 text-center">
              <div className="text-2xl font-bold" style={{ color: c.color }}>{c.value}</div>
              <div className={`text-xs ${textSecondary} mt-1`}>{c.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          {loading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin" /></div>
          ) : chartData.length === 0 ? (
            <p className={`text-sm ${textSecondary} text-center py-16`}>No attendance data for this range.</p>
          ) : (
            <ResponsiveContainer width="100%" height={granularity === 'day' ? 420 : 360}>
              <ComposedChart data={chartData} margin={{ top: 8, right: granularity === 'week' ? 36 : 8, left: -12, bottom: granularity === 'day' ? 50 : 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                {granularity === 'day' ? (
                  <XAxis dataKey="label" height={70} interval={0} tick={<DayOfWeekTick />} />
                ) : (
                  <XAxis dataKey="label" tick={{ fill: tickColor, fontSize: 11 }} />
                )}
                <YAxis yAxisId="left" tick={{ fill: tickColor, fontSize: 11 }} allowDecimals={false} />
                {granularity === 'week' && (
                  <YAxis yAxisId="right" orientation="right" tick={{ fill: tickColor, fontSize: 11 }} unit="%" domain={[0, 100]} />
                )}
                <Tooltip content={<AnalyticsTooltip />} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar yAxisId="left" dataKey="present" name="Present" fill="#22c55e" radius={[3, 3, 0, 0]} />
                <Bar yAxisId="left" dataKey="remote" name="Remote" fill="#8b5cf6" radius={[3, 3, 0, 0]} />
                <Bar yAxisId="left" dataKey="leave" name="Leave" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                <Bar yAxisId="left" dataKey="absent" name="Absent" fill="#ef4444" radius={[3, 3, 0, 0]} />
                {granularity === 'week' && (
                  <Line yAxisId="right" type="monotone" dataKey="avg_attendance_pct" name="Avg Attendance %" stroke="#3b82f6" strokeWidth={2} dot={{ r: 4 }} />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ============ Enhanced Attendance Tab with Date Filters ============
function EnhancedAttendanceTab({ 
  records, employees, stats, month, year, setMonth, setYear, onRefresh, 
  formatDate, formatTime, bgCard, bgSecondary, textPrimary, textSecondary, borderColor, token, isDark, hoverBg 
}) {
  const [attendanceViewMode, setAttendanceViewMode] = useState('list'); // list | analytics
  const [dateFilter, setDateFilter] = useState('day'); // day, range, month, year
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [dateRange, setDateRange] = useState({ start: '', end: '' });
  const [attendanceCardFilter, setAttendanceCardFilter] = useState('present'); // total | present | office | remote | absent
  const [selectedEmployee, setSelectedEmployee] = useState(null);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [employeeRecords, setEmployeeRecords] = useState([]);
  const [loading, setLoading] = useState(false);
  const [dayRecords, setDayRecords] = useState([]);
  // Segregated breaks viewer state — opens from the Break Time column.
  const [breakDetail, setBreakDetail] = useState(null);
  // Task-time breakdown popup — opens from the Total Login Hour column.
  const [taskTimeEmployee, setTaskTimeEmployee] = useState(null);
  const [taskTimeData, setTaskTimeData] = useState(null);
  const [taskTimeLoading, setTaskTimeLoading] = useState(false);
  const [taskTimeDeptFilter, setTaskTimeDeptFilter] = useState('all');
  const [taskTimeProjectFilter, setTaskTimeProjectFilter] = useState('all');

  const openTaskTimeDetail = async (emp) => {
    setTaskTimeEmployee(emp);
    setTaskTimeData(null);
    setTaskTimeDeptFilter('all');
    setTaskTimeProjectFilter('all');
    setTaskTimeLoading(true);
    try {
      const res = await axios.get(
        `${API}/api/hr/admin/attendance/${emp.user_id}/${selectedDate}/task-time`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      setTaskTimeData(res.data);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load task time breakdown');
      setTaskTimeEmployee(null);
    } finally {
      setTaskTimeLoading(false);
    }
  };
  // Options for the popup's Department/Project filters — derived from
  // whatever tasks actually show up for this employee on this day.
  const taskTimeDepartments = Array.from(
    new Set((taskTimeData?.entries || []).map((e) => e.department).filter((d) => d && d !== '-'))
  );
  const taskTimeProjects = Array.from(
    new Set((taskTimeData?.entries || []).map((e) => e.project_name).filter((p) => p && p !== '-'))
  );
  const filteredTaskTimeEntries = (taskTimeData?.entries || []).filter((e) => {
    if (taskTimeDeptFilter !== 'all' && e.department !== taskTimeDeptFilter) return false;
    if (taskTimeProjectFilter === '__none__' && e.project_name !== '-') return false;
    if (taskTimeProjectFilter !== 'all' && taskTimeProjectFilter !== '__none__' && e.project_name !== taskTimeProjectFilter) return false;
    return true;
  });
  const fmtBreakDur = (mins) => {
    const m = Number(mins || 0);
    if (m <= 0) return '0m';
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h > 0 ? `${h}h ${r}m` : `${r}m`;
  };
  const breakCatLabel = (c) => ({
    lunch: 'Lunch', breakfast: 'Breakfast', tea: 'Tea Break', other: 'Other',
  })[(c || '').toLowerCase()] || (c || '—');
  const breakCatColor = (c) => ({
    lunch: 'bg-[#f59e0b]/20 text-[#f59e0b]',
    breakfast: 'bg-[#10b981]/20 text-[#10b981]',
    tea: 'bg-[#6366f1]/20 text-[#6366f1]',
    other: 'bg-[#a78bfa]/20 text-[#a78bfa]',
  })[(c || '').toLowerCase()] || 'bg-gray-500/20 text-gray-400';

  const API = process.env.REACT_APP_BACKEND_URL;

  // Fetch attendance for specific date
  const fetchDayAttendance = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/hr/admin/attendance/all`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { date: selectedDate }
      });
      setDayRecords(res.data.records || []);
    } catch (err) {
      console.error('Failed to fetch day attendance:', err);
    }
  }, [token, selectedDate, API]);

  // Fetch on date change
  useEffect(() => {
    if (dateFilter === 'day') {
      fetchDayAttendance();
    }
  }, [dateFilter, selectedDate, fetchDayAttendance]);

  // Use dayRecords for day view, records for other views
  const activeRecords = dateFilter === 'day' ? dayRecords : records;

  // Get all employees with their attendance status for the selected date
  const getEmployeesWithStatus = () => {
    const today = selectedDate;
    // "Yet to Login" only makes sense while the viewed day is still in
    // progress (they might still clock in later). Once a day has fully
    // passed, no clock-in + no leave on file is unambiguous — they simply
    // didn't show up, so it should count as Absent.
    const todayIST = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const isPastDate = today < todayIST;
    // Relieved/deactivated employees shouldn't appear in attendance counts
    // or the roster at all going forward.
    const employeesWithStatus = employees.filter(emp => emp.status !== 'inactive').map(emp => {
      // Find attendance record for this employee on selected date
      const record = activeRecords.find(r => {
        const recordDate = r.date?.split('T')[0];
        return r.user_id === emp.user_id && recordDate === today;
      });
      
      let status = 'yet_to_login';
      let checkIn = null;
      let checkOut = null;
      let workedHours = null;
      let totalLoginHours = null;
      let rawCheckIn = null;
      let rawCheckOut = null;

      if (record) {
        // Check both field names (clock_in and clock_in_time)
        rawCheckIn = record.clock_in || record.clock_in_time;
        rawCheckOut = record.clock_out || record.clock_out_time;
        checkIn = rawCheckIn;
        checkOut = rawCheckOut;

        // Format time if it's a datetime string
        if (checkIn && typeof checkIn === 'string' && checkIn.includes('T')) {
          checkIn = new Date(checkIn).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
        }
        if (checkOut && typeof checkOut === 'string' && checkOut.includes('T')) {
          checkOut = new Date(checkOut).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
        }

        if (rawCheckOut) {
          status = 'present';
          // Total Login Hour (gross: clock_out - clock_in, INCLUDES break time)
          if (rawCheckIn) {
            const ms = new Date(rawCheckOut) - new Date(rawCheckIn);
            totalLoginHours = (ms / 3600000).toFixed(1);
          }
          // Worked Hours (effective: prefer DB stored, fallback to gross - lunch)
          if (record.total_hours != null) workedHours = Number(record.total_hours).toFixed(1);
          else if (record.worked_hours != null) workedHours = Number(record.worked_hours).toFixed(1);
          else if (rawCheckIn) {
            const ms = new Date(rawCheckOut) - new Date(rawCheckIn);
            const lunchMin = Number(record.lunch_duration) || 0;
            workedHours = ((ms / 3600000) - (lunchMin / 60)).toFixed(1);
          }
        } else if (rawCheckIn) {
          status = 'working';
          // Live total login hour so far today
          const ms = new Date() - new Date(rawCheckIn);
          if (ms > 0) {
            totalLoginHours = (ms / 3600000).toFixed(1);
            const lunchMin = Number(record.lunch_duration) || 0;
            workedHours = ((ms / 3600000) - (lunchMin / 60)).toFixed(1);
          }
        }

        // Check for WFH
        if (record.work_location === 'home' || record.work_mode === 'wfh') {
          status = rawCheckOut ? 'present' : 'working';
        }
      }
      
      // Check leave/absent records
      const isAbsent = activeRecords.some(r => 
        r.user_id === emp.user_id && 
        r.date?.split('T')[0] === today && 
        r.leave_type
      );
      if (isAbsent) status = 'absent';
      else if (status === 'yet_to_login' && isPastDate) status = 'absent';

      return {
        ...emp,
        status,
        checkIn,
        checkOut,
        totalLoginHours,
        workedHours,
        // Clock-in defaults work_location to 'office', so an employee whose
        // profile Work Mode is Remote must win over that default.
        workLocation: emp.profile?.work_mode === 'remote'
          ? 'remote'
          : (record?.work_location || record?.work_mode || 'office'),
        breaks: record?.breaks || [],
        record,
      };
    });
    
    return employeesWithStatus.sort((a, b) => {
      const order = { 'present': 0, 'working': 1, 'yet_to_login': 2, 'absent': 3 };
      return order[a.status] - order[b.status];
    });
  };

  // Open the full attendance view for an employee — dedicated page.
  const loadEmployeeDetails = async (emp) => {
    window.open(`/hr-admin/attendance/${emp.user_id}`, '_blank', 'noopener');
  };

  const employeesWithStatus = getEmployeesWithStatus();
  const isPresent = (e) => e.status === 'present' || e.status === 'working';
  const isRemote = (e) => e.workLocation === 'home' || e.workLocation === 'remote';
  const presentCount = employeesWithStatus.filter(isPresent).length;
  const absentCount = employeesWithStatus.filter(e => e.status === 'absent').length;
  const officeCount = employeesWithStatus.filter(e => isPresent(e) && !isRemote(e)).length;
  const remoteCount = employeesWithStatus.filter(e => isPresent(e) && isRemote(e)).length;

  const cardFilteredEmployees = employeesWithStatus.filter(e => {
    if (attendanceCardFilter === 'total') return true;
    if (attendanceCardFilter === 'present') return isPresent(e);
    if (attendanceCardFilter === 'office') return isPresent(e) && !isRemote(e);
    if (attendanceCardFilter === 'remote') return isPresent(e) && isRemote(e);
    if (attendanceCardFilter === 'absent') return e.status === 'absent';
    return true;
  });

  const getStatusBadge = (status) => {
    switch (status) {
      case 'present': return <Badge className="bg-[#22c55e]/20 text-[#22c55e]">Present</Badge>;
      case 'working': return <Badge className="bg-[#3b82f6]/20 text-[#3b82f6]">Working</Badge>;
      case 'absent': return <Badge className="bg-[#ef4444]/20 text-[#ef4444]">Absent</Badge>;
      case 'yet_to_login': return <Badge className="bg-[#f59e0b]/20 text-[#f59e0b]">Yet to Login</Badge>;
      default: return <Badge className={bgSecondary}>Unknown</Badge>;
    }
  };

  return (
    <div className="space-y-6">
      {/* Attendance List vs Analytics — a view switch, not a date filter */}
      <div className="flex gap-2">
        {[{ key: 'list', label: 'Attendance List' }, { key: 'analytics', label: 'Analytics' }].map(v => (
          <Button
            key={v.key}
            onClick={() => setAttendanceViewMode(v.key)}
            className={attendanceViewMode === v.key ? 'bg-[#6366f1]' : `${bgSecondary} ${textSecondary}`}
            data-testid={`attendance-view-${v.key}`}
          >
            {v.label}
          </Button>
        ))}
      </div>

      {attendanceViewMode === 'analytics' ? (
        <AttendanceAnalyticsPanel
          token={token}
          bgCard={bgCard}
          bgSecondary={bgSecondary}
          textPrimary={textPrimary}
          textSecondary={textSecondary}
          borderColor={borderColor}
          isDark={isDark}
        />
      ) : (
      <>
      {/* Date Filters */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex gap-2">
              {['day', 'range', 'month', 'year'].map(filter => (
                <Button
                  key={filter}
                  variant={dateFilter === filter ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setDateFilter(filter)}
                  className={dateFilter === filter ? 'bg-[#6366f1]' : ''}
                >
                  {filter.charAt(0).toUpperCase() + filter.slice(1)}
                </Button>
              ))}
            </div>
            
            {dateFilter === 'day' && (
              <Input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className={`w-48 ${bgSecondary} ${borderColor}`}
              />
            )}
            
            {dateFilter === 'range' && (
              <div className="flex items-center gap-2">
                <Input
                  type="date"
                  value={dateRange.start}
                  onChange={(e) => setDateRange({ ...dateRange, start: e.target.value })}
                  className={`w-40 ${bgSecondary} ${borderColor}`}
                />
                <span className={textSecondary}>to</span>
                <Input
                  type="date"
                  value={dateRange.end}
                  onChange={(e) => setDateRange({ ...dateRange, end: e.target.value })}
                  className={`w-40 ${bgSecondary} ${borderColor}`}
                />
              </div>
            )}
            
            {dateFilter === 'month' && (
              <div className="flex gap-2">
                <select
                  value={month}
                  onChange={(e) => setMonth(parseInt(e.target.value))}
                  className={`px-3 py-2 rounded-md ${bgSecondary} ${borderColor} ${textPrimary}`}
                >
                  {Array.from({ length: 12 }, (_, i) => (
                    <option key={i} value={i + 1}>{new Date(2000, i).toLocaleString('default', { month: 'long' })}</option>
                  ))}
                </select>
                <Input
                  type="number"
                  value={year}
                  onChange={(e) => setYear(parseInt(e.target.value))}
                  className={`w-24 ${bgSecondary} ${borderColor}`}
                  min="2020"
                  max="2030"
                />
              </div>
            )}
            
            {dateFilter === 'year' && (
              <Input
                type="number"
                value={year}
                onChange={(e) => setYear(parseInt(e.target.value))}
                className={`w-24 ${bgSecondary} ${borderColor}`}
                min="2020"
                max="2030"
              />
            )}
            
            <Button 
              onClick={() => {
                if (dateFilter === 'day') {
                  fetchDayAttendance();
                }
                onRefresh();
              }} 
              variant="outline" 
              size="sm" 
              className={borderColor}
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              Refresh
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Summary Cards — each one filters the table below; click again to return to that view */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { key: 'total', label: 'Total', value: employeesWithStatus.length, color: '#6366f1' },
          { key: 'present', label: 'Present today', value: presentCount, color: '#22c55e' },
          { key: 'office', label: 'Office', value: officeCount, color: '#3b82f6' },
          { key: 'remote', label: 'Remote', value: remoteCount, color: '#8b5cf6' },
          { key: 'absent', label: 'Absent', value: absentCount, color: '#ef4444' },
        ].map(c => (
          <Card
            key={c.key}
            onClick={() => setAttendanceCardFilter(c.key)}
            data-testid={`attendance-card-${c.key}`}
            className={`${bgCard} border cursor-pointer transition-colors ${
              attendanceCardFilter === c.key ? '' : borderColor
            }`}
            style={attendanceCardFilter === c.key ? { borderColor: c.color, borderWidth: 2 } : undefined}
          >
            <CardContent className="p-4 text-center">
              <div className="text-3xl font-bold" style={{ color: c.color }}>{c.value}</div>
              <div className={`text-sm ${textSecondary}`}>{c.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Employee List Table */}
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-0">
          <div className={`p-4 border-b ${borderColor} flex justify-between items-center flex-wrap gap-2`}>
            <h3 className={`font-semibold ${textPrimary}`}>
              Employee Attendance - {new Date(selectedDate).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            </h3>
            <Badge className="bg-[#6366f1]/20 text-[#6366f1] capitalize">
              {attendanceCardFilter === 'total' ? 'All' : attendanceCardFilter} · {cardFilteredEmployees.length}
            </Badge>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className={bgSecondary}>
                <tr>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Employee</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Department</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Mode</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Status</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Check In</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Check Out</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`} data-testid="th-total-login-hour">Total Login Hour</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Worked Hours</th>
                  <th className={`px-4 py-3 text-left text-xs font-medium ${textSecondary} uppercase`}>Break Time</th>
                  <th className={`px-4 py-3 text-right text-xs font-medium ${textSecondary} uppercase`}>Details</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${borderColor}`}>
                {cardFilteredEmployees.map(emp => (
                  <tr key={emp.user_id} className={isDark ? 'hover:bg-[#27272a]/30' : 'hover:bg-gray-50'}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className={`w-8 h-8 rounded-full bg-[#6366f1] flex items-center justify-center text-white font-medium`}>
                          {emp.name?.charAt(0) || '?'}
                        </div>
                        <div>
                          <div className={`font-medium ${textPrimary}`}>{emp.name}</div>
                          <div className={`text-xs ${textSecondary}`}>{emp.designation || emp.role}</div>
                        </div>
                      </div>
                    </td>
                    <td className={`px-4 py-3 ${textSecondary}`}>{emp.department || '-'}</td>
                    <td className={`px-4 py-3 ${textSecondary}`}>
                      {isRemote(emp) ? (
                        <span className="inline-flex items-center gap-1"><Home className="h-3.5 w-3.5 text-[#8b5cf6]" /> Remote</span>
                      ) : (
                        <span className="inline-flex items-center gap-1"><Building className="h-3.5 w-3.5 text-[#3b82f6]" /> Office</span>
                      )}
                    </td>
                    <td className="px-4 py-3">{getStatusBadge(emp.status)}</td>
                    <td className={`px-4 py-3 ${textPrimary}`}>{emp.checkIn || '-'}</td>
                    <td className={`px-4 py-3 ${textPrimary}`}>{emp.checkOut || '-'}</td>
                    <td className={`px-4 py-3 ${textPrimary}`} data-testid={`td-total-login-${emp.user_id}`}>
                      {emp.totalLoginHours ? (
                        <button
                          onClick={() => openTaskTimeDetail(emp)}
                          className="text-[#6366f1] hover:underline"
                          data-testid={`total-login-hour-btn-${emp.user_id}`}
                        >
                          {emp.totalLoginHours}h
                        </button>
                      ) : '-'}
                    </td>
                    <td className={`px-4 py-3 ${textPrimary}`}>{emp.workedHours ? `${emp.workedHours}h` : '-'}</td>
                    <td className={`px-4 py-3 ${textSecondary}`}>
                      {(() => {
                        const breaks = Array.isArray(emp.breaks) ? emp.breaks : [];
                        const totalMin = breaks.reduce((s, b) => s + Number(b.duration_minutes || 0), 0);
                        if (breaks.length === 0) return <span>-</span>;
                        return (
                          <button
                            onClick={() => setBreakDetail({ record: emp.record, employee: emp, breaks, total: totalMin })}
                            className="text-[#a78bfa] hover:underline inline-flex items-center gap-1"
                            data-testid={`attendance-break-view-${emp.user_id}`}
                          >
                            <Coffee className="h-3 w-3" />
                            {fmtBreakDur(totalMin)} <span className="text-[10px] opacity-70">({breaks.length})</span>
                          </button>
                        );
                      })()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => loadEmployeeDetails(emp)}
                        disabled={loading}
                      >
                        <Eye className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
      </>
      )}

      {/* Segregated Breaks View Modal */}
      <Dialog open={!!breakDetail} onOpenChange={(o) => !o && setBreakDetail(null)}>
        <DialogContent className={`${bgCard} border ${borderColor} max-w-lg`}>
          {breakDetail && (
            <>
              <DialogHeader>
                <DialogTitle className={`${textPrimary} flex items-center gap-2`}>
                  <Coffee className="h-5 w-5 text-[#a78bfa]" />
                  Break Details — {breakDetail.employee?.name || '—'}
                </DialogTitle>
                <DialogDescription className={textSecondary}>
                  {selectedDate} · {breakDetail.breaks.length} break{breakDetail.breaks.length === 1 ? '' : 's'} · Total {fmtBreakDur(breakDetail.total)}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2 mt-2 max-h-[60vh] overflow-y-auto">
                {breakDetail.breaks.map((b, i) => (
                  <div key={b.break_id || i} className={`p-3 rounded-lg ${bgSecondary} border ${borderColor}`} data-testid={`attendance-break-row-${i}`}>
                    <div className="flex items-center justify-between">
                      <Badge className={breakCatColor(b.category)}>{breakCatLabel(b.category)}</Badge>
                      <span className={`text-xs ${textPrimary} font-medium`}>{fmtBreakDur(b.duration_minutes)}</span>
                    </div>
                    <div className={`flex items-center gap-3 mt-2 text-xs ${textSecondary}`}>
                      <span>Out: <b className={textPrimary}>{formatTime(b.start_time) || '—'}</b></span>
                      <span>In: <b className={textPrimary}>{formatTime(b.end_time) || '— (in progress)'}</b></span>
                    </div>
                    {b.reason && (
                      <p className={`text-xs ${textSecondary} mt-1 italic`}>Reason: &ldquo;{b.reason}&rdquo;</p>
                    )}
                  </div>
                ))}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setBreakDetail(null)} className={borderColor}>Close</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Total Login Hour → task-time breakdown popup */}
      <Dialog open={!!taskTimeEmployee} onOpenChange={(o) => !o && setTaskTimeEmployee(null)}>
        <DialogContent className={`${bgCard} border ${borderColor} max-w-2xl`}>
          {taskTimeEmployee && (
            <>
              <DialogHeader>
                <DialogTitle className={`${textPrimary} flex items-center gap-2`}>
                  <Clock className="h-5 w-5 text-[#6366f1]" />
                  Task Time — {taskTimeEmployee.name}
                </DialogTitle>
                <DialogDescription className={textSecondary}>
                  {taskTimeEmployee.department || '-'} · {selectedDate}
                  {taskTimeData && ` · Total ${taskTimeData.total_hours}h`}
                </DialogDescription>
              </DialogHeader>
              {taskTimeLoading ? (
                <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin" /></div>
              ) : taskTimeData?.entries?.length ? (
                <>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Select value={taskTimeDeptFilter} onValueChange={setTaskTimeDeptFilter}>
                      <SelectTrigger className={`w-40 ${bgSecondary} ${borderColor}`} data-testid="task-time-dept-filter">
                        <SelectValue placeholder="Department" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Departments</SelectItem>
                        {taskTimeDepartments.map((d) => (
                          <SelectItem key={d} value={d}>{d}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={taskTimeProjectFilter} onValueChange={setTaskTimeProjectFilter}>
                      <SelectTrigger className={`w-40 ${bgSecondary} ${borderColor}`} data-testid="task-time-project-filter">
                        <SelectValue placeholder="Project" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Projects</SelectItem>
                        {taskTimeProjects.map((p) => (
                          <SelectItem key={p} value={p}>{p}</SelectItem>
                        ))}
                        <SelectItem value="__none__">Unselected Project</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {filteredTaskTimeEntries.length ? (
                    <div className="space-y-2 mt-2 max-h-[60vh] overflow-y-auto">
                      {filteredTaskTimeEntries.map((e, i) => (
                        <div key={e.task_id + i} className={`p-3 rounded-lg ${bgSecondary} border ${borderColor}`} data-testid={`task-time-row-${i}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className={`font-medium ${textPrimary}`}>{e.task_name}</span>
                            <span className={`text-xs font-medium ${textPrimary} whitespace-nowrap`}>{e.duration_hours}h</span>
                          </div>
                          <div className={`flex items-center gap-3 mt-1 text-xs ${textSecondary} flex-wrap`}>
                            <span>Department: <b className={textPrimary}>{e.department}</b></span>
                            <span>Project: <b className={textPrimary}>{e.project_name}</b></span>
                            <span>Assigned by: <b className={textPrimary}>{e.assigned_by_name}</b></span>
                          </div>
                          <div className={`mt-1 text-xs ${textSecondary}`}>
                            {formatTime(e.start)} – {e.end ? formatTime(e.end) : 'in progress'}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className={`text-sm ${textSecondary} text-center py-8`}>No tasks match this filter.</p>
                  )}
                </>
              ) : (
                <p className={`text-sm ${textSecondary} text-center py-8`}>No tracked task time for this day.</p>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={() => setTaskTimeEmployee(null)} className={borderColor}>Close</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Employee Detail Modal */}
      {showDetailModal && selectedEmployee && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className={`${bgCard} w-full max-w-2xl max-h-[80vh] overflow-hidden`}>
            <CardContent className="p-0">
              <div className={`p-4 border-b ${borderColor} flex justify-between items-center`}>
                <div className="flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-full bg-[#6366f1] flex items-center justify-center text-white font-medium`}>
                    {selectedEmployee.name?.charAt(0) || '?'}
                  </div>
                  <div>
                    <h3 className={`font-semibold ${textPrimary}`}>{selectedEmployee.name}</h3>
                    <p className={`text-sm ${textSecondary}`}>{selectedEmployee.designation || selectedEmployee.role} - {selectedEmployee.department}</p>
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setShowDetailModal(false)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="p-4 overflow-y-auto max-h-[60vh]">
                <h4 className={`font-medium ${textPrimary} mb-3`}>Attendance History - {new Date(year, month - 1).toLocaleString('default', { month: 'long', year: 'numeric' })}</h4>
                {employeeRecords.length > 0 ? (
                  <div className="space-y-2">
                    {employeeRecords.map((rec, idx) => (
                      <div key={idx} className={`p-3 rounded-lg ${bgSecondary} flex justify-between items-center`}>
                        <div>
                          <div className={`font-medium ${textPrimary}`}>
                            {new Date(rec.date).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}
                          </div>
                          <div className={`text-sm ${textSecondary}`}>
                            Check-in: {rec.clock_in_time || 'N/A'} | Check-out: {rec.clock_out_time || 'N/A'}
                          </div>
                        </div>
                        <div className="text-right">
                          {rec.leave_type ? (
                            <Badge className="bg-[#ef4444]/20 text-[#ef4444]">{rec.leave_type}</Badge>
                          ) : rec.clock_out_time ? (
                            <Badge className="bg-[#22c55e]/20 text-[#22c55e]">Present</Badge>
                          ) : rec.clock_in_time ? (
                            <Badge className="bg-[#3b82f6]/20 text-[#3b82f6]">Working</Badge>
                          ) : (
                            <Badge className="bg-[#f59e0b]/20 text-[#f59e0b]">No Record</Badge>
                          )}
                          {rec.total_work_hours && (
                            <div className={`text-sm ${textSecondary} mt-1`}>{rec.total_work_hours.toFixed(1)}h worked</div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className={`text-center py-8 ${textSecondary}`}>
                    <Clock className="h-12 w-12 mx-auto mb-2 opacity-50" />
                    <p>No attendance records found for this period</p>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// ============ Designations & Departments Combined Tab ============
function DesignationsDeptsTab({
  designations, departments, editingDesignation, setEditingDesignation,
  showDesignationModal, setShowDesignationModal, showDepartmentModal, setShowDepartmentModal,
  newDesignation, setNewDesignation, newDepartment, setNewDepartment,
  onCreateDesignation, onUpdateDesignation, onDeleteDesignation,
  onCreateDepartment, onDeleteDepartment,
  editingDepartment, setEditingDepartment, onUpdateDepartment,
  onAddSubDepartment, onRenameSubDepartment, onDeleteSubDepartment,
  canEdit = true,
  isDark = false,
  bgCard, bgSecondary, textPrimary, textSecondary, borderColor
}) {
  // HR Manager cannot edit - view only
  const isViewOnly = !canEdit;
  const [activeSubTab, setActiveSubTab] = useState('designations');
  const [expandedDeptId, setExpandedDeptId] = useState(null);
  // { mode: 'add' | 'edit', departmentId, sub_department_id, name }
  const [subDeptModal, setSubDeptModal] = useState(null);
  const openAddSubDept = (departmentId) => setSubDeptModal({ mode: 'add', departmentId, name: '' });
  const openEditSubDept = (departmentId, sd) => setSubDeptModal({ mode: 'edit', departmentId, sub_department_id: sd.sub_department_id, name: sd.name });
  const closeSubDeptModal = () => setSubDeptModal(null);
  const saveSubDeptModal = () => {
    if (!subDeptModal.name.trim()) return;
    if (subDeptModal.mode === 'add') {
      onAddSubDepartment(subDeptModal.departmentId, subDeptModal.name.trim());
    } else {
      onRenameSubDepartment(subDeptModal.departmentId, subDeptModal.sub_department_id, subDeptModal.name.trim());
    }
    closeSubDeptModal();
  };
  const [viewDesignation, setViewDesignation] = useState(null);
  const [showOpsConfigModal, setShowOpsConfigModal] = useState(false);
  const [opsCfgMode, setOpsCfgMode] = useState('create'); // 'create' | 'edit' — which designation state OpsConfig modal writes to
  const [showBniConfigModal, setShowBniConfigModal] = useState(false);
  const [bniCfgMode, setBniCfgMode] = useState('create'); // 'create' | 'edit' — which designation state BniConfig modal writes to
  const [managementSubDepts, setManagementSubDepts] = useState([]);
  const [designationSearch, setDesignationSearch] = useState('');
  const [designationDeptFilter, setDesignationDeptFilter] = useState('all');
  const [designationSubDeptFilter, setDesignationSubDeptFilter] = useState('all');

  const designationDeptFilterSubDepts = useMemo(() => {
    if (designationDeptFilter === 'all') return [];
    return departments.find(d => d.department_id === designationDeptFilter)?.sub_departments || [];
  }, [departments, designationDeptFilter]);

  const filteredDesignations = useMemo(() => {
    const q = designationSearch.trim().toLowerCase();
    return designations.filter(d => {
      if (q && !((d.title || '').toLowerCase().includes(q) || (d.description || '').toLowerCase().includes(q))) return false;
      if (designationDeptFilter !== 'all' && d.department_id !== designationDeptFilter) return false;
      if (designationSubDeptFilter !== 'all' && d.sub_department_id !== designationSubDeptFilter) return false;
      return true;
    });
  }, [designations, designationSearch, designationDeptFilter, designationSubDeptFilter]);

  // Fetch the Management department's sub-departments (Sales, Marketing, ...)
  // once, so the Operations config modal can offer per-sub-department access.
  useEffect(() => {
    const token = localStorage.getItem('session_token');
    axios.get(`${API}/api/department-categories`, { headers: { Authorization: `Bearer ${token}` } })
      .then(res => {
        const mgmt = (res.data || []).find(d => d.dept_key === 'management');
        setManagementSubDepts(mgmt?.sub_departments || []);
      })
      .catch(() => {});
  }, []);

  const MODULES = [
    // Core Modules
    { value: 'calendar', label: 'Calendar' },
    { value: 'my_profile', label: 'My Profile' },

    // Sales
    { value: 'leads', label: 'Leads', hasSubOptions: true },

    // Operations / Web Dev
    { value: 'web_dev', label: 'Web Dev' },
    { value: 'operations', label: 'Operations', hasSubOptions: true },

    // Admin Modules
    { value: 'hr', label: 'HR' },
    { value: 'hr_admin', label: 'HR Admin' },
    { value: 'hr_manager', label: 'HR Manager' },
    { value: 'finance', label: 'Finance' },
    { value: 'settings', label: 'Settings' },
    { value: 'documentations', label: 'Documentations' },
    { value: 'approvals', label: 'Approvals', hasSubOptions: true },
    { value: 'bni', label: 'BNI', hasSubOptions: true },
    { value: 'bni_outreach', label: 'BNI Outreach' },
  ];
  
  // Departments available for Approvals module
  const APPROVAL_DEPARTMENTS = [
    { value: 'website', label: 'Website' },
    { value: 'social_media', label: 'Social Media' },
    { value: 'meta_ads', label: 'Meta Ads' },
    { value: 'seo', label: 'SEO' },
    { value: 'finance', label: 'Finance' },
    { value: 'hr', label: 'HR' },
    { value: 'business_dev', label: 'Business Dev' },
    { value: 'erp', label: 'ERP' },
  ];

  // Departments available for the Operations "Allowed Departments" picker —
  // same 8 as approvals, plus "Management" (its sub-departments are granted
  // separately below, once "Management" itself is checked here).
  const OPERATIONS_DEPARTMENTS = [...APPROVAL_DEPARTMENTS, { value: 'management', label: 'Management' }];

  // BNI sub-tabs — must mirror the TABS list in frontend/src/pages/BNIPage.js
  const BNI_TABS = [
    { value: 'members', label: 'Members' },
    { value: 'weekly_meeting', label: 'Weekly Meeting' },
    { value: 'one_to_one', label: 'One-to-One' },
    { value: 'payment_history', label: 'Payment History' },
    { value: 'referrals', label: 'Referrals' },
    { value: 'thank_you_note', label: 'Thank You Note' },
    { value: 'testimonials', label: 'Testimonials' },
    { value: 'role_players', label: 'Role Players' },
    { value: 'category', label: 'Category' },
  ];

  // Leads module sub-options — shown inline once "Leads" is selected.
  // Admin / Super Admin can always delete; everyone else only when ticked.
  const LEADS_OPTIONS = [
    { key: 'leads_delete', label: 'Lead Delete', hint: 'Delete a single lead (🗑 on the lead row and in Edit Lead)' },
    { key: 'leads_dummy_delete', label: 'Dummy Lead', hint: '“Clean Up Dummy Leads” — removes sheet-import leads with no name, phone or email' },
  ];
  const leadsSubOptions = (state, setState, testid) => (
    <div className={`mt-3 p-3 rounded-lg border ${borderColor} ${bgSecondary}`} data-testid={testid}>
      <p className={`text-xs font-semibold mb-2 ${textPrimary}`}>Leads access</p>
      <div className="space-y-2">
        {LEADS_OPTIONS.map((o) => (
          <label key={o.key} className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 accent-[#6366f1]"
              checked={!!state[o.key]}
              onChange={(e) => setState((prev) => ({ ...prev, [o.key]: e.target.checked }))}
              data-testid={`${testid}-${o.key}`}
            />
            <span>
              <span className={`text-sm ${textPrimary}`}>{o.label}</span>
              <span className={`block text-[11px] ${textSecondary}`}>{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );

  // Website stages for approval granularity
  const WEBSITE_APPROVAL_STAGES = [
    { value: 'content', label: 'Content' },
    { value: 'wireframe', label: 'Wireframe' },
    { value: 'ui', label: 'UI Design' },
    { value: 'development', label: 'Development' },
    { value: 'responsive', label: 'Responsive' },
    { value: 'testing', label: 'Testing' },
    { value: 'delivery', label: 'Delivery' },
  ];

  return (
    <div className="space-y-4">
      {/* Sub-tabs — sticky so they (and, on Designations, the search/add
          row) stay pinned while the table beneath scrolls. Needs its own
          opaque background matching the page, not the card, so scrolled-
          under rows don't show through. */}
      <div className={`sticky top-0 z-20 pb-3 ${isDark ? 'bg-[#09090b]' : 'bg-gray-50'}`}>
        <div className="flex gap-2 mb-3">
          <Button
            variant={activeSubTab === 'designations' ? 'default' : 'outline'}
            onClick={() => setActiveSubTab('designations')}
            className={activeSubTab === 'designations' ? 'bg-[#6366f1]' : ''}
          >
            <Briefcase className="h-4 w-4 mr-2" />
            Designations ({designations.length})
          </Button>
          <Button
            variant={activeSubTab === 'departments' ? 'default' : 'outline'}
            onClick={() => setActiveSubTab('departments')}
            className={activeSubTab === 'departments' ? 'bg-[#6366f1]' : ''}
          >
            <Building className="h-4 w-4 mr-2" />
            Departments ({departments.length})
          </Button>
        </div>

        {activeSubTab === 'designations' && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[240px]">
              <Search className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${textSecondary}`} />
              <Input
                placeholder="Search designations..."
                value={designationSearch}
                onChange={(e) => setDesignationSearch(e.target.value)}
                className={`pl-10 ${bgSecondary} border ${borderColor} ${textPrimary}`}
              />
            </div>
            <Select
              value={designationDeptFilter}
              onValueChange={(v) => { setDesignationDeptFilter(v); setDesignationSubDeptFilter('all'); }}
            >
              <SelectTrigger className={`w-[180px] ${bgSecondary} border ${borderColor} ${textPrimary}`}>
                <SelectValue placeholder="Department" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Departments</SelectItem>
                {departments.map(dept => (
                  <SelectItem key={dept.department_id} value={dept.department_id}>{dept.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {designationDeptFilterSubDepts.length > 0 && (
              <Select value={designationSubDeptFilter} onValueChange={setDesignationSubDeptFilter}>
                <SelectTrigger className={`w-[180px] ${bgSecondary} border ${borderColor} ${textPrimary}`}>
                  <SelectValue placeholder="Sub Department" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Sub Departments</SelectItem>
                  {designationDeptFilterSubDepts.map(sd => (
                    <SelectItem key={sd.sub_department_id} value={sd.sub_department_id}>{sd.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {!isViewOnly && (
              <Button onClick={() => setShowDesignationModal(true)} className="bg-[#6366f1] hover:bg-[#4f46e5]">
                <Plus className="h-4 w-4 mr-2" />
                Add Designation
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Designations Sub-Tab */}
      {activeSubTab === 'designations' && (
        <div className="space-y-4">
          {/* Row-wise table (was a 3-column card grid) */}
          <div className={`${bgCard} border ${borderColor} rounded-xl overflow-hidden`}>
            <table className="w-full text-sm table-fixed">
              <thead className={`${bgSecondary} ${textSecondary} text-xs uppercase`}>
                <tr>
                  <th className="text-left px-4 py-3 w-[15%]">Title</th>
                  <th className="text-left px-4 py-3 w-[20%]">Description</th>
                  <th className="text-left px-4 py-3 w-[15%]">Department</th>
                  <th className="text-left px-4 py-3 w-[25%]">Module Access</th>
                  <th className="text-left px-4 py-3 w-[10%]">Employees</th>
                  <th className="text-right px-4 py-3 w-[15%]">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredDesignations.length > 0 ? filteredDesignations.map((desg) => (
                  <tr key={desg.designation_id} className={`border-t ${borderColor} hover:bg-[#6366f1]/5 transition-colors`}>
                    <td className="px-4 py-3">
                      <p className={`font-semibold ${textPrimary} truncate`}>{desg.title}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className={`text-sm ${textSecondary} truncate`}>{desg.description || 'No description'}</p>
                    </td>
                    <td className="px-4 py-3">
                      {desg.department_id ? (() => {
                        const dept = departments.find(d => d.department_id === desg.department_id);
                        const subDept = dept?.sub_departments?.find(sd => sd.sub_department_id === desg.sub_department_id);
                        return (
                          <div>
                            <p className={`text-sm ${textPrimary} truncate`}>{dept?.name || '—'}</p>
                            {subDept && <p className={`text-xs ${textSecondary} truncate`}>{subDept.name}</p>}
                          </div>
                        );
                      })() : (
                        <span className={`text-xs ${textSecondary}`}>—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {desg.module_access?.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {desg.module_access.slice(0, 3).map(m => (
                            <Badge key={m} className="bg-[#6366f1]/20 text-[#6366f1] text-xs">{m}</Badge>
                          ))}
                          {desg.module_access.length > 3 && (
                            <Badge className={`${bgSecondary} ${textSecondary} text-xs`}>+{desg.module_access.length - 3}</Badge>
                          )}
                        </div>
                      ) : (
                        <span className={`text-xs ${textSecondary}`}>—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Badge className="bg-[#10b981]/20 text-[#10b981] text-xs">
                        {desg.employee_count || 0}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setViewDesignation(desg)}>
                          <Eye className="h-4 w-4" />
                        </Button>
                        {!isViewOnly && (
                          <>
                            <Button size="sm" variant="ghost" onClick={() => setEditingDesignation(desg)}>
                              <Edit className="h-4 w-4" />
                            </Button>
                            <Button size="sm" variant="ghost" className="text-[#ef4444]" onClick={() => onDeleteDesignation(desg.designation_id)}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={6} className="p-8 text-center">
                      <Briefcase className={`h-12 w-12 mx-auto mb-3 ${textSecondary}`} />
                      <p className={textSecondary}>{(designationSearch || designationDeptFilter !== 'all' || designationSubDeptFilter !== 'all') ? 'No designations match your filters' : 'No designations created yet'}</p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* View Designation Modal */}
          {viewDesignation && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <Card className={`${bgCard} w-full max-w-lg`}>
                <CardContent className="p-6">
                  <div className="flex justify-between items-start mb-4">
                    <div>
                      <h3 className={`text-xl font-semibold ${textPrimary}`}>{viewDesignation.title}</h3>
                      <Badge className="bg-[#10b981]/20 text-[#10b981] mt-1">
                        <Users className="h-3 w-3 mr-1" />
                        {viewDesignation.employee_count || 0} Employees
                      </Badge>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => setViewDesignation(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  
                  <div className="space-y-4">
                    <div>
                      <label className={`text-xs ${textSecondary} uppercase`}>Description</label>
                      <p className={textPrimary}>{viewDesignation.description || 'No description'}</p>
                    </div>
                    
                    {viewDesignation.roles_responsibilities && (
                      <div>
                        <label className={`text-xs ${textSecondary} uppercase`}>Roles & Responsibilities</label>
                        <p className={`${textPrimary} whitespace-pre-wrap`}>{viewDesignation.roles_responsibilities}</p>
                      </div>
                    )}
                    
                    <div>
                      <label className={`text-xs ${textSecondary} uppercase`}>Module Access</label>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {viewDesignation.module_access?.length > 0 ? (
                          viewDesignation.module_access.map(m => (
                            <Badge key={m} className="bg-[#6366f1]/20 text-[#6366f1]">{m}</Badge>
                          ))
                        ) : (
                          <span className={textSecondary}>No modules assigned</span>
                        )}
                      </div>
                    </div>
                  </div>
                  
                  <div className="flex gap-2 justify-end mt-6">
                    <Button variant="ghost" onClick={() => setViewDesignation(null)}>Close</Button>
                    <Button 
                      onClick={() => { setEditingDesignation(viewDesignation); setViewDesignation(null); }}
                      className="bg-[#6366f1] hover:bg-[#4f46e5]"
                    >
                      <Edit className="h-4 w-4 mr-2" />
                      Edit
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
          
          {/* Edit Designation Modal */}
          {editingDesignation && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <Card className={`${bgCard} w-full max-w-lg max-h-[90vh] overflow-y-auto`}>
                <CardContent className="p-6">
                  <div className="flex justify-between items-center mb-4">
                    <h3 className={`text-lg font-semibold ${textPrimary}`}>Edit Designation</h3>
                    <Button variant="ghost" size="sm" onClick={() => setEditingDesignation(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <Label className={textPrimary}>Title *</Label>
                      <Input
                        value={editingDesignation.title}
                        onChange={(e) => setEditingDesignation(prev => ({ ...prev, title: e.target.value }))}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textPrimary}>Description</Label>
                      <Input
                        value={editingDesignation.description || ''}
                        onChange={(e) => setEditingDesignation(prev => ({ ...prev, description: e.target.value }))}
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className={textPrimary}>Department</Label>
                        <Select
                          value={editingDesignation.department_id || 'none'}
                          onValueChange={(v) => setEditingDesignation(prev => ({
                            ...prev,
                            department_id: v === 'none' ? '' : v,
                            sub_department_id: '',
                          }))}
                        >
                          <SelectTrigger className={`${bgSecondary} border ${borderColor} ${textPrimary}`}>
                            <SelectValue placeholder="Select department" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">No department</SelectItem>
                            {departments.map(dept => (
                              <SelectItem key={dept.department_id} value={dept.department_id}>{dept.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {(departments.find(d => d.department_id === editingDesignation.department_id)?.sub_departments || []).length > 0 && (
                        <div>
                          <Label className={textPrimary}>Sub Department</Label>
                          <Select
                            value={editingDesignation.sub_department_id || 'none'}
                            onValueChange={(v) => setEditingDesignation(prev => ({ ...prev, sub_department_id: v === 'none' ? '' : v }))}
                          >
                            <SelectTrigger className={`${bgSecondary} border ${borderColor} ${textPrimary}`}>
                              <SelectValue placeholder="Select sub department" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">No sub department</SelectItem>
                              {(departments.find(d => d.department_id === editingDesignation.department_id)?.sub_departments || []).map(sd => (
                                <SelectItem key={sd.sub_department_id} value={sd.sub_department_id}>{sd.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                    </div>
                    <div>
                      <Label className={textPrimary}>Roles & Responsibilities</Label>
                      <textarea
                        value={editingDesignation.roles_responsibilities || ''}
                        onChange={(e) => setEditingDesignation(prev => ({ ...prev, roles_responsibilities: e.target.value }))}
                        rows={4}
                        className={`w-full px-3 py-2 rounded-md ${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textPrimary}>Module Access</Label>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {MODULES.map(m => (
                          <button
                            key={m.value}
                            type="button"
                            onClick={() => {
                              // Operations module → open config popup (edit mode)
                              if (m.value === 'operations') {
                                setEditingDesignation(prev => ({
                                  ...prev,
                                  module_access: (prev.module_access || []).includes(m.value)
                                    ? (prev.module_access || [])
                                    : [...(prev.module_access || []), m.value]
                                }));
                                setOpsCfgMode('edit');
                                setShowOpsConfigModal(true);
                                return;
                              }
                              // BNI module → open config popup (edit mode). Seed bni_tabs
                              // with everything checked the first time so it visually
                              // matches today's "grant sees all tabs" default.
                              if (m.value === 'bni') {
                                setEditingDesignation(prev => ({
                                  ...prev,
                                  module_access: (prev.module_access || []).includes(m.value)
                                    ? (prev.module_access || [])
                                    : [...(prev.module_access || []), m.value],
                                  bni_tabs: (prev.bni_tabs && prev.bni_tabs.length > 0) ? prev.bni_tabs : BNI_TABS.map(t => t.value),
                                  bni_access: prev.bni_access || 'edit',
                                }));
                                setBniCfgMode('edit');
                                setShowBniConfigModal(true);
                                return;
                              }
                              const access = editingDesignation.module_access || [];
                              const removing = access.includes(m.value);
                              setEditingDesignation(prev => ({
                                ...prev,
                                module_access: removing
                                  ? access.filter(x => x !== m.value)
                                  : [...access, m.value],
                                // Turning Leads off also drops its sub-options.
                                ...(m.value === 'leads' && removing ? { leads_delete: false, leads_dummy_delete: false } : {}),
                              }));
                            }}
                            className={`px-3 py-1 rounded-full text-sm flex items-center gap-1.5 ${
                              (editingDesignation.module_access || []).includes(m.value)
                                ? 'bg-[#6366f1] text-white'
                                : `${bgSecondary} ${textSecondary}`
                            }`}
                          >
                            {m.hasSubOptions && <ChevronDown className="h-3 w-3" />}
                            {m.label}
                          </button>
                        ))}
                      </div>
                      {(editingDesignation.module_access || []).includes('leads') && leadsSubOptions(editingDesignation, setEditingDesignation, 'desg-edit-leads')}
                    </div>
                  </div>
                  <div className="flex gap-2 justify-end mt-6">
                    <Button variant="ghost" onClick={() => setEditingDesignation(null)}>Cancel</Button>
                    <Button onClick={onUpdateDesignation} className="bg-[#22c55e] hover:bg-[#16a34a]">Save Changes</Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
          
          {/* Add Designation Modal */}
          {showDesignationModal && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
              <Card className={`${bgCard} w-full max-w-2xl max-h-[90vh] overflow-y-auto`}>
                <CardContent className="p-6">
                  <div className="flex justify-between items-center mb-4">
                    <h3 className={`text-lg font-semibold ${textPrimary}`}>Add New Designation</h3>
                    <Button variant="ghost" size="sm" onClick={() => setShowDesignationModal(false)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <Label className={textPrimary}>Title *</Label>
                      <Input
                        value={newDesignation.title}
                        onChange={(e) => setNewDesignation({ ...newDesignation, title: e.target.value })}
                        placeholder="e.g., Project Manager"
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textPrimary}>Description</Label>
                      <Input
                        value={newDesignation.description}
                        onChange={(e) => setNewDesignation({ ...newDesignation, description: e.target.value })}
                        placeholder="Brief description"
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className={textPrimary}>Department</Label>
                        <Select
                          value={newDesignation.department_id || 'none'}
                          onValueChange={(v) => setNewDesignation(prev => ({
                            ...prev,
                            department_id: v === 'none' ? '' : v,
                            sub_department_id: '',
                          }))}
                        >
                          <SelectTrigger className={`${bgSecondary} border ${borderColor} ${textPrimary}`}>
                            <SelectValue placeholder="Select department" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">No department</SelectItem>
                            {departments.map(dept => (
                              <SelectItem key={dept.department_id} value={dept.department_id}>{dept.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {(departments.find(d => d.department_id === newDesignation.department_id)?.sub_departments || []).length > 0 && (
                        <div>
                          <Label className={textPrimary}>Sub Department</Label>
                          <Select
                            value={newDesignation.sub_department_id || 'none'}
                            onValueChange={(v) => setNewDesignation(prev => ({ ...prev, sub_department_id: v === 'none' ? '' : v }))}
                          >
                            <SelectTrigger className={`${bgSecondary} border ${borderColor} ${textPrimary}`}>
                              <SelectValue placeholder="Select sub department" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">No sub department</SelectItem>
                              {(departments.find(d => d.department_id === newDesignation.department_id)?.sub_departments || []).map(sd => (
                                <SelectItem key={sd.sub_department_id} value={sd.sub_department_id}>{sd.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                    </div>
                    <div>
                      <Label className={textPrimary}>Roles & Responsibilities</Label>
                      <textarea
                        value={newDesignation.roles_responsibilities}
                        onChange={(e) => setNewDesignation({ ...newDesignation, roles_responsibilities: e.target.value })}
                        placeholder="Define roles and responsibilities"
                        rows={3}
                        className={`w-full px-3 py-2 rounded-md ${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                    <div>
                      <Label className={textPrimary}>Module Access</Label>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {MODULES.map(m => (
                          <button
                            key={m.value}
                            type="button"
                            onClick={() => {
                              // Special handling for Operations - open config popup
                              if (m.value === 'operations') {
                                // ensure the module is added so the popup is meaningful
                                setNewDesignation(prev => ({
                                  ...prev,
                                  module_access: prev.module_access.includes(m.value)
                                    ? prev.module_access
                                    : [...prev.module_access, m.value]
                                }));
                                setOpsCfgMode('create');
                                setShowOpsConfigModal(true);
                                return;
                              }
                              // Special handling for BNI - open config popup
                              if (m.value === 'bni') {
                                setNewDesignation(prev => ({
                                  ...prev,
                                  module_access: prev.module_access.includes(m.value)
                                    ? prev.module_access
                                    : [...prev.module_access, m.value],
                                  bni_tabs: (prev.bni_tabs && prev.bni_tabs.length > 0) ? prev.bni_tabs : BNI_TABS.map(t => t.value),
                                  bni_access: prev.bni_access || 'edit',
                                }));
                                setBniCfgMode('create');
                                setShowBniConfigModal(true);
                                return;
                              }
                              setNewDesignation(prev => {
                                const removing = prev.module_access.includes(m.value);
                                return {
                                  ...prev,
                                  module_access: removing
                                    ? prev.module_access.filter(x => x !== m.value)
                                    : [...prev.module_access, m.value],
                                  ...(m.value === 'leads' && removing ? { leads_delete: false, leads_dummy_delete: false } : {}),
                                };
                              });
                            }}
                            className={`px-3 py-1.5 rounded-full text-sm flex items-center gap-1.5 transition-all ${
                              newDesignation.module_access.includes(m.value)
                                ? 'bg-[#6366f1] text-white'
                                : `${bgSecondary} ${textSecondary} hover:bg-[#6366f1]/20`
                            }`}
                          >
                            {m.hasSubOptions && <ChevronDown className="h-3 w-3" />}
                            {m.label}
                          </button>
                        ))}
                      </div>
                      {newDesignation.module_access.includes('leads') && leadsSubOptions(newDesignation, setNewDesignation, 'desg-create-leads')}
                    </div>
                    
                    {/* Approval Departments - shown when "approvals" module is selected */}
                    {newDesignation.module_access.includes('approvals') && (
                      <div className={`p-4 rounded-lg border ${borderColor} ${bgSecondary}`}>
                        <Label className={`${textPrimary} flex items-center gap-2 mb-3`}>
                          <CheckCircle className="h-4 w-4 text-orange-500" />
                          Select Departments to Approve
                        </Label>
                        <p className={`text-xs ${textSecondary} mb-3`}>
                          Choose which departments this designation can approve work for
                        </p>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                          {APPROVAL_DEPARTMENTS.map(dept => {
                            const isSelected = (newDesignation.approval_departments || []).includes(dept.value);
                            return (
                              <button
                                key={dept.value}
                                type="button"
                                onClick={() => {
                                  setNewDesignation(prev => ({
                                    ...prev,
                                    approval_departments: isSelected
                                      ? (prev.approval_departments || []).filter(x => x !== dept.value)
                                      : [...(prev.approval_departments || []), dept.value]
                                  }));
                                }}
                                className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-all border-2 ${
                                  isSelected
                                    ? 'bg-orange-500/20 border-orange-500 text-orange-400'
                                    : `${bgCard} border-transparent ${textSecondary} hover:border-orange-500/50`
                                }`}
                              >
                                <div className={`w-5 h-5 rounded flex items-center justify-center border-2 ${
                                  isSelected ? 'bg-orange-500 border-orange-500' : `${isDark ? 'border-gray-600' : 'border-gray-300'}`
                                }`}>
                                  {isSelected && <Check className="h-3 w-3 text-white" />}
                                </div>
                                {dept.label}
                              </button>
                            );
                          })}
                        </div>
                        
                        {/* Website Stages - shown when Website department is selected */}
                        {(newDesignation.approval_departments || []).includes('website') && (
                          <div className="mt-4 pt-4 border-t border-gray-600">
                            <Label className={`${textPrimary} flex items-center gap-2 mb-2`}>
                              <Globe className="h-4 w-4 text-blue-500" />
                              Website Approval Stages
                            </Label>
                            <p className={`text-xs ${textSecondary} mb-3`}>
                              Select which stages this designation can approve
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {WEBSITE_APPROVAL_STAGES.map(stage => {
                                const isSelected = (newDesignation.approval_stages || []).includes(stage.value);
                                return (
                                  <button
                                    key={stage.value}
                                    type="button"
                                    onClick={() => {
                                      setNewDesignation(prev => ({
                                        ...prev,
                                        approval_stages: isSelected
                                          ? (prev.approval_stages || []).filter(x => x !== stage.value)
                                          : [...(prev.approval_stages || []), stage.value]
                                      }));
                                    }}
                                    className={`px-3 py-1.5 rounded-lg text-sm transition-all flex items-center gap-2 ${
                                      isSelected
                                        ? 'bg-blue-500 text-white'
                                        : `${bgCard} ${textSecondary} hover:bg-blue-500/20`
                                    }`}
                                  >
                                    <div className={`w-4 h-4 rounded flex items-center justify-center border ${
                                      isSelected ? 'bg-white/20 border-white/30' : 'border-gray-500'
                                    }`}>
                                      {isSelected && <Check className="h-2.5 w-2.5" />}
                                    </div>
                                    {stage.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex justify-end gap-2 mt-6">
                    <Button variant="ghost" onClick={() => setShowDesignationModal(false)}>Cancel</Button>
                    <Button onClick={onCreateDesignation} className="bg-[#6366f1] hover:bg-[#4f46e5]">Create</Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {/* Operations Module Configuration Popup */}
          {showOpsConfigModal && (() => {
            const opsState = opsCfgMode === 'edit' ? (editingDesignation || {}) : newDesignation;
            const setOpsState = opsCfgMode === 'edit' ? setEditingDesignation : setNewDesignation;
            return (
            <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60]" onClick={() => setShowOpsConfigModal(false)}>
              <Card className={`${bgCard} border ${borderColor} w-full max-w-xl mx-4`} onClick={(e) => e.stopPropagation()}>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className={`flex items-center gap-2 ${textPrimary}`}>
                      <ClipboardList className="h-5 w-5 text-[#6366f1]" />
                      Operations Module — Configuration
                    </CardTitle>
                    <button onClick={() => setShowOpsConfigModal(false)} className={textSecondary}>
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-5">
                  {/* 1. Sub-permissions */}
                  <div>
                    <Label className={`${textPrimary} mb-2 block`}>Access</Label>
                    <div className="space-y-2">
                      <label className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer ${bgSecondary} border ${borderColor}`}>
                        <input
                          type="checkbox"
                          checked={!!opsState.operations_my_tasks}
                          onChange={(e) => setOpsState(prev => ({ ...prev, operations_my_tasks: e.target.checked }))}
                          className="h-4 w-4 accent-[#6366f1]"
                          data-testid="ops-cfg-my-tasks"
                        />
                        <div>
                          <div className={`font-medium ${textPrimary}`}>My Tasks</div>
                          <div className={`text-xs ${textSecondary}`}>Can view only their own tasks</div>
                        </div>
                      </label>
                      <label className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer ${bgSecondary} border ${borderColor}`}>
                        <input
                          type="checkbox"
                          checked={!!opsState.operations_assign_to_team}
                          onChange={(e) => setOpsState(prev => ({ ...prev, operations_assign_to_team: e.target.checked }))}
                          className="h-4 w-4 accent-[#6366f1]"
                          data-testid="ops-cfg-assign-team"
                        />
                        <div>
                          <div className={`font-medium ${textPrimary}`}>Assign to Team</div>
                          <div className={`text-xs ${textSecondary}`}>Can assign tasks to others (department-scoped)</div>
                        </div>
                      </label>

                      {/* Projects with View/Edit choice */}
                      <label className={`flex items-start gap-3 p-3 rounded-lg cursor-pointer ${bgSecondary} border ${borderColor}`}>
                        <input
                          type="checkbox"
                          checked={(opsState.operations_projects || 'none') !== 'none'}
                          onChange={(e) => setOpsState(prev => ({
                            ...prev,
                            // Default to 'edit' when enabling (full access per user's choice)
                            operations_projects: e.target.checked ? 'edit' : 'none'
                          }))}
                          className="h-4 w-4 accent-[#6366f1] mt-1"
                          data-testid="ops-cfg-projects"
                        />
                        <div className="flex-1">
                          <div className={`font-medium ${textPrimary}`}>Projects</div>
                          <div className={`text-xs ${textSecondary} mb-2`}>Access to the Projects sub-tab</div>
                          {(opsState.operations_projects || 'none') !== 'none' && (
                            <div className="flex gap-2 mt-2">
                              {[
                                { value: 'view', label: 'View only' },
                                { value: 'edit', label: 'Edit' },
                              ].map(opt => {
                                const selected = (opsState.operations_projects || 'edit') === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      setOpsState(prev => ({ ...prev, operations_projects: opt.value }));
                                    }}
                                    className={`px-3 py-1.5 rounded-md text-xs font-medium border-2 transition-all ${
                                      selected
                                        ? 'bg-[#10b981] border-[#10b981] text-white'
                                        : `${bgCard} border-transparent ${textSecondary} hover:border-[#10b981]/50`
                                    }`}
                                    data-testid={`ops-cfg-projects-${opt.value}`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* Payment Schedule visibility — only meaningful when Projects access is granted */}
                          {(opsState.operations_projects || 'none') !== 'none' && (
                            <div className="mt-3 pt-3 border-t ${borderColor}" style={{ borderTopWidth: 1 }}>
                              <div className={`text-xs font-medium ${textPrimary} mb-1`}>Payment Schedule (inside Project)</div>
                              <div className={`text-xs ${textSecondary} mb-2`}>Controls whether the Payment Schedule tab is visible inside each project.</div>
                              <div className="flex gap-2">
                                {[
                                  { value: 'visible', label: 'Visible', activeCls: 'bg-emerald-500 border-emerald-500 text-white' },
                                  { value: 'hidden', label: 'Hide', activeCls: 'bg-rose-500 border-rose-500 text-white' },
                                ].map(opt => {
                                  const selected = (opsState.operations_payment_schedule || 'visible') === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        setOpsState(prev => ({ ...prev, operations_payment_schedule: opt.value }));
                                      }}
                                      className={`px-3 py-1.5 rounded-md text-xs font-medium border-2 transition-all ${
                                        selected
                                          ? opt.activeCls
                                          : `${bgCard} border-transparent ${textSecondary} hover:border-[#6366f1]/50`
                                      }`}
                                      data-testid={`ops-cfg-payment-schedule-${opt.value}`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      </label>

                      {/* Departments tab */}
                      <label className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer ${bgSecondary} border ${borderColor}`}>
                        <input
                          type="checkbox"
                          checked={!!opsState.operations_departments_tab}
                          onChange={(e) => setOpsState(prev => ({ ...prev, operations_departments_tab: e.target.checked }))}
                          className="h-4 w-4 accent-[#6366f1]"
                          data-testid="ops-cfg-departments-tab"
                        />
                        <div>
                          <div className={`font-medium ${textPrimary}`}>Departments</div>
                          <div className={`text-xs ${textSecondary}`}>Access to Departments &amp; categories management</div>
                        </div>
                      </label>

                      {/* Approvals tab */}
                      <label className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer ${bgSecondary} border ${borderColor}`}>
                        <input
                          type="checkbox"
                          checked={!!opsState.operations_approvals_tab}
                          onChange={(e) => setOpsState(prev => ({ ...prev, operations_approvals_tab: e.target.checked }))}
                          className="h-4 w-4 accent-[#6366f1]"
                          data-testid="ops-cfg-approvals-tab"
                        />
                        <div>
                          <div className={`font-medium ${textPrimary}`}>Approvals</div>
                          <div className={`text-xs ${textSecondary}`}>Can view the Approvals queue (PM / Operations / HR)</div>
                        </div>
                      </label>

                      {/* Meetings tab */}
                      <label className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer ${bgSecondary} border ${borderColor}`}>
                        <input
                          type="checkbox"
                          checked={!!opsState.operations_meetings_tab}
                          onChange={(e) => setOpsState(prev => ({ ...prev, operations_meetings_tab: e.target.checked }))}
                          className="h-4 w-4 accent-[#6366f1]"
                          data-testid="ops-cfg-meetings-tab"
                        />
                        <div>
                          <div className={`font-medium ${textPrimary}`}>Meetings</div>
                          <div className={`text-xs ${textSecondary}`}>Access to Meetings sub-tab</div>
                        </div>
                      </label>
                    </div>
                  </div>

                  {/* 2. Departments — show only when Assign to Team is checked */}
                  {opsState.operations_assign_to_team && (
                    <div>
                      <Label className={`${textPrimary} mb-2 block`}>
                        Allowed Departments
                        <span className={`ml-2 text-xs font-normal ${textSecondary}`}>(can assign tasks to anyone within these)</span>
                      </Label>
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                        {OPERATIONS_DEPARTMENTS.map(dept => {
                          const selected = (opsState.operations_departments || []).includes(dept.value);
                          return (
                            <button
                              key={dept.value}
                              type="button"
                              onClick={() => setOpsState(prev => ({
                                ...prev,
                                operations_departments: selected
                                  ? (prev.operations_departments || []).filter(x => x !== dept.value)
                                  : [...(prev.operations_departments || []), dept.value]
                              }))}
                              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm border-2 transition-all ${
                                selected
                                  ? 'bg-[#6366f1]/20 border-[#6366f1] text-[#6366f1]'
                                  : `${bgCard} border-transparent ${textSecondary} hover:border-[#6366f1]/50`
                              }`}
                              data-testid={`ops-cfg-dept-${dept.value}`}
                            >
                              <div className={`w-4 h-4 rounded flex items-center justify-center border-2 ${
                                selected ? 'bg-[#6366f1] border-[#6366f1]' : (isDark ? 'border-gray-600' : 'border-gray-300')
                              }`}>
                                {selected && <Check className="h-3 w-3 text-white" />}
                              </div>
                              {dept.label}
                            </button>
                          );
                        })}
                      </div>

                      {/* Management Sub-Departments — shown once "Management" is checked above */}
                      {(opsState.operations_departments || []).includes('management') && managementSubDepts.length > 0 && (
                        <div className={`mt-3 pt-3 border-t ${borderColor}`}>
                          <Label className={`${textPrimary} mb-1 block text-sm`}>Management Sub-Departments</Label>
                          <p className={`text-xs ${textSecondary} mb-2`}>
                            Restrict to specific teams (e.g. Sales, Marketing). Leave all unchecked for full Management access.
                          </p>
                          <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                            {managementSubDepts.map(sd => {
                              const selected = (opsState.operations_management_subdepts || []).includes(sd.id);
                              return (
                                <button
                                  key={sd.id}
                                  type="button"
                                  onClick={() => setOpsState(prev => ({
                                    ...prev,
                                    operations_management_subdepts: selected
                                      ? (prev.operations_management_subdepts || []).filter(x => x !== sd.id)
                                      : [...(prev.operations_management_subdepts || []), sd.id]
                                  }))}
                                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm border-2 transition-all ${
                                    selected
                                      ? 'bg-[#8b5cf6]/20 border-[#8b5cf6] text-[#8b5cf6]'
                                      : `${bgCard} border-transparent ${textSecondary} hover:border-[#8b5cf6]/50`
                                  }`}
                                  data-testid={`ops-cfg-subdept-${sd.id}`}
                                >
                                  <div className={`w-4 h-4 rounded flex items-center justify-center border-2 ${
                                    selected ? 'bg-[#8b5cf6] border-[#8b5cf6]' : (isDark ? 'border-gray-600' : 'border-gray-300')
                                  }`}>
                                    {selected && <Check className="h-3 w-3 text-white" />}
                                  </div>
                                  {sd.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 3. Approval Queue */}
                  <div>
                    <Label className={`${textPrimary} mb-2 block`}>Approval Queue</Label>
                    <p className={`text-xs ${textSecondary} mb-2`}>Tasks created or completed under this designation will route to:</p>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                      {[
                        { value: 'pm', label: 'Tech Lead', color: 'bg-purple-500' },
                        { value: 'marketing_head', label: 'Marketing Head', color: 'bg-pink-500' },
                        { value: 'operations', label: 'Operations', color: 'bg-blue-500' },
                        { value: 'ceo', label: 'CEO', color: 'bg-orange-500' },
                      ].map(opt => {
                        const selected = opsState.operations_approval_queue === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setOpsState(prev => ({
                              ...prev,
                              operations_approval_queue: selected ? null : opt.value
                            }))}
                            className={`px-3 py-2 rounded-lg text-sm border-2 transition-all ${
                              selected
                                ? `${opt.color} text-white border-transparent`
                                : `${bgSecondary} border-transparent ${textSecondary} hover:opacity-80`
                            }`}
                            data-testid={`ops-cfg-approval-${opt.value}`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </CardContent>
                <div className="flex justify-between items-center px-6 pb-6">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      // Remove Operations module entirely and close
                      setOpsState(prev => ({
                        ...prev,
                        module_access: (prev.module_access || []).filter(x => x !== 'operations'),
                        operations_my_tasks: true,
                        operations_assign_to_team: false,
                        operations_departments: [],
                        operations_management_subdepts: [],
                        operations_approval_queue: null,
                        operations_projects: 'none',
                        operations_payment_schedule: 'visible',
                        operations_departments_tab: false,
                        operations_approvals_tab: false,
                        operations_meetings_tab: false,
                      }));
                      setShowOpsConfigModal(false);
                    }}
                    className="text-[#ef4444]"
                    data-testid="ops-cfg-remove"
                  >
                    Remove Operations Access
                  </Button>
                  <div className="flex gap-2">
                    <Button variant="ghost" onClick={() => setShowOpsConfigModal(false)}>Cancel</Button>
                    <Button
                      onClick={async () => {
                        // CRITICAL FIX (Feb 2026): The Save button was previously only
                        // closing the modal — changes were lost unless the admin also
                        // clicked "Save Changes" on the outer edit modal. Now we
                        // immediately persist on Save by invoking the same handler
                        // the outer modal uses.
                        if (opsCfgMode === 'edit' && editingDesignation?.designation_id && typeof onUpdateDesignation === 'function') {
                          try {
                            await onUpdateDesignation();
                          } catch (_) {
                            return; // keep modal open so admin can retry
                          }
                        }
                        setShowOpsConfigModal(false);
                      }}
                      className="bg-[#10b981] hover:bg-[#059669] text-white"
                      data-testid="ops-cfg-save"
                    >
                      <Check className="h-4 w-4 mr-2" /> Save
                    </Button>
                  </div>
                </div>
              </Card>
            </div>
            );
          })()}

          {/* BNI Module Configuration Popup */}
          {showBniConfigModal && (() => {
            const bniState = bniCfgMode === 'edit' ? (editingDesignation || {}) : newDesignation;
            const setBniState = bniCfgMode === 'edit' ? setEditingDesignation : setNewDesignation;
            return (
            <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60]" onClick={() => setShowBniConfigModal(false)}>
              <Card className={`${bgCard} border ${borderColor} w-full max-w-xl mx-4`} onClick={(e) => e.stopPropagation()}>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className={`flex items-center gap-2 ${textPrimary}`}>
                      <Handshake className="h-5 w-5 text-[#6366f1]" />
                      BNI Module — Configuration
                    </CardTitle>
                    <button onClick={() => setShowBniConfigModal(false)} className={textSecondary}>
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-5">
                  <div>
                    <Label className={`${textPrimary} mb-2 block`}>Access Level</Label>
                    <div className="flex gap-2">
                      {[
                        { value: 'view', label: 'View only' },
                        { value: 'edit', label: 'Edit' },
                      ].map(opt => {
                        const selected = (bniState.bni_access || 'edit') === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setBniState(prev => ({ ...prev, bni_access: opt.value }))}
                            className={`px-3 py-1.5 rounded-md text-sm font-medium border-2 transition-all ${
                              selected
                                ? 'bg-[#10b981] border-[#10b981] text-white'
                                : `${bgCard} border-transparent ${textSecondary} hover:border-[#10b981]/50`
                            }`}
                            data-testid={`bni-cfg-access-${opt.value}`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <Label className={`${textPrimary} mb-2 block`}>
                      Visible Tabs
                      <span className={`ml-2 text-xs font-normal ${textSecondary}`}>(which BNI sections this designation can see)</span>
                    </Label>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                      {BNI_TABS.map(tab => {
                        const selected = (bniState.bni_tabs || []).includes(tab.value);
                        return (
                          <button
                            key={tab.value}
                            type="button"
                            onClick={() => setBniState(prev => ({
                              ...prev,
                              bni_tabs: selected
                                ? (prev.bni_tabs || []).filter(x => x !== tab.value)
                                : [...(prev.bni_tabs || []), tab.value]
                            }))}
                            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm border-2 transition-all ${
                              selected
                                ? 'bg-[#6366f1]/20 border-[#6366f1] text-[#6366f1]'
                                : `${bgCard} border-transparent ${textSecondary} hover:border-[#6366f1]/50`
                            }`}
                            data-testid={`bni-cfg-tab-${tab.value}`}
                          >
                            <div className={`w-4 h-4 rounded flex items-center justify-center border-2 ${
                              selected ? 'bg-[#6366f1] border-[#6366f1]' : (isDark ? 'border-gray-600' : 'border-gray-300')
                            }`}>
                              {selected && <Check className="h-3 w-3 text-white" />}
                            </div>
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </CardContent>
                <div className="flex justify-between items-center px-6 pb-6">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setBniState(prev => ({
                        ...prev,
                        module_access: (prev.module_access || []).filter(x => x !== 'bni'),
                        bni_tabs: [],
                        bni_access: 'edit',
                      }));
                      setShowBniConfigModal(false);
                    }}
                    className="text-[#ef4444]"
                    data-testid="bni-cfg-remove"
                  >
                    Remove BNI Access
                  </Button>
                  <div className="flex gap-2">
                    <Button variant="ghost" onClick={() => setShowBniConfigModal(false)}>Cancel</Button>
                    <Button
                      onClick={async () => {
                        if (bniCfgMode === 'edit' && editingDesignation?.designation_id && typeof onUpdateDesignation === 'function') {
                          try {
                            await onUpdateDesignation();
                          } catch (_) {
                            return;
                          }
                        }
                        setShowBniConfigModal(false);
                      }}
                      className="bg-[#10b981] hover:bg-[#059669] text-white"
                      data-testid="bni-cfg-save"
                    >
                      <Check className="h-4 w-4 mr-2" /> Save
                    </Button>
                  </div>
                </div>
              </Card>
            </div>
            );
          })()}
        </div>
      )}

      {/* Departments Sub-Tab */}
      {activeSubTab === 'departments' && (
        <div className="space-y-4">
          {!isViewOnly && (
            <div className="flex justify-end">
              <Button onClick={() => setShowDepartmentModal(true)} className="bg-[#6366f1] hover:bg-[#4f46e5]">
                <Plus className="h-4 w-4 mr-2" />
                Add Department
              </Button>
            </div>
          )}
          
          {departments.length > 0 ? (
            <Card className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className={`border-b ${borderColor}`}>
                        <th className={`text-left p-3 text-[11px] font-medium ${textSecondary} uppercase w-12`}>S.No</th>
                        <th className={`text-left p-3 text-[11px] font-medium ${textSecondary} uppercase`}>Department Name</th>
                        <th className={`text-left p-3 text-[11px] font-medium ${textSecondary} uppercase`}>Members</th>
                        <th className={`text-right p-3 text-[11px] font-medium ${textSecondary} uppercase w-24`}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {departments.map((dept, idx) => {
                        const isExpanded = expandedDeptId === dept.department_id;
                        const subDepts = dept.sub_departments || [];
                        return (
                        <React.Fragment key={dept.department_id}>
                        <tr className={`border-b ${borderColor} last:border-b-0`}>
                          <td className={`p-3 text-xs ${textSecondary}`}>{idx + 1}</td>
                          <td className="p-3">
                            <button
                              type="button"
                              onClick={() => setExpandedDeptId(isExpanded ? null : dept.department_id)}
                              className={`inline-flex items-center gap-1.5 text-sm font-medium ${textPrimary} hover:opacity-80`}
                              data-testid={`dept-toggle-${dept.department_id}`}
                            >
                              {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                              {dept.name}
                              {subDepts.length > 0 && (
                                <span className={`inline-flex items-center gap-1 text-[10px] font-normal px-1.5 py-0.5 rounded ${bgSecondary} ${textSecondary}`}>
                                  <Layers className="h-3 w-3" /> {subDepts.length}
                                </span>
                              )}
                            </button>
                          </td>
                          <td className="p-3">
                            <Badge className="bg-[#10b981]/20 text-[#10b981]">
                              <Users className="h-3 w-3 mr-1" />
                              {dept.employee_count || 0} Members
                            </Badge>
                          </td>
                          <td className="p-3 text-right">
                            {!isViewOnly && (
                              <div className="inline-flex gap-1">
                                <Button variant="ghost" size="sm" onClick={() => setEditingDepartment(dept)} data-testid={`dept-edit-${dept.department_id}`}>
                                  <Edit className="h-4 w-4" />
                                </Button>
                                <Button variant="ghost" size="sm" className="text-[#ef4444]" onClick={() => onDeleteDepartment(dept.department_id)} data-testid={`dept-delete-${dept.department_id}`}>
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            )}
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className={`border-b ${borderColor} ${bgSecondary}`} data-testid={`dept-subdepts-row-${dept.department_id}`}>
                            <td colSpan={4} className="p-3">
                              <div className="flex items-center justify-between mb-2">
                                <p className={`text-xs font-semibold uppercase tracking-wide ${textSecondary}`}>Sub Departments</p>
                                {!isViewOnly && (
                                  <button
                                    type="button"
                                    onClick={() => openAddSubDept(dept.department_id)}
                                    className="text-xs font-medium text-[#6366f1] hover:text-[#4f46e5] inline-flex items-center gap-1"
                                    data-testid={`subdept-add-${dept.department_id}`}
                                  >
                                    <Plus className="h-3 w-3" /> Add Sub Department
                                  </button>
                                )}
                              </div>
                              {subDepts.length === 0 ? (
                                <p className={`text-xs ${textSecondary}`}>No sub-departments yet.</p>
                              ) : (
                                <div className="flex flex-wrap gap-2">
                                  {subDepts.map(sd => (
                                    <span
                                      key={sd.sub_department_id}
                                      className={`inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-md text-xs border ${borderColor} ${bgCard} ${textPrimary}`}
                                      data-testid={`subdept-row-${sd.sub_department_id}`}
                                    >
                                      <Layers className="h-3 w-3 text-[#6366f1]" />
                                      {sd.name}
                                      {!isViewOnly && (
                                        <span className="inline-flex items-center ml-1">
                                          <button type="button" onClick={() => openEditSubDept(dept.department_id, sd)} className={`p-1 ${textSecondary} hover:opacity-80`} title="Rename" data-testid={`subdept-edit-${sd.sub_department_id}`}>
                                            <Edit className="h-3 w-3" />
                                          </button>
                                          <button type="button" onClick={() => onDeleteSubDepartment(dept.department_id, sd.sub_department_id)} className="p-1 text-[#ef4444] hover:opacity-80" title="Delete" data-testid={`subdept-delete-${sd.sub_department_id}`}>
                                            <Trash2 className="h-3 w-3" />
                                          </button>
                                        </span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-8 text-center">
                <Building className={`h-12 w-12 mx-auto mb-3 ${textSecondary}`} />
                <p className={textSecondary}>No departments created yet</p>
              </CardContent>
            </Card>
          )}

          {/* Add Department Modal */}
          {showDepartmentModal && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
              <Card className={`${bgCard} w-full max-w-md`}>
                <CardContent className="p-6">
                  <div className="flex justify-between items-center mb-4">
                    <h3 className={`text-lg font-semibold ${textPrimary}`}>Add New Department</h3>
                    <Button variant="ghost" size="sm" onClick={() => setShowDepartmentModal(false)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <Label className={textPrimary}>Department Name *</Label>
                      <Input
                        value={newDepartment.name}
                        onChange={(e) => setNewDepartment({ ...newDepartment, name: e.target.value })}
                        placeholder="e.g., Engineering"
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 mt-6">
                    <Button variant="ghost" onClick={() => setShowDepartmentModal(false)}>Cancel</Button>
                    <Button onClick={onCreateDepartment} className="bg-[#6366f1] hover:bg-[#4f46e5]">Create</Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {/* Edit Department Modal */}
          {editingDepartment && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
              <Card className={`${bgCard} w-full max-w-md`}>
                <CardContent className="p-6">
                  <div className="flex justify-between items-center mb-4">
                    <h3 className={`text-lg font-semibold ${textPrimary}`}>Edit Department</h3>
                    <Button variant="ghost" size="sm" onClick={() => setEditingDepartment(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <Label className={textPrimary}>Department Name *</Label>
                      <Input
                        value={editingDepartment.name}
                        onChange={(e) => setEditingDepartment({ ...editingDepartment, name: e.target.value })}
                        placeholder="e.g., Engineering"
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                        data-testid="dept-edit-form-name"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 mt-6">
                    <Button variant="ghost" onClick={() => setEditingDepartment(null)}>Cancel</Button>
                    <Button onClick={onUpdateDepartment} className="bg-[#6366f1] hover:bg-[#4f46e5]" data-testid="dept-edit-form-save">Save</Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {/* Add / Rename Sub-Department Modal */}
          {subDeptModal && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
              <Card className={`${bgCard} w-full max-w-md`}>
                <CardContent className="p-6">
                  <div className="flex justify-between items-center mb-4">
                    <h3 className={`text-lg font-semibold ${textPrimary}`}>
                      {subDeptModal.mode === 'add' ? 'Add Sub Department' : 'Rename Sub Department'}
                    </h3>
                    <Button variant="ghost" size="sm" onClick={closeSubDeptModal}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <Label className={textPrimary}>Sub Department Name *</Label>
                      <Input
                        value={subDeptModal.name}
                        onChange={(e) => setSubDeptModal(m => ({ ...m, name: e.target.value }))}
                        placeholder="e.g., Inside Sales"
                        className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                        data-testid="subdept-form-name"
                        autoFocus
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 mt-6">
                    <Button variant="ghost" onClick={closeSubDeptModal}>Cancel</Button>
                    <Button onClick={saveSubDeptModal} className="bg-[#6366f1] hover:bg-[#4f46e5]" data-testid="subdept-form-save">Save</Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============ Enhanced Approvals Tab (3 Sub-tabs with Filters) ============
function EnhancedApprovalsTab({
  pendingApprovals, leaveRequests, leaveFilter, setLeaveFilter,
  wfhRequests, wfhFilter, setWfhFilter,
  onApproveAttendance, onApprovePermission, onApproveLeave, onRejectLeave,
  onApproveWfh, onRejectWfh,
  onViewTasks, onSendForVerification, onFinalApprove,
  canEdit = true,
  formatDate, formatTime, bgCard, bgSecondary, textPrimary, textSecondary, borderColor, isDark
}) {
  // HR Manager cannot approve/reject - view only
  const isViewOnly = !canEdit;

  // Attendance approval time-difference display: plain minutes under an
  // hour ("33 mins"), hours.minutes above it ("1.15 min" = 1h 15m). The
  // sign isn't shown here — the Early/Late Login/Logout badge plus the
  // red/green color already say which direction it is.
  const formatAttendanceDiff = (hoursDiff) => {
    const totalMinutes = Math.round(Math.abs(hoursDiff) * 60);
    if (totalMinutes < 60) return `${totalMinutes} min${totalMinutes === 1 ? '' : 's'}`;
    const hrs = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    return `${hrs}.${String(mins).padStart(2, '0')} min`;
  };
  const [activeSubTab, setActiveSubTab] = useState('all');
  const [dateFilter, setDateFilter] = useState('day');
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [dateRange, setDateRange] = useState({ start: '', end: '' });
  
  // Attendance Rules Configuration (editable)
  const [attendanceRules, setAttendanceRules] = useState({
    earlyLogin: 60,      // minutes before work time
    lateLogin: 15,       // minutes after start
    earlyLogout: 30,     // minutes before 9 hours
    lateLogout: 10       // minutes after expected
  });
  const [showRulesEditor, setShowRulesEditor] = useState(false);
  const [editingRules, setEditingRules] = useState({ ...attendanceRules });
  
  // WFH Filters
  const [wfhEmployeeFilter, setWfhEmployeeFilter] = useState('all');
  const [wfhDateRange, setWfhDateRange] = useState({ start: '', end: '' });
  
  // View Details Modal
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [selectedWfhRequest, setSelectedWfhRequest] = useState(null);
  
  // Approval modals
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [selectedItem, setSelectedItem] = useState(null);
  const [approvalType, setApprovalType] = useState(''); // attendance, permission, leave, wfh
  const [remarks, setRemarks] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [enableLOP, setEnableLOP] = useState(false);

  const attendanceApprovals = pendingApprovals?.attendance || [];
  const permissionApprovals = pendingApprovals?.permissions || [];
  const leaveApprovals = pendingApprovals?.leaves || [];
  const wfhApprovals = wfhRequests || [];

  // "All" sub-tab: every pending request in one list, newest first.
  const allPending = [
    ...attendanceApprovals.map(item => ({
      item, type: 'attendance', key: `a-${item.attendance_id}`, label: 'Attendance', color: '#6366f1',
      date: formatDate(item.date),
      detail: `${item.approval_status === 'pending_early_logout' ? 'Early Logout' : 'Early Login'}${item.clock_out || item.clock_in ? ` · ${formatTime(item.approval_status === 'pending_early_logout' ? (item.clock_out || item.clock_in) : item.clock_in)}` : ''}`,
    })),
    ...leaveApprovals.map(item => ({
      item, type: 'leave', key: `l-${item.leave_id}`, label: 'Leave', color: '#22c55e',
      date: `${formatDate(item.from_date || item.start_date)} – ${formatDate(item.to_date || item.end_date)}`,
      detail: `${(item.leave_type || '').toUpperCase()}${item.days ? ` · ${item.days} day${item.days > 1 ? 's' : ''}` : ''}${item.half_day ? ' · Half day' : ''}`,
    })),
    ...permissionApprovals.map(item => ({
      item, type: 'permission', key: `p-${item.permission_id}`, label: 'Permission', color: '#f59e0b',
      date: formatDate(item.date),
      detail: `${item.hours_requested ?? item.hours ?? 0}h${item.from_time ? ` · ${item.from_time} – ${item.to_time || ''}` : ''}`,
    })),
    ...wfhApprovals.filter(item => item.status === 'pending').map(item => ({
      item, type: 'wfh', key: `w-${item.wfh_id}`, label: 'Remote', color: '#8b5cf6',
      date: `${formatDate(item.start_date)} – ${formatDate(item.end_date)}`,
      detail: `${item.days || 1} day${(item.days || 1) > 1 ? 's' : ''} WFH`,
    })),
  ].sort((a, b) => String(b.item.created_at || b.item.date || '').localeCompare(String(a.item.created_at || a.item.date || '')));

  // Save attendance rules
  const handleSaveRules = () => {
    setAttendanceRules({ ...editingRules });
    setShowRulesEditor(false);
    toast.success('Attendance rules updated successfully');
  };

  // Format minutes to display
  const formatDuration = (minutes) => {
    if (minutes >= 60) {
      const hours = Math.floor(minutes / 60);
      const mins = minutes % 60;
      return mins > 0 ? `${hours}h ${mins}m` : `${hours} hour${hours > 1 ? 's' : ''}`;
    }
    return `${minutes} mins`;
  };

  // Open approve modal
  const openApproveModal = (item, type) => {
    setSelectedItem(item);
    setApprovalType(type);
    setRemarks('');
    setEnableLOP(false);
    setShowApproveModal(true);
  };

  // Open reject modal
  const openRejectModal = (item, type) => {
    setSelectedItem(item);
    setApprovalType(type);
    setRejectReason('');
    setShowRejectModal(true);
  };

  // Handle approve with remarks
  const handleApprove = () => {
    if (approvalType === 'attendance') {
      onApproveAttendance(selectedItem.attendance_id, 'approve');
    } else if (approvalType === 'permission') {
      onApprovePermission(selectedItem.permission_id, 'approve');
    } else if (approvalType === 'leave') {
      onApproveLeave(selectedItem.leave_id);
    } else if (approvalType === 'wfh') {
      onApproveWfh(selectedItem.wfh_id, remarks);
    }
    setShowApproveModal(false);
    toast.success('Approved successfully');
  };

  // Handle reject with reason
  const handleReject = () => {
    if (!rejectReason) {
      toast.error('Please enter a rejection reason');
      return;
    }
    if (approvalType === 'attendance') {
      onApproveAttendance(selectedItem.attendance_id, 'reject');
    } else if (approvalType === 'permission') {
      onApprovePermission(selectedItem.permission_id, 'reject');
    } else if (approvalType === 'wfh') {
      onRejectWfh(selectedItem.wfh_id, rejectReason);
    } else {
      onRejectLeave(selectedItem.leave_id, rejectReason);
    }
    setShowRejectModal(false);
    toast.success('Rejected');
  };

  // Filter WFH requests
  const filteredWfhRequests = wfhApprovals.filter(req => {
    let match = true;
    if (wfhEmployeeFilter !== 'all') {
      match = match && req.user_id === wfhEmployeeFilter;
    }
    if (wfhDateRange.start) {
      match = match && req.start_date >= wfhDateRange.start;
    }
    if (wfhDateRange.end) {
      match = match && req.end_date <= wfhDateRange.end;
    }
    return match;
  });

  // Get unique employees for filter
  const wfhEmployees = [...new Set(wfhApprovals.map(r => r.user_id))].map(id => {
    const req = wfhApprovals.find(r => r.user_id === id);
    return { id, name: req?.employee_name || 'Unknown' };
  });

  return (
    <div className="space-y-4">
      {/* Sub-tabs: Attendance | Leave | Permission | Remote */}
      <div className="flex gap-2 flex-wrap">
        <Button
          onClick={() => setActiveSubTab('all')}
          className={`${activeSubTab === 'all' ? 'bg-[#0ea5e9] text-white' : `${bgSecondary} ${textSecondary}`}`}
          data-testid="hr-approvals-all-subtab"
        >
          <Layers className="h-4 w-4 mr-2" />
          All ({allPending.length})
        </Button>
        <Button
          onClick={() => setActiveSubTab('attendance')}
          className={`${activeSubTab === 'attendance' ? 'bg-[#6366f1] text-white' : `${bgSecondary} ${textSecondary}`}`}
        >
          <Clock className="h-4 w-4 mr-2" />
          Attendance ({attendanceApprovals.length})
        </Button>
        <Button
          onClick={() => setActiveSubTab('leave')}
          className={`${activeSubTab === 'leave' ? 'bg-[#22c55e] text-white' : `${bgSecondary} ${textSecondary}`}`}
        >
          <Calendar className="h-4 w-4 mr-2" />
          Leave ({leaveApprovals.length})
        </Button>
        <Button
          onClick={() => setActiveSubTab('permission')}
          className={`${activeSubTab === 'permission' ? 'bg-[#f59e0b] text-white' : `${bgSecondary} ${textSecondary}`}`}
        >
          <AlertCircle className="h-4 w-4 mr-2" />
          Permission ({permissionApprovals.length})
        </Button>
        <Button
          onClick={() => setActiveSubTab('remote')}
          className={`${activeSubTab === 'remote' ? 'bg-[#8b5cf6] text-white' : `${bgSecondary} ${textSecondary}`}`}
        >
          <Home className="h-4 w-4 mr-2" />
          Remote ({wfhApprovals.length})
        </Button>
        <Button
          onClick={() => setActiveSubTab('payroll')}
          className={`${activeSubTab === 'payroll' ? 'bg-[#f43f5e] text-white' : `${bgSecondary} ${textSecondary}`}`}
          data-testid="hr-approvals-payroll-subtab"
        >
          <Wallet className="h-4 w-4 mr-2" />
          Payroll
        </Button>
      </div>

      {/* Date Filters (the All list ignores dates, so it's hidden there) */}
      {activeSubTab !== 'all' && (
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex gap-2">
              {['day', 'range', 'month'].map(filter => (
                <Button
                  key={filter}
                  variant={dateFilter === filter ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setDateFilter(filter)}
                  className={dateFilter === filter ? 'bg-[#6366f1] text-white' : ''}
                >
                  {filter.charAt(0).toUpperCase() + filter.slice(1)}
                </Button>
              ))}
            </div>
            
            {dateFilter === 'day' && (
              <Input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className={`w-48 ${bgSecondary} ${borderColor}`}
              />
            )}
            
            {dateFilter === 'range' && (
              <div className="flex items-center gap-2">
                <Input
                  type="date"
                  value={dateRange.start}
                  onChange={(e) => setDateRange({ ...dateRange, start: e.target.value })}
                  className={`w-40 ${bgSecondary} ${borderColor}`}
                />
                <span className={textSecondary}>to</span>
                <Input
                  type="date"
                  value={dateRange.end}
                  onChange={(e) => setDateRange({ ...dateRange, end: e.target.value })}
                  className={`w-40 ${bgSecondary} ${borderColor}`}
                />
              </div>
            )}
            
            {dateFilter === 'month' && (
              <Input
                type="month"
                value={selectedDate.substring(0, 7)}
                onChange={(e) => setSelectedDate(e.target.value + '-01')}
                className={`w-48 ${bgSecondary} ${borderColor}`}
              />
            )}
          </div>
        </CardContent>
      </Card>
      )}

      {/* All pending requests */}
      {activeSubTab === 'all' && (
        <Card className={`${bgCard} border ${borderColor}`} data-testid="hr-approvals-all-list">
          <CardContent className="p-0">
            {allPending.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className={`border-b ${borderColor} ${bgSecondary}`}>
                      {['Type', 'Employee', 'Date', 'Details', 'Reason', 'Action'].map(h => (
                        <th key={h} className={`text-left p-3 ${textSecondary} font-medium`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {allPending.map(({ item, type, key, label, color, date, detail }) => (
                      <tr key={key} className={`border-b last:border-b-0 ${borderColor}`} data-testid={`hr-approvals-all-row-${key}`}>
                        <td className="p-3 whitespace-nowrap">
                          <Badge style={{ backgroundColor: `${color}33`, color }}>{label}</Badge>
                        </td>
                        <td className="p-3">
                          <div className="flex items-center gap-2">
                            <div className="h-8 w-8 shrink-0 rounded-full bg-gradient-to-br from-[#6366f1] to-[#8b5cf6] flex items-center justify-center text-white text-sm font-bold">
                              {item.employee_name?.charAt(0).toUpperCase() || '?'}
                            </div>
                            <p className={`font-medium ${textPrimary}`}>{item.employee_name || 'Unknown'}</p>
                          </div>
                        </td>
                        <td className={`p-3 whitespace-nowrap ${textPrimary}`}>{date}</td>
                        <td className={`p-3 whitespace-nowrap ${textPrimary}`}>{detail}</td>
                        <td className={`p-3 max-w-[260px] truncate ${textSecondary}`} title={item.reason}>{item.reason || '-'}</td>
                        <td className="p-3 whitespace-nowrap">
                          {isViewOnly ? (
                            <Badge className="bg-[#f59e0b]/20 text-[#f59e0b]">View Only</Badge>
                          ) : (
                            <div className="flex gap-2">
                              <Button size="sm" onClick={() => openApproveModal(item, type)} className="bg-[#22c55e] hover:bg-[#16a34a] text-white">Approve</Button>
                              <Button size="sm" variant="outline" onClick={() => openRejectModal(item, type)} className="text-[#ef4444] border-[#ef4444]">Reject</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-8 text-center">
                <CheckCircle className="h-12 w-12 mx-auto mb-3 text-[#22c55e]" />
                <p className={textPrimary}>No pending requests</p>
                <p className={`text-sm ${textSecondary}`}>Attendance, leave, permission and remote requests waiting for approval show here</p>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Attendance Approvals Tab - Enhanced with Rules */}
      {activeSubTab === 'attendance' && (
        <div className="space-y-4">
          {/* Attendance Rules Info - Editable */}
          <Card className={`${bgCard} border border-[#6366f1]/30`}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-5 w-5 text-[#6366f1]" />
                  <p className={`font-medium ${textPrimary}`}>Attendance Approval Rules</p>
                </div>
                {!isViewOnly && (
                  <Button 
                    size="sm" 
                    onClick={() => {
                      setEditingRules({ ...attendanceRules });
                      setShowRulesEditor(true);
                    }}
                    className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                  >
                    <Edit className="h-4 w-4 mr-1" /> Edit Rules
                  </Button>
                )}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                <div className={`p-3 ${bgSecondary} rounded-lg border-l-4 border-blue-500`}>
                  <p className={`text-xs ${textSecondary}`}>Early Login</p>
                  <p className={`font-bold text-blue-400 text-lg`}>{formatDuration(attendanceRules.earlyLogin)}</p>
                  <p className={`text-xs ${textSecondary}`}>before work time</p>
                </div>
                <div className={`p-3 ${bgSecondary} rounded-lg border-l-4 border-orange-500`}>
                  <p className={`text-xs ${textSecondary}`}>Late Login</p>
                  <p className={`font-bold text-orange-400 text-lg`}>{formatDuration(attendanceRules.lateLogin)}</p>
                  <p className={`text-xs ${textSecondary}`}>after start</p>
                </div>
                <div className={`p-3 ${bgSecondary} rounded-lg border-l-4 border-red-500`}>
                  <p className={`text-xs ${textSecondary}`}>Early Logout</p>
                  <p className={`font-bold text-red-400 text-lg`}>{formatDuration(attendanceRules.earlyLogout)}</p>
                  <p className={`text-xs ${textSecondary}`}>before 9 hours</p>
                </div>
                <div className={`p-3 ${bgSecondary} rounded-lg border-l-4 border-green-500`}>
                  <p className={`text-xs ${textSecondary}`}>Late Logout</p>
                  <p className={`font-bold text-green-400 text-lg`}>{formatDuration(attendanceRules.lateLogout)}</p>
                  <p className={`text-xs ${textSecondary}`}>after expected</p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Rules Editor Modal */}
          {showRulesEditor && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <Card className={`${bgCard} border ${borderColor} w-full max-w-lg`}>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className={textPrimary}>Edit Attendance Rules</CardTitle>
                    <Button variant="ghost" size="sm" onClick={() => setShowRulesEditor(false)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  {/* Early Login */}
                  <div className={`p-4 ${bgSecondary} rounded-lg`}>
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <Label className={`${textPrimary} font-medium`}>Early Login</Label>
                        <p className={`text-xs ${textSecondary}`}>Time before official work start</p>
                      </div>
                      <Badge className="bg-blue-500/20 text-blue-400">Before Work</Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        value={editingRules.earlyLogin}
                        onChange={(e) => setEditingRules({ ...editingRules, earlyLogin: parseInt(e.target.value) || 0 })}
                        className={`w-24 ${bgCard} ${borderColor} ${textPrimary}`}
                        min="0"
                      />
                      <span className={textSecondary}>minutes</span>
                      <span className={`text-xs ${textSecondary}`}>= {formatDuration(editingRules.earlyLogin)}</span>
                    </div>
                  </div>

                  {/* Late Login */}
                  <div className={`p-4 ${bgSecondary} rounded-lg`}>
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <Label className={`${textPrimary} font-medium`}>Late Login</Label>
                        <p className={`text-xs ${textSecondary}`}>Grace period after start time</p>
                      </div>
                      <Badge className="bg-orange-500/20 text-orange-400">After Start</Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        value={editingRules.lateLogin}
                        onChange={(e) => setEditingRules({ ...editingRules, lateLogin: parseInt(e.target.value) || 0 })}
                        className={`w-24 ${bgCard} ${borderColor} ${textPrimary}`}
                        min="0"
                      />
                      <span className={textSecondary}>minutes</span>
                      <span className={`text-xs ${textSecondary}`}>= {formatDuration(editingRules.lateLogin)}</span>
                    </div>
                  </div>

                  {/* Early Logout */}
                  <div className={`p-4 ${bgSecondary} rounded-lg`}>
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <Label className={`${textPrimary} font-medium`}>Early Logout</Label>
                        <p className={`text-xs ${textSecondary}`}>Time before completing 9 hours</p>
                      </div>
                      <Badge className="bg-red-500/20 text-red-400">Before 9hrs</Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        value={editingRules.earlyLogout}
                        onChange={(e) => setEditingRules({ ...editingRules, earlyLogout: parseInt(e.target.value) || 0 })}
                        className={`w-24 ${bgCard} ${borderColor} ${textPrimary}`}
                        min="0"
                      />
                      <span className={textSecondary}>minutes</span>
                      <span className={`text-xs ${textSecondary}`}>= {formatDuration(editingRules.earlyLogout)}</span>
                    </div>
                  </div>

                  {/* Late Logout */}
                  <div className={`p-4 ${bgSecondary} rounded-lg`}>
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <Label className={`${textPrimary} font-medium`}>Late Logout</Label>
                        <p className={`text-xs ${textSecondary}`}>Time after expected logout</p>
                      </div>
                      <Badge className="bg-green-500/20 text-green-400">After Expected</Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        value={editingRules.lateLogout}
                        onChange={(e) => setEditingRules({ ...editingRules, lateLogout: parseInt(e.target.value) || 0 })}
                        className={`w-24 ${bgCard} ${borderColor} ${textPrimary}`}
                        min="0"
                      />
                      <span className={textSecondary}>minutes</span>
                      <span className={`text-xs ${textSecondary}`}>= {formatDuration(editingRules.lateLogout)}</span>
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex gap-2 justify-end pt-4">
                    <Button variant="ghost" onClick={() => setShowRulesEditor(false)}>Cancel</Button>
                    <Button onClick={handleSaveRules} className="bg-[#22c55e] hover:bg-[#16a34a] text-white">
                      <CheckCircle className="h-4 w-4 mr-2" /> Save Rules
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {/* Attendance List View Table */}
          <Card className={`${bgCard} border ${borderColor}`}>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className={textPrimary}>Attendance Approvals ({attendanceApprovals.length})</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className={`border-b ${borderColor} ${bgSecondary}`}>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Date</th>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Day</th>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Employee</th>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Type</th>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Time</th>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Difference</th>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Reason</th>
                      <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {attendanceApprovals.length > 0 ? attendanceApprovals.map((item, idx) => {
                      // Calculate day of week
                      const dateObj = new Date(item.date);
                      const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dateObj.getDay()];
                      
                      // Determine type color and badge
                      const getTypeStyle = (type) => {
                        const typeStr = (type || '').toLowerCase();
                        if (typeStr.includes('early_login') || typeStr.includes('early login')) {
                          return { bg: 'bg-blue-500/20', text: 'text-blue-400', label: 'Early Login' };
                        } else if (typeStr.includes('late_login') || typeStr.includes('late login')) {
                          return { bg: 'bg-orange-500/20', text: 'text-orange-400', label: 'Late Login' };
                        } else if (typeStr.includes('early_logout') || typeStr.includes('early logout')) {
                          return { bg: 'bg-red-500/20', text: 'text-red-400', label: 'Early Logout' };
                        } else if (typeStr.includes('late_logout') || typeStr.includes('late logout')) {
                          return { bg: 'bg-green-500/20', text: 'text-green-400', label: 'Late Logout' };
                        }
                        return { bg: 'bg-gray-500/20', text: 'text-gray-400', label: type || 'Other' };
                      };
                      
                      const typeStyle = getTypeStyle(item.type || item.approval_status);
                      
                      // Calculate hours difference
                      const hoursDiff = item.hours_difference || item.difference_hours || 0;
                      const isPositive = hoursDiff >= 0;

                      return (
                        <tr key={idx} className={`border-b ${borderColor} ${isDark ? 'hover:bg-[#27272a]/50' : 'hover:bg-gray-50'}`}>
                          <td className={`p-3 ${textPrimary}`}>{formatDate(item.date)}</td>
                          <td className={`p-3 ${textSecondary}`}>{dayName}</td>
                          <td className="p-3">
                            <div className="flex items-center gap-2">
                              <div className="h-8 w-8 rounded-full bg-gradient-to-br from-[#6366f1] to-[#8b5cf6] flex items-center justify-center text-white text-sm font-bold">
                                {item.employee_name?.charAt(0).toUpperCase()}
                              </div>
                              <div>
                                <p className={`font-medium ${textPrimary}`}>{item.employee_name}</p>
                                {item.work_location && (
                                  <Badge className={`text-xs ${item.work_location === 'home' ? 'bg-purple-500/20 text-purple-400' : 'bg-green-500/20 text-green-400'}`}>
                                    {item.work_location === 'home' ? 'Remote' : 'Office'}
                                  </Badge>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="p-3">
                            <Badge className={`${typeStyle.bg} ${typeStyle.text}`}>{typeStyle.label}</Badge>
                          </td>
                          <td className={`p-3 ${textPrimary}`}>
                            {item.time || item.clock_in || item.clock_out || '-'}
                          </td>
                          <td className="p-3">
                            <span className={`font-bold ${isPositive ? 'text-green-400' : 'text-red-400'}`}>
                              {formatAttendanceDiff(hoursDiff)}
                            </span>
                          </td>
                          <td className={`p-3 ${textSecondary} max-w-[200px] truncate`} title={item.reason}>
                            {item.reason || '-'}
                          </td>
                          <td className="p-3">
                            <Button 
                              size="sm" 
                              onClick={() => openApproveModal(item, 'attendance')}
                              className="bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                              disabled={isViewOnly}
                            >
                              <Eye className="h-4 w-4 mr-1" /> Review
                            </Button>
                          </td>
                        </tr>
                      );
                    }) : (
                      <tr>
                        <td colSpan={8} className="p-8 text-center">
                          <CheckCircle className={`h-12 w-12 mx-auto mb-3 text-[#22c55e]`} />
                          <p className={textPrimary}>No pending attendance approvals</p>
                          <p className={`text-sm ${textSecondary}`}>All attendance requests have been processed</p>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Leave Approvals Tab */}
      {activeSubTab === 'leave' && (
        <div className="space-y-3">
          {/* Monthly Leave Allocation Setup (HR Admin) — also available under Calendar > Work Settings > Leave Days */}
          <LeaveAllocationCard
            canEdit={canEdit}
            bgCard={bgCard}
            bgSecondary={bgSecondary}
            textPrimary={textPrimary}
            textSecondary={textSecondary}
            borderColor={borderColor}
          />

          {/* Filter */}
          <div className="flex gap-2">
            {['all', 'pending', 'approved', 'rejected'].map(f => (
              <Button
                key={f}
                variant={leaveFilter === f ? 'default' : 'outline'}
                size="sm"
                onClick={() => setLeaveFilter(f)}
                className={leaveFilter === f ? 'bg-[#6366f1] text-white' : ''}
              >
                {f.charAt(0).toUpperCase() + f.slice(1)}
              </Button>
            ))}
          </div>

          {/* leaveRequests follows the All/Pending/Approved/Rejected filter and
              already holds every pending leave, so leaveApprovals isn't added in
              (doing so listed each pending leave twice). */}
          {leaveRequests?.length > 0 ? (
            leaveRequests.map((item, idx) => (
              <Card key={idx} className={`${bgCard} border ${borderColor}`}>
                <CardContent className="p-4">
                  <div className="flex justify-between items-start">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <div className="h-10 w-10 rounded-full bg-gradient-to-br from-[#22c55e] to-[#16a34a] flex items-center justify-center text-white font-bold">
                          {item.employee_name?.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <p className={`font-medium ${textPrimary}`}>{item.employee_name}</p>
                          <p className={`text-xs ${textSecondary}`}>{item.employee_email || '-'}</p>
                        </div>
                        <Badge className={`${
                          item.leave_type === 'casual' ? 'bg-blue-500/20 text-blue-400' :
                          item.leave_type === 'sick' ? 'bg-orange-500/20 text-orange-400' :
                          item.leave_type === 'wfh' ? 'bg-purple-500/20 text-purple-400' :
                          'bg-green-500/20 text-green-400'
                        }`}>
                          {item.leave_type?.toUpperCase()}
                        </Badge>
                        <Badge className={`${
                          item.status === 'approved' ? 'bg-green-500/20 text-green-400' :
                          item.status === 'rejected' ? 'bg-red-500/20 text-red-400' :
                          'bg-yellow-500/20 text-yellow-400'
                        }`}>
                          {item.status}
                        </Badge>
                      </div>
                      
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm mb-2">
                        <div>
                          <span className={textSecondary}>From: </span>
                          <span className={textPrimary}>{formatDate(item.from_date || item.start_date)}</span>
                        </div>
                        <div>
                          <span className={textSecondary}>To: </span>
                          <span className={textPrimary}>{formatDate(item.to_date || item.end_date)}</span>
                        </div>
                        <div>
                          <span className={textSecondary}>Days: </span>
                          <span className={`font-medium ${textPrimary}`}>{item.days || '-'}</span>
                        </div>
                        {item.half_day && (
                          <div>
                            <Badge className="bg-blue-500/20 text-blue-400">Half Day</Badge>
                          </div>
                        )}
                      </div>
                      
                      <p className={`text-sm ${textSecondary}`}>
                        <span className="font-medium">Reason:</span> {item.reason}
                      </p>
                      
                      {item.approved_by_name && item.status === 'approved' && (
                        <p className={`text-xs text-[#22c55e] mt-1`}>
                          Approved by: {item.approved_by_name} {item.approved_at && `on ${formatDate(item.approved_at.split('T')[0])}`}
                        </p>
                      )}
                      
                      {item.rejection_reason && item.status === 'rejected' && (
                        <p className={`text-xs text-[#ef4444] mt-1`}>
                          Rejected: {item.rejection_reason}
                        </p>
                      )}
                    </div>
                    {item.status === 'pending' && !isViewOnly && (
                      <div className="flex flex-col gap-2 ml-4">
                        <Button size="sm" onClick={() => openApproveModal(item, 'leave')} className="bg-[#22c55e] hover:bg-[#16a34a]">
                          Approve
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openRejectModal(item, 'leave')} className="text-[#ef4444] border-[#ef4444]">
                          Reject
                        </Button>
                      </div>
                    )}
                    {item.status === 'pending' && isViewOnly && (
                      <Badge className="bg-[#f59e0b]/20 text-[#f59e0b] ml-4">View Only</Badge>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))
          ) : (
            <Card className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-8 text-center">
                <Calendar className={`h-12 w-12 mx-auto mb-3 ${textSecondary}`} />
                <p className={textSecondary}>No leave requests found</p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Permission Approvals Tab */}
      {activeSubTab === 'permission' && (
        <div className="space-y-3">
          {permissionApprovals.length > 0 ? permissionApprovals.map((item, idx) => (
            <Card key={idx} className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-4">
                <div className="flex justify-between items-start">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <div className="h-10 w-10 rounded-full bg-gradient-to-br from-[#6366f1] to-[#4f46e5] flex items-center justify-center text-white font-bold text-sm">
                        {item.employee_name?.charAt(0).toUpperCase() || '?'}
                      </div>
                      <p className={`font-medium ${textPrimary}`}>{item.employee_name}</p>
                      <Badge className="bg-[#6366f1]/20 text-[#6366f1]">{item.hours_requested}h Permission</Badge>
                    </div>
                    <p className={`text-sm ${textSecondary}`}>{item.reason}</p>
                    <p className={`text-xs ${textSecondary} mt-1`}>
                      {formatDate(item.date)} {item.from_time && `| ${item.from_time} - ${item.to_time}`}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {!isViewOnly ? (
                      <>
                        <Button size="sm" onClick={() => openApproveModal(item, 'permission')} className="bg-[#22c55e] hover:bg-[#16a34a]">
                          Approve
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openRejectModal(item, 'permission')} className="text-[#ef4444] border-[#ef4444]">
                          Reject
                        </Button>
                      </>
                    ) : (
                      <Badge className="bg-[#f59e0b]/20 text-[#f59e0b]">View Only</Badge>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          )) : (
            <Card className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-8 text-center">
                <Clock className={`h-12 w-12 mx-auto mb-3 ${textSecondary}`} />
                <p className={textSecondary}>No pending permission requests</p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Remote/WFH Approvals Tab */}
      {activeSubTab === 'remote' && (
        <div className="space-y-4">
          {/* WFH Filters */}
          <Card className={`${bgCard} border ${borderColor}`}>
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <Label className={textSecondary}>Status:</Label>
                  <Select value={wfhFilter} onValueChange={setWfhFilter}>
                    <SelectTrigger className={`w-36 ${bgSecondary} ${borderColor}`}>
                      <SelectValue placeholder="Status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pending">Pending</SelectItem>
                      <SelectItem value="approved">Approved</SelectItem>
                      <SelectItem value="rejected">Rejected</SelectItem>
                      <SelectItem value="all">All</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                
                <div className="flex items-center gap-2">
                  <Label className={textSecondary}>Employee:</Label>
                  <Select value={wfhEmployeeFilter} onValueChange={setWfhEmployeeFilter}>
                    <SelectTrigger className={`w-48 ${bgSecondary} ${borderColor}`}>
                      <SelectValue placeholder="All Employees" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Employees</SelectItem>
                      {wfhEmployees.map(emp => (
                        <SelectItem key={emp.id} value={emp.id}>{emp.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                
                <div className="flex items-center gap-2">
                  <Label className={textSecondary}>Date Range:</Label>
                  <Input
                    type="date"
                    value={wfhDateRange.start}
                    onChange={(e) => setWfhDateRange({ ...wfhDateRange, start: e.target.value })}
                    className={`w-40 ${bgSecondary} ${borderColor}`}
                    placeholder="Start"
                  />
                  <span className={textSecondary}>to</span>
                  <Input
                    type="date"
                    value={wfhDateRange.end}
                    onChange={(e) => setWfhDateRange({ ...wfhDateRange, end: e.target.value })}
                    className={`w-40 ${bgSecondary} ${borderColor}`}
                    placeholder="End"
                  />
                </div>
                
                {(wfhEmployeeFilter !== 'all' || wfhDateRange.start || wfhDateRange.end) && (
                  <Button 
                    variant="ghost" 
                    size="sm"
                    onClick={() => {
                      setWfhEmployeeFilter('all');
                      setWfhDateRange({ start: '', end: '' });
                    }}
                    className="text-[#ef4444]"
                  >
                    <X className="h-4 w-4 mr-1" /> Clear Filters
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          {/* WFH Requests List */}
          <div className="space-y-3">
            {filteredWfhRequests.length > 0 ? filteredWfhRequests.map((item, idx) => (
              <Card key={idx} className={`${bgCard} border ${borderColor}`}>
                <CardContent className="p-4">
                  <div className="flex justify-between items-start">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <p className={`font-medium ${textPrimary}`}>{item.employee_name}</p>
                        <Badge className={
                          item.status === 'pending' ? 'bg-[#f59e0b]/20 text-[#f59e0b]' :
                          item.status === 'approved' ? 'bg-[#22c55e]/20 text-[#22c55e]' :
                          'bg-[#ef4444]/20 text-[#ef4444]'
                        }>
                          {item.status.charAt(0).toUpperCase() + item.status.slice(1)}
                        </Badge>
                        <Badge className="bg-[#8b5cf6]/20 text-[#8b5cf6]">
                          {item.days} {item.days > 1 ? 'Days' : 'Day'} WFH
                        </Badge>
                      </div>
                      
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm mb-2">
                        <div>
                          <span className={textSecondary}>From: </span>
                          <span className={textPrimary}>{formatDate(item.start_date)}</span>
                        </div>
                        <div>
                          <span className={textSecondary}>To: </span>
                          <span className={textPrimary}>{formatDate(item.end_date)}</span>
                        </div>
                        <div>
                          <span className={textSecondary}>Location: </span>
                          <span className={textPrimary}>{item.work_location === 'home' ? 'Home' : 'Other'}</span>
                        </div>
                        {item.contact_number && (
                          <div>
                            <span className={textSecondary}>Contact: </span>
                            <span className={textPrimary}>{item.contact_number}</span>
                          </div>
                        )}
                      </div>
                      
                      <p className={`text-sm ${textSecondary}`}>
                        <span className="font-medium">Reason:</span> {item.reason}
                      </p>
                      
                      {item.work_plan && (
                        <p className={`text-sm ${textSecondary} mt-1`}>
                          <span className="font-medium">Work Plan:</span> {item.work_plan}
                        </p>
                      )}
                      
                      {item.remarks && item.status === 'approved' && (
                        <p className={`text-sm text-[#22c55e] mt-1`}>
                          <span className="font-medium">Approved with remarks:</span> {item.remarks}
                        </p>
                      )}
                      
                      {item.rejection_reason && item.status === 'rejected' && (
                        <p className={`text-sm text-[#ef4444] mt-1`}>
                          <span className="font-medium">Rejection reason:</span> {item.rejection_reason}
                        </p>
                      )}
                      
                      <p className={`text-xs ${textSecondary} mt-2`}>
                        Requested: {formatDate(item.created_at?.split('T')[0])}
                        {item.approved_by_name && ` | Approved by: ${item.approved_by_name}`}
                        {item.rejected_by_name && ` | Rejected by: ${item.rejected_by_name}`}
                      </p>
                    </div>
                    
                    <div className="flex flex-col gap-2 ml-4">
                      <Button 
                        size="sm" 
                        variant="outline"
                        onClick={() => { setSelectedWfhRequest(item); setShowDetailsModal(true); }}
                        className={`${textSecondary}`}
                      >
                        <Eye className="h-4 w-4 mr-1" /> View
                      </Button>
                      
                      {item.status === 'pending' && !isViewOnly && (
                        <>
                          <Button 
                            size="sm" 
                            onClick={() => openApproveModal(item, 'wfh')} 
                            className="bg-[#22c55e] hover:bg-[#16a34a]"
                          >
                            Approve
                          </Button>
                          <Button 
                            size="sm" 
                            variant="outline" 
                            onClick={() => openRejectModal(item, 'wfh')} 
                            className="text-[#ef4444] border-[#ef4444]"
                          >
                            Reject
                          </Button>
                        </>
                      )}
                      {item.status === 'pending' && isViewOnly && (
                        <Badge className="bg-[#f59e0b]/20 text-[#f59e0b]">View Only</Badge>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            )) : (
              <Card className={`${bgCard} border ${borderColor}`}>
                <CardContent className="p-8 text-center">
                  <Home className={`h-12 w-12 mx-auto mb-3 ${textSecondary}`} />
                  <p className={textSecondary}>No WFH requests found</p>
                  <p className={`text-sm ${textSecondary} mt-1`}>
                    {wfhFilter === 'pending' ? 'No pending requests to review' : 'Try adjusting the filters'}
                  </p>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}

      {activeSubTab === 'payroll' && (
        <PayrollApprovalSection
          isDark={isDark}
          bgCard={bgCard}
          bgSecondary={bgSecondary}
          textPrimary={textPrimary}
          textSecondary={textSecondary}
          borderColor={borderColor}
          canEdit={canEdit}
        />
      )}

      {/* WFH Details Modal */}
      {showDetailsModal && selectedWfhRequest && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className={`${bgCard} w-full max-w-2xl max-h-[90vh] overflow-auto`}>
            <CardContent className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className={`text-lg font-semibold ${textPrimary}`}>WFH Request Details</h3>
                <Button variant="ghost" size="sm" onClick={() => setShowDetailsModal(false)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              
              <div className="space-y-4">
                {/* Employee Info */}
                <div className={`p-4 rounded-lg ${bgSecondary}`}>
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-12 h-12 rounded-full bg-[#8b5cf6]/20 flex items-center justify-center">
                      <User className="h-6 w-6 text-[#8b5cf6]" />
                    </div>
                    <div>
                      <p className={`font-medium text-lg ${textPrimary}`}>{selectedWfhRequest.employee_name}</p>
                      <p className={`text-sm ${textSecondary}`}>{selectedWfhRequest.employee_email}</p>
                    </div>
                    <Badge className={
                      selectedWfhRequest.status === 'pending' ? 'bg-[#f59e0b]/20 text-[#f59e0b] ml-auto' :
                      selectedWfhRequest.status === 'approved' ? 'bg-[#22c55e]/20 text-[#22c55e] ml-auto' :
                      'bg-[#ef4444]/20 text-[#ef4444] ml-auto'
                    }>
                      {selectedWfhRequest.status.charAt(0).toUpperCase() + selectedWfhRequest.status.slice(1)}
                    </Badge>
                  </div>
                  
                  {selectedWfhRequest.department && (
                    <p className={`text-sm ${textSecondary}`}>
                      Department: <span className={textPrimary}>{selectedWfhRequest.department}</span>
                    </p>
                  )}
                  {selectedWfhRequest.designation && (
                    <p className={`text-sm ${textSecondary}`}>
                      Designation: <span className={textPrimary}>{selectedWfhRequest.designation}</span>
                    </p>
                  )}
                </div>
                
                {/* Request Details */}
                <div className="grid grid-cols-2 gap-4">
                  <div className={`p-3 rounded-lg ${bgSecondary}`}>
                    <p className={`text-xs ${textSecondary} mb-1`}>Start Date</p>
                    <p className={`font-medium ${textPrimary}`}>{formatDate(selectedWfhRequest.start_date)}</p>
                  </div>
                  <div className={`p-3 rounded-lg ${bgSecondary}`}>
                    <p className={`text-xs ${textSecondary} mb-1`}>End Date</p>
                    <p className={`font-medium ${textPrimary}`}>{formatDate(selectedWfhRequest.end_date)}</p>
                  </div>
                  <div className={`p-3 rounded-lg ${bgSecondary}`}>
                    <p className={`text-xs ${textSecondary} mb-1`}>Total Days</p>
                    <p className={`font-medium ${textPrimary}`}>{selectedWfhRequest.days} {selectedWfhRequest.days > 1 ? 'Days' : 'Day'}</p>
                  </div>
                  <div className={`p-3 rounded-lg ${bgSecondary}`}>
                    <p className={`text-xs ${textSecondary} mb-1`}>Work Location</p>
                    <p className={`font-medium ${textPrimary}`}>{selectedWfhRequest.work_location === 'home' ? 'Home' : 'Other Location'}</p>
                  </div>
                </div>
                
                {selectedWfhRequest.contact_number && (
                  <div className={`p-3 rounded-lg ${bgSecondary}`}>
                    <p className={`text-xs ${textSecondary} mb-1`}>Contact Number</p>
                    <p className={`font-medium ${textPrimary}`}>{selectedWfhRequest.contact_number}</p>
                  </div>
                )}
                
                <div className={`p-3 rounded-lg ${bgSecondary}`}>
                  <p className={`text-xs ${textSecondary} mb-1`}>Reason</p>
                  <p className={textPrimary}>{selectedWfhRequest.reason}</p>
                </div>
                
                {selectedWfhRequest.work_plan && (
                  <div className={`p-3 rounded-lg ${bgSecondary}`}>
                    <p className={`text-xs ${textSecondary} mb-1`}>Work Plan</p>
                    <p className={textPrimary}>{selectedWfhRequest.work_plan}</p>
                  </div>
                )}
                
                {/* Approval/Rejection Info */}
                {selectedWfhRequest.status === 'approved' && (
                  <div className={`p-3 rounded-lg bg-[#22c55e]/10 border border-[#22c55e]/20`}>
                    <p className="text-xs text-[#22c55e] mb-1">Approved</p>
                    <p className={textPrimary}>By: {selectedWfhRequest.approved_by_name}</p>
                    {selectedWfhRequest.remarks && (
                      <p className={`text-sm ${textSecondary} mt-1`}>Remarks: {selectedWfhRequest.remarks}</p>
                    )}
                  </div>
                )}
                
                {selectedWfhRequest.status === 'rejected' && (
                  <div className={`p-3 rounded-lg bg-[#ef4444]/10 border border-[#ef4444]/20`}>
                    <p className="text-xs text-[#ef4444] mb-1">Rejected</p>
                    <p className={textPrimary}>By: {selectedWfhRequest.rejected_by_name}</p>
                    {selectedWfhRequest.rejection_reason && (
                      <p className={`text-sm ${textSecondary} mt-1`}>Reason: {selectedWfhRequest.rejection_reason}</p>
                    )}
                  </div>
                )}
                
                {/* Action Buttons */}
                {selectedWfhRequest.status === 'pending' && (
                  <div className="flex gap-2 justify-end pt-4 border-t border-gray-700">
                    <Button 
                      onClick={() => { setShowDetailsModal(false); openApproveModal(selectedWfhRequest, 'wfh'); }} 
                      className="bg-[#22c55e] hover:bg-[#16a34a]"
                    >
                      <CheckCircle className="h-4 w-4 mr-2" /> Approve
                    </Button>
                    <Button 
                      variant="outline" 
                      onClick={() => { setShowDetailsModal(false); openRejectModal(selectedWfhRequest, 'wfh'); }} 
                      className="text-[#ef4444] border-[#ef4444]"
                    >
                      <X className="h-4 w-4 mr-2" /> Reject
                    </Button>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Approve Modal with Remarks - Enhanced for Attendance Review */}
      {showApproveModal && selectedItem && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className={`${bgCard} w-full max-w-lg`}>
            <CardContent className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className={`text-lg font-semibold ${textPrimary}`}>
                  {approvalType === 'attendance' ? 'Review Attendance Request' : 'Approve Request'}
                </h3>
                <Button variant="ghost" size="sm" onClick={() => setShowApproveModal(false)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              
              {/* Employee Info */}
              <div className={`p-4 rounded-lg ${bgSecondary} mb-4`}>
                <div className="flex items-center gap-3 mb-3">
                  <div className="h-12 w-12 rounded-full bg-gradient-to-br from-[#6366f1] to-[#8b5cf6] flex items-center justify-center text-white font-bold text-lg">
                    {selectedItem.employee_name?.charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <p className={`font-medium text-lg ${textPrimary}`}>{selectedItem.employee_name}</p>
                    <p className={`text-sm ${textSecondary}`}>{selectedItem.employee_email || selectedItem.department || '-'}</p>
                  </div>
                </div>
              </div>

              {/* Summary Details for Attendance */}
              {approvalType === 'attendance' && (
                <div className="space-y-3 mb-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div className={`p-3 rounded-lg ${bgSecondary}`}>
                      <p className={`text-xs ${textSecondary} mb-1`}>Date</p>
                      <p className={`font-medium ${textPrimary}`}>{formatDate(selectedItem.date)}</p>
                    </div>
                    <div className={`p-3 rounded-lg ${bgSecondary}`}>
                      <p className={`text-xs ${textSecondary} mb-1`}>Type</p>
                      {(() => {
                        // Same fallback the table uses — `type` is usually
                        // unset, the real value lives on `approval_status`.
                        // Without it this always fell through to the generic
                        // "Attendance" label instead of e.g. "Early Logout".
                        const rawType = (selectedItem.type || selectedItem.approval_status || '').toLowerCase();
                        const typeMap = {
                          early_login: { bg: 'bg-blue-500/20', text: 'text-blue-400', label: 'Early Login' },
                          late_login: { bg: 'bg-orange-500/20', text: 'text-orange-400', label: 'Late Login' },
                          early_logout: { bg: 'bg-red-500/20', text: 'text-red-400', label: 'Early Logout' },
                          late_logout: { bg: 'bg-green-500/20', text: 'text-green-400', label: 'Late Logout' },
                        };
                        const match = Object.keys(typeMap).find(k => rawType.includes(k));
                        const style = match ? typeMap[match] : { bg: 'bg-gray-500/20', text: 'text-gray-400', label: selectedItem.type || 'Attendance' };
                        return <Badge className={`${style.bg} ${style.text}`}>{style.label}</Badge>;
                      })()}
                    </div>
                    <div className={`p-3 rounded-lg ${bgSecondary}`}>
                      <p className={`text-xs ${textSecondary} mb-1`}>Time</p>
                      <p className={`font-medium ${textPrimary}`}>{selectedItem.time || selectedItem.clock_in || selectedItem.clock_out || '-'}</p>
                    </div>
                    <div className={`p-3 rounded-lg ${bgSecondary}`}>
                      <p className={`text-xs ${textSecondary} mb-1`}>Time Difference</p>
                      {(() => {
                        // Bug fix: this used to check `hours_difference` alone for the
                        // sign/color, but that field is usually unset (the real value
                        // lives on `difference_hours`, same as the table) — so it always
                        // read as "0 >= 0" and showed +/green even on a negative diff,
                        // producing "+-1.9 hrs". Resolve one value and reuse it for both.
                        const diff = selectedItem.hours_difference || selectedItem.difference_hours || 0;
                        const isPositive = diff >= 0;
                        return (
                          <p className={`font-bold ${isPositive ? 'text-green-400' : 'text-red-400'}`}>
                            {formatAttendanceDiff(diff)}
                          </p>
                        );
                      })()}
                    </div>
                  </div>
                  
                  {/* Work Location */}
                  {selectedItem.work_location && (
                    <div className={`p-3 rounded-lg ${bgSecondary}`}>
                      <p className={`text-xs ${textSecondary} mb-1`}>Work Location</p>
                      <Badge className={selectedItem.work_location === 'home' ? 'bg-purple-500/20 text-purple-400' : 'bg-green-500/20 text-green-400'}>
                        {selectedItem.work_location === 'home' ? 'Work From Home' : 'Office'}
                      </Badge>
                    </div>
                  )}
                  
                  {/* Employee's Reason */}
                  <div className={`p-3 rounded-lg ${bgSecondary}`}>
                    <p className={`text-xs ${textSecondary} mb-1`}>Employee's Reason</p>
                    <p className={textPrimary}>{selectedItem.reason || 'No reason provided'}</p>
                  </div>
                </div>
              )}

              {/* Non-attendance request summary */}
              {approvalType !== 'attendance' && (
                <div className={`p-3 rounded-lg ${bgSecondary} mb-4`}>
                  <p className={`text-sm ${textSecondary}`}>
                    {approvalType === 'leave' ? `${selectedItem.leave_type} Leave` : 
                     approvalType === 'permission' ? `${selectedItem.hours_requested}h Permission` :
                     approvalType === 'wfh' ? `${selectedItem.days} Days WFH` :
                     selectedItem.type}
                  </p>
                </div>
              )}

              <div className="space-y-4">
                <div>
                  <Label className={textPrimary}>HR Remarks</Label>
                  <textarea
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    rows={3}
                    placeholder="Add remarks for the employee..."
                    className={`w-full mt-1 px-3 py-2 rounded-md ${bgSecondary} border ${borderColor} ${textPrimary}`}
                  />
                </div>
                
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    id="enableLOP"
                    checked={enableLOP}
                    onChange={(e) => setEnableLOP(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  <Label htmlFor="enableLOP" className={`${textPrimary} cursor-pointer`}>
                    Enable LOP Deduction (Loss of Pay)
                  </Label>
                </div>
              </div>

              <div className="flex gap-2 justify-end mt-6">
                <Button variant="ghost" onClick={() => setShowApproveModal(false)}>Cancel</Button>
                <Button 
                  variant="outline" 
                  onClick={() => { setShowApproveModal(false); openRejectModal(selectedItem, approvalType); }} 
                  className="text-[#ef4444] border-[#ef4444]"
                >
                  <XCircle className="h-4 w-4 mr-2" />
                  Reject
                </Button>
                <Button onClick={handleApprove} className="bg-[#22c55e] hover:bg-[#16a34a]">
                  <CheckCircle className="h-4 w-4 mr-2" />
                  Approve
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Reject Modal with Reason */}
      {showRejectModal && selectedItem && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className={`${bgCard} w-full max-w-md`}>
            <CardContent className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className={`text-lg font-semibold ${textPrimary}`}>Reject Request</h3>
                <Button variant="ghost" size="sm" onClick={() => setShowRejectModal(false)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              
              <div className={`p-3 rounded-lg ${bgSecondary} mb-4`}>
                <p className={`font-medium ${textPrimary}`}>{selectedItem.employee_name}</p>
                <p className={`text-sm ${textSecondary}`}>
                  {approvalType === 'leave' ? `${selectedItem.leave_type} Leave` : 
                   approvalType === 'permission' ? `${selectedItem.hours_requested}h Permission` :
                   selectedItem.type}
                </p>
              </div>

              <div>
                <Label className={textPrimary}>Rejection Reason *</Label>
                <textarea
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  rows={3}
                  placeholder="Enter reason for rejection..."
                  className={`w-full mt-1 px-3 py-2 rounded-md ${bgSecondary} border ${borderColor} ${textPrimary}`}
                  required
                />
              </div>

              <div className="flex gap-2 justify-end mt-6">
                <Button variant="ghost" onClick={() => setShowRejectModal(false)}>Cancel</Button>
                <Button onClick={handleReject} className="bg-[#ef4444] hover:bg-[#dc2626]">
                  <XCircle className="h-4 w-4 mr-2" />
                  Reject
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// ============ Payroll Approval Section (inside HR Admin > Approvals) ============
// Surfaces the same monthly payroll batches as Operations > Approvals > HR —
// added here too because the CEO naturally looks for payroll approvals inside
// HR Admin's own Approvals tab rather than hunting through the Operations
// module's separate PM/Operations/HR sub-buckets.
function PayrollApprovalSection({ isDark, bgCard, bgSecondary, textPrimary, textSecondary, borderColor, canEdit }) {
  const API = process.env.REACT_APP_BACKEND_URL;
  const token = localStorage.getItem('session_token');
  const headers = { Authorization: `Bearer ${token}` };
  const isViewOnly = !canEdit;

  const [payrollApprovals, setPayrollApprovals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectRemarks, setRejectRemarks] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${API}/api/payroll/approvals`, { headers });
      setPayrollApprovals(res.data || []);
    } catch (e) {
      setPayrollApprovals([]);
    } finally {
      setLoading(false);
    }
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);

  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const batches = (() => {
    const byPeriod = new Map();
    for (const p of payrollApprovals) {
      const key = `${p.year}-${p.month}`;
      if (!byPeriod.has(key)) {
        byPeriod.set(key, {
          month: p.month, year: p.year,
          period: `${months[(p.month || 1) - 1]} ${p.year}`,
          count: 0, totalNet: 0, employees: [],
        });
      }
      const b = byPeriod.get(key);
      b.count += 1;
      b.totalNet += Number(p.net_salary || 0);
      b.employees.push(p.employee_name || '—');
    }
    return Array.from(byPeriod.values()).sort((a, b) => (b.year - a.year) || (b.month - a.month));
  })();

  const approveBatch = async (batch) => {
    setBusy(true);
    try {
      await axios.put(`${API}/api/payroll/payslips/bulk-approve`, {}, { params: { month: batch.month, year: batch.year }, headers });
      toast.success(`${batch.period} payroll approved & generated for ${batch.count} employee${batch.count === 1 ? '' : 's'}`);
      load();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to approve payroll');
    } finally {
      setBusy(false);
    }
  };

  const rejectBatch = async () => {
    if (!rejectTarget) return;
    setBusy(true);
    try {
      await axios.put(`${API}/api/payroll/payslips/bulk-reject`, { review_text: rejectRemarks.trim() }, { params: { month: rejectTarget.month, year: rejectTarget.year }, headers });
      toast.success(`${rejectTarget.period} payroll sent back to HR`);
      setRejectTarget(null);
      setRejectRemarks('');
      load();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to reject payroll');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="hr-approvals-payroll-section">
      {loading ? (
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-8 text-center">
            <Loader2 className={`h-6 w-6 mx-auto mb-2 animate-spin ${textSecondary}`} />
            <p className={textSecondary}>Loading payroll approvals…</p>
          </CardContent>
        </Card>
      ) : batches.length === 0 ? (
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-8 text-center">
            <Wallet className={`h-12 w-12 mx-auto mb-3 ${textSecondary}`} />
            <p className={textSecondary}>No payroll batches awaiting approval</p>
            <p className={`text-sm ${textSecondary} mt-1`}>Once HR sends a month's payroll for approval, it shows up here.</p>
          </CardContent>
        </Card>
      ) : (
        batches.map((batch) => (
          <Card key={`${batch.year}-${batch.month}`} className={`${bgCard} border ${borderColor}`} data-testid={`hr-payroll-batch-${batch.year}-${batch.month}`}>
            <CardContent className="p-4">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div className="flex-1 min-w-[260px]">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className={`font-semibold ${textPrimary}`}>{batch.period}</h4>
                    <Badge className="bg-[#6366f1]/20 text-[#6366f1] text-[10px]">
                      {batch.count} employee{batch.count === 1 ? '' : 's'}
                    </Badge>
                    <Badge className="bg-[#10b981]/15 text-[#10b981] text-[10px]">
                      Total Net ₹{batch.totalNet.toLocaleString('en-IN')}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1 mt-3">
                    {batch.employees.map((name, i) => (
                      <span key={`${name}-${i}`} className={`text-[10px] px-2 py-0.5 rounded-full ${bgSecondary} ${textSecondary}`}>
                        {name}
                      </span>
                    ))}
                  </div>
                </div>
                {!isViewOnly && (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Button
                      size="sm"
                      onClick={() => approveBatch(batch)}
                      disabled={busy}
                      className="bg-[#10b981] hover:bg-[#059669] text-white"
                      data-testid={`hr-payroll-approve-${batch.year}-${batch.month}`}
                    >
                      <Check className="h-3 w-3 mr-1" /> Approve Month & Generate
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => { setRejectTarget(batch); setRejectRemarks(''); }}
                      disabled={busy}
                      className="border-[#ef4444] text-[#ef4444] hover:bg-[#ef4444]/10"
                      data-testid={`hr-payroll-reject-${batch.year}-${batch.month}`}
                    >
                      <X className="h-3 w-3 mr-1" /> Reject
                    </Button>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        ))
      )}

      {rejectTarget && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[70]" onClick={() => !busy && setRejectTarget(null)}>
          <div className={`${bgCard} border ${borderColor} rounded-xl w-full max-w-md mx-4`} onClick={(e) => e.stopPropagation()}>
            <div className={`p-5 border-b ${borderColor} flex items-center justify-between`}>
              <h3 className={`text-base font-semibold ${textPrimary} flex items-center gap-2`}>
                <AlertCircle className="h-4 w-4 text-[#ef4444]" /> Reject Payroll
              </h3>
              <button onClick={() => !busy && setRejectTarget(null)} className={textSecondary}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className={`text-sm ${textSecondary}`}>
                {rejectTarget.period} · {rejectTarget.count} employee{rejectTarget.count === 1 ? '' : 's'} · Total Net ₹{Number(rejectTarget.totalNet || 0).toLocaleString('en-IN')}
              </p>
              <textarea
                value={rejectRemarks}
                onChange={(e) => setRejectRemarks(e.target.value)}
                rows={4}
                placeholder="Reason for rejection (sent back to HR as draft for the whole month)…"
                className={`w-full px-3 py-2 rounded-lg border ${borderColor} ${bgSecondary} ${textPrimary} text-sm`}
                data-testid="hr-payroll-reject-remarks"
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setRejectTarget(null)} disabled={busy} className={textSecondary}>
                  Cancel
                </Button>
                <Button
                  onClick={rejectBatch}
                  disabled={busy || !rejectRemarks.trim()}
                  className="bg-[#ef4444] hover:bg-[#dc2626] text-white"
                  data-testid="hr-payroll-reject-confirm"
                >
                  <X className="h-3 w-3 mr-1" /> Reject Month
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============ Lunch Hours (Calendar > Work Settings > Lunch Hours) ============
// The designated office lunch window can change on a known future date
// (e.g. "from 1 Oct, lunch is 1:15-2:00 PM"). Saving adds a new effective-dated
// entry instead of overwriting the current one, so the change history is kept.
// This is informational/display only — employees can still take their actual
// break whenever during the day.
function LunchHoursPanel({ canEdit = true, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showHistory, setShowHistory] = useState(false);
  const [form, setForm] = useState({ lunch_start_time: '13:00', lunch_end_time: '13:45', effective_from: '' });
  const [saving, setSaving] = useState(false);

  const formatDate = (dateStr) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const formatTime12h = (hhmm) => {
    if (!hhmm) return '-';
    const [h, m] = hhmm.split(':').map(Number);
    const period = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${period}`;
  };

  const load = useCallback(async () => {
    const token = localStorage.getItem('session_token');
    try {
      const res = await axios.get(`${API}/api/hr/admin/lunch-schedule`, { headers: { Authorization: `Bearer ${token}` } });
      setEntries(res.data || []);
    } catch (e) {
      toast.error('Failed to load lunch schedule');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const todayStr = new Date().toISOString().split('T')[0];
  const activeEntry = entries
    .filter(e => e.effective_from <= todayStr)
    .sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0];
  const upcomingEntries = entries
    .filter(e => e.effective_from > todayStr)
    .sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1));

  const handleSave = async () => {
    if (!form.lunch_start_time || !form.lunch_end_time || !form.effective_from) {
      toast.error('Set start time, end time, and an effective date');
      return;
    }
    const token = localStorage.getItem('session_token');
    setSaving(true);
    try {
      await axios.post(`${API}/api/hr/admin/lunch-schedule`, form, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('Lunch time saved');
      setForm(prev => ({ ...prev, effective_from: '' }));
      load();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to save lunch time');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (scheduleId) => {
    const token = localStorage.getItem('session_token');
    try {
      await axios.delete(`${API}/api/hr/admin/lunch-schedule/${scheduleId}`, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('Removed');
      load();
    } catch (e) {
      toast.error('Failed to remove');
    }
  };

  if (loading) {
    return (
      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-6 flex justify-center"><Loader2 className="h-5 w-5 animate-spin" /></CardContent>
      </Card>
    );
  }

  return (
    <Card className={`${bgCard} border ${borderColor}`}>
      <CardContent className="p-6 space-y-4">
        <div>
          <h3 className={`text-lg font-semibold ${textPrimary}`}>Lunch Hours</h3>
          <p className={`text-xs ${textSecondary} mt-1`}>
            The designated office lunch time. Employees can still take their break at any time during the day — this is just what's shown as the official lunch time.
          </p>
        </div>

        <div className={`p-4 rounded-lg ${bgSecondary}`}>
          {activeEntry ? (
            <>
              <p className={`text-xs ${textSecondary} uppercase tracking-wide mb-1`}>Current Lunch Time</p>
              <p className="text-2xl font-bold text-[#f59e0b]">
                {formatTime12h(activeEntry.lunch_start_time)} – {formatTime12h(activeEntry.lunch_end_time)}
              </p>
              <p className={`text-xs ${textSecondary} mt-1`}>Effective from {formatDate(activeEntry.effective_from)}</p>
            </>
          ) : (
            <p className={`text-sm ${textSecondary}`}>No lunch time configured yet.</p>
          )}
        </div>

        {upcomingEntries.length > 0 && (
          <div className={`p-3 rounded-lg border ${borderColor} text-sm`}>
            <p className={`${textSecondary} text-xs uppercase tracking-wide mb-1`}>Upcoming change</p>
            <p className={textPrimary}>
              From {formatDate(upcomingEntries[0].effective_from)}: {formatTime12h(upcomingEntries[0].lunch_start_time)} – {formatTime12h(upcomingEntries[0].lunch_end_time)}
            </p>
          </div>
        )}

        {canEdit && (
          <div className={`grid grid-cols-1 md:grid-cols-4 gap-3 items-end pt-3 border-t ${borderColor}`}>
            <div>
              <Label className={`${textPrimary} text-xs`}>Lunch Start Time</Label>
              <Input
                type="time"
                value={form.lunch_start_time}
                onChange={(e) => setForm(prev => ({ ...prev, lunch_start_time: e.target.value }))}
                className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              />
            </div>
            <div>
              <Label className={`${textPrimary} text-xs`}>Lunch End Time</Label>
              <Input
                type="time"
                value={form.lunch_end_time}
                onChange={(e) => setForm(prev => ({ ...prev, lunch_end_time: e.target.value }))}
                className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              />
            </div>
            <div>
              <Label className={`${textPrimary} text-xs`}>Effective From</Label>
              <Input
                type="date"
                value={form.effective_from}
                onChange={(e) => setForm(prev => ({ ...prev, effective_from: e.target.value }))}
                className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
                data-testid="lunch-effective-from"
              />
            </div>
            <Button onClick={handleSave} disabled={saving} className="bg-[#f59e0b] hover:bg-[#d97706] text-white" data-testid="lunch-save-btn">
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowHistory(v => !v)}
          className={`flex items-center gap-1 text-xs ${textSecondary} hover:${textPrimary}`}
          data-testid="lunch-history-toggle"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showHistory ? 'rotate-180' : ''}`} />
          {showHistory ? 'Hide' : 'Show'} schedule history ({entries.length})
        </button>

        {showHistory && (
          <div className="space-y-2">
            {entries.length === 0 && <p className={`text-sm ${textSecondary}`}>No entries yet.</p>}
            {entries.map(e => (
              <div key={e.schedule_id} className={`flex items-center justify-between p-2 rounded ${bgSecondary} text-sm`}>
                <div>
                  <span className={textPrimary}>{formatTime12h(e.lunch_start_time)} – {formatTime12h(e.lunch_end_time)}</span>
                  <span className={`${textSecondary} ml-2 text-xs`}>from {formatDate(e.effective_from)}</span>
                  {activeEntry?.schedule_id === e.schedule_id && (
                    <Badge className="ml-2 bg-[#22c55e]/20 text-[#22c55e] text-[10px]">Active</Badge>
                  )}
                </div>
                {canEdit && (
                  <button onClick={() => handleDelete(e.schedule_id)} className="text-[#ef4444] hover:opacity-70">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ============ Monthly Leave Allocation (shared: Approvals > Leave, and Calendar > Work Settings > Leave Days) ============
function LeaveAllocationCard({ canEdit = true, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [alloc, setAlloc] = useState({ monthly_casual_leave: 2, monthly_sick_leave: 2 });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('session_token');
    axios.get(`${API}/api/hr/admin/calendar/${year}/${month}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then(res => {
      setAlloc({
        monthly_casual_leave: res.data?.monthly_casual_leave ?? 2,
        monthly_sick_leave: res.data?.monthly_sick_leave ?? 2,
      });
    }).catch(() => { /* defaults */ });
  }, [month, year]);

  const handleSave = async () => {
    const token = localStorage.getItem('session_token');
    setSaving(true);
    try {
      let existing = {};
      try {
        const cur = await axios.get(`${API}/api/hr/admin/calendar/${year}/${month}`, { headers: { Authorization: `Bearer ${token}` } });
        existing = cur.data || {};
      } catch { /* ignore */ }
      const payload = {
        holidays: existing.holidays || [],
        working_days: existing.working_days || 22,
        special_working_days: existing.special_working_days || [],
        monthly_casual_leave: Number(alloc.monthly_casual_leave) || 0,
        monthly_sick_leave: Number(alloc.monthly_sick_leave) || 0,
      };
      await axios.put(`${API}/api/hr/admin/calendar/${year}/${month}`, payload, {
        headers: { Authorization: `Bearer ${token}` },
      });
      toast.success('Leave allocation saved for the month');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to save allocation');
    } finally {
      setSaving(false);
    }
  };

  if (!canEdit) return null;

  return (
    <Card className={`${bgCard} border ${borderColor}`} data-testid="leave-allocation-setup">
      <CardContent className="p-4">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-3">
          <div>
            <h3 className={`text-sm font-semibold ${textPrimary}`}>Monthly Leave Allocation</h3>
            <p className={`text-xs ${textSecondary}`}>Set how many casual & sick leaves employees get for the selected month</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={month}
              onChange={(e) => setMonth(Number(e.target.value))}
              className={`h-9 px-2 rounded border ${borderColor} ${bgSecondary} ${textPrimary} text-sm`}
              data-testid="leave-alloc-month"
            >
              {['January','February','March','April','May','June','July','August','September','October','November','December'].map((m, i) => (
                <option key={i} value={i + 1}>{m}</option>
              ))}
            </select>
            <select
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className={`h-9 px-2 rounded border ${borderColor} ${bgSecondary} ${textPrimary} text-sm`}
              data-testid="leave-alloc-year"
            >
              {[now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <Label className={`${textPrimary} text-xs`}>Casual Leave / month</Label>
            <Input
              type="number"
              min="0"
              value={alloc.monthly_casual_leave}
              onChange={(e) => setAlloc(prev => ({ ...prev, monthly_casual_leave: e.target.value }))}
              className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              data-testid="leave-alloc-casual"
            />
          </div>
          <div>
            <Label className={`${textPrimary} text-xs`}>Sick Leave / month</Label>
            <Input
              type="number"
              min="0"
              value={alloc.monthly_sick_leave}
              onChange={(e) => setAlloc(prev => ({ ...prev, monthly_sick_leave: e.target.value }))}
              className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              data-testid="leave-alloc-sick"
            />
          </div>
          <div className="flex items-end">
            <Button
              onClick={handleSave}
              disabled={saving}
              className="w-full bg-[#10b981] hover:bg-[#059669] text-white"
              data-testid="leave-alloc-save"
            >
              {saving ? 'Saving…' : 'Save allocation'}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ============ Team Calendar (Calendar View > Team Calendar) ============
// Pick any employee and see their month at a glance (Present/Absent/Leave),
// with HR Admins able to manually mark a day Present or Absent — e.g. to
// backfill a day someone forgot to clock in/out, or correct a mistake.
// View is open to anyone in this HR Admin section; the edit action is
// gated both here (canEdit) and, authoritatively, on the backend.
function TeamCalendarPanel({ canEdit = true, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [employees, setEmployees] = useState([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [calendarData, setCalendarData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [editDate, setEditDate] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('session_token');
    axios.get(`${API}/api/hr/admin/employees`, { headers: { Authorization: `Bearer ${token}` } })
      .then(res => {
        const list = Array.isArray(res.data) ? res.data : [];
        setEmployees(list);
        setSelectedUserId(prev => prev || list[0]?.user_id || '');
      })
      .catch(() => toast.error('Failed to load employees'));
  }, []);

  const loadCalendar = useCallback(async () => {
    if (!selectedUserId) return;
    setLoading(true);
    const token = localStorage.getItem('session_token');
    try {
      const res = await axios.get(`${API}/api/hr/attendance/calendar/${year}/${month}`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { user_id: selectedUserId },
      });
      setCalendarData(res.data);
    } catch (e) {
      toast.error('Failed to load calendar');
    } finally {
      setLoading(false);
    }
  }, [selectedUserId, year, month]);

  useEffect(() => { loadCalendar(); }, [loadCalendar]);

  const daysInMonth = new Date(year, month, 0).getDate();
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  const todayStr = new Date().toISOString().split('T')[0];

  const cellInfo = (day) => {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const entry = calendarData?.calendar_data?.[dateStr];
    const onLeave = (calendarData?.leaves || []).some(l => dateStr >= l.start_date && dateStr <= l.end_date);
    return { dateStr, entry, onLeave };
  };

  const handleSetStatus = async (status) => {
    if (!editDate || !selectedUserId) return;
    setSaving(true);
    const token = localStorage.getItem('session_token');
    try {
      await axios.put(`${API}/api/hr/admin/attendance/${selectedUserId}/${editDate}`, { status }, {
        headers: { Authorization: `Bearer ${token}` },
      });
      toast.success(`Marked ${status === 'present' ? 'Present' : 'Absent'}`);
      setEditDate(null);
      loadCalendar();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to update attendance');
    } finally {
      setSaving(false);
    }
  };

  const selectedEmployee = employees.find(e => e.user_id === selectedUserId);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <Select value={selectedUserId} onValueChange={setSelectedUserId}>
          <SelectTrigger className={`w-64 ${bgSecondary} border ${borderColor} ${textPrimary}`} data-testid="team-cal-employee-select">
            <SelectValue placeholder="Select an employee" />
          </SelectTrigger>
          <SelectContent>
            {employees.map(e => (
              <SelectItem key={e.user_id} value={e.user_id}>{e.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <select
          value={month}
          onChange={(e) => setMonth(parseInt(e.target.value))}
          className={`px-3 py-2 rounded-md ${bgSecondary} border ${borderColor} ${textPrimary}`}
        >
          {Array.from({ length: 12 }, (_, i) => (
            <option key={i} value={i + 1}>{new Date(2000, i).toLocaleString('default', { month: 'long' })}</option>
          ))}
        </select>
        <Input
          type="number"
          value={year}
          onChange={(e) => setYear(parseInt(e.target.value))}
          className={`w-24 ${bgSecondary} ${borderColor}`}
          min="2020"
          max="2030"
        />
        <div className={`text-sm ${textSecondary} flex items-center gap-4`}>
          <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[#22c55e]/30"></span> Present</span>
          <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[#ef4444]/30"></span> Absent</span>
          <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[#f59e0b]/30"></span> Leave</span>
        </div>
      </div>

      <Card className={`${bgCard} border ${borderColor}`}>
        <CardContent className="p-4">
          {loading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin" /></div>
          ) : !selectedUserId ? (
            <p className={`text-sm ${textSecondary} text-center py-10`}>No employees found.</p>
          ) : (
            <>
              <div className="grid grid-cols-7 gap-1">
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
                  <div key={d} className={`text-center font-medium py-2 text-sm ${textSecondary}`}>{d}</div>
                ))}
                {Array.from({ length: firstWeekday }).map((_, i) => <div key={`pad-${i}`} />)}
                {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(day => {
                  const { dateStr, entry, onLeave } = cellInfo(day);
                  const status = onLeave ? 'leave' : entry?.status;
                  const bg =
                    status === 'present' ? 'bg-[#22c55e]/20 hover:bg-[#22c55e]/30' :
                    status === 'absent' ? 'bg-[#ef4444]/20 hover:bg-[#ef4444]/30' :
                    status === 'leave' ? 'bg-[#f59e0b]/20 hover:bg-[#f59e0b]/30' :
                    `${bgSecondary}`;
                  return (
                    <div
                      key={day}
                      onClick={() => canEdit && setEditDate(dateStr)}
                      data-testid={`team-cal-day-${dateStr}`}
                      className={`p-2 min-h-[64px] rounded text-center transition-colors ${bg} ${canEdit ? 'cursor-pointer' : ''} ${dateStr === todayStr ? 'ring-2 ring-[#6366f1]' : ''}`}
                    >
                      <div className={`text-sm font-medium ${textPrimary}`}>{day}</div>
                      {status && (
                        <div className={`text-[10px] mt-1 capitalize ${
                          status === 'present' ? 'text-[#22c55e]' : status === 'absent' ? 'text-[#ef4444]' : 'text-[#f59e0b]'
                        }`}>
                          {status}
                        </div>
                      )}
                      {status === 'present' && entry?.total_hours > 0 && (
                        <div className={`text-[9px] ${textSecondary}`}>{entry.total_hours.toFixed(1)}h</div>
                      )}
                    </div>
                  );
                })}
              </div>
              {canEdit && (
                <div className={`mt-4 p-3 rounded ${bgSecondary} text-sm ${textSecondary}`}>
                  <strong>Tip:</strong> Click any day to manually mark it Present or Absent for {selectedEmployee?.name || 'this employee'}.
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!editDate} onOpenChange={(o) => !o && setEditDate(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark Attendance</DialogTitle>
          </DialogHeader>
          <p className={`text-sm ${textSecondary}`}>
            {selectedEmployee?.name} — {editDate}
          </p>
          <div className="flex gap-2 pt-2">
            <Button onClick={() => handleSetStatus('present')} disabled={saving} className="flex-1 bg-[#22c55e] hover:bg-[#16a34a] text-white">
              Mark Present
            </Button>
            <Button onClick={() => handleSetStatus('absent')} disabled={saving} className="flex-1 bg-[#ef4444] hover:bg-[#dc2626] text-white">
              Mark Absent
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ============ Project Wise Tab — hours & cost per project, Operations-style filter bar ============
function ProjectWiseTab({ headers, bgCard, bgSecondary, textPrimary, textSecondary, borderColor, isDark }) {
  const [period, setPeriod] = useState('today');
  const [departments, setDepartments] = useState([]); // canonical list: [{dept_key, label}]
  const [hoursData, setHoursData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deptFilter, setDeptFilter] = useState('all');
  const [expandedProject, setExpandedProject] = useState(null); // `${dept_key}::${project_name}`

  useEffect(() => {
    axios.get(`${API}/api/department-categories`, { headers })
      .then((res) => setDepartments(res.data || []))
      .catch(() => setDepartments([]));
  }, [headers]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    axios.get(`${API}/api/hr/admin/project-hours?period=${period}`, { headers })
      .then((res) => { if (!cancelled) setHoursData(res.data); })
      .catch(() => { if (!cancelled) toast.error('Failed to load project hours'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [period, headers]);

  const deptLabel = useMemo(() => {
    const map = {};
    departments.forEach((d) => { map[d.dept_key] = d.label; });
    return map;
  }, [departments]);

  // Flatten department -> projects into one list, department tag kept on
  // each row, mirroring how Operations' Projects table shows one row per
  // project with a Department badge rather than grouping by department.
  const allProjectRows = useMemo(() => {
    const rows = [];
    (hoursData?.departments || []).forEach((d) => {
      d.projects.forEach((p) => rows.push({ ...p, dept_key: d.dept_key }));
    });
    return rows.sort((a, b) => b.hours - a.hours);
  }, [hoursData]);

  const filteredProjectRows = deptFilter === 'all'
    ? allProjectRows
    : allProjectRows.filter((p) => p.dept_key === deptFilter);

  // Department filter pills (Operations-style "All (34) | Website (16) | …")
  // — every canonical department, count = its projects with tracked hours
  // this period, plus any dept_key on a task that isn't in the canonical list.
  const deptPills = useMemo(() => {
    const counts = {};
    allProjectRows.forEach((p) => { counts[p.dept_key] = (counts[p.dept_key] || 0) + 1; });
    const known = new Set(departments.map((d) => d.dept_key));
    const pills = departments.map((d) => ({ dept_key: d.dept_key, label: d.label, count: counts[d.dept_key] || 0 }));
    Object.keys(counts).forEach((key) => {
      if (!known.has(key)) {
        pills.push({ dept_key: key, label: key === 'unassigned' ? 'Unassigned' : key, count: counts[key] });
      }
    });
    return pills;
  }, [departments, allProjectRows]);

  const periodLabel = { today: 'Today', yesterday: 'Yesterday', week: 'This Week' };
  const fmtMoney = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className={`text-lg font-semibold ${textPrimary}`}>Project Wise — Hours & Cost</h2>
        <div className="flex gap-2">
          {['today', 'yesterday', 'week'].map((p) => (
            <Button
              key={p}
              size="sm"
              onClick={() => setPeriod(p)}
              className={period === p ? 'bg-[#6366f1] text-white' : `${bgSecondary} ${textSecondary} hover:opacity-80`}
              data-testid={`project-wise-period-${p}`}
            >
              {periodLabel[p]}
            </Button>
          ))}
        </div>
      </div>

      {/* Summary — mirrors the totals strip on Operations' Projects page */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 flex items-center justify-between">
            <span className={`text-sm ${textSecondary}`}>Total tracked hours — {periodLabel[period]}</span>
            <span className="text-2xl font-bold text-[#6366f1]" data-testid="project-wise-grand-total">
              {loading ? '—' : `${hoursData?.grand_total_hours ?? 0}h`}
            </span>
          </CardContent>
        </Card>
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-4 flex items-center justify-between">
            <span className={`text-sm ${textSecondary}`}>Total cost — {periodLabel[period]}</span>
            <span className="text-2xl font-bold text-[#10b981]" data-testid="project-wise-grand-cost">
              {loading ? '—' : fmtMoney(hoursData?.grand_total_cost)}
            </span>
          </CardContent>
        </Card>
      </div>

      {/* Department filter pills */}
      <div className="flex gap-2 overflow-x-auto pb-2">
        <Button
          size="sm"
          onClick={() => setDeptFilter('all')}
          className={deptFilter === 'all' ? 'bg-[#6366f1] text-white' : `${bgSecondary} ${textSecondary}`}
          data-testid="project-wise-dept-pill-all"
        >
          All ({allProjectRows.length})
        </Button>
        {deptPills.map((d) => (
          <Button
            key={d.dept_key}
            size="sm"
            onClick={() => setDeptFilter(d.dept_key)}
            className={deptFilter === d.dept_key ? 'bg-[#6366f1] text-white' : `${bgSecondary} ${textSecondary}`}
            data-testid={`project-wise-dept-pill-${d.dept_key}`}
          >
            {d.label} ({d.count})
          </Button>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : (
        <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className={`border-b ${borderColor}`}>
                    <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Project</th>
                    <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Department</th>
                    <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>People</th>
                    <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Hours</th>
                    <th className={`text-left p-3 ${textSecondary} text-sm font-medium`}>Cost</th>
                    <th className="p-3 w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProjectRows.map((p) => {
                    const rowKey = `${p.dept_key}::${p.project_name}`;
                    const isOpen = expandedProject === rowKey;
                    return (
                      <React.Fragment key={rowKey}>
                        <tr
                          className={`border-b ${borderColor} hover:${bgSecondary} cursor-pointer`}
                          onClick={() => setExpandedProject(isOpen ? null : rowKey)}
                          data-testid={`project-wise-row-${rowKey}`}
                        >
                          <td className={`p-3 font-medium ${textPrimary}`}>{p.project_name}</td>
                          <td className={`p-3 ${textSecondary}`}>{deptLabel[p.dept_key] || p.dept_key}</td>
                          <td className={`p-3 ${textSecondary}`}>{p.headcount}</td>
                          <td className="p-3 font-medium text-[#6366f1]">{p.hours}h</td>
                          <td className="p-3 font-medium text-[#10b981]">{fmtMoney(p.total_cost)}</td>
                          <td className="p-3 text-center">
                            {isOpen ? <ChevronDown className="h-4 w-4 inline" /> : <ChevronRight className="h-4 w-4 inline" />}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className={`border-b ${borderColor}`}>
                            <td colSpan={6} className={`p-0 ${bgSecondary}`}>
                              <div className="p-4" data-testid={`project-wise-detail-${rowKey}`}>
                                <p className={`text-xs ${textSecondary} mb-2`}>
                                  {p.headcount} {p.headcount === 1 ? 'person' : 'people'} worked on this project — {p.hours}h total
                                </p>
                                {p.people.length === 0 ? (
                                  <p className={`text-sm ${textSecondary}`}>No individual sessions recorded.</p>
                                ) : (
                                  <table className="w-full text-sm">
                                    <thead>
                                      <tr className={`border-b ${borderColor}`}>
                                        <th className={`text-left py-1.5 ${textSecondary} font-medium`}>Employee</th>
                                        <th className={`text-left py-1.5 ${textSecondary} font-medium`}>Rate / hr</th>
                                        <th className={`text-left py-1.5 ${textSecondary} font-medium`}>Hours</th>
                                        <th className={`text-left py-1.5 ${textSecondary} font-medium`}>Amount</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {p.people.map((person) => (
                                        <tr key={person.user_id}>
                                          <td className={`py-1.5 ${textPrimary}`}>{person.name}</td>
                                          <td className={textSecondary}>{fmtMoney(person.hourly_rate)}</td>
                                          <td className={textSecondary}>{person.hours}h</td>
                                          <td className={`font-medium ${textPrimary}`}>{fmtMoney(person.cost)}</td>
                                        </tr>
                                      ))}
                                      <tr className={`border-t ${borderColor}`}>
                                        <td className={`py-1.5 font-semibold ${textPrimary}`} colSpan={2}>Total</td>
                                        <td className={`font-semibold ${textPrimary}`}>{p.hours}h</td>
                                        <td className="font-semibold text-[#10b981]">{fmtMoney(p.total_cost)}</td>
                                      </tr>
                                    </tbody>
                                  </table>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {filteredProjectRows.length === 0 && (
                    <tr>
                      <td colSpan={6} className={`p-8 text-center ${textSecondary}`}>
                        No tracked hours in this range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ============ Enhanced Calendar Tab with Work Settings ============
function EnhancedCalendarTab({
  calendar, hrSettings, month, year, setMonth, setYear,
  onUpdateCalendar, onUpdateSettings, onRefresh, loadHRSettings,
  canEdit = true,
  bgCard, bgSecondary, textPrimary, textSecondary, borderColor
}) {
  // HR Manager cannot edit calendar - view only
  const isViewOnly = !canEdit;
  const [activeSubTab, setActiveSubTab] = useState('calendar');
  const [calendarViewSubTab, setCalendarViewSubTab] = useState('global'); // global | team
  const [settingsSubTab, setSettingsSubTab] = useState('working_hours'); // working_hours | lunch_hours | leave_days
  const [editingSettings, setEditingSettings] = useState(false);
  const [formData, setFormData] = useState({
    standard_login_time: hrSettings?.standard_login_time || '10:00',
    standard_logout_time: hrSettings?.standard_logout_time || '19:00',
    working_days: hrSettings?.working_days || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    standard_work_hours: hrSettings?.standard_work_hours || 8.25,
    lunch_minutes: hrSettings?.lunch_minutes || 45,
    total_office_hours: hrSettings?.total_office_hours || 9,
    grace_period_minutes: hrSettings?.grace_period_minutes || 15,
  });

  // Local state for calendar configuration
  const [holidays, setHolidays] = useState([]);
  const [approvedHolidays, setApprovedHolidays] = useState([]);
  const [specialWorkingDays, setSpecialWorkingDays] = useState([]); // Sundays that are marked as working days
  const [newHoliday, setNewHoliday] = useState({ date: '', name: '' });
  const [editingHoliday, setEditingHoliday] = useState(null);
  
  // Indian National Holidays - prefixed list
  const defaultIndianHolidays = [
    { date: '2025-01-26', name: 'Republic Day', type: 'national' },
    { date: '2025-03-14', name: 'Holi', type: 'national' },
    { date: '2025-04-14', name: 'Ambedkar Jayanti', type: 'national' },
    { date: '2025-04-18', name: 'Good Friday', type: 'national' },
    { date: '2025-05-01', name: 'May Day', type: 'national' },
    { date: '2025-08-15', name: 'Independence Day', type: 'national' },
    { date: '2025-08-27', name: 'Janmashtami', type: 'national' },
    { date: '2025-10-02', name: 'Gandhi Jayanti', type: 'national' },
    { date: '2025-10-20', name: 'Dussehra', type: 'national' },
    { date: '2025-11-01', name: 'Diwali', type: 'national' },
    { date: '2025-11-15', name: 'Guru Nanak Jayanti', type: 'national' },
    { date: '2025-12-25', name: 'Christmas', type: 'national' },
    { date: '2026-01-26', name: 'Republic Day', type: 'national' },
    { date: '2026-03-04', name: 'Holi', type: 'national' },
    { date: '2026-04-03', name: 'Good Friday', type: 'national' },
    { date: '2026-04-14', name: 'Ambedkar Jayanti', type: 'national' },
    { date: '2026-05-01', name: 'May Day', type: 'national' },
    { date: '2026-08-15', name: 'Independence Day', type: 'national' },
    { date: '2026-08-16', name: 'Janmashtami', type: 'national' },
    { date: '2026-10-02', name: 'Gandhi Jayanti', type: 'national' },
    { date: '2026-10-08', name: 'Dussehra', type: 'national' },
    { date: '2026-10-20', name: 'Diwali', type: 'national' },
    { date: '2026-11-04', name: 'Guru Nanak Jayanti', type: 'national' },
    { date: '2026-12-25', name: 'Christmas', type: 'national' },
  ];

  // Combine default Indian holidays with any added custom ones
  const [allHolidays, setAllHolidays] = useState([]);

  useEffect(() => {
    if (hrSettings) {
      setFormData({
        standard_login_time: hrSettings.standard_login_time || '10:00',
        standard_logout_time: hrSettings.standard_logout_time || '19:00',
        working_days: hrSettings.working_days || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
        standard_work_hours: hrSettings.standard_work_hours || 8.25,
        lunch_minutes: hrSettings.lunch_minutes || 45,
        total_office_hours: hrSettings.total_office_hours || 9,
        grace_period_minutes: hrSettings.grace_period_minutes || 15,
      });
    }
  }, [hrSettings]);

  useEffect(() => {
    if (calendar) {
      // Load approved holidays from calendar
      const calHolidays = calendar.holidays || [];
      setHolidays(calHolidays);
      setApprovedHolidays(calHolidays.filter(h => h.approved));
      setSpecialWorkingDays(calendar.special_working_days || []);
    }
    
    // Initialize allHolidays with default Indian holidays for the selected year
    const yearHolidays = defaultIndianHolidays
      .filter(h => h.date.startsWith(String(year)))
      .map(h => ({
        ...h,
        approved: (calendar?.holidays || []).some(ch => ch.date === h.date && ch.approved)
      }));
    
    // Add any custom holidays from calendar that aren't in the default list
    const customHolidays = (calendar?.holidays || [])
      .filter(ch => !defaultIndianHolidays.some(dh => dh.date === ch.date))
      .filter(ch => ch.date.startsWith(String(year)));
    
    setAllHolidays([...yearHolidays, ...customHolidays]);
  }, [calendar, year]);

  const allDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  // Generate calendar grid for the month
  const generateCalendarGrid = () => {
    const firstDay = new Date(year, month - 1, 1);
    const lastDay = new Date(year, month, 0);
    const daysInMonth = lastDay.getDate();
    const startDayOfWeek = firstDay.getDay(); // 0 = Sunday
    
    const grid = [];
    const today = new Date();
    
    // Add empty cells for days before the first day
    for (let i = 0; i < startDayOfWeek; i++) {
      grid.push({ date: null, day: null });
    }
    
    // Add days of the month
    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(year, month - 1, day);
      // Build the key from local Y/M/D, not toISOString() — that converts to
      // UTC first, which silently rolls the date back a day in any timezone
      // ahead of UTC (e.g. IST), desyncing this grid from the holiday/Sunday
      // dates stored as plain local "YYYY-MM-DD" strings everywhere else.
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dayOfWeek = date.getDay();
      const isSunday = dayOfWeek === 0;
      const isToday = date.toDateString() === today.toDateString();
      
      // Check if it's an approved holiday
      const holiday = approvedHolidays.find(h => h.date === dateStr);
      
      // Check if Sunday is marked as a special working day
      const isSpecialWorkingDay = specialWorkingDays.includes(dateStr);
      
      // Sunday is a holiday unless it's a special working day
      const isSundayHoliday = isSunday && !isSpecialWorkingDay;
      
      grid.push({
        date: dateStr,
        day: day,
        isSunday,
        isToday,
        isHoliday: !!holiday || isSundayHoliday,
        holidayName: holiday?.name || (isSundayHoliday ? 'Sunday' : null),
        dayOfWeek,
        isSpecialWorkingDay
      });
    }
    
    return grid;
  };

  const calendarGrid = generateCalendarGrid();

  const handleSaveSettings = async () => {
    await onUpdateSettings(formData);
    setEditingSettings(false);
    loadHRSettings();
    toast.success('Work settings saved!');
  };

  // Approve a holiday - adds it to the calendar
  const handleApproveHoliday = (holiday) => {
    const updatedHoliday = { ...holiday, approved: true };
    const updatedAllHolidays = allHolidays.map(h => 
      h.date === holiday.date ? updatedHoliday : h
    );
    setAllHolidays(updatedAllHolidays);
    
    // Update approved holidays list
    const newApproved = [...approvedHolidays.filter(h => h.date !== holiday.date), updatedHoliday];
    setApprovedHolidays(newApproved);
    
    // Save to backend
    onUpdateCalendar({ 
      holidays: newApproved, 
      special_working_days: specialWorkingDays 
    });
    toast.success(`${holiday.name} approved and added to calendar!`);
  };

  // Edit a holiday
  const handleEditHoliday = (holiday) => {
    setEditingHoliday({ ...holiday });
  };

  // Save edited holiday
  const handleSaveEditHoliday = () => {
    if (!editingHoliday.name || !editingHoliday.date) return;
    
    const updatedAllHolidays = allHolidays.map(h => 
      h.date === editingHoliday.originalDate ? { ...editingHoliday, originalDate: undefined } : h
    );
    setAllHolidays(updatedAllHolidays);
    
    // Update in approved if it was approved
    if (editingHoliday.approved) {
      const newApproved = approvedHolidays.map(h => 
        h.date === editingHoliday.originalDate ? { ...editingHoliday, originalDate: undefined } : h
      );
      setApprovedHolidays(newApproved);
      onUpdateCalendar({ 
        holidays: newApproved, 
        special_working_days: specialWorkingDays 
      });
    }
    
    setEditingHoliday(null);
    toast.success('Holiday updated!');
  };

  // Add new custom holiday
  const handleAddCustomHoliday = () => {
    if (!newHoliday.date || !newHoliday.name) {
      toast.error('Please enter date and name');
      return;
    }
    
    const newH = { ...newHoliday, type: 'custom', approved: false };
    setAllHolidays([...allHolidays, newH]);
    setNewHoliday({ date: '', name: '' });
    toast.success('Holiday added! Click Approve to add it to the calendar.');
  };

  // Remove unapproved holiday from calendar
  const handleUnapproveHoliday = (holiday) => {
    const updatedAllHolidays = allHolidays.map(h => 
      h.date === holiday.date ? { ...h, approved: false } : h
    );
    setAllHolidays(updatedAllHolidays);
    
    const newApproved = approvedHolidays.filter(h => h.date !== holiday.date);
    setApprovedHolidays(newApproved);
    
    onUpdateCalendar({ 
      holidays: newApproved, 
      special_working_days: specialWorkingDays 
    });
    toast.success(`${holiday.name} removed from calendar`);
  };

  // Sunday popup state
  // Sunday modal removed - calendar now only displays holidays

  // Toggle a Sunday between working day and holiday (direct click toggle)
  const handleSundayToggle = (dateStr) => {
    if (isViewOnly) return; // View-only users cannot edit
    
    let updated;
    if (specialWorkingDays.includes(dateStr)) {
      // Currently working day - change to holiday
      updated = specialWorkingDays.filter(d => d !== dateStr);
      toast.success('Changed to Sunday Holiday');
    } else {
      // Currently holiday - change to working day
      updated = [...specialWorkingDays, dateStr];
      toast.success('Changed to Working Sunday');
    }
    setSpecialWorkingDays(updated);
    
    onUpdateCalendar({ 
      holidays: approvedHolidays, 
      special_working_days: updated 
    });
  };

  // Sunday click functionality - simple toggle for working/holiday

  // Calculate work hours display
  const formatWorkHours = (hours) => {
    const h = Math.floor(hours);
    const m = Math.round((hours - h) * 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  };

  return (
    <div className="space-y-4">
      {/* Sub-tabs */}
      <div className="flex gap-2">
        <Button
          variant={activeSubTab === 'calendar' ? 'default' : 'outline'}
          onClick={() => setActiveSubTab('calendar')}
          className={activeSubTab === 'calendar' ? 'bg-[#6366f1]' : ''}
        >
          <Calendar className="h-4 w-4 mr-2" />
          Calendar View
        </Button>
        <Button
          variant={activeSubTab === 'settings' ? 'default' : 'outline'}
          onClick={() => setActiveSubTab('settings')}
          className={activeSubTab === 'settings' ? 'bg-[#6366f1]' : ''}
        >
          <Settings className="h-4 w-4 mr-2" />
          Work Settings
        </Button>
        <Button
          variant={activeSubTab === 'holidays' ? 'default' : 'outline'}
          onClick={() => setActiveSubTab('holidays')}
          className={activeSubTab === 'holidays' ? 'bg-[#6366f1]' : ''}
        >
          <Globe className="h-4 w-4 mr-2" />
          Holidays
        </Button>
      </div>

      {/* Calendar View */}
      {activeSubTab === 'calendar' && (
        <div className="space-y-4">
          {/* Global Calendar / Team Calendar inner tabs */}
          <div className="flex gap-2 flex-wrap">
            <Button
              variant={calendarViewSubTab === 'global' ? 'default' : 'outline'}
              onClick={() => setCalendarViewSubTab('global')}
              className={calendarViewSubTab === 'global' ? 'bg-[#6366f1]' : ''}
            >
              <Globe className="h-4 w-4 mr-2" />
              Global Calendar
            </Button>
            <Button
              variant={calendarViewSubTab === 'team' ? 'default' : 'outline'}
              onClick={() => setCalendarViewSubTab('team')}
              className={calendarViewSubTab === 'team' ? 'bg-[#6366f1]' : ''}
            >
              <Users className="h-4 w-4 mr-2" />
              Team Calendar
            </Button>
          </div>

          {calendarViewSubTab === 'global' && (
          <div className="space-y-4">
          <div className="flex items-center gap-4 flex-wrap">
            <select
              value={month}
              onChange={(e) => setMonth(parseInt(e.target.value))}
              className={`px-3 py-2 rounded-md ${bgSecondary} ${borderColor} ${textPrimary}`}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {new Date(2000, i).toLocaleString('default', { month: 'long' })}
                </option>
              ))}
            </select>
            <Input
              type="number"
              value={year}
              onChange={(e) => setYear(parseInt(e.target.value))}
              className={`w-24 ${bgSecondary} ${borderColor}`}
              min="2020"
              max="2030"
            />
            <Button onClick={onRefresh} variant="outline" className={borderColor}>
              <RefreshCw className="h-4 w-4" />
            </Button>
            <div className={`text-sm ${textSecondary} flex items-center gap-4`}>
              <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[#ef4444]/30"></span> Holiday</span>
              <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[#6366f1]/30"></span> Sunday (Holiday)</span>
              <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[#22c55e]/30"></span> Working Sunday</span>
            </div>
          </div>

          <Card className={`${bgCard} border ${borderColor}`}>
            <CardContent className="p-4">
              <div className="grid grid-cols-7 gap-1">
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
                  <div key={day} className={`text-center font-medium py-2 text-sm ${day === 'Sun' ? 'text-[#6366f1]' : textSecondary}`}>{day}</div>
                ))}
                {calendarGrid.map((day, idx) => (
                  <div
                    key={idx}
                    onClick={() => day.date && day.isSunday && !isViewOnly && handleSundayToggle(day.date)}
                    data-testid={day.isSunday ? `sunday-cell-${day.date}` : undefined}
                    className={`p-2 min-h-[60px] rounded text-center transition-colors ${
                      day.isSunday && !isViewOnly ? 'cursor-pointer' : ''
                    } ${
                      !day.date ? '' :
                      day.isSpecialWorkingDay ? 'bg-[#22c55e]/20 hover:bg-[#22c55e]/30' :
                      day.isHoliday && day.holidayName !== 'Sunday' ? 'bg-[#ef4444]/20' :
                      day.isSunday ? 'bg-[#6366f1]/20 hover:bg-[#6366f1]/30' :
                      `${bgSecondary}`
                    } ${day.isToday ? 'ring-2 ring-[#6366f1]' : ''}`}
                  >
                    {day.date && (
                      <>
                        <div className={`text-sm font-medium ${
                          day.isSpecialWorkingDay ? 'text-[#22c55e]' :
                          day.isHoliday ? 'text-[#ef4444]' : 
                          day.isSunday ? 'text-[#6366f1]' : textPrimary
                        }`}>{day.day}</div>
                        {day.isHoliday && day.holidayName && (
                          <div className={`text-[10px] truncate ${day.isSunday && !day.isSpecialWorkingDay ? 'text-[#6366f1]' : 'text-[#ef4444]'}`}>
                            {day.holidayName}
                          </div>
                        )}
                        {day.isSpecialWorkingDay && (
                          <div className="text-[10px] text-[#22c55e]">Working</div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>
              <div className={`mt-4 p-3 rounded ${bgSecondary} text-sm ${textSecondary}`}>
                <strong>Tip:</strong> Click on any Sunday to toggle between Working Day (green) and Holiday (purple).
              </div>
            </CardContent>
          </Card>
          </div>
          )}

          {calendarViewSubTab === 'team' && (
            <TeamCalendarPanel
              canEdit={canEdit}
              bgCard={bgCard}
              bgSecondary={bgSecondary}
              textPrimary={textPrimary}
              textSecondary={textSecondary}
              borderColor={borderColor}
            />
          )}
        </div>
      )}

      {/* Work Settings */}
      {activeSubTab === 'settings' && (
        <div className="space-y-4">
          {/* Working Hours / Lunch Hours / Leave Days inner tabs */}
          <div className="flex gap-2 flex-wrap">
            <Button
              variant={settingsSubTab === 'working_hours' ? 'default' : 'outline'}
              onClick={() => setSettingsSubTab('working_hours')}
              className={settingsSubTab === 'working_hours' ? 'bg-[#6366f1]' : ''}
            >
              <Clock className="h-4 w-4 mr-2" />
              Working Hours
            </Button>
            <Button
              variant={settingsSubTab === 'lunch_hours' ? 'default' : 'outline'}
              onClick={() => setSettingsSubTab('lunch_hours')}
              className={settingsSubTab === 'lunch_hours' ? 'bg-[#6366f1]' : ''}
            >
              <Coffee className="h-4 w-4 mr-2" />
              Lunch Hours
            </Button>
            <Button
              variant={settingsSubTab === 'leave_days' ? 'default' : 'outline'}
              onClick={() => setSettingsSubTab('leave_days')}
              className={settingsSubTab === 'leave_days' ? 'bg-[#6366f1]' : ''}
            >
              <ClipboardList className="h-4 w-4 mr-2" />
              Leave Days
            </Button>
          </div>

          {settingsSubTab === 'working_hours' && (
          <Card className={`${bgCard} border ${borderColor}`}>
          <CardContent className="p-6 space-y-6">
            <div className="flex justify-between items-center">
              <h3 className={`text-lg font-semibold ${textPrimary}`}>Work Settings</h3>
              {!editingSettings && !isViewOnly && (
                <Button onClick={() => setEditingSettings(true)} className="bg-[#6366f1]">
                  <Edit className="h-4 w-4 mr-2" />
                  Edit Settings
                </Button>
              )}
              {isViewOnly && (
                <Badge className="bg-[#f59e0b]/20 text-[#f59e0b]">View Only</Badge>
              )}
            </div>

            {/* Work Hours Summary Card */}
            <Card className={`${bgSecondary} border ${borderColor}`}>
              <CardContent className="p-4">
                <h4 className={`font-medium ${textPrimary} mb-3`}>Work Hours Summary</h4>
                <div className="grid grid-cols-3 gap-4 text-center">
                  <div>
                    <div className={`text-2xl font-bold text-[#6366f1]`}>{formatWorkHours(formData.total_office_hours)}</div>
                    <div className={`text-sm ${textSecondary}`}>Total Office Hours</div>
                  </div>
                  <div>
                    <div className={`text-2xl font-bold text-[#22c55e]`}>{formatWorkHours(formData.standard_work_hours)}</div>
                    <div className={`text-sm ${textSecondary}`}>Work Hours</div>
                  </div>
                  <div>
                    <div className={`text-2xl font-bold text-[#f59e0b]`}>{formData.lunch_minutes}m</div>
                    <div className={`text-sm ${textSecondary}`}>Lunch Break</div>
                  </div>
                </div>
              </CardContent>
            </Card>

            <div className="grid md:grid-cols-2 gap-6">
              <div>
                <Label className={textPrimary}>Office Start Time</Label>
                <Input
                  type="time"
                  value={formData.standard_login_time}
                  onChange={(e) => setFormData({ ...formData, standard_login_time: e.target.value })}
                  disabled={!editingSettings}
                  className={`${bgSecondary} ${borderColor} ${textPrimary}`}
                />
              </div>
              <div>
                <Label className={textPrimary}>Office End Time</Label>
                <Input
                  type="time"
                  value={formData.standard_logout_time}
                  onChange={(e) => setFormData({ ...formData, standard_logout_time: e.target.value })}
                  disabled={!editingSettings}
                  className={`${bgSecondary} ${borderColor} ${textPrimary}`}
                />
              </div>
              <div>
                <Label className={textPrimary}>Total Office Hours</Label>
                <Input
                  type="number"
                  step="0.5"
                  value={formData.total_office_hours}
                  onChange={(e) => {
                    const total = parseFloat(e.target.value);
                    const lunchHours = formData.lunch_minutes / 60;
                    setFormData({ 
                      ...formData, 
                      total_office_hours: total,
                      standard_work_hours: total - lunchHours
                    });
                  }}
                  disabled={!editingSettings}
                  className={`${bgSecondary} ${borderColor} ${textPrimary}`}
                />
                <p className={`text-xs ${textSecondary} mt-1`}>Total time in office including lunch</p>
              </div>
              <div>
                <Label className={textPrimary}>Lunch Break (minutes)</Label>
                <Input
                  type="number"
                  value={formData.lunch_minutes}
                  onChange={(e) => {
                    const lunch = parseInt(e.target.value);
                    const lunchHours = lunch / 60;
                    setFormData({ 
                      ...formData, 
                      lunch_minutes: lunch,
                      standard_work_hours: formData.total_office_hours - lunchHours
                    });
                  }}
                  disabled={!editingSettings}
                  className={`${bgSecondary} ${borderColor} ${textPrimary}`}
                />
                <p className={`text-xs ${textSecondary} mt-1`}>Lunch break duration</p>
              </div>
              <div>
                <Label className={textPrimary}>Effective Work Hours</Label>
                <Input
                  type="number"
                  step="0.25"
                  value={formData.standard_work_hours}
                  disabled={true}
                  className={`${bgSecondary} ${borderColor} ${textPrimary} opacity-60`}
                />
                <p className={`text-xs ${textSecondary} mt-1`}>Auto-calculated: Total - Lunch</p>
              </div>
              <div>
                <Label className={textPrimary}>Grace Period (minutes)</Label>
                <Input
                  type="number"
                  value={formData.grace_period_minutes}
                  onChange={(e) => setFormData({ ...formData, grace_period_minutes: parseInt(e.target.value) })}
                  disabled={!editingSettings}
                  className={`${bgSecondary} ${borderColor} ${textPrimary}`}
                />
                <p className={`text-xs ${textSecondary} mt-1`}>Late arrival tolerance</p>
              </div>
            </div>

            <div>
              <Label className={textPrimary}>Working Days</Label>
              <div className="flex flex-wrap gap-2 mt-2">
                {allDays.map(day => (
                  <button
                    key={day}
                    type="button"
                    disabled={!editingSettings}
                    onClick={() => {
                      if (editingSettings) {
                        setFormData(prev => ({
                          ...prev,
                          working_days: prev.working_days.includes(day)
                            ? prev.working_days.filter(d => d !== day)
                            : [...prev.working_days, day]
                        }));
                      }
                    }}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      formData.working_days.includes(day)
                        ? 'bg-[#22c55e] text-white'
                        : `${bgSecondary} ${textSecondary}`
                    } ${!editingSettings ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
                  >
                    {day}
                  </button>
                ))}
              </div>
            </div>

            {editingSettings && (
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setEditingSettings(false)}>Cancel</Button>
                <Button onClick={handleSaveSettings} className="bg-[#22c55e] hover:bg-[#16a34a]">
                  Save Changes
                </Button>
              </div>
            )}
          </CardContent>
          </Card>
          )}

          {settingsSubTab === 'lunch_hours' && (
            <LunchHoursPanel
              canEdit={canEdit}
              bgCard={bgCard}
              bgSecondary={bgSecondary}
              textPrimary={textPrimary}
              textSecondary={textSecondary}
              borderColor={borderColor}
            />
          )}

          {settingsSubTab === 'leave_days' && (
            <LeaveAllocationCard
              canEdit={canEdit}
              bgCard={bgCard}
              bgSecondary={bgSecondary}
              textPrimary={textPrimary}
              textSecondary={textSecondary}
              borderColor={borderColor}
            />
          )}
        </div>
      )}

      {/* Holidays - with Edit & Approve */}
      {activeSubTab === 'holidays' && (
        <div className="space-y-4">
          {/* Month/Year Filter */}
          <div className="flex items-center gap-4 flex-wrap">
            <select
              value={month}
              onChange={(e) => setMonth(parseInt(e.target.value))}
              className={`px-3 py-2 rounded-md ${bgSecondary} ${borderColor} ${textPrimary}`}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {new Date(2000, i).toLocaleString('default', { month: 'long' })}
                </option>
              ))}
            </select>
            <Input
              type="number"
              value={year}
              onChange={(e) => setYear(parseInt(e.target.value))}
              className={`w-24 ${bgSecondary} ${borderColor}`}
              min="2020"
              max="2030"
            />
          </div>

          {/* Add Custom Holiday - hide for view only */}
          {!isViewOnly && (
            <Card className={`${bgCard} border ${borderColor}`}>
              <CardContent className="p-4">
                <h4 className={`font-medium ${textPrimary} mb-3`}>Add Custom Holiday</h4>
                <div className="flex gap-3 flex-wrap">
                  <Input
                    type="date"
                    value={newHoliday.date}
                    onChange={(e) => setNewHoliday({ ...newHoliday, date: e.target.value })}
                    className={`${bgSecondary} ${borderColor} w-40`}
                  />
                  <Input
                    placeholder="Holiday name"
                    value={newHoliday.name}
                    onChange={(e) => setNewHoliday({ ...newHoliday, name: e.target.value })}
                    className={`${bgSecondary} ${borderColor} flex-1 min-w-[200px]`}
                  />
                  <Button onClick={handleAddCustomHoliday} className="bg-[#6366f1] hover:bg-[#4f46e5]">
                    <Plus className="h-4 w-4 mr-2" />
                    Add Holiday
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Holidays List */}
          <Card className={`${bgCard} border ${borderColor}`}>
            <CardContent className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className={`text-lg font-semibold ${textPrimary}`}>Holidays {year}</h3>
                <div className={`text-sm ${textSecondary}`}>
                  <span className="text-[#22c55e]">{allHolidays.filter(h => h.approved).length} Approved</span>
                  {' / '}
                  <span>{allHolidays.filter(h => {
                    // Filter by selected month
                    const holidayMonth = new Date(h.date).getMonth() + 1;
                    return holidayMonth === month;
                  }).length} This Month</span>
                </div>
              </div>
              
              <div className="space-y-3">
                {allHolidays.filter(h => {
                  // Filter by selected month and year
                  const holidayDate = new Date(h.date);
                  return holidayDate.getMonth() + 1 === month && holidayDate.getFullYear() === year;
                }).length > 0 ? allHolidays.filter(h => {
                  const holidayDate = new Date(h.date);
                  return holidayDate.getMonth() + 1 === month && holidayDate.getFullYear() === year;
                }).map((holiday, idx) => (
                  <div key={idx} className={`p-4 rounded-lg ${bgSecondary} ${holiday.approved ? 'border-l-4 border-[#22c55e]' : ''}`}>
                    {editingHoliday?.date === holiday.date ? (
                      // Edit Mode
                      <div className="flex items-center gap-3 flex-wrap">
                        <Input
                          type="date"
                          value={editingHoliday.date}
                          onChange={(e) => setEditingHoliday({ ...editingHoliday, date: e.target.value })}
                          className={`${bgCard} ${borderColor} w-40`}
                        />
                        <Input
                          value={editingHoliday.name}
                          onChange={(e) => setEditingHoliday({ ...editingHoliday, name: e.target.value })}
                          className={`${bgCard} ${borderColor} flex-1`}
                        />
                        <Button size="sm" onClick={handleSaveEditHoliday} className="bg-[#22c55e]">
                          Save
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingHoliday(null)}>
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      // View Mode
                      <div className="flex justify-between items-center">
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <span className={`font-medium ${textPrimary}`}>{holiday.name}</span>
                            {holiday.type === 'custom' && (
                              <Badge className="bg-[#6366f1]/20 text-[#6366f1] text-xs">Custom</Badge>
                            )}
                            {holiday.approved && (
                              <Badge className="bg-[#22c55e]/20 text-[#22c55e] text-xs">Approved</Badge>
                            )}
                          </div>
                          <div className={`text-sm ${textSecondary}`}>
                            {new Date(holiday.date + 'T00:00:00').toLocaleDateString('en-IN', { 
                              weekday: 'long', 
                              day: 'numeric', 
                              month: 'long' 
                            })}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {!isViewOnly && (
                            <>
                              <Button 
                                size="sm" 
                                variant="ghost" 
                                onClick={() => handleEditHoliday({ ...holiday, originalDate: holiday.date })}
                                className="h-8"
                              >
                                <Edit className="h-4 w-4" />
                              </Button>
                              {holiday.approved ? (
                                <Button 
                                  size="sm" 
                                  variant="outline"
                                  onClick={() => handleUnapproveHoliday(holiday)}
                                  className="h-8 text-[#ef4444] border-[#ef4444]"
                                >
                                  Remove
                                </Button>
                              ) : (
                                <Button 
                                  size="sm" 
                                  onClick={() => handleApproveHoliday(holiday)}
                                  className="h-8 bg-[#22c55e] hover:bg-[#16a34a]"
                                >
                                  <CheckCircle className="h-4 w-4 mr-1" />
                                  Approve
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )) : (
                  <div className={`text-center py-8 ${textSecondary}`}>
                    <Calendar className="h-12 w-12 mx-auto mb-2 opacity-50" />
                    <p>No holidays for {new Date(year, month - 1).toLocaleString('default', { month: 'long' })} {year}</p>
                  </div>
                )}
              </div>
              
              <div className={`mt-4 p-3 rounded ${bgSecondary} text-sm ${textSecondary}`}>
                <strong>How it works:</strong> Edit holiday details if needed, then click "Approve" to add it to the Calendar View. Only approved holidays will be marked on the calendar.
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}


