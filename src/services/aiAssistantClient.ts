import type {
  AccountStatementDocument,
  AiApiResponse,
  AiChatMessage,
  AiServiceStatus,
  AiWireMessage,
  PendingAiAction,
} from '../contracts/aiTypes';
import type { Order } from '../contracts/types';
import { db } from '../db/dexie';
import {
  executeAiToolCall,
  getAvailableAiTools,
  type AiExecutionContext,
} from './aiAssistantTools';
import { getRoleLabelAr } from './entitlements';
import { toLocalDateIso } from './formatters';

const MAX_TOOL_ROUNDS = 4;

export async function checkAiServiceStatus(): Promise<AiServiceStatus> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      configured: false,
      model: '',
      error: 'الجهاز غير متصل بالإنترنت.',
    };
  }
  try {
    const res = await fetch('/api/ai', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        configured: false,
        model: '',
        error: 'خدمة /api/ai غير متاحة في هذه البيئة المحلية (تعمل تلقائياً على Cloudflare Pages).',
      };
    }
    const data = (await res.json()) as AiServiceStatus;
    return {
      ok: Boolean(data.ok),
      configured: Boolean(data.configured),
      model: data.model || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      provider: data.provider || 'Cloudflare Workers AI',
      error: data.error,
    };
  } catch {
    return {
      ok: false,
      configured: false,
      model: '',
      error: 'تعذر الوصول إلى خادم Cloudflare Workers AI.',
    };
  }
}

async function buildAppContextSnapshot(
  ctx: AiExecutionContext,
  currentRoute: string
): Promise<Record<string, unknown>> {
  const [products, openShift] = await Promise.all([
    db.products.where('tenant_id').equals(ctx.tenant.id).toArray(),
    db.shifts
      .where('[tenant_id+branch_id+status]')
      .equals([ctx.tenant.id, ctx.branch.id, 'open'])
      .first(),
  ]);

  return {
    tenantName: ctx.tenant.name_ar,
    branchName: ctx.branch.name,
    currencyCode: ctx.tenant.currency_code,
    currencySymbol: ctx.tenant.currency_symbol,
    vatMode: ctx.tenant.vat_mode,
    vatRate: ctx.tenant.vat_rate,
    todayIso: toLocalDateIso(),
    staffName: ctx.staff?.name || (ctx.isSuperAdmin ? 'مالك النظام' : 'الموظف'),
    staffRole: ctx.isSuperAdmin
      ? 'مالك النظام'
      : ctx.staff
        ? getRoleLabelAr(ctx.staff.role)
        : 'موظف',
    hasOpenShift: Boolean(openShift),
    openShiftNumber: openShift?.shift_number ?? null,
    currentRoute,
    totalProductsCount: products.length,
    menuSample: products.slice(0, 80).map((p) => ({
      id: p.id,
      name_ar: p.name_ar,
      name_en: p.name_en,
      price: p.price,
      available: p.available,
    })),
  };
}

