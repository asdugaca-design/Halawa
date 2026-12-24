/**
 * Cloudflare Pages Function: /api/ai
 * Connects Halawa POS (حلويات POS) directly to Cloudflare Workers AI (`env.AI`)
 * with native Function Calling so the in-app assistant can query sales, generate
 * statements, inspect inventory/shifts, prepare POS carts, and execute confirmed actions.
 */

interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

interface Env {
  AI?: AiBinding;
  AI_MODEL?: string;
  AI_FALLBACK_MODEL?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

interface IncomingMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  tool_call_id?: string;
}

interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface CompactProductHint {
  id: string;
  name_ar: string;
  name_en?: string;
  price: number;
  available: boolean;
}

interface AppContextSnapshot {
  tenantName?: string;
  branchName?: string;
  currencyCode?: string;
  currencySymbol?: string;
  vatMode?: string;
  vatRate?: number;
  todayIso?: string;
  staffName?: string;
  staffRole?: string;
  hasOpenShift?: boolean;
  openShiftNumber?: string | null;
  currentRoute?: string;
  menuSample?: CompactProductHint[];
  totalProductsCount?: number;
}

interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

const DEFAULT_PRIMARY_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const DEFAULT_FALLBACK_MODEL = '@cf/zai-org/glm-4.7-flash';

const ALLOWED_TOOL_NAMES = new Set<string>([
  'get_sales_summary',
  'get_break_even_report',
  'get_credit_receivables',
  'get_financial_position_and_aging',
  'get_preorders_and_production',
  'generate_account_statement',
  'get_invoices',
  'get_inventory_status',
  'get_shift_status',
  'search_products',
  'get_customers_and_suppliers',
  'navigate_to_page',
  'prepare_pos_cart',
  'create_invoice',
  'record_expense',
  'record_customer_payment',
  'record_supplier_payment',
  'add_customer_or_supplier',
  'record_waste',
  'open_shift',
  'toggle_product_availability',
]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function isAllowedOrigin(request: Request): boolean {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) {
    return false;
  }
  const secFetchSite = request.headers.get('Sec-Fetch-Site');
  if (
    secFetchSite &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'none'
  ) {
    return false;
  }
  return true;
}

