import type {
  CustomerAccountType,
  CustomerPaymentMethod,
  ExpenseCostType,
  Order,
  OrderItem,
  OrderType,
  PaymentMethod,
  WasteLogKind,
  WasteReason,
} from './types';

export type AiRole = 'user' | 'assistant' | 'tool';

export interface AiWireMessage {
  role: AiRole;
  content: string;
  name?: string;
}

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface AiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface AiServiceStatus {
  ok: boolean;
  configured: boolean;
  model: string;
  provider?: string;
  error?: string;
}

export interface AiApiResponse {
  ok: boolean;
  model?: string;
  response?: string;
  tool_calls?: AiToolCall[];
  code?: string;
  error?: string;
}

export type StatementKind = 'customer' | 'supplier' | 'financial' | 'table';

export interface StatementSummaryMetric {
  label: string;
  value: string;
  tone?: 'default' | 'positive' | 'negative' | 'accent';
}

export interface StatementLedgerRow {
  date: string;
  ref: string;
  description: string;
  debit?: number | null;
  credit?: number | null;
  balance?: number | null;
  note?: string;
}

export interface AccountStatementDocument {
  id: string;
  kind: StatementKind;
  title: string;
  subtitle: string;
  periodLabel: string;
  generatedAt: string;
  tenantName: string;
  branchName: string;
  currencyCode: string;
  currencySymbol: string;
  subjectName?: string;
  subjectPhone?: string;
  subjectMeta?: string;
  metrics: StatementSummaryMetric[];
  rows: StatementLedgerRow[];
  csvFilename: string;
  csvHeaders: string[];
  csvRows: Array<Array<string | number>>;
}

export interface PendingInvoiceActionPayload {
  items: OrderItem[];
  orderType: OrderType;
  tableNumber: string;
  customerName: string;
  customerPhone: string;
  paymentMethod: PaymentMethod;
  cashReceived: number;
  splitCash: number;
  splitCard: number;
  discountMode: 'fixed' | 'percent';
  discountValue: number;
  notes: string;
  subtotal: number;
  discountAmount: number;
  vatAmount: number;
  grandTotal: number;
  hasOpenShift: boolean;
  warnings: string[];
}

export interface PendingExpenseActionPayload {
  title: string;
  category: string;
  costType?: ExpenseCostType;
  amount: number;
  expenseDate: string;
  notes: string;
}

export interface PendingOpenShiftActionPayload {
  openingCash: number;
  notes: string;
}

export interface PendingToggleProductActionPayload {
  productId: string;
  productName: string;
  currentAvailable: boolean;
  targetAvailable: boolean;
}

export interface PendingCustomerPaymentActionPayload {
  customerId: string;
  customerName: string;
  customerPhone: string;
  amount: number;
  method: CustomerPaymentMethod;
  paymentDate: string;
  referenceNote: string;
  currentBalance: number;
  projectedBalance: number;
}

export interface PendingSupplierPaymentActionPayload {
  supplierId: string;
  supplierName: string;
  supplierPhone: string;
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  paymentDate: string;
  note: string;
  currentBalance: number;
  openInvoicesCount: number;
  projectedBalance: number;
}

export interface PendingPartyCreateActionPayload {
  partyKind: 'customer' | 'supplier';
  name: string;
  phone: string;
  customerType?: CustomerAccountType;
  creditEnabled?: boolean;
  creditLimit: number;
  paymentTermsDays: number;
  openingBalance: number;
  vatNumber: string;
  notes: string;
}

export interface PendingWasteActionPayload {
  kind: WasteLogKind;
  itemId: string | null;
  itemName: string;
  unit: string;
  qty: number;
  unitCost: number;
  estimatedTotalCost: number;
  reason: WasteReason;
  wasteDate: string;
  notes: string;
  deductStock: boolean;
}

export type PendingAiAction =
  | {
      id: string;
      kind: 'create_invoice';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      issuedOrder?: Order;
      payload: PendingInvoiceActionPayload;
    }
  | {
      id: string;
      kind: 'record_expense';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      payload: PendingExpenseActionPayload;
    }
  | {
      id: string;
      kind: 'open_shift';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      payload: PendingOpenShiftActionPayload;
    }
  | {
      id: string;
      kind: 'toggle_product_availability';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      payload: PendingToggleProductActionPayload;
    }
  | {
      id: string;
      kind: 'record_customer_payment';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      payload: PendingCustomerPaymentActionPayload;
    }
  | {
      id: string;
      kind: 'record_supplier_payment';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      payload: PendingSupplierPaymentActionPayload;
    }
  | {
      id: string;
      kind: 'add_customer_or_supplier';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      payload: PendingPartyCreateActionPayload;
    }
  | {
      id: string;
      kind: 'record_waste';
      title: string;
      summary: string;
      status: 'pending' | 'executed' | 'cancelled' | 'failed';
      error?: string;
      resultMessage?: string;
      payload: PendingWasteActionPayload;
    };

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  model?: string;
  toolsUsed?: string[];
  statements?: AccountStatementDocument[];
  invoices?: Order[];
  pendingActions?: PendingAiAction[];
  error?: boolean;
}
