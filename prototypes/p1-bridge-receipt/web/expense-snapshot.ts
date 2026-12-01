import { formatCentsToYuan } from "./bridge-command.js";

export interface SnapshotExpense {
  id: string;
  title: string;
  amount_cents: number;
  paid_on: string | null;
  category: string;
  notes: string;
  created_at: string | null;
  updated_at: string | null;
  origin: {
    source_kind: "desktop_local" | "mobile_self" | "mobile_other";
    origin_operation: { operation_id: string } | null;
  };
}

const moneyLabels = {
  paid_cents: "实付",
  refunded_cents: "已退款",
  reimbursed_cents: "已报销",
  pending_refund_cents: "待退款",
  pending_reimbursement_cents: "待报销",
  net_expense_cents: "净支出",
  net_outlay_cents: "净实付",
  over_recovered_cents: "超额收回",
} as const;

export interface DesktopSnapshot {
  revision_id: string;
  expenses: SnapshotExpense[];
  ledger_summary: Record<keyof typeof moneyLabels, number | null> & {
    included_cny_paid_cents: number;
    is_complete_trip_total: boolean;
    excluded_expense_count: number;
    excluded_adjustment_count: number;
  };
  coverage: {
    is_complete_trip_ledger: boolean;
    omitted_expense_fields: string[];
    adjustment_count: number;
  };
}

function money(cents: number | null): string {
  if (cents === null) return "未知";
  return (cents < 0 ? "−¥" : "¥") + formatCentsToYuan(Math.abs(cents));
}

export function rowAmount(cents: number, snapshotCents?: number): string {
  if (snapshotCents !== undefined && cents !== snapshotCents)
    return `本机 ${money(cents)} · 快照 ${money(snapshotCents)}`;
  return money(cents);
}

export function snapshotAmounts(snapshot: DesktopSnapshot, additionalLocalCount: number, differingAmounts: number) {
  const amounts = snapshot.ledger_summary;
  const coverage = snapshot.coverage;
  const count = snapshot.expenses.length;
  let summary: string;
  if (amounts.paid_cents === null) {
    summary = `已纳入 ${count} 笔人民币消费 · 小计 ${money(amounts.included_cny_paid_cents)} · 全部实付未知`;
  } else if (additionalLocalCount || differingAmounts || !amounts.is_complete_trip_total || !coverage.is_complete_trip_ledger) {
    summary = `桌面快照 ${count} 笔 · 实付 ${money(amounts.paid_cents)}`;
  } else {
    summary = `共 ${count} 笔 · 合计 ${money(amounts.paid_cents)}`;
  }
  if (additionalLocalCount) summary += ` · 另有 ${additionalLocalCount} 笔本机记录未计入快照`;
  if (differingAmounts) summary += ` · ${differingAmounts} 笔快照金额与本机不同`;
  const notices: string[] = [];
  if (amounts.excluded_expense_count) notices.push(`${amounts.excluded_expense_count} 笔消费未纳入人民币小计`);
  if (coverage.adjustment_count) notices.push(`${coverage.adjustment_count} 笔退款或报销的明细未纳入快照`);
  if (amounts.excluded_adjustment_count) notices.push(`其中 ${amounts.excluded_adjustment_count} 笔未纳入回款及净额汇总`);
  if (coverage.omitted_expense_fields.length) notices.push(`省略字段：${coverage.omitted_expense_fields.join("、")}`);
  const totals = (Object.keys(moneyLabels) as Array<keyof typeof moneyLabels>)
    .map(key => moneyLabels[key] + "：" + money(amounts[key])).join(" · ");
  return { summary, totals, notice: notices.join("。") };
}

export const snapshotOrigin = { desktop_local: "桌面", mobile_self: "本机", mobile_other: "其他手机" };