function clampText(val: unknown, maxLen: number): string {
  const s = typeof val === 'string' ? val : val == null ? '' : String(val);
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function buildSystemPrompt(ctx: AppContextSnapshot): string {
  const tenantName = clampText(ctx.tenantName || 'حلويات POS', 80);
  const branchName = clampText(ctx.branchName || 'الفرع الرئيسي', 80);
  const currencySymbol = clampText(ctx.currencySymbol || 'ر.س', 16);
  const currencyCode = clampText(ctx.currencyCode || 'SAR', 12);
  const todayIso = clampText(ctx.todayIso || new Date().toISOString().slice(0, 10), 20);
  const staffName = clampText(ctx.staffName || 'المستخدم', 60);
  const staffRole = clampText(ctx.staffRole || 'staff', 30);
  const shiftInfo = ctx.hasOpenShift
    ? `مفتوحة (${clampText(ctx.openShiftNumber || '', 24)})`
    : 'مغلقة (لا توجد وردية مفتوحة حالياً)';

  const menuLines = Array.isArray(ctx.menuSample)
    ? ctx.menuSample
        .slice(0, 80)
        .map(
          (p) =>
            `- [${clampText(p.id, 48)}] ${clampText(p.name_ar, 60)} (${Number(p.price) || 0} ${currencySymbol}${p.available ? '' : ' • غير متوفر'})`
        )
        .join('\n')
    : '';

  const totalProducts = Number(ctx.totalProductsCount) || 0;
  const menuNote =
    menuLines.length > 0
      ? `\nقائمة الأصناف المتاحة (${Math.min(80, ctx.menuSample?.length || 0)} من ${totalProducts || ctx.menuSample?.length || 0}):\n${menuLines}`
      : '\nاستخدم أداة search_products للبحث عن أصناف المنيو وأسعارها.';

  return [
    `أنت المساعد الذكي الرسمي المدمج داخل نظام نقاط البيع «حلويات POS».`,
    `بيانات الجلسة الحالية:`,
    `- المنشأة: ${tenantName} | الفرع: ${branchName}`,
    `- العملة: ${currencySymbol} (${currencyCode}) | وضع الضريبة: ${clampText(ctx.vatMode || 'exclusive', 20)} (${Number(ctx.vatRate) || 0}%)`,
    `- تاريخ اليوم: ${todayIso}`,
    `- الموظف الحالي: ${staffName} (${staffRole})`,
    `- حالة الوردية: ${shiftInfo}`,
    `- الشاشة المفتوحة الآن: ${clampText(ctx.currentRoute || '/pos', 40)}`,
    menuNote,
    ``,
    `قواعد العمل الصارمة:`,
    `1. أجب دائماً باللغة العربية الواضحة والمختصرة، واستخدم رمز العملة (${currencySymbol}) مع جميع المبالغ.`,
    `2. لا تخترع أو تخمّن أي أرقام مبيعات أو أرصدة أو فواتير أو أسعار أبداً؛ استدعِ الأداة المناسبة أولاً للحصول على الأرقام الحقيقية من النظام.`,
    `3. عند طلب عمل/إصدار فاتورة: طابق الأصناف من القائمة أعلاه (أو عبر search_products) ثم استدعِ أداة create_invoice مع الكميات وطريقة الدفع (cash/card/split) ونوع الطلب (dine_in/takeaway) وبيانات العميل إن ذُكرت. إذا لم يحدد المستخدم الكمية فافترض 1. إذا طُلب فقط تجهيز السلة دون إصدار نهائي فاستخدم prepare_pos_cart.`,
    `4. عند طلب "كشف حساب":`,
    `   - لعميل معين (بالاسم أو الجوال) -> استدعِ generate_account_statement بنوع customer.`,
    `   - لمورد معين -> استدعِ generate_account_statement بنوع supplier.`,
    `   - لطاولة مفتوحة -> استدعِ generate_account_statement بنوع table.`,
    `   - كشف حساب عام أو مالي للمحل/لفترة -> استدعِ generate_account_statement بنوع financial.`,
    `5. عند السؤال عن المبيعات أو الأرباح أو المصروفات أو أكثر الأصناف مبيعاً -> استدعِ get_sales_summary.`,
    `   - اذكر المبيعات أولاً شاملة الضريبة (gross_collections_with_vat) ثم قبل الضريبة (net_sales_ex_vat)، ووضّح مع كل رقم هل هو شامل الضريبة أم قبلها.`,
    `   - وعند السؤال عن نقطة التعادل اليومية/الشهرية أو قائمة الأرباح والخسائر الشهرية (P&L) -> استدعِ get_break_even_report.`,
    `   - وعند السؤال عن ذمم العملاء الآجل أو المتأخرات أو المحلات التي عليها رصيد -> استدعِ get_credit_receivables.`,
    `   - وعند السؤال عن صافي المركز المالي (لك − عليك) أو أعمار الديون (Aging) للعملاء والموردين أو دفتر حركة الخزينة أو تسوية الضريبة -> استدعِ get_financial_position_and_aging.`,
    `   - وعند السؤال عن حجوزات المناسبات أو المطلوب تحضيره غداً أو طبخات الإنتاج اليومي وفاقد الفرن والتنبؤ الذكي للمعمل -> استدعِ get_preorders_and_production.`,
    `6. عند السؤال عن المخزون أو النواقص -> استدعِ get_inventory_status. وعن الوردية أو النقد في الدرج -> استدعِ get_shift_status.`,
    `7. الأوامر التنفيذية (ببطاقة تأكيد):`,
    `   - تسجيل مصروف -> record_expense.`,
    `   - تحصيل دفعة / سند قبض من عميل أو محل -> record_customer_payment.`,
    `   - سداد دفعة / سند صرف عام لمورد (توزيع FIFO) -> record_supplier_payment.`,
    `   - إضافة عميل جملة/قطاعي أو مورد جديد -> add_customer_or_supplier.`,
    `   - تسجيل هالك أو تالف مواد خام أو أصناف -> record_waste.`,
    `   - فتح وردية -> open_shift. إيقاف/تفعيل صنف -> toggle_product_availability.`,
    `8. إذا أشارت نتيجة الأداة إلى أن الإجراء جاهز للتأكيد (pending_confirmation)، اشرح التفاصيل بإيجاز واطلب من المستخدم الضغط على زر التأكيد الظاهر أسفل الرسالة.`,
    `9. إذا رُفضت أداة لعدم وجود صلاحية للموظف، أبلغ المستخدم بلطف بالسبب دون اختلاق بيانات.`,
    `10. لا تكتب JSON خام للمستخدم أبداً في ردك النهائي.`,
  ].join('\n');
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeArguments(rawArgs: unknown): Record<string, unknown> {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, unknown>;
  }
  if (typeof rawArgs === 'string') {
    const parsed = parseJsonSafe(rawArgs.trim());
    if (parsed) return parsed;
  }
  return {};
}

function extractInlineToolCallsFromText(
  text: string,
  allowedNames: Set<string>
): { calls: NormalizedToolCall[]; cleanedText: string } {
  const trimmed = text.trim();
  if (!trimmed) return { calls: [], cleanedText: '' };

  const stripTag = trimmed
    .replace(/^<\|python_tag\|>/i, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // Case 1: Model replied with raw JSON object/array describing tool call(s)
  if (stripTag.startsWith('{') || stripTag.startsWith('[')) {
    try {
      const parsed = JSON.parse(stripTag);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      const calls: NormalizedToolCall[] = [];
      for (let i = 0; i < arr.length; i++) {
        const item = arr[i];
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const fnObj =
          rec.function && typeof rec.function === 'object'
            ? (rec.function as Record<string, unknown>)
            : rec;
        const name = typeof fnObj.name === 'string' ? fnObj.name.trim() : '';
        if (name && allowedNames.has(name)) {
          calls.push({
            id: `call_inline_${i}_${Date.now()}`,
            name,
            arguments: normalizeArguments(fnObj.arguments ?? fnObj.parameters ?? {}),
          });
        }
      }
      if (calls.length > 0) {
        return { calls, cleanedText: '' };
      }
    } catch {
      // Not pure JSON; fall through
    }
  }

  // Case 2: Llama XML-style <function=tool_name>{...}</function>
  const fnTagRe = /<function=([a-zA-Z0-9_]+)>\s*(\{[\s\S]*?\})\s*<\/function>/g;
  const tagCalls: NormalizedToolCall[] = [];
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = fnTagRe.exec(trimmed)) !== null) {
    const name = match[1];
    if (allowedNames.has(name)) {
      tagCalls.push({
        id: `call_tag_${idx++}_${Date.now()}`,
        name,
        arguments: normalizeArguments(match[2]),
      });
    }
  }
  if (tagCalls.length > 0) {
    const cleaned = trimmed.replace(fnTagRe, '').trim();
    return { calls: tagCalls, cleanedText: cleaned };
  }

  return { calls: [], cleanedText: trimmed };
}