export async function runAiAssistantTurn(params: {
  history: AiChatMessage[];
  userText: string;
  ctx: AiExecutionContext;
  currentRoute: string;
  signal?: AbortSignal;
}): Promise<{
  assistantMessage: AiChatMessage;
  bindingMissing?: boolean;
}> {
  const { history, userText, ctx, currentRoute, signal } = params;
  const nowIso = new Date().toISOString();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      assistantMessage: {
        id: `msg_err_${Date.now()}`,
        role: 'assistant',
        content: '📴 المساعد الذكي يحتاج اتصالاً بالإنترنت للتواصل مع Cloudflare Workers AI. بمجرد عودة الاتصال أعد المحاولة.',
        createdAt: nowIso,
        error: true,
      },
    };
  }

  const tools = getAvailableAiTools(ctx);
  const appContext = await buildAppContextSnapshot(ctx, currentRoute);

  const wireMessages: AiWireMessage[] = history
    .filter((m) => !m.error && (m.role === 'user' || m.role === 'assistant'))
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.content }));

  wireMessages.push({ role: 'user', content: userText });

  const collectedStatements: AccountStatementDocument[] = [];
  const collectedInvoices: Order[] = [];
  const collectedPendingActions: PendingAiAction[] = [];
  const toolsUsed = new Set<string>();
  let lastModel = '';
  let finalReply = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const isFinalRound = round === MAX_TOOL_ROUNDS - 1;
    let res: Response;
    try {
      res = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          messages: wireMessages,
          tools: isFinalRound ? [] : tools,
          allowTools: !isFinalRound,
          appContext,
        }),
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      return {
        assistantMessage: {
          id: `msg_err_${Date.now()}`,
          role: 'assistant',
          content: '⚠️ تعذر الاتصال بالمساعد الذكي. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.',
          createdAt: new Date().toISOString(),
          error: true,
        },
      };
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        bindingMissing: true,
        assistantMessage: {
          id: `msg_err_${Date.now()}`,
          role: 'assistant',
          content:
            '⚙️ نقطة الاتصال `/api/ai` تعمل تلقائياً عند النشر على Cloudflare Pages مع ربط Workers AI (باسم `AI`).',
          createdAt: new Date().toISOString(),
          error: true,
        },
      };
    }

    const data = (await res.json()) as AiApiResponse;
    if (!res.ok || !data.ok) {
      const bindingMissing = data.code === 'AI_BINDING_MISSING';
      return {
        bindingMissing,
        assistantMessage: {
          id: `msg_err_${Date.now()}`,
          role: 'assistant',
          content:
            data.error ||
            '⚠️ حدث خطأ أثناء الاتصال بـ Cloudflare Workers AI. حاول مجدداً بعد قليل.',
          createdAt: new Date().toISOString(),
          error: true,
        },
      };
    }

    if (data.model) lastModel = data.model;
    const toolCalls = Array.isArray(data.tool_calls) ? data.tool_calls : [];

    if (toolCalls.length === 0) {
      finalReply = (data.response || '').trim();
      break;
    }

    // Record assistant's tool call turn in Cloudflare Workers AI traditional format
    wireMessages.push({
      role: 'assistant',
      content: JSON.stringify(
        toolCalls.map((tc) => ({ name: tc.name, arguments: tc.arguments }))
      ),
    });

    for (const tc of toolCalls) {
      toolsUsed.add(tc.name);
      const outcome = await executeAiToolCall(tc, ctx);
      if (outcome.statement) collectedStatements.push(outcome.statement);
      if (outcome.invoices && outcome.invoices.length > 0) {
        collectedInvoices.push(...outcome.invoices);
      }
      if (outcome.pendingAction) {
        collectedPendingActions.push(outcome.pendingAction);
      }
      wireMessages.push({
        role: 'tool',
        name: tc.name,
        content: JSON.stringify(outcome.resultForModel),
      });
    }
  }

  if (!finalReply) {
    if (collectedPendingActions.length > 0) {
      finalReply = 'جهّزت الطلب لك بالأسفل — راجع التفاصيل واضغط على زر التأكيد للتنفيذ الفوري.';
    } else if (collectedStatements.length > 0) {
      finalReply = 'تم تجهيز كشف الحساب بنجاح — يمكنك معاينته وطباعته أو تصديره بصيغة CSV من البطاقة بالأسفل.';
    } else {
      finalReply = 'تم تنفيذ الطلب بنجاح.';
    }
  }

  // Deduplicate invoices by id
  const uniqueInvoices = Array.from(
    new Map(collectedInvoices.map((inv) => [inv.id, inv])).values()
  );

  return {
    assistantMessage: {
      id: `msg_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      content: finalReply,
      createdAt: new Date().toISOString(),
      model: lastModel || undefined,
      toolsUsed: Array.from(toolsUsed),
      statements: collectedStatements.length > 0 ? collectedStatements : undefined,
      invoices: uniqueInvoices.length > 0 ? uniqueInvoices : undefined,
      pendingActions: collectedPendingActions.length > 0 ? collectedPendingActions : undefined,
    },
  };
}
