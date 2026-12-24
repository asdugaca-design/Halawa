import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Modal } from '../../components/ui';
import type {
  AccountStatementDocument,
  AiChatMessage,
  AiServiceStatus,
  PendingAiAction,
} from '../../contracts/aiTypes';
import type { Order } from '../../contracts/types';
import {
  checkAiServiceStatus,
  runAiAssistantTurn,
} from '../../services/aiAssistantClient';
import {
  executeConfirmedAiAction,
  loadPendingInvoiceToPosCart,
  type AiExecutionContext,
} from '../../services/aiAssistantTools';
import { hasStaffPermission } from '../../services/entitlements';
import { exportCsvFile, formatDateTime } from '../../services/formatters';
import { formatMoney, roundMoney, getCurrencyInfo } from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

interface AiAssistantModalProps {
  open: boolean;
  onClose: () => void;
  onOpenReceipt: (order: Order) => void;
  onOpenStatement: (statement: AccountStatementDocument) => void;
}

const TOOL_LABELS_AR: Record<string, string> = {
  get_sales_summary: 'تحليل المبيعات',
  get_break_even_report: 'نقطة التعادل والأرباح والخسائر',
  get_credit_receivables: 'الذمم الآجلة',
  get_financial_position_and_aging: 'المركز المالي وأعمار الديون',
  get_preorders_and_production: 'الحجوزات وإنتاج المعمل',
  generate_account_statement: 'كشف حساب',
  get_invoices: 'سجل الفواتير',
  get_inventory_status: 'فحص المخزون',
  get_shift_status: 'حالة الوردية',
  search_products: 'البحث بالمنيو',
  get_customers_and_suppliers: 'العملاء والموردون',
  navigate_to_page: 'تنقل بالشاشات',
  prepare_pos_cart: 'تجهيز السلة',
  create_invoice: 'إصدار فاتورة',
  record_expense: 'تسجيل مصروف',
  record_customer_payment: 'سند قبض (عميل)',
  record_supplier_payment: 'سند صرف (مورد)',
  add_customer_or_supplier: 'إضافة عميل / مورد',
  record_waste: 'تسجيل هالك',
  open_shift: 'فتح وردية',
  toggle_product_availability: 'توفر صنف',
};

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function AiAssistantModal({
  open,
  onClose,
  onOpenReceipt,
  onOpenStatement,
}: AiAssistantModalProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const inputId = useId();
  const scopeKey = useAuthStore(
    (s) => `${s.activeTenant?.id || ''}:${s.activeBranch?.id || ''}:${s.activeStaff?.id || ''}`
  );
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const session = useAuthStore((s) => s.session);
  const showToast = useUiStore((s) => s.showToast);

  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [executingActionId, setExecutingActionId] = useState<string | null>(null);
  const [status, setStatus] = useState<AiServiceStatus | null>(null);
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [listening, setListening] = useState(false);
  // The site's own headers may forbid the microphone; a button that always fails is worse than none
  const micAllowed = (document as { featurePolicy?: { allowsFeature: (name: string) => boolean } }).featurePolicy?.allowsFeature('microphone') !== false;
  const voiceSupported = micAllowed && Boolean(getSpeechRecognitionCtor());

  const abortRef = useRef<AbortController | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voicePrefixRef = useRef('');
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const stopVoiceInput = () => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // Ignore already-stopped errors
    }
    recognitionRef.current = null;
    setListening(false);
  };

  // Isolate chat history strictly per tenant / branch / staff
  useEffect(() => {
    abortRef.current?.abort();
    stopVoiceInput();
    setMessages([]);
    setInput('');
    setSending(false);
    setExecutingActionId(null);
    setLiveAnnouncement('');
  }, [scopeKey]);

  useEffect(() => {
    if (!open) {
      stopVoiceInput();
    }
    return () => {
      stopVoiceInput();
    };
  }, [open]);

  const toggleVoiceInput = () => {
    if (listening) {
      stopVoiceInput();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      showToast('⚠️ المتصفح الحالي لا يدعم الإدخال الصوتي — استخدم Chrome أو Safari الحديث', 'amber');
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'ar-SA';
      rec.interimResults = true;
      rec.continuous = false;
      voicePrefixRef.current = input.trim() ? `${input.trim()} ` : '';

      rec.onresult = (ev) => {
        let spoken = '';
        for (let i = 0; i < ev.results.length; i++) {
          const t = ev.results[i]?.[0]?.transcript || '';
          spoken += t;
        }
        const combined = `${voicePrefixRef.current}${spoken.trim()}`;
        setInput(combined);
      };
      rec.onerror = (ev) => {
        const code = ev?.error || '';
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          showToast('🔒 يرجى السماح للمتصفح بالوصول إلى الميكروفون لاستخدام الأوامر الصوتية', 'amber');
        } else if (code && code !== 'no-speech' && code !== 'aborted') {
          showToast('⚠️ تعذر التقاط الصوت — حاول مرة أخرى في مكان هادئ', 'amber');
        }
        setListening(false);
        recognitionRef.current = null;
      };
      rec.onend = () => {
        setListening(false);
        recognitionRef.current = null;
        inputRef.current?.focus();
      };
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      recognitionRef.current = null;
      showToast('⚠️ تعذر تشغيل الميكروفون في هذا المتصفح', 'amber');
    }
  };

  // Abort any in-flight AI request when modal closes
  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      setSending(false);
      return;
    }
    let cancelled = false;
    void checkAiServiceStatus().then((st) => {
      if (!cancelled) {
        setStatus(st);
        if (!st.configured) setShowSetupGuide(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages, sending, open]);

  const execCtx = useMemo<AiExecutionContext | null>(() => {
    if (!activeTenant || !activeBranch) return null;
    return {
      tenant: activeTenant,
      branch: activeBranch,
      staff: activeStaff,
      isSuperAdmin,
      planMatrix,
      demoMode: Boolean(session?.demo_mode),
      navigate: (path: string) => {
        navigate(path);
      },
    };
  }, [activeTenant, activeBranch, activeStaff, isSuperAdmin, planMatrix, session?.demo_mode, navigate]);

  const quickPrompts = useMemo(() => {
    const prompts: Array<{ icon: string; label: string; prompt: string; prefillOnly?: boolean }> = [];
    const canRep = isSuperAdmin || hasStaffPermission(activeStaff, 'canViewReports');
    const canPos = isSuperAdmin || hasStaffPermission(activeStaff, 'canSell');

    if (canRep || canPos) {
      prompts.push({
        icon: '📊',
        label: 'مبيعات اليوم',
        prompt: 'كم إجمالي مبيعات اليوم وعدد الفواتير وأكثر الأصناف مبيعاً؟',
      });
    }
    if (canRep) {
      prompts.push({
        icon: '🎯',
        label: 'نقطة التعادل اليوم',
        prompt: 'كم نقطة التعادل اليومية والشهرية وهل غطّت مبيعات اليوم المصاريف؟',
      });
      prompts.push({
        icon: '📑',
        label: 'كشف حساب مالي',
        prompt: 'أصدر كشف حساب مالي لهذا الشهر مع الأرباح والمصروفات',
      });
    }
    if (canRep || canPos) {
      prompts.push({
        icon: '📒',
        label: 'المركز المالي وأعمار الديون',
        prompt: 'اعرض لي صافي المركز المالي (لك − عليك)، أعمار الديون للعملاء والموردين، وحركة الخزينة والضريبة',
      });
      prompts.push({
        icon: '🎂',
        label: 'حجوزات وإنتاج المعمل',
        prompt: 'ما هي حجوزات المناسبات المطلوب تحضيرها، وإنتاج المعمل اليوم، ونواقص الشراء؟',
      });
      prompts.push({
        icon: '🏪',
        label: 'ذمم محلات الآجل',
        prompt: 'من هم عملاء ومحلات الآجل الذين عليهم أرصدة أو فواتير متأخرة؟',
      });
    }
    if (canPos) {
      prompts.push({
        icon: '🧾',
        label: 'عمل فاتورة سريعة',
        prompt: 'اعمل فاتورة جديدة بـ ',
        prefillOnly: true,
      });
    }
    prompts.push({
      icon: '🔐',
      label: 'حالة الوردية',
      prompt: 'ما حالة الوردية الحالية وكم النقد المتوقع في الدرج؟',
    });
    prompts.push({
      icon: '📦',
      label: 'نواقص المخزون',
      prompt: 'هل توجد نواقص في مخزون المواد الخام أو أصناف متوقفة؟',
    });
    return prompts;
  }, [isSuperAdmin, activeStaff]);

  const fmt = (v: number) =>
    activeTenant
      ? formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol)
      : String(v);
  const dec = activeTenant ? getCurrencyInfo(activeTenant.currency_code).decimals : 2;

  const handleSend = async (rawText?: string) => {
    const text = (rawText ?? input).trim();
    if (!text || sending || !execCtx) return;

    const userMsg: AiChatMessage = {
      id: `msg_u_${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };

    const prevHistory = messages;
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const { assistantMessage, bindingMissing } = await runAiAssistantTurn({
        history: prevHistory,
        userText: text,
        ctx: execCtx,
        currentRoute: location.pathname,
        signal: controller.signal,
      });

      if (bindingMissing) {
        setStatus((prev) => ({
          ok: false,
          configured: false,
          model: prev?.model || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
          error: assistantMessage.content,
        }));
        setShowSetupGuide(true);
      } else if (!assistantMessage.error) {
        setStatus((prev) => ({
          ok: true,
          configured: true,
          model: assistantMessage.model || prev?.model || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
          provider: 'Cloudflare Workers AI',
        }));
      }

      setMessages((prev) => [...prev, assistantMessage]);
      setLiveAnnouncement(assistantMessage.content.slice(0, 180));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const errMsg: AiChatMessage = {
        id: `msg_err_${Date.now()}`,
        role: 'assistant',
        content: '⚠️ حدث خطأ غير متوقع أثناء تنفيذ الطلب. حاول مرة أخرى.',
        createdAt: new Date().toISOString(),
        error: true,
      };
      setMessages((prev) => [...prev, errMsg]);
      setLiveAnnouncement(errMsg.content);
    } finally {
      setSending(false);
      abortRef.current = null;
    }
  };

  const updatePendingAction = (
    messageId: string,
    actionId: string,
    updater: (act: PendingAiAction) => PendingAiAction
  ) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id !== messageId || !m.pendingActions
          ? m
          : {
              ...m,
              pendingActions: m.pendingActions.map((a) => (a.id === actionId ? updater(a) : a)),
            }
      )
    );
  };

  const handleConfirmAction = async (messageId: string, action: PendingAiAction) => {
    if (!execCtx || executingActionId) return;
    setExecutingActionId(action.id);
    try {
      const res = await executeConfirmedAiAction(action, execCtx);
      if (res.ok) {
        updatePendingAction(messageId, action.id, (a) =>
          a.kind === 'create_invoice'
            ? {
                ...a,
                status: 'executed',
                resultMessage: res.message,
                issuedOrder: res.order,
              }
            : {
                ...a,
                status: 'executed',
                resultMessage: res.message,
              }
        );
        showToast(`✅ ${res.message || 'تم تنفيذ الإجراء بنجاح'}`, 'forest');
      } else {
        updatePendingAction(messageId, action.id, (a) => ({
          ...a,
          status: 'failed',
          error: res.error,
        }));
        showToast(`⚠️ ${res.error || 'تعذر تنفيذ الإجراء'}`, 'rose');
      }
    } finally {
      setExecutingActionId(null);
    }
  };

  const handleCancelAction = (messageId: string, actionId: string) => {
    updatePendingAction(messageId, actionId, (a) => ({ ...a, status: 'cancelled' }));
  };

  const handleLoadToCart = (
    messageId: string,
    action: Extract<PendingAiAction, { kind: 'create_invoice' }>
  ) => {
    if (!execCtx) return;
    loadPendingInvoiceToPosCart(action, execCtx);
    updatePendingAction(messageId, action.id, (a) => ({
      ...a,
      status: 'executed',
      resultMessage: 'تم نقل الأصناف إلى سلة الكاشير بنجاح.',
    }));
    showToast('🛒 تم تجهيز الأصناف في سلة الكاشير', 'forest');
    onClose();
  };

  if (!activeTenant || !activeBranch) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="✨ المساعد الذكي — حلويات AI"
      subtitle="مدعوم بـ Cloudflare Workers AI • إنشاء فواتير، استعلامات مبيعات، كشوف حساب، وإدارة يومية"
      maxWidthClass="max-w-2xl"
    >
      <div className="flex flex-col gap-3 min-h-[60vh] max-h-[74dvh]">
        {/* Status & Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-stoneBg rounded-2xl px-3 py-2 border border-gray-200 text-[11px]">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                status?.configured
                  ? 'bg-emerald-500'
                  : status === null
                    ? 'bg-gray-400'
                    : 'bg-amber-500'
              }`}
              aria-hidden="true"
            />
            <span className="font-extrabold text-gray-800 truncate">
              {status?.configured
                ? 'Cloudflare Workers AI متصل'
                : status === null
                  ? 'جاري فحص اتصال Cloudflare AI...'
                  : 'بانتظار ربط Workers AI في Cloudflare'}
            </span>
            {status?.configured && (
              <span className="hidden sm:inline-block px-2 py-0.5 rounded-md bg-forest-soft text-forest font-mono text-[10px] font-bold">
                Llama 3.3 70B
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {status && !status.configured && (
              <button
                type="button"
                onClick={() => setShowSetupGuide((v) => !v)}
                className="btn btn-secondary btn-sm !h-7 !text-[11px]"
              >
                {showSetupGuide ? 'إخفاء الخطوات' : '⚙️ خطوات التفعيل'}
              </button>
            )}
            {messages.length > 0 && (
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  setMessages([]);
                  setLiveAnnouncement('');
                }}
                className="btn btn-ghost btn-sm !h-7 !text-[11px]"
              >
                🗑️ محادثة جديدة
              </button>
            )}
          </div>
        </div>

        {/* Setup Guide when Workers AI Binding is not yet attached */}
        {showSetupGuide && status && !status.configured && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1.5">
            <p className="font-extrabold">⚡ خطوات تفعيل Cloudflare Workers AI (مرة واحدة فقط):</p>
            <ol className="list-decimal list-inside space-y-1 font-semibold leading-relaxed">
              <li>
                افتح لوحة <strong>Cloudflare Dashboard</strong> ← <strong>Workers &amp; Pages</strong> ← مشروع <strong>halawa</strong>.
              </li>
              <li>
                ادخل إلى <strong>Settings</strong> ← <strong>Bindings</strong> ← اضغط <strong>Add</strong> ← اختر <strong>Workers AI</strong>.
              </li>
              <li>
                ضع اسم المتغير (Variable name): <code dir="ltr" className="px-1.5 py-0.5 rounded bg-amber-200/80 font-mono font-bold">AI</code> ثم احفظ وأعد النشر من <strong>Deployments</strong>.
              </li>
            </ol>
          </div>
        )}

        {/* Centralized Polite Live Region (announces finished assistant responses only) */}
        <div className="visually-hidden" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>

        {/* Chat Messages Scroll Area */}
        <div className="flex-1 overflow-y-auto space-y-3 px-0.5 py-1 min-h-[260px]">
          {messages.length === 0 ? (
            <div className="py-4 px-2 space-y-4">
              <div className="text-center space-y-1.5">
                <div className="w-12 h-12 rounded-2xl bg-forest text-white mx-auto flex items-center justify-center text-2xl shadow-sm">
                  ✨
                </div>
                <h3 className="font-extrabold text-sm sm:text-base text-gray-900">
                  أهلاً بك في مساعد «حلويات POS» الذكي
                </h3>
                <p className="text-xs text-gray-600 max-w-md mx-auto leading-relaxed">
                  اطلب مني أي شيء داخل البرنامج: إنشاء فاتورة، معرفة المبيعات والأرباح، إصدار كشف حساب لعميل أو مورد أو فترة، فحص المخزون، أو تسجيل مصروف.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {quickPrompts.map((qp, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      if (qp.prefillOnly) {
                        setInput(qp.prompt);
                        inputRef.current?.focus();
                      } else {
                        void handleSend(qp.prompt);
                      }
                    }}
                    className="text-right rounded-2xl border border-gray-200 bg-white hover:bg-stoneBg hover:border-forest/40 p-3 transition-colors flex items-center gap-2.5"
                  >
                    <span className="text-lg shrink-0" aria-hidden="true">
                      {qp.icon}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-gray-900">{qp.label}</p>
                      <p className="text-[11px] text-gray-500 truncate">{qp.prompt}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col gap-2 ${isUser ? 'items-start' : 'items-end'}`}
                >
                  <div
                    className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap ${
                      isUser
                        ? 'bg-forest text-white font-semibold rounded-tr-sm'
                        : msg.error
                          ? 'bg-rose-50 border border-rose-200 text-rose-900 font-semibold rounded-tl-sm'
                          : 'bg-stoneBg border border-gray-200 text-gray-900 font-medium rounded-tl-sm'
                    }`}
                  >
                    {msg.content}

                    {!isUser && msg.toolsUsed && msg.toolsUsed.length > 0 && (
                      <div className="mt-2 pt-1.5 border-t border-gray-200/70 flex flex-wrap items-center gap-1">
                        {msg.toolsUsed.map((t) => (
                          <span
                            key={t}
                            className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-white border border-gray-200 text-[10px] font-bold text-gray-600"
                          >
                            ⚡ {TOOL_LABELS_AR[t] || t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Interactive Statement Cards */}
                  {msg.statements && msg.statements.length > 0 && (
                    <div className="w-full max-w-[95%] sm:max-w-[90%] space-y-2">
                      {msg.statements.map((stmt) => (
                        <div
                          key={stmt.id}
                          className="rounded-2xl border border-forest/30 bg-white p-3.5 shadow-sm space-y-2.5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <p className="text-xs sm:text-sm font-extrabold text-forest">
                                📑 {stmt.title}
                              </p>
                              <p className="text-[11px] text-gray-500 font-semibold">
                                {stmt.periodLabel} • {stmt.rows.length} حركة
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  exportCsvFile(stmt.csvFilename, stmt.csvHeaders, stmt.csvRows);
                                  showToast('📥 تم تصدير كشف الحساب CSV', 'forest');
                                }}
                                className="btn btn-secondary btn-sm !h-8"
                              >
                                📥 تصدير إكسل
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenStatement(stmt)}
                                className="btn btn-primary btn-sm !h-8"
                              >
                                👁️ عرض وطباعة
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                            {stmt.metrics.slice(0, 6).map((m, i) => (
                              <div
                                key={i}
                                className="rounded-xl bg-stoneBg border border-gray-200 px-2.5 py-1.5"
                              >
                                <p className="text-[10px] text-gray-500 font-bold">{m.label}</p>
                                <p className="text-xs font-extrabold text-gray-900">{m.value}</p>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Interactive Invoice Results */}
                  {msg.invoices && msg.invoices.length > 0 && (
                    <div className="w-full max-w-[95%] sm:max-w-[90%] rounded-2xl border border-gray-200 bg-white p-3 space-y-1.5">
                      <p className="text-[11px] font-extrabold text-gray-600">
                        🧾 الفواتير المطابقة ({msg.invoices.length}):
                      </p>
                      <div className="divide-y divide-gray-100">
                        {msg.invoices.slice(0, 6).map((ord) => (
                          <div
                            key={ord.id}
                            className="py-1.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-extrabold text-gray-900 truncate">
                                #{ord.invoice_number}
                                {ord.customer_name ? ` • ${ord.customer_name}` : ''}
                              </p>
                              <p className="text-[10px] text-gray-500">
                                {formatDateTime(ord.created_at)} •{' '}
                                {ord.payment_method === 'cash'
                                  ? 'نقدي'
                                  : ord.payment_method === 'card'
                                    ? 'شبكة'
                                    : 'مقسم'}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-extrabold text-forest">{fmt(ord.total)}</span>
                              <button
                                type="button"
                                onClick={() => onOpenReceipt(ord)}
                                className="btn btn-secondary btn-sm !h-7 !text-[11px]"
                              >
                                🖨️ عرض
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Pending Action Confirmation Cards */}
                  {msg.pendingActions && msg.pendingActions.length > 0 && (
                    <div className="w-full max-w-[95%] sm:max-w-[90%] space-y-2">
                      {msg.pendingActions.map((act) => {
                        const isBusy = executingActionId === act.id;
                        return (
                          <div
                            key={act.id}
                            className={`rounded-2xl border p-3.5 space-y-2.5 shadow-sm ${
                              act.status === 'executed'
                                ? 'border-emerald-300 bg-emerald-50/70'
                                : act.status === 'cancelled'
                                  ? 'border-gray-200 bg-gray-50 opacity-75'
                                  : act.status === 'failed'
                                    ? 'border-rose-300 bg-rose-50/70'
                                    : 'border-amber-300 bg-amber-50/40'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className="text-xs sm:text-sm font-extrabold text-gray-900">
                                  {act.kind === 'create_invoice'
                                    ? '🧾'
                                    : act.kind === 'record_expense'
                                      ? '💸'
                                      : act.kind === 'record_customer_payment'
                                        ? '💵'
                                        : act.kind === 'record_supplier_payment'
                                          ? '🏦'
                                          : act.kind === 'add_customer_or_supplier'
                                            ? '🤝'
                                            : act.kind === 'record_waste'
                                              ? '🗑️'
                                              : act.kind === 'open_shift'
                                                ? '🔐'
                                                : '🧁'}{' '}
                                  {act.title}
                                </p>
                                <p className="text-[11px] text-gray-600 font-semibold mt-0.5">
                                  {act.summary}
                                </p>
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold shrink-0 ${
                                  act.status === 'executed'
                                    ? 'bg-emerald-600 text-white'
                                    : act.status === 'cancelled'
                                      ? 'bg-gray-200 text-gray-700'
                                      : act.status === 'failed'
                                        ? 'bg-rose-600 text-white'
                                        : 'bg-amber-200 text-amber-950'
                                }`}
                              >
                                {act.status === 'executed'
                                  ? 'تم التنفيذ'
                                  : act.status === 'cancelled'
                                    ? 'ملغى'
                                    : act.status === 'failed'
                                      ? 'تعذر'
                                      : 'بانتظار التأكيد'}
                              </span>
                            </div>

                            {act.kind === 'create_invoice' && (
                              <div className="bg-white rounded-xl border border-gray-200 p-2.5 text-xs space-y-1.5">
                                {act.payload.items.map((it) => (
                                  <div
                                    key={it.cart_key}
                                    className="flex items-center justify-between gap-2"
                                  >
                                    <span className="font-bold text-gray-800">
                                      {it.name_ar} ×{it.qty}
                                    </span>
                                    <span className="font-extrabold text-gray-900">
                                      {fmt(roundMoney(it.unit_price * it.qty, dec))}
                                    </span>
                                  </div>
                                ))}
                                <div className="border-t border-dashed border-gray-200 pt-1.5 space-y-0.5 text-[11px]">
                                  {act.payload.discountAmount > 0 && (
                                    <div className="flex justify-between text-amber-800 font-bold">
                                      <span>الخصم</span>
                                      <span>-{fmt(act.payload.discountAmount)}</span>
                                    </div>
                                  )}
                                  <div className="flex justify-between text-gray-600">
                                    <span>الضريبة</span>
                                    <span>{fmt(act.payload.vatAmount)}</span>
                                  </div>
                                  <div className="flex justify-between font-black text-forest text-xs pt-0.5">
                                    <span>الإجمالي النهائي</span>
                                    <span>{fmt(act.payload.grandTotal)}</span>
                                  </div>
                                </div>
                                {(act.payload.customerName || act.payload.customerPhone) && (
                                  <p className="text-[11px] text-gray-600 pt-1 border-t border-gray-100">
                                    👤 العميل: {act.payload.customerName || '—'}{' '}
                                    {act.payload.customerPhone}
                                  </p>
                                )}
                                {act.payload.warnings.length > 0 && (
                                  <div className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-[11px] text-amber-900 font-bold space-y-0.5">
                                    {act.payload.warnings.map((w, idx) => (
                                      <p key={idx}>⚠️ {w}</p>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}

                            {act.kind === 'record_customer_payment' && (
                              <div className="bg-white rounded-xl border border-gray-200 p-2.5 text-xs space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-gray-600">العميل / المحل:</span>
                                  <strong className="text-gray-900">{act.payload.customerName}</strong>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-gray-600">المبلغ المحصّل:</span>
                                  <strong className="text-emerald-700">{fmt(act.payload.amount)}</strong>
                                </div>
                                <div className="flex justify-between text-[11px] text-gray-600">
                                  <span>الرصيد قبل ← بعد:</span>
                                  <strong>{fmt(act.payload.currentBalance)} ← {fmt(act.payload.projectedBalance)}</strong>
                                </div>
                              </div>
                            )}

                            {act.kind === 'record_supplier_payment' && (
                              <div className="bg-white rounded-xl border border-gray-200 p-2.5 text-xs space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-gray-600">المورد:</span>
                                  <strong className="text-gray-900">{act.payload.supplierName}</strong>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-gray-600">مبلغ الصرف (تلقائي لأقدم الفواتير):</span>
                                  <strong className="text-amber-800">{fmt(act.payload.amount)}</strong>
                                </div>
                                <div className="flex justify-between text-[11px] text-gray-600">
                                  <span>الرصيد قبل ← بعد:</span>
                                  <strong>{fmt(act.payload.currentBalance)} ← {fmt(act.payload.projectedBalance)}</strong>
                                </div>
                              </div>
                            )}

                            {act.kind === 'add_customer_or_supplier' && (
                              <div className="bg-white rounded-xl border border-gray-200 p-2.5 text-xs space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-gray-600">النوع:</span>
                                  <strong className="text-gray-900">
                                    {act.payload.partyKind === 'customer' ? '🏪 عميل / محل' : '🚚 مورد'}
                                  </strong>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-gray-600">الاسم:</span>
                                  <strong className="text-gray-900">{act.payload.name}</strong>
                                </div>
                                {act.payload.phone && (
                                  <div className="flex justify-between text-[11px] text-gray-600">
                                    <span>الجوال:</span>
                                    <strong className="font-mono">{act.payload.phone}</strong>
                                  </div>
                                )}
                              </div>
                            )}

                            {act.kind === 'record_waste' && (
                              <div className="bg-white rounded-xl border border-gray-200 p-2.5 text-xs space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-gray-600">الصنف / المادة:</span>
                                  <strong className="text-gray-900">{act.payload.itemName}</strong>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-gray-600">الكمية الهالكة:</span>
                                  <strong className="text-rose-700">{act.payload.qty} {act.payload.unit}</strong>
                                </div>
                                <div className="flex justify-between text-[11px] text-gray-600">
                                  <span>التكلفة التقديرية:</span>
                                  <strong>{fmt(act.payload.estimatedTotalCost)}</strong>
                                </div>
                              </div>
                            )}

                            {act.resultMessage && (
                              <p className="text-xs font-extrabold text-emerald-800">
                                ✅ {act.resultMessage}
                              </p>
                            )}
                            {act.error && (
                              <p className="text-xs font-extrabold text-rose-700">
                                ⚠️ {act.error}
                              </p>
                            )}

                            {/* Action Buttons */}
                            {act.status === 'pending' && (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={
                                    isBusy ||
                                    (act.kind === 'create_invoice' && !act.payload.hasOpenShift)
                                  }
                                  onClick={() => void handleConfirmAction(msg.id, act)}
                                  className="btn btn-primary btn-sm disabled:opacity-50"
                                >
                                  {isBusy
                                    ? '⏳ جاري التنفيذ...'
                                    : act.kind === 'create_invoice'
                                      ? '✅ تأكيد وإصدار الفاتورة'
                                      : '✅ تأكيد التنفيذ'}
                                </button>
                                {act.kind === 'create_invoice' && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleLoadToCart(msg.id, act)}
                                    className="btn btn-secondary btn-sm"
                                  >
                                    🛒 نقل لسلة الكاشير
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleCancelAction(msg.id, act.id)}
                                  className="btn btn-ghost btn-sm"
                                >
                                  إلغاء
                                </button>
                              </div>
                            )}

                            {act.status === 'executed' &&
                              act.kind === 'create_invoice' &&
                              act.issuedOrder && (
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => onOpenReceipt(act.issuedOrder!)}
                                    className="btn btn-primary btn-sm"
                                  >
                                    🖨️ عرض وطباعة الفاتورة #{act.issuedOrder.invoice_number}
                                  </button>
                                </div>
                              )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {sending && (
            <div className="flex justify-end">
              <div
                role="progressbar"
                aria-label="جاري معالجة الطلب عبر Cloudflare AI"
                className="rounded-2xl rounded-tl-sm bg-stoneBg border border-gray-200 px-3.5 py-2.5 text-xs font-bold text-forest flex items-center gap-2"
              >
                <span className="inline-block w-2 h-2 rounded-full bg-forest animate-pulse" />
                <span>جاري التفكير وتنفيذ الأدوات عبر Cloudflare AI...</span>
              </div>
            </div>
          )}

          <div ref={transcriptEndRef} />
        </div>

        {/* Composer Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            stopVoiceInput();
            void handleSend();
          }}
          className="border-t border-gray-200 pt-3 flex items-end gap-2"
        >
          <div className="flex-1 min-w-0">
            <label htmlFor={inputId} className="visually-hidden">
              اكتب طلبك للمساعد الذكي أو استخدم الميكروفون
            </label>
            <textarea
              ref={inputRef}
              id={inputId}
              name="ai_prompt"
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  stopVoiceInput();
                  void handleSend();
                }
              }}
              placeholder={
                listening
                  ? '🔴 جاري الاستماع لصوتك بالعربية... تكلّم الآن'
                  : 'مثال: اعمل فاتورة بـ 5 بوكس كنافة، أو كم نقطة التعادل اليوم، أو ذمم الآجل...'
              }
              className={`w-full resize-none rounded-2xl border bg-white px-3.5 py-2.5 text-xs sm:text-sm font-medium text-gray-900 focus:outline-none ${
                listening ? 'border-rose-400 ring-2 ring-rose-100' : 'border-gray-300 focus:border-forest'
              }`}
            />
          </div>

          {voiceSupported && !sending && (
            <button
              type="button"
              onClick={toggleVoiceInput}
              aria-pressed={listening}
              aria-label={listening ? 'إيقاف التسجيل الصوتي' : 'إدخال أمر صوتي بالعربية'}
              title={listening ? 'اضغط لإيقاف الاستماع' : 'تكلّم بالأمر الصوتي (عربي)'}
              className={`btn h-11 px-3 rounded-2xl text-xs font-extrabold shrink-0 transition-colors ${
                listening
                  ? 'bg-rose-600 text-white border-rose-600 animate-pulse'
                  : 'btn-secondary'
              }`}
            >
              <span>{listening ? '⏹️' : '🎤'}</span>
              <span className="hidden sm:inline">{listening ? 'استماع' : 'صوت'}</span>
            </button>
          )}

          {sending ? (
            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                setSending(false);
              }}
              className="btn btn-danger h-11 px-4 rounded-2xl text-xs font-extrabold shrink-0"
            >
              إيقاف
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="btn btn-primary h-11 px-4 rounded-2xl text-xs font-extrabold shrink-0 disabled:opacity-45"
            >
              إرسال ✨
            </button>
          )}
        </form>
      </div>
    </Modal>
  );
}

export default AiAssistantModal;