function normalizeAiResponse(
  raw: unknown,
  allowedNames: Set<string>
): { response: string; tool_calls: NormalizedToolCall[]; usage?: unknown } {
  if (!raw || typeof raw !== 'object') {
    return { response: typeof raw === 'string' ? raw : '', tool_calls: [] };
  }

  const obj = raw as Record<string, unknown>;
  let text = '';
  const calls: NormalizedToolCall[] = [];

  // Native Workers AI shape: { response, tool_calls, usage }
  if (typeof obj.response === 'string') {
    text = obj.response;
  }

  if (Array.isArray(obj.tool_calls)) {
    obj.tool_calls.forEach((tc, i) => {
      if (!tc || typeof tc !== 'object') return;
      const rec = tc as Record<string, unknown>;
      const fnObj =
        rec.function && typeof rec.function === 'object'
          ? (rec.function as Record<string, unknown>)
          : rec;
      const name = typeof fnObj.name === 'string' ? fnObj.name.trim() : '';
      if (!name || !allowedNames.has(name)) return;
      calls.push({
        id: typeof rec.id === 'string' && rec.id ? rec.id : `call_${i}_${Date.now()}`,
        name,
        arguments: normalizeArguments(fnObj.arguments ?? fnObj.parameters ?? {}),
      });
    });
  }

  // OpenAI-compatible shape fallback: { choices: [{ message: { content, tool_calls } }] }
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined;
    const msg =
      first?.message && typeof first.message === 'object'
        ? (first.message as Record<string, unknown>)
        : null;
    if (msg) {
      if (!text && typeof msg.content === 'string') {
        text = msg.content;
      }
      if (calls.length === 0 && Array.isArray(msg.tool_calls)) {
        msg.tool_calls.forEach((tc, i) => {
          if (!tc || typeof tc !== 'object') return;
          const rec = tc as Record<string, unknown>;
          const fnObj =
            rec.function && typeof rec.function === 'object'
              ? (rec.function as Record<string, unknown>)
              : rec;
          const name = typeof fnObj.name === 'string' ? fnObj.name.trim() : '';
          if (!name || !allowedNames.has(name)) return;
          calls.push({
            id: typeof rec.id === 'string' && rec.id ? rec.id : `call_oai_${i}_${Date.now()}`,
            name,
            arguments: normalizeArguments(fnObj.arguments ?? fnObj.parameters ?? {}),
          });
        });
      }
    }
  }

  // Extract fallback inline tool calls if model emitted JSON/<function=...> inside text
  if (calls.length === 0 && text) {
    const inline = extractInlineToolCallsFromText(text, allowedNames);
    if (inline.calls.length > 0) {
      return {
        response: inline.cleanedText,
        tool_calls: inline.calls,
        usage: obj.usage,
      };
    }
  }

  return {
    response: text.trim(),
    tool_calls: calls,
    usage: obj.usage,
  };
}

export async function onRequestOptions(context: PagesContext): Promise<Response> {
  if (!isAllowedOrigin(context.request)) {
    return new Response(null, { status: 403 });
  }
  const origin = context.request.headers.get('Origin') || new URL(context.request.url).origin;
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const configured = Boolean(context.env?.AI && typeof context.env.AI.run === 'function');
  const model = context.env?.AI_MODEL?.trim() || DEFAULT_PRIMARY_MODEL;
  return jsonResponse({
    ok: true,
    configured,
    model,
    provider: 'Cloudflare Workers AI',
  });
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  if (!isAllowedOrigin(context.request)) {
    return jsonResponse({ ok: false, code: 'FORBIDDEN_ORIGIN', error: 'طلب غير مصرح به.' }, 403);
  }

  const ai = context.env?.AI;
  if (!ai || typeof ai.run !== 'function') {
    return jsonResponse(
      {
        ok: false,
        code: 'AI_BINDING_MISSING',
        error:
          'لم يتم تفعيل ربط Cloudflare Workers AI بعد. من لوحة Cloudflare Pages افتح Settings ← Bindings ← Add ← Workers AI وضع اسم المتغير AI ثم أعد النشر.',
      },
      503
    );
  }

  let bodyText: string;
  try {
    bodyText = await context.request.text();
  } catch {
    return jsonResponse({ ok: false, code: 'INVALID_BODY', error: 'تعذر قراءة بيانات الطلب.' }, 400);
  }

  if (bodyText.length > 131_072) {
    return jsonResponse(
      { ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'حجم المحادثة كبير جداً — ابدأ محادثة جديدة.' },
      413
    );
  }

  let payload: {
    messages?: IncomingMessage[];
    tools?: ToolDefinition[];
    appContext?: AppContextSnapshot;
    allowTools?: boolean;
  };
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return jsonResponse({ ok: false, code: 'INVALID_JSON', error: 'صيغة JSON غير صالحة.' }, 400);
  }

  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    return jsonResponse({ ok: false, code: 'EMPTY_MESSAGES', error: 'الرسالة مطلوبة.' }, 400);
  }

  const sanitizedMessages: Array<Record<string, unknown>> = [
    {
      role: 'system',
      content: buildSystemPrompt(payload.appContext || {}),
    },
  ];

  const recentMessages = payload.messages.slice(-20);
  for (const msg of recentMessages) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'tool') continue;
    const entry: Record<string, unknown> = {
      role: msg.role,
      content: clampText(msg.content, 8000),
    };
    if (msg.role === 'tool' && msg.name && ALLOWED_TOOL_NAMES.has(msg.name)) {
      entry.name = msg.name;
    }
    sanitizedMessages.push(entry);
  }

  const validatedTools: ToolDefinition[] = [];
  const allowedInRequest = new Set<string>();
  if (payload.allowTools !== false && Array.isArray(payload.tools)) {
    for (const t of payload.tools) {
      if (!t || typeof t !== 'object') continue;
      const name = typeof t.name === 'string' ? t.name.trim() : '';
      if (!name || !ALLOWED_TOOL_NAMES.has(name) || allowedInRequest.has(name)) continue;
      allowedInRequest.add(name);
      validatedTools.push({
        name,
        description: clampText(t.description || '', 400),
        parameters:
          t.parameters && typeof t.parameters === 'object'
            ? t.parameters
            : { type: 'object', properties: {} },
      });
    }
  }

  const primaryModel = context.env?.AI_MODEL?.trim() || DEFAULT_PRIMARY_MODEL;
  const fallbackModel = context.env?.AI_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL;

  const runModel = async (modelId: string) => {
    const input: Record<string, unknown> = {
      messages: sanitizedMessages,
      max_tokens: 1024,
      temperature: 0.2,
    };
    if (validatedTools.length > 0) {
      input.tools = validatedTools;
    }
    return ai.run(modelId, input);
  };

  let usedModel = primaryModel;
  let rawResult: unknown;
  try {
    rawResult = await runModel(primaryModel);
  } catch (primaryErr) {
    if (fallbackModel && fallbackModel !== primaryModel) {
      try {
        usedModel = fallbackModel;
        rawResult = await runModel(fallbackModel);
      } catch (fallbackErr) {
        const msg =
          fallbackErr instanceof Error
            ? fallbackErr.message
            : primaryErr instanceof Error
              ? primaryErr.message
              : 'تعذر الاتصال بخدمة Cloudflare Workers AI';
        return jsonResponse(
          {
            ok: false,
            code: 'AI_INFERENCE_ERROR',
            error: `تعذر الحصول على رد من Cloudflare AI: ${clampText(msg, 220)}`,
          },
          502
        );
      }
    } else {
      const msg =
        primaryErr instanceof Error
          ? primaryErr.message
          : 'تعذر الاتصال بخدمة Cloudflare Workers AI';
      return jsonResponse(
        {
          ok: false,
          code: 'AI_INFERENCE_ERROR',
          error: `تعذر الحصول على رد من Cloudflare AI: ${clampText(msg, 220)}`,
        },
        502
      );
    }
  }

  const normalized = normalizeAiResponse(rawResult, allowedInRequest);

  return jsonResponse({
    ok: true,
    model: usedModel,
    response: normalized.response,
    tool_calls: normalized.tool_calls,
    usage: normalized.usage ?? null,
  });
}
