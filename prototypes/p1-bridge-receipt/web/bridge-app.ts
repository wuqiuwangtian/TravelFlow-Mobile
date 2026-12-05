import { Capacitor, registerPlugin } from "./capacitor-core.js";
import { createExchangeQueue, createForegroundSync, interruptedExchange, type ForegroundSyncResult } from "./foreground-sync.js";
import { renderItinerary, type ItinerarySnapshot } from "./itinerary-snapshot.js";
import { rowAmount, snapshotAmounts, snapshotOrigin, type DesktopSnapshot, type SnapshotExpense } from "./expense-snapshot.js";
import { summarizeLedger } from "./ledger-core.js";
import {
  MAX_AMOUNT_CENTS,
  OFFLINE_BASELINE_SOURCE,
  OFFLINE_BRANCH_ID,
  OFFLINE_INITIAL_REVISION_ID,
  OFFLINE_TRAVEL_ID,
  type ExpenseCreateIntent,
  type ExpensePatchIntent,
  type ReceiptLookupIntent,
  buildExpensePatchIntent,
  buildOfflineExpenseCreateIntent,
  buildReceiptLookupIntent,
  canonicalizeControlDocument,
  canonicalizeQueryDocument,
  formatCentsToYuan,
  parseDecimalYuanToCents,
  parseStrictAmountCents,
  validateExpenseCreateAmount,
  validateExpenseNotes,
  validateExpenseTitle,
} from "./bridge-command.js";

type ScenarioName =
  | "before-commit"
  | "after-commit-drop-reply"
  | "lock-busy-commit"
  | "lock-busy-rollback"
  | "bound-int32-max"
  | "bound-int32-over"
  | "bound-max-cents";

type CreateScenarioName =
  | "create-before-commit"
  | "create-after-commit"
  | "create-conflict-amount"
  | "create-conflict-share"
  | "create-boundary-fields-scope"
  | "create-boundary-over-20"
  | "create-boundary-cap-2000"
  | "create-pending-ec10"
  | "create-pending-ec10-saved"
  | "create-pending-ec07";

type FaultMode = "none" | "before_commit" | "after_commit_drop_reply";

interface DesktopCreateFixture {
  command: ExpenseCreateIntent;
  receipt_query: ReceiptLookupIntent;
}

interface SyntheticPrincipal {
  authenticated: boolean;
  can_query: boolean;
  can_write: boolean;
  dataset_id: string;
  source_device_id: string;
}

interface CreatePendingRecord {
  operationId: string;
  datasetId: string;
  sourceDeviceId: string;
  expectedRevisionId: string;
  rawCommandJson: string;
  canonicalIntentJson: string;
  intentSha256: string;
  recoveryState: string;
  lastError: string | null;
}

interface CreatePendingStateResult {
  pending: CreatePendingRecord | null;
  confirmedOp: string | null;
  confirmedRevisionId: string | null;
}

interface CreateExecuteResult {
  accepted: boolean;
  kind?: "committed";
  replayed?: boolean;
  effect?: "changed";
  result_revision_id?: string;
  error?: string;
}

interface CreateLookupResult {
  accepted: boolean;
  state?: "committed" | "not_found_at_settled_read" | "pending_busy";
  receipt?: {
    effect: string;
    result_revision_id: string;
  };
  error?: string;
}

interface CreateExpenseRow {
  id: string;
  title: string;
  amount_cents: number;
  currency: string;
  paid_on: string | null;
  category: string;
  day: number | null;
  activity_id: string | null;
  notes: string;
  receipt_ids: string[];
  budget_item_id: string | null;
  settles_budget: boolean;
}

interface CreateInspectStateResult {
  seeded: boolean;
  headRevisionId: string | null;
  expenseCount: number;
  totalCents: number;
  pageOffset: number;
  pageLimit: number;
  hasMoreExpenses: boolean;
  expenses: CreateExpenseRow[];
  revisions: Array<{
    revision_id: string;
    parent_revision_id: string | null;
    expense_count: number;
    total_cents: number;
    snapshot_sha256: string;
    snapshot?: { expenses: CreateExpenseRow[] };
  }>;
  revisionCount: number;
  receiptCount: number;
  outboxCount: number;
  receipts: Array<{
    dataset_id: string;
    source_device_id: string;
    operation_id: string;
    intent_json: string;
    effect: string;
    result_revision_id: string;
  }>;
  outbox: Array<{
    dataset_id: string;
    source_device_id: string;
    operation_id: string;
    result_revision_id: string;
  }>;
  journal: string;
  sqlite: string;
  callerPid: number;
  receiptReadCount: number;
  pending: CreatePendingRecord | null;
  confirmedOp: string | null;
  confirmedRevisionId: string | null;
}

interface PendingRecord {
  operationId: string;
  intentJson: string;
  amountCents: number;
  expectedRevision: number;
}

interface PendingStateResult {
  pending: PendingRecord | null;
  confirmedOp: string | null;
  confirmedRev: number;
  confirmedIntentJson: string | null;
  confirmedAmountCents: number;
  confirmedExpectedRevision: number;
}

interface SubmitResult {
  status: "committed" | "replayed" | "intent_conflict" | "stale_head";
  operationId: string;
  revision: number;
}

interface LookupResult {
  status: "confirmed" | "no_receipt" | "pending_busy" | "intent_conflict";
  operationId: string;
  revision: number;
  plainReceipts: number;
  callerPid: number;
}

interface InspectStateResult {
  scenario: string;
  seeded: boolean;
  head: number;
  cents: number;
  historyCount: number;
  receiptCount: number;
  outboxCount: number;
  opReceiptCount: number;
  opOutboxCount: number;
  opHistoryCount: number;
  ticketExists: boolean;
  ticketIntact: boolean;
  ticketText: string | null;
  unmanagedIntact: boolean;
  journal: string;
  sqlite: string;
  callerPid: number;
  pending: PendingRecord | null;
  confirmedOp: string | null;
  confirmedRev: number;
  committedIntent: string | null;
}

interface P1BridgeReceiptPlugin {
  seedScenario(options: { scenario: ScenarioName }): Promise<InspectStateResult>;
  savePendingIntent(options: {
    scenario: ScenarioName;
    operationId: string;
    intentJson: string;
    amountCents: number;
    expectedRevision: number;
  }): Promise<PendingStateResult>;
  loadPendingIntent(options: { scenario: ScenarioName }): Promise<PendingStateResult>;
  confirmPendingIntent(options: {
    scenario: ScenarioName;
    operationId: string;
    revision: number;
  }): Promise<PendingStateResult>;
  submitExpensePatch(options: {
    scenario: ScenarioName;
    operationId: string;
    intentJson: string;
    amountCents: number;
    expectedRevision: number;
    faultMode: FaultMode;
  }): Promise<SubmitResult>;
  lookupReceipt(options: {
    scenario: ScenarioName;
    operationId: string;
    intentJson: string;
    queryJson: string;
  }): Promise<LookupResult>;
  inspectState(options: {
    scenario: ScenarioName;
    operationId?: string;
  }): Promise<InspectStateResult>;
  holdWriterLock(options: {
    scenario: ScenarioName;
    operationId: string;
    intentJson: string;
    amountCents: number;
    expectedRevision: number;
    commitOnRelease: boolean;
  }): Promise<{ writerPid: number; callerPid: number }>;
  releaseWriterLock(options: { scenario: ScenarioName }): Promise<{ writerPid: number; callerPid: number }>;
  seedCreateScenario(options: {
    scenario: CreateScenarioName;
    datasetId: string;
    travelId: string;
    branchId: string;
    initialRevisionId: string;
    initialCount?: number;
  }): Promise<CreateInspectStateResult>;
  saveCreatePendingIntent(options: {
    scenario: CreateScenarioName;
    operationId: string;
    rawCommandJson: string;
    canonicalIntentJson: string;
    recoveryState?: string;
  }): Promise<CreatePendingStateResult>;
  updateCreatePendingStatus(options: {
    scenario: CreateScenarioName;
    operationId: string;
    recoveryState: string;
    lastError: string | null;
  }): Promise<CreatePendingStateResult>;
  holdCreateWriterLock(options: { scenario: CreateScenarioName }): Promise<{ writerPid: number; callerPid: number }>;
  releaseCreateWriterLock(options: { scenario: CreateScenarioName }): Promise<{ writerPid: number; callerPid: number }>;
  loadCreatePendingIntent(options: { scenario: CreateScenarioName }): Promise<CreatePendingStateResult>;
  confirmCreatePendingIntent(options: {
    scenario: CreateScenarioName;
    operationId: string;
    revisionId: string;
  }): Promise<CreatePendingStateResult>;
  submitExpenseCreate(options: {
    scenario: CreateScenarioName;
    principal: SyntheticPrincipal;
    rawCommandJson: string;
    canonicalIntentJson: string;
    faultMode: FaultMode;
  }): Promise<CreateExecuteResult>;
  submitCreateNotesPatch(options: {
    scenario: CreateScenarioName;
    principal: SyntheticPrincipal;
    rawCommandJson: string;
    canonicalIntentJson: string;
  }): Promise<CreateExecuteResult>;
  lookupCreateReceipt(options: {
    scenario: CreateScenarioName;
    datasetId: string;
    sourceDeviceId: string;
    operationId: string;
    canonicalIntentJson?: string;
    principal: SyntheticPrincipal;
  }): Promise<CreateLookupResult>;
  inspectCreateState(options: {
    scenario: CreateScenarioName;
    pageOffset?: number;
    pageLimit?: number;
  }): Promise<CreateInspectStateResult>;
  readCreateRevisionPage(options: {
    scenario: CreateScenarioName;
    revisionId: string;
    offset?: number;
    limit?: number;
  }): Promise<{
    accepted: boolean;
    error?: string;
    revision_id?: string;
    parent_revision_id?: string | null;
    expense_count?: number;
    total_cents?: number;
    snapshot_sha256?: string;
    offset?: number;
    limit?: number;
    has_more?: boolean;
    expenses?: CreateExpenseRow[];
  }>;
  openRuntimeLedger(): Promise<OfflineTripLedgerState & { sourceDeviceId: string; trip?: ManagerTrip }>;
  initOfflineTripLedger(options: {
    datasetId: string;
    travelId: string;
    branchId: string;
    initialRevisionId: string;
    baselineSource: string;
  }): Promise<OfflineTripLedgerState>;
  saveOfflineTripExpense(options: {
    rawCommandJson: string;
    canonicalIntentJson: string;
  }): Promise<OfflineTripSaveResult>;
  confirmOfflineDelivery(options: { operationId: string; response: unknown }): Promise<{ accepted: boolean }>;
  receiveDesktopCommand(options: { raw: string }): Promise<unknown>;
  inspectOfflineTripLedger(): Promise<OfflineTripLedgerState>;
  exportOfflineOutboxCommands(): Promise<OfflineOutboxExportResult>;
}

interface OfflineTripExpenseRow extends CreateExpenseRow {
  desktop_revision_id: string | null;
  operation_id: string;
  delivery_state: string;
  expected_revision_id: string | null;
  result_revision_id: string | null;
  intent_sha256: string | null;
}

interface OfflineTripOutboxItem {
  seq: number;
  dataset_id: string;
  source_device_id: string;
  operation_id: string;
  entity_id: string;
  expected_revision_id: string;
  result_revision_id: string;
  raw_command_json: string;
  command: ExpenseCreateIntent;
  canonical_intent_json: string;
  intent_sha256: string;
  delivery_state: string;
  receipt_query: ReceiptLookupIntent;
}

interface ManagerTrip {
  branch_title?: string;
  title: string;
  dataset_id: string;
  travel_id: string;
  branch_id: string;
  current_revision_id: string;
}

interface OfflineTripLedgerState {
  desktopSnapshot?: DesktopSnapshot | null;
  itinerarySnapshot?: ItinerarySnapshot | null;
  snapshotLocalMatches?: string[];
  syncedDesktopRevisionId?: string | null;
  initialized: boolean;
  callerPid: number;
  datasetId?: string;
  travelId?: string;
  branchId?: string;
  headRevisionId?: string;
  baselineSource?: string;
  expenseCount: number;
  totalCents: number;
  revisionCount: number;
  receiptCount: number;
  outboxCount: number;
  expenses: OfflineTripExpenseRow[];
  revisions: Array<{
    revision_id: string;
    parent_revision_id: string | null;
    expense_count: number;
    total_cents: number;
    snapshot_sha256: string;
  }>;
  outbox: OfflineTripOutboxItem[];
  journal?: string;
  sqlite?: string;
}

interface OfflineTripSaveResult {
  accepted: boolean;
  replayed?: boolean;
  operation_id?: string;
  entity_id?: string;
  expected_revision_id?: string;
  result_revision_id?: string;
  intent_sha256?: string;
  delivery_state?: string;
  error?: string;
}

interface OfflineOutboxExportResult {
  contract_id: string;
  contract_version: string;
  initialized: boolean;
  dataset_id?: string;
  travel_id?: string;
  branch_id?: string;
  head_revision_id?: string;
  baseline_source?: string;
  count: number;
  items: OfflineTripOutboxItem[];
}

const bridge = registerPlugin<P1BridgeReceiptPlugin>("P1BridgeReceipt");

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const scenarioEl = byId<HTMLSelectElement>("scenario");
const faultModeEl = byId<HTMLSelectElement>("fault-mode");
const amountEl = byId<HTMLInputElement>("amount-cents");
const runtimeEl = byId<HTMLParagraphElement>("runtime");
const ledgerEl = byId<HTMLParagraphElement>("ledger");
const pendingEl = byId<HTMLParagraphElement>("pending-state");
const actionStatusEl = byId<HTMLParagraphElement>("action-status");
const errorEl = byId<HTMLParagraphElement>("error");
const snapshotEl = byId<HTMLPreElement>("snapshot-json");
const createScenarioEl = byId<HTMLSelectElement>("create-scenario");
const createPaidOnEl = byId<HTMLInputElement>("create-paid-on");
const createFaultModeEl = byId<HTMLSelectElement>("create-fault-mode");
const createLedgerEl = byId<HTMLParagraphElement>("create-ledger");
const createPendingStateEl = byId<HTMLParagraphElement>("create-pending-state");
const createPageInfoEl = byId<HTMLParagraphElement>("create-page-info");
const createStatusEl = byId<HTMLParagraphElement>("create-status");

const tripLedgerViewEl = byId<HTMLDivElement>("trip-ledger-view");
const tripEntryViewEl = byId<HTMLDivElement>("trip-entry-view");
const tripMetaEl = byId<HTMLParagraphElement>("trip-meta");
const tripSummaryEl = byId<HTMLParagraphElement>("trip-summary");
const tripSyncStatusEl = byId<HTMLParagraphElement>("trip-sync-status");
const tripExpenseEmptyEl = byId<HTMLDivElement>("trip-expense-empty");
const tripExpenseListEl = byId<HTMLUListElement>("trip-expense-list");
const tripOpenEntryBtn = byId<HTMLButtonElement>("trip-open-entry-btn");
const tripEntryContextEl = byId<HTMLParagraphElement>("trip-entry-context");
const tripEntryTitleEl = byId<HTMLInputElement>("trip-entry-title");
const tripEntryAmountYuanEl = byId<HTMLInputElement>("trip-entry-amount-yuan");
const tripEntryCategoryEl = byId<HTMLSelectElement>("trip-entry-category");
const tripEntryNotesEl = byId<HTMLInputElement>("trip-entry-notes");
const tripEntryErrorEl = byId<HTMLParagraphElement>("trip-entry-error");
const tripEntrySaveBtn = byId<HTMLButtonElement>("trip-entry-save-btn");
const tripEntryCancelBtn = byId<HTMLButtonElement>("trip-entry-cancel-btn");

const CATEGORY_LABELS: Record<string, string> = {
  meal: "餐饮",
  transport: "交通",
  lodging: "住宿",
  ticket: "门票",
  shopping: "购物",
  other: "其他",
};

let offlineSourceDevice = "";
let managerPairing = false;
let ledgerTitle = "";
let ledgerBranchTitle = "";
let currentTripState: OfflineTripLedgerState | null = null;
let tripSaveInFlight = false;
let tripDraftOperationId: string | null = null;
let tripDraftEntityId: string | null = null;
let tripSaveAttemptSeq = 0;
let tripLastAttempt: {
  seq: number;
  outcome: "idle" | "in_flight" | "validation_error" | "save_error" | "saved";
  error: string | null;
  operationId: string | null;
  resultRevisionId: string | null;
} = {
  seq: 0,
  outcome: "idle",
  error: null,
  operationId: null,
  resultRevisionId: null,
};

const buttonIds = [
  "seed-scenario",
  "refresh-state",
  "prepare-pending",
  "submit-patch",
  "recover-pending",
  "replay-confirmed",
  "conflict-check",
] as const;

const createButtonIds = [
  "create-seed",
  "create-prepare-pending",
  "create-submit",
  "create-lookup-only",
  "create-recover",
  "create-advance-head",
  "create-replay",
  "create-check-rejections",
  "create-check-auth",
  "create-page-prev",
  "create-page-next",
] as const;

let lastOutcome: Record<string, unknown> | null = null;
let lastState: InspectStateResult | null = null;
let lastCreateOutcome: Record<string, unknown> | null = null;
let desktopCreateFixture: DesktopCreateFixture | null = null;
let createPageOffset = 0;
const CREATE_PAGE_LIMIT = 20;

const SYNTHETIC_PRINCIPAL: SyntheticPrincipal = {
  authenticated: true,
  can_query: true,
  can_write: true,
  dataset_id: "fixture-dataset",
  source_device_id: "fixture-device",
};

function currentCreateScenario(): CreateScenarioName {
  return createScenarioEl.value as CreateScenarioName;
}

function currentCreateFaultMode(): FaultMode {
  return createFaultModeEl.value as FaultMode;
}

function requireCreateFixture(): DesktopCreateFixture {
  if (!desktopCreateFixture) {
    throw new Error("Desktop create fixture not loaded");
  }
  return desktopCreateFixture;
}

function currentScenario(): ScenarioName {
  return scenarioEl.value as ScenarioName;
}

function currentFaultMode(): FaultMode {
  return faultModeEl.value as FaultMode;
}

function currentAmountCents(): number {
  return parseStrictAmountCents(amountEl.value);
}

function setControlsEnabled(enabled: boolean): void {
  scenarioEl.disabled = !enabled;
  faultModeEl.disabled = !enabled;
  amountEl.disabled = !enabled;
  createScenarioEl.disabled = !enabled;
  createPaidOnEl.disabled = !enabled;
  createFaultModeEl.disabled = !enabled;
  for (const id of buttonIds) {
    byId<HTMLButtonElement>(id).disabled = !enabled;
  }
  for (const id of createButtonIds) {
    byId<HTMLButtonElement>(id).disabled = !enabled;
  }
  tripOpenEntryBtn.disabled = !enabled || !currentTripState?.initialized;
  tripEntryTitleEl.disabled = !enabled;
  tripEntryAmountYuanEl.disabled = !enabled;
  tripEntryCategoryEl.disabled = !enabled;
  tripEntryNotesEl.disabled = !enabled;
  tripEntrySaveBtn.disabled = !enabled || tripSaveInFlight;
  tripEntryCancelBtn.disabled = !enabled;
}

function buildCurrentCreateCommand(): ExpenseCreateIntent {
  const fixture = requireCreateFixture();
  const paidOnRaw = createPaidOnEl.value.trim();
  return {
    ...fixture.command,
    payload: {
      ...fixture.command.payload,
      paid_on: paidOnRaw.length > 0 ? paidOnRaw : null,
    },
  };
}

async function recordUnsupportedCreate(scenario: CreateScenarioName, operationId: string): Promise<void> {
  await bridge.updateCreatePendingStatus({
    scenario,
    operationId,
    recoveryState: "blocked_unsupported_capability",
    lastError: "unsupported_capability",
  });
}

function renderCreateState(state: CreateInspectStateResult): void {
  if (!state.seeded) {
    createLedgerEl.textContent = `新增场景 ${currentCreateScenario()} 尚未初始化`;
    createPendingStateEl.textContent = "本机待发送：无";
    createPageInfoEl.textContent = "明细分页：无数据";
    return;
  }
  const pageSummary = summarizeLedger({
    expenses: state.expenses.map((item) => ({ id: item.id, amount_cents: item.amount_cents })),
    adjustments: [],
  });
  if (state.expenseCount === state.expenses.length && pageSummary.paid_cents !== state.totalCents) {
    throw new Error("Native/TS create ledger total mismatch");
  }
  createPageOffset = state.pageOffset;
  createLedgerEl.textContent =
    `空账本场景 ${currentCreateScenario()} · 头版本 ${state.headRevisionId} · 消费 ${state.expenseCount} 笔` +
    `（合计 ¥${(state.totalCents / 100).toFixed(2)}）· 修订 ${state.revisionCount} · 回执 ${state.receiptCount} · 待发送 ${state.outboxCount}`;
  if (state.pending) {
    const parsedCmd = JSON.parse(state.pending.rawCommandJson) as ExpenseCreateIntent;
    const isVerificationState =
      state.pending.recoveryState === "pending_verification" ||
      state.pending.recoveryState === "pending_busy" ||
      state.pending.recoveryState === "intent_conflict";
    const statusLabel = isVerificationState
      ? "提交结果待核实（未确认）"
      : "本机待发送（未发送／未入账）";
    createPendingStateEl.textContent =
      `${statusLabel}：操作 ${state.pending.operationId}` +
      ` · 状态 ${state.pending.recoveryState}` +
      ` · 金额 ${parsedCmd.payload.amount_cents} 分` +
      ` · 付款日 ${parsedCmd.payload.paid_on ?? "null"}` +
      ` · 基线 ${state.pending.expectedRevisionId}`;
  } else if (state.confirmedOp) {
    createPendingStateEl.textContent =
      `已确认入账：操作 ${state.confirmedOp} · 版本 ${state.confirmedRevisionId}`;
  } else {
    createPendingStateEl.textContent = "本机待发送：无";
  }
  const start = state.expenseCount === 0 ? 0 : state.pageOffset + 1;
  const end = state.pageOffset + state.expenses.length;
  createPageInfoEl.textContent =
    `明细分页：第 ${start}-${end} / 共 ${state.expenseCount} 笔 · 本页 ${state.expenses.length} 笔（¥${(pageSummary.paid_cents / 100).toFixed(2)}）`;
}

async function runCreateAction(label: string, work: () => Promise<Record<string, unknown>>): Promise<void> {
  setControlsEnabled(false);
  errorEl.textContent = "";
  createStatusEl.textContent = `正在执行：${label}`;
  try {
    const outcome = await work();
    lastCreateOutcome = outcome;
    createStatusEl.textContent = `${label}完成：${String(outcome.status ?? "ok")}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    lastCreateOutcome = { status: "error", error: message };
    errorEl.textContent = message;
    createStatusEl.textContent = `${label}失败`;
  } finally {
    setControlsEnabled(true);
  }
}

function renderState(state: InspectStateResult): void {
  lastState = state;
  if (!state.seeded) {
    ledgerEl.textContent = `场景 ${state.scenario} 尚未初始化`;
    pendingEl.textContent = "待核实操作：无";
    snapshotEl.textContent = JSON.stringify(state, null, 2);
    return;
  }
  const summary = summarizeLedger({
    expenses: [{ id: "fixture-expense-1", amount_cents: state.cents }],
    adjustments: [],
  });
  if (summary.paid_cents !== state.cents) {
    throw new Error("Native/TS ledger projection mismatch");
  }
  ledgerEl.textContent =
    `场景 ${state.scenario} · 修订 ${state.head} · 金额 ¥${(summary.paid_cents / 100).toFixed(2)} (${state.cents}分)` +
    ` · 历史 ${state.historyCount} · 回执 ${state.receiptCount} · 待发送 ${state.outboxCount}` +
    ` · 历史票据 ${state.ticketIntact ? "可读" : "缺失"}`;
  if (state.pending) {
    pendingEl.textContent =
      `发现待核实操作：${state.pending.operationId}（预期修订 ${state.pending.expectedRevision} -> ${state.pending.amountCents}分）`;
  } else if (state.confirmedOp) {
    pendingEl.textContent = `已确认操作：${state.confirmedOp}（修订 ${state.confirmedRev}）`;
  } else {
    pendingEl.textContent = "待核实操作：无";
  }
  snapshotEl.textContent = JSON.stringify(state, null, 2);
}

async function refreshState(operationId?: string): Promise<InspectStateResult> {
  const state = await bridge.inspectState({
    scenario: currentScenario(),
    ...(operationId ? { operationId } : {}),
  });
  renderState(state);
  return state;
}

async function persistNewPendingIntent(): Promise<PendingRecord> {
  const scenario = currentScenario();
  const amountCents = currentAmountCents();
  const expectedRevision = 2;
  const operationId = crypto.randomUUID();
  const intent = buildExpensePatchIntent({
    operationId,
    expectedRevision,
    amountCents,
    notes: `p1-bridge-correction:${scenario}:${amountCents}`,
  });
  const intentJson = canonicalizeControlDocument(intent);
  const saved = await bridge.savePendingIntent({
    scenario,
    operationId,
    intentJson,
    amountCents,
    expectedRevision,
  });
  if (!saved.pending || saved.pending.operationId !== operationId || saved.pending.intentJson !== intentJson) {
    throw new Error("Caller pending intent was not durably persisted");
  }
  return saved.pending;
}

async function runAction(label: string, work: () => Promise<Record<string, unknown>>): Promise<void> {
  setControlsEnabled(false);
  errorEl.textContent = "";
  actionStatusEl.textContent = `正在执行：${label}`;
  try {
    const outcome = await work();
    lastOutcome = outcome;
    actionStatusEl.textContent = `${label}完成：${String(outcome.status ?? "ok")}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    lastOutcome = { status: "error", error: message };
    errorEl.textContent = message;
    actionStatusEl.textContent = `${label}失败`;
  } finally {
    setControlsEnabled(true);
  }
}

byId<HTMLButtonElement>("seed-scenario").onclick = () =>
  void runAction("初始化隔离场景", async () => {
    const state = await bridge.seedScenario({ scenario: currentScenario() });
    renderState(state);
    return { status: "seeded", state };
  });

byId<HTMLButtonElement>("refresh-state").onclick = () =>
  void runAction("刷新状态", async () => {
    const state = await refreshState();
    return { status: "refreshed", state };
  });

byId<HTMLButtonElement>("prepare-pending").onclick = () =>
  void runAction("保存待核实意图", async () => {
    const pending = await persistNewPendingIntent();
    const state = await refreshState(pending.operationId);
    return { status: "prepared", pending, state };
  });

byId<HTMLButtonElement>("submit-patch").onclick = () =>
  void runAction("提交虚构消费更正", async () => {
    const scenario = currentScenario();
    const faultMode = currentFaultMode();
    const pending = await persistNewPendingIntent();
    // 持久保存原操作 ID 与意图后再经 Capacitor 桥派发原生写入。
    const result = await bridge.submitExpensePatch({
      scenario,
      operationId: pending.operationId,
      intentJson: pending.intentJson,
      amountCents: pending.amountCents,
      expectedRevision: pending.expectedRevision,
      faultMode,
    });
    if (result.status === "committed" || result.status === "replayed") {
      await bridge.confirmPendingIntent({
        scenario,
        operationId: pending.operationId,
        revision: result.revision,
      });
    }
    const state = await refreshState(pending.operationId);
    return { status: result.status, result, pending, state };
  });

byId<HTMLButtonElement>("recover-pending").onclick = () =>
  void runAction("核实并恢复原操作", async () => {
    const scenario = currentScenario();
    const callerState = await bridge.loadPendingIntent({ scenario });
    if (!callerState.pending) {
      const state = await refreshState(callerState.confirmedOp ?? undefined);
      return {
        status: callerState.confirmedOp ? "already_confirmed" : "idle",
        confirmedOp: callerState.confirmedOp,
        confirmedRev: callerState.confirmedRev,
        state,
      };
    }
    const pending = callerState.pending;
    const queryJson = canonicalizeQueryDocument(buildReceiptLookupIntent(pending.operationId));
    const lookup = await bridge.lookupReceipt({
      scenario,
      operationId: pending.operationId,
      intentJson: pending.intentJson,
      queryJson,
    });
    if (lookup.status === "pending_busy") {
      // 写锁忙时保留原操作 ID 和意图，不重试也不清除。
      const state = await refreshState(pending.operationId);
      return { status: "pending_busy", lookup, pending, state };
    }
    if (lookup.status === "confirmed") {
      await bridge.confirmPendingIntent({
        scenario,
        operationId: pending.operationId,
        revision: lookup.revision,
      });
      const state = await refreshState(pending.operationId);
      return { status: "confirmed_existing", lookup, pending, state };
    }
    if (lookup.status === "no_receipt") {
      const retry = await bridge.submitExpensePatch({
        scenario,
        operationId: pending.operationId,
        intentJson: pending.intentJson,
        amountCents: pending.amountCents,
        expectedRevision: pending.expectedRevision,
        faultMode: "none",
      });
      if (retry.status === "committed" || retry.status === "replayed") {
        await bridge.confirmPendingIntent({
          scenario,
          operationId: pending.operationId,
          revision: retry.revision,
        });
      }
      const state = await refreshState(pending.operationId);
      return { status: `recovered_${retry.status}`, lookup, retry, pending, state };
    }
    const state = await refreshState(pending.operationId);
    return { status: lookup.status, lookup, pending, state };
  });

byId<HTMLButtonElement>("replay-confirmed").onclick = () =>
  void runAction("重放已确认操作", async () => {
    const scenario = currentScenario();
    const callerState = await bridge.loadPendingIntent({ scenario });
    if (!callerState.confirmedOp || !callerState.confirmedIntentJson) {
      throw new Error("No confirmed operation to replay");
    }
    const replay = await bridge.submitExpensePatch({
      scenario,
      operationId: callerState.confirmedOp,
      intentJson: callerState.confirmedIntentJson,
      amountCents: callerState.confirmedAmountCents,
      expectedRevision: callerState.confirmedExpectedRevision,
      faultMode: "none",
    });
    const state = await refreshState(callerState.confirmedOp);
    return { status: replay.status, replay, state };
  });

byId<HTMLButtonElement>("conflict-check").onclick = () =>
  void runAction("验证同ID异意图拒绝", async () => {
    const scenario = currentScenario();
    const callerState = await bridge.loadPendingIntent({ scenario });
    if (!callerState.confirmedOp) {
      throw new Error("No confirmed operation for conflict check");
    }
    const conflictingAmountCents =
      callerState.confirmedAmountCents >= MAX_AMOUNT_CENTS
        ? callerState.confirmedAmountCents - 1
        : callerState.confirmedAmountCents + 1;
    const conflictingIntent = buildExpensePatchIntent({
      operationId: callerState.confirmedOp,
      expectedRevision: callerState.confirmedExpectedRevision,
      amountCents: conflictingAmountCents,
      notes: `conflicting-intent:${scenario}`,
    });
    const conflict = await bridge.submitExpensePatch({
      scenario,
      operationId: callerState.confirmedOp,
      intentJson: canonicalizeControlDocument(conflictingIntent),
      amountCents: conflictingAmountCents,
      expectedRevision: callerState.confirmedExpectedRevision,
      faultMode: "none",
    });
    const state = await refreshState(callerState.confirmedOp);
    return { status: conflict.status, conflict, state };
  });

scenarioEl.onchange = () => {
  void runAction("切换场景", async () => {
    const state = await refreshState();
    return { status: "switched", state };
  });
};

createScenarioEl.onchange = () => {
  void runCreateAction("切换新增场景", async () => {
    createPageOffset = 0;
    const state = await bridge.inspectCreateState({
      scenario: currentCreateScenario(),
      pageOffset: 0,
      pageLimit: CREATE_PAGE_LIMIT,
    });
    renderCreateState(state);
    return { status: "switched", state };
  });
};

byId<HTMLButtonElement>("create-page-prev").onclick = () =>
  void runCreateAction("上一页明细", async () => {
    const nextOffset = Math.max(0, createPageOffset - CREATE_PAGE_LIMIT);
    const state = await bridge.inspectCreateState({
      scenario: currentCreateScenario(),
      pageOffset: nextOffset,
      pageLimit: CREATE_PAGE_LIMIT,
    });
    renderCreateState(state);
    return { status: "paged", state };
  });

byId<HTMLButtonElement>("create-page-next").onclick = () =>
  void runCreateAction("下一页明细", async () => {
    const nextOffset = createPageOffset + CREATE_PAGE_LIMIT;
    const state = await bridge.inspectCreateState({
      scenario: currentCreateScenario(),
      pageOffset: nextOffset,
      pageLimit: CREATE_PAGE_LIMIT,
    });
    renderCreateState(state);
    return { status: "paged", state };
  });

byId<HTMLButtonElement>("create-seed").onclick = () =>
  void runCreateAction("初始化空账本", async () => {
    const fixture = requireCreateFixture();
    const state = await bridge.seedCreateScenario({
      scenario: currentCreateScenario(),
      datasetId: fixture.command.operation.dataset_id,
      travelId: fixture.command.target.travel_id,
      branchId: fixture.command.target.branch_id,
      initialRevisionId: fixture.command.expected_revision_id,
    });
    renderCreateState(state);
    return { status: "seeded", state };
  });

byId<HTMLButtonElement>("create-prepare-pending").onclick = () =>
  void runCreateAction("仅保存待发送新增意图", async () => {
    const scenario = currentCreateScenario();
    const cmd = buildCurrentCreateCommand();
    const rawCommandJson = JSON.stringify(cmd);
    const canonicalIntentJson = canonicalizeControlDocument(cmd);
    const saved = await bridge.saveCreatePendingIntent({
      scenario,
      operationId: cmd.operation.operation_id,
      rawCommandJson,
      canonicalIntentJson,
      recoveryState: "pending_unsent",
    });
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { status: "prepared", pending: saved.pending, state };
  });

byId<HTMLButtonElement>("create-submit").onclick = () =>
  void runCreateAction("提交固定新增午餐", async () => {
    const scenario = currentCreateScenario();
    const faultMode = currentCreateFaultMode();
    const cmd = buildCurrentCreateCommand();
    const rawCommandJson = JSON.stringify(cmd);
    const canonicalIntentJson = canonicalizeControlDocument(cmd);
    await bridge.saveCreatePendingIntent({
      scenario,
      operationId: cmd.operation.operation_id,
      rawCommandJson,
      canonicalIntentJson,
      recoveryState: "pending_verification",
    });
    const result = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson,
      canonicalIntentJson,
      faultMode,
    });
    if (result.accepted && result.result_revision_id) {
      await bridge.confirmCreatePendingIntent({
        scenario,
        operationId: cmd.operation.operation_id,
        revisionId: result.result_revision_id,
      });
    } else if (result.error === "unsupported_capability") {
      await recordUnsupportedCreate(scenario, cmd.operation.operation_id);
    }
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { status: result.accepted ? "committed" : (result.error ?? "rejected"), result, state };
  });

byId<HTMLButtonElement>("create-lookup-only").onclick = () =>
  void runCreateAction("仅核实新增回执", async () => {
    const scenario = currentCreateScenario();
    const callerState = await bridge.loadCreatePendingIntent({ scenario });
    const pending = callerState.pending;
    if (!pending) {
      const state = await bridge.inspectCreateState({ scenario });
      renderCreateState(state);
      return { status: callerState.confirmedOp ? "already_confirmed" : "idle", state };
    }
    const lookup = await bridge.lookupCreateReceipt({
      scenario,
      datasetId: pending.datasetId,
      sourceDeviceId: pending.sourceDeviceId,
      operationId: pending.operationId,
      canonicalIntentJson: pending.canonicalIntentJson,
      principal: SYNTHETIC_PRINCIPAL,
    });
    if (!lookup.accepted && lookup.error === "intent_conflict") {
      await bridge.updateCreatePendingStatus({
        scenario,
        operationId: pending.operationId,
        recoveryState: "intent_conflict",
        lastError: lookup.error,
      });
    } else if (lookup.state === "pending_busy") {
      if (pending.recoveryState !== "blocked_unsupported_capability") {
        await bridge.updateCreatePendingStatus({
          scenario,
          operationId: pending.operationId,
          recoveryState: "pending_busy",
          lastError: "pending_busy",
        });
      }
    } else if (lookup.state === "not_found_at_settled_read") {
      // 能力阻断记录在手动查询缺失时必须保留原阻断原因，不得改写为可重试状态。
      if (pending.recoveryState !== "blocked_unsupported_capability") {
        await bridge.updateCreatePendingStatus({
          scenario,
          operationId: pending.operationId,
          recoveryState: "pending_not_found",
          lastError: null,
        });
      }
    }
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { status: lookup.accepted ? (lookup.state ?? "ok") : (lookup.error ?? "rejected"), lookup, state };
  });

byId<HTMLButtonElement>("create-recover").onclick = () =>
  void runCreateAction("查询并恢复新增消费", async () => {
    const scenario = currentCreateScenario();
    const faultMode = currentCreateFaultMode();
    const callerState = await bridge.loadCreatePendingIntent({ scenario });
    const pending = callerState.pending;
    if (!pending) {
      const state = await bridge.inspectCreateState({ scenario });
      renderCreateState(state);
      return { status: callerState.confirmedOp ? "already_confirmed" : "idle", state };
    }
    if (pending.recoveryState === "blocked_unsupported_capability") {
      // 能力不匹配阻断的输入不得自动裁剪字段重发，保持本机待发送状态。
      const state = await bridge.inspectCreateState({ scenario });
      renderCreateState(state);
      return { status: "blocked_unsupported_capability", pending, state };
    }
    const lookup = await bridge.lookupCreateReceipt({
      scenario,
      datasetId: pending.datasetId,
      sourceDeviceId: pending.sourceDeviceId,
      operationId: pending.operationId,
      canonicalIntentJson: pending.canonicalIntentJson,
      principal: SYNTHETIC_PRINCIPAL,
    });
    if (!lookup.accepted) {
      if (lookup.error === "intent_conflict") {
        await bridge.updateCreatePendingStatus({
          scenario,
          operationId: pending.operationId,
          recoveryState: "intent_conflict",
          lastError: lookup.error,
        });
        const state = await bridge.inspectCreateState({ scenario });
        renderCreateState(state);
        return { status: "intent_conflict", lookup, state };
      }
      throw new Error(`Receipt lookup rejected: ${lookup.error}`);
    }
    if (lookup.state === "pending_busy") {
      await bridge.updateCreatePendingStatus({
        scenario,
        operationId: pending.operationId,
        recoveryState: "pending_busy",
        lastError: "pending_busy",
      });
      const state = await bridge.inspectCreateState({ scenario });
      renderCreateState(state);
      return { status: "pending_busy", lookup, state };
    }
    if (lookup.state === "committed" && lookup.receipt?.result_revision_id) {
      await bridge.confirmCreatePendingIntent({
        scenario,
        operationId: pending.operationId,
        revisionId: lookup.receipt.result_revision_id,
      });
      const state = await bridge.inspectCreateState({ scenario });
      renderCreateState(state);
      return { status: "confirmed_existing", lookup, state };
    }
    if (lookup.state === "not_found_at_settled_read") {
      // 重试提交前先持久标记为结果待核实，避免丢应答重开后仍显示旧的未查到状态。
      await bridge.updateCreatePendingStatus({
        scenario,
        operationId: pending.operationId,
        recoveryState: "pending_verification",
        lastError: null,
      });
      const retry = await bridge.submitExpenseCreate({
        scenario,
        principal: SYNTHETIC_PRINCIPAL,
        rawCommandJson: pending.rawCommandJson,
        canonicalIntentJson: pending.canonicalIntentJson,
        faultMode,
      });
      if (retry.error === "unsupported_capability") {
        await recordUnsupportedCreate(scenario, pending.operationId);
        const state = await bridge.inspectCreateState({ scenario });
        renderCreateState(state);
        return { status: retry.error, result: retry, lookup, state };
      }
      if (!retry.accepted || !retry.result_revision_id) {
        throw new Error(`Retry create failed: ${JSON.stringify(retry)}`);
      }
      await bridge.confirmCreatePendingIntent({
        scenario,
        operationId: pending.operationId,
        revisionId: retry.result_revision_id,
      });
      const verifiedLookup = await bridge.lookupCreateReceipt({
        scenario,
        datasetId: pending.datasetId,
        sourceDeviceId: pending.sourceDeviceId,
        operationId: pending.operationId,
        canonicalIntentJson: pending.canonicalIntentJson,
        principal: SYNTHETIC_PRINCIPAL,
      });
      const state = await bridge.inspectCreateState({ scenario });
      renderCreateState(state);
      return { status: "recovered_by_retry", lookup, retry, verifiedLookup, state };
    }
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { status: lookup.state ?? "unknown", lookup, state };
  });

byId<HTMLButtonElement>("create-advance-head").onclick = () =>
  void runCreateAction("推进分支头备注更正", async () => {
    const scenario = currentCreateScenario();
    const fixture = requireCreateFixture();
    const before = await bridge.inspectCreateState({ scenario });
    if (!before.headRevisionId) {
      throw new Error("Missing current headRevisionId");
    }
    const notesPatch: ExpensePatchIntent = {
      profile: fixture.command.profile,
      kind: "expense.patch",
      operation: {
        ...fixture.command.operation,
        operation_id: "fixture-op-notes",
      },
      target: { ...fixture.command.target },
      expected_revision_id: before.headRevisionId,
      payload: { notes: "虚构更正" },
    };
    const result = await bridge.submitCreateNotesPatch({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(notesPatch),
      canonicalIntentJson: canonicalizeControlDocument(notesPatch),
    });
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { status: result.accepted ? "advanced" : (result.error ?? "rejected"), result, state };
  });

byId<HTMLButtonElement>("create-replay").onclick = () =>
  void runCreateAction("重放原请求与键重排请求", async () => {
    const scenario = currentCreateScenario();
    const fixture = requireCreateFixture();
    const originalCanon = canonicalizeControlDocument(fixture.command);
    const reorderedCommand = {
      ...Object.fromEntries(Object.entries(fixture.command).reverse()),
      payload: Object.fromEntries(Object.entries(fixture.command.payload).reverse()),
    } as ExpenseCreateIntent;
    const reorderedCanon = canonicalizeControlDocument(reorderedCommand);
    if (reorderedCanon !== originalCanon) {
      throw new Error("Reordered command canonical JSON mismatch");
    }
    const replayOriginal = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(fixture.command),
      canonicalIntentJson: originalCanon,
      faultMode: "none",
    });
    const replayReordered = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(reorderedCommand),
      canonicalIntentJson: reorderedCanon,
      faultMode: "none",
    });
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { status: "replayed", replayOriginal, replayReordered, state };
  });

byId<HTMLButtonElement>("create-check-rejections").onclick = () =>
  void runCreateAction("验证冲突与非法金额拒绝", async () => {
    const scenario = currentCreateScenario();
    const fixture = requireCreateFixture();
    const current = await bridge.inspectCreateState({ scenario });
    if (!current.headRevisionId) {
      throw new Error("Missing current headRevisionId");
    }

    const diffAmountCmd: ExpenseCreateIntent = {
      ...fixture.command,
      payload: { ...fixture.command.payload, amount_cents: 8636 },
    };
    const diffAmount = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(diffAmountCmd),
      canonicalIntentJson: canonicalizeControlDocument(diffAmountCmd),
      faultMode: "none",
    });

    const diffShareCmd: ExpenseCreateIntent = {
      ...fixture.command,
      payload: { ...fixture.command.payload, allow_shared_receipts: true },
    };
    const diffShare = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(diffShareCmd),
      canonicalIntentJson: canonicalizeControlDocument(diffShareCmd),
      faultMode: "none",
    });

    const staleBaselineCmd: ExpenseCreateIntent = {
      ...fixture.command,
      operation: { ...fixture.command.operation, operation_id: "fixture-op-second" },
      target: { ...fixture.command.target, entity_id: "fixture-second" },
    };
    const staleBaseline = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(staleBaselineCmd),
      canonicalIntentJson: canonicalizeControlDocument(staleBaselineCmd),
      faultMode: "none",
    });

    const duplicateEntityCmd: ExpenseCreateIntent = {
      ...fixture.command,
      operation: { ...fixture.command.operation, operation_id: "fixture-op-second" },
      expected_revision_id: current.headRevisionId,
    };
    const duplicateEntity = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(duplicateEntityCmd),
      canonicalIntentJson: canonicalizeControlDocument(duplicateEntityCmd),
      faultMode: "none",
    });

    const invalidAmounts: Array<{ amount: unknown; tsError: string; nativeResult: CreateExecuteResult }> = [];
    for (const badAmount of [0, true, 1.25, 10000000000] as unknown[]) {
      const tsCheck = validateExpenseCreateAmount(badAmount);
      if (!("error" in tsCheck)) {
        throw new Error(`Expected TS rejection for ${String(badAmount)}`);
      }
      const badCommand = {
        ...fixture.command,
        operation: { ...fixture.command.operation, operation_id: "fixture-op-second" },
        target: { ...fixture.command.target, entity_id: "fixture-second" },
        expected_revision_id: current.headRevisionId,
        payload: { ...fixture.command.payload, amount_cents: badAmount },
      };
      const nativeResult = await bridge.submitExpenseCreate({
        scenario,
        principal: SYNTHETIC_PRINCIPAL,
        rawCommandJson: JSON.stringify(badCommand),
        canonicalIntentJson: JSON.stringify(badCommand),
        faultMode: "none",
      });
      invalidAmounts.push({ amount: badAmount, tsError: tsCheck.error, nativeResult });
    }

    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return {
      status: "rejections_checked",
      diffAmount,
      diffShare,
      staleBaseline,
      duplicateEntity,
      invalidAmounts,
      state,
    };
  });

byId<HTMLButtonElement>("create-check-auth").onclick = () =>
  void runCreateAction("验证身份与权限拒绝查询", async () => {
    const scenario = currentCreateScenario();
    const fixture = requireCreateFixture();
    const results: Array<{ mismatch: Record<string, unknown>; readsBefore: number; readsAfter: number; response: CreateLookupResult }> = [];
    for (const mismatch of [
      { can_query: false },
      { source_device_id: "fixture-other" },
      { authenticated: false },
    ]) {
      const before = await bridge.inspectCreateState({ scenario });
      const response = await bridge.lookupCreateReceipt({
        scenario,
        datasetId: fixture.receipt_query.operation.dataset_id,
        sourceDeviceId: fixture.receipt_query.operation.source_device_id,
        operationId: fixture.receipt_query.operation.operation_id,
        principal: { ...SYNTHETIC_PRINCIPAL, ...mismatch },
      });
      const after = await bridge.inspectCreateState({ scenario });
      results.push({
        mismatch,
        readsBefore: before.receiptReadCount,
        readsAfter: after.receiptReadCount,
        response,
      });
    }
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { status: "auth_checked", results, state };
  });

// 只读调试接口与受控测试辅助：供 CDP 验证脚本查询最新状态及协调独立写进程锁。
(window as unknown as Record<string, unknown>).__tfP1Bridge = {
  getLastOutcome: () => lastOutcome,
  getLastState: () => lastState,
  getLastCreateOutcome: () => lastCreateOutcome,
  inspectState: (scenario: ScenarioName, operationId?: string) =>
    bridge.inspectState({ scenario, ...(operationId ? { operationId } : {}) }),
  inspectCreateState: (scenario: CreateScenarioName, pageOffset = 0, pageLimit = CREATE_PAGE_LIMIT) =>
    bridge.inspectCreateState({ scenario, pageOffset, pageLimit }),
  readCreateRevisionPage: (scenario: CreateScenarioName, revisionId: string, offset = 0, limit = CREATE_PAGE_LIMIT) =>
    bridge.readCreateRevisionPage({ scenario, revisionId, offset, limit }),
  stageCreateRecoveryConflict: async (scenario: CreateScenarioName, diff: { amount_cents?: number; allow_shared_receipts?: boolean }) => {
    const fixture = requireCreateFixture();
    await bridge.seedCreateScenario({
      scenario,
      datasetId: fixture.command.operation.dataset_id,
      travelId: fixture.command.target.travel_id,
      branchId: fixture.command.target.branch_id,
      initialRevisionId: fixture.command.expected_revision_id,
    });
    const originalCanon = canonicalizeControlDocument(fixture.command);
    const committed = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(fixture.command),
      canonicalIntentJson: originalCanon,
      faultMode: "none",
    });
    const conflictingCommand: ExpenseCreateIntent = {
      ...fixture.command,
      payload: { ...fixture.command.payload, ...diff },
    };
    const conflictingCanon = canonicalizeControlDocument(conflictingCommand);
    const saved = await bridge.saveCreatePendingIntent({
      scenario,
      operationId: fixture.command.operation.operation_id,
      rawCommandJson: JSON.stringify(conflictingCommand),
      canonicalIntentJson: conflictingCanon,
    });
    const state = await bridge.inspectCreateState({ scenario });
    renderCreateState(state);
    return { committed, saved, conflictingCanon, state };
  },
  submitMismatchedCreateIntent: async (scenario: CreateScenarioName) => {
    const fixture = requireCreateFixture();
    const rawWith8636: ExpenseCreateIntent = {
      ...fixture.command,
      operation: { ...fixture.command.operation, operation_id: "fixture-op-mismatch" },
      target: { ...fixture.command.target, entity_id: "fixture-mismatch" },
      payload: { ...fixture.command.payload, amount_cents: 8636 },
    };
    const canonWith8635 = canonicalizeControlDocument({
      ...rawWith8636,
      payload: { ...rawWith8636.payload, amount_cents: 8635 },
    });
    return bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(rawWith8636),
      canonicalIntentJson: canonWith8635,
      faultMode: "none",
    });
  },
  runCreateBoundaryFieldsAndScope: async () => {
    const scenario: CreateScenarioName = "create-boundary-fields-scope";
    const fixture = requireCreateFixture();
    await bridge.seedCreateScenario({
      scenario,
      datasetId: fixture.command.operation.dataset_id,
      travelId: fixture.command.target.travel_id,
      branchId: fixture.command.target.branch_id,
      initialRevisionId: fixture.command.expected_revision_id,
    });

    const fieldCases: Array<{ label: string; patch: Record<string, unknown>; result: CreateExecuteResult }> = [];
    for (const [label, patch] of [
      ["paid_on", { paid_on: "2026-11-24" }],
      ["day", { day: 1 }],
      ["activity_id", { activity_id: "fixture-act-1" }],
      ["receipt_ids", { receipt_ids: ["fixture-rcpt-1"] }],
      ["budget_item_id", { budget_item_id: "fixture-budget-1" }],
      ["settles_budget", { settles_budget: true }],
      ["category", { category: "flight" }],
      ["currency", { currency: "USD" }],
    ] as Array<[string, Record<string, unknown>]>) {
      const cmd = {
        ...fixture.command,
        operation: { ...fixture.command.operation, operation_id: `fixture-op-field-${label}` },
        payload: { ...fixture.command.payload, ...patch },
      } as ExpenseCreateIntent;
      const result = await bridge.submitExpenseCreate({
        scenario,
        principal: SYNTHETIC_PRINCIPAL,
        rawCommandJson: JSON.stringify(cmd),
        canonicalIntentJson: canonicalizeControlDocument(cmd),
        faultMode: "none",
      });
      fieldCases.push({ label, patch, result });
    }

    const identityCases: Array<{ label: string; result: CreateExecuteResult }> = [];
    for (const [label, principalOverride] of [
      ["unauthenticated", { authenticated: false }],
      ["no_write_permission", { can_write: false }],
      ["wrong_dataset", { dataset_id: "fixture-other-dataset" }],
      ["wrong_device", { source_device_id: "fixture-other-device" }],
    ] as Array<[string, Partial<SyntheticPrincipal>]>) {
      const cmd = {
        ...fixture.command,
        operation: { ...fixture.command.operation, operation_id: `fixture-op-auth-${label}` },
      };
      const result = await bridge.submitExpenseCreate({
        scenario,
        principal: { ...SYNTHETIC_PRINCIPAL, ...principalOverride },
        rawCommandJson: JSON.stringify(cmd),
        canonicalIntentJson: canonicalizeControlDocument(cmd),
        faultMode: "none",
      });
      identityCases.push({ label, result });
    }

    const scopeCases: Array<{ label: string; result: CreateExecuteResult }> = [];
    for (const [label, targetOverride] of [
      ["wrong_travel", { travel_id: "fixture-other-travel" }],
      ["wrong_branch", { branch_id: "fixture-other-branch" }],
    ] as Array<[string, Record<string, string>]>) {
      const cmd = {
        ...fixture.command,
        operation: { ...fixture.command.operation, operation_id: `fixture-op-scope-${label}` },
        target: { ...fixture.command.target, ...targetOverride },
      };
      const result = await bridge.submitExpenseCreate({
        scenario,
        principal: SYNTHETIC_PRINCIPAL,
        rawCommandJson: JSON.stringify(cmd),
        canonicalIntentJson: canonicalizeControlDocument(cmd),
        faultMode: "none",
      });
      scopeCases.push({ label, result });
    }

    const stateAfterRejections = await bridge.inspectCreateState({ scenario });
    const validCommit = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(fixture.command),
      canonicalIntentJson: canonicalizeControlDocument(fixture.command),
      faultMode: "none",
    });
    const stateAfterValid = await bridge.inspectCreateState({ scenario });

    // Reused create operation_id targeting wrong travel/branch must be rejected by scope BEFORE receipt lookup.
    const usedCreateScopeCases: Array<{ label: string; result: CreateExecuteResult }> = [];
    for (const [label, targetOverride] of [
      ["used_create_wrong_travel", { travel_id: "fixture-other-travel" }],
      ["used_create_wrong_branch", { branch_id: "fixture-other-branch" }],
    ] as Array<[string, Record<string, string>]>) {
      const cmd = {
        ...fixture.command,
        target: { ...fixture.command.target, ...targetOverride },
      };
      const result = await bridge.submitExpenseCreate({
        scenario,
        principal: SYNTHETIC_PRINCIPAL,
        rawCommandJson: JSON.stringify(cmd),
        canonicalIntentJson: canonicalizeControlDocument(cmd),
        faultMode: "none",
      });
      usedCreateScopeCases.push({ label, result });
    }

    // Notes patch: new key targeting wrong travel/branch must be rejected before receipt lookup.
    const baseNotesPatch: ExpensePatchIntent = {
      profile: fixture.command.profile,
      kind: "expense.patch",
      operation: { ...fixture.command.operation, operation_id: "fixture-op-notes" },
      target: { ...fixture.command.target },
      expected_revision_id: validCommit.result_revision_id ?? "fixture-r0",
      payload: { notes: "虚构更正" },
    };
    const newPatchScopeCases: Array<{ label: string; result: CreateExecuteResult }> = [];
    for (const [label, targetOverride] of [
      ["new_patch_wrong_travel", { travel_id: "fixture-other-travel" }],
      ["new_patch_wrong_branch", { branch_id: "fixture-other-branch" }],
    ] as Array<[string, Record<string, string>]>) {
      const cmd: ExpensePatchIntent = {
        ...baseNotesPatch,
        operation: { ...baseNotesPatch.operation, operation_id: `fixture-op-${label}` },
        target: { ...baseNotesPatch.target, ...targetOverride },
      };
      const result = await bridge.submitCreateNotesPatch({
        scenario,
        principal: SYNTHETIC_PRINCIPAL,
        rawCommandJson: JSON.stringify(cmd),
        canonicalIntentJson: canonicalizeControlDocument(cmd),
      });
      newPatchScopeCases.push({ label, result });
    }

    const validNotesPatch = await bridge.submitCreateNotesPatch({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(baseNotesPatch),
      canonicalIntentJson: canonicalizeControlDocument(baseNotesPatch),
    });

    // Already-used notes patch key targeting wrong travel/branch must also reject with scope_mismatch before receipt lookup.
    const usedPatchScopeCases: Array<{ label: string; result: CreateExecuteResult }> = [];
    for (const [label, targetOverride] of [
      ["used_patch_wrong_travel", { travel_id: "fixture-other-travel" }],
      ["used_patch_wrong_branch", { branch_id: "fixture-other-branch" }],
    ] as Array<[string, Record<string, string>]>) {
      const cmd: ExpensePatchIntent = {
        ...baseNotesPatch,
        target: { ...baseNotesPatch.target, ...targetOverride },
      };
      const result = await bridge.submitCreateNotesPatch({
        scenario,
        principal: SYNTHETIC_PRINCIPAL,
        rawCommandJson: JSON.stringify(cmd),
        canonicalIntentJson: canonicalizeControlDocument(cmd),
      });
      usedPatchScopeCases.push({ label, result });
    }

    const stateFinal = await bridge.inspectCreateState({ scenario });
    renderCreateState(stateFinal);
    return {
      fieldCases,
      identityCases,
      scopeCases,
      stateAfterRejections,
      validCommit,
      stateAfterValid,
      usedCreateScopeCases,
      newPatchScopeCases,
      validNotesPatch,
      usedPatchScopeCases,
      stateFinal,
    };
  },
  seedAndCommitCreateCount: async (scenario: CreateScenarioName, initialCount: number, initialRevisionId: string) => {
    const fixture = requireCreateFixture();
    const seeded = await bridge.seedCreateScenario({
      scenario,
      datasetId: fixture.command.operation.dataset_id,
      travelId: fixture.command.target.travel_id,
      branchId: fixture.command.target.branch_id,
      initialRevisionId,
      initialCount,
    });
    const cmdNext: ExpenseCreateIntent = {
      ...fixture.command,
      expected_revision_id: initialRevisionId,
    };
    const commitNext = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(cmdNext),
      canonicalIntentJson: canonicalizeControlDocument(cmdNext),
      faultMode: "none",
    });
    const stateAfterCommit = await bridge.inspectCreateState({ scenario, pageOffset: 0, pageLimit: CREATE_PAGE_LIMIT });
    renderCreateState(stateAfterCommit);
    return { seeded, commitNext, stateAfterCommit };
  },
  checkCreatePostRestartGuards: async (
    scenario: CreateScenarioName,
    initialRevisionId: string,
    committedRevId: string,
    expectCapReject: boolean,
  ) => {
    const fixture = requireCreateFixture();
    const cmdOrig: ExpenseCreateIntent = {
      ...fixture.command,
      expected_revision_id: initialRevisionId,
    };
    const canonOrig = canonicalizeControlDocument(cmdOrig);

    const newOpCmd: ExpenseCreateIntent = {
      ...fixture.command,
      operation: { ...fixture.command.operation, operation_id: "fixture-op-extra" },
      target: {
        ...fixture.command.target,
        entity_id: expectCapReject ? "fixture-expense-2001" : fixture.command.target.entity_id,
      },
      expected_revision_id: committedRevId,
    };
    const rejectNew = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(newOpCmd),
      canonicalIntentJson: canonicalizeControlDocument(newOpCmd),
      faultMode: "none",
    });

    const reorderedOrig = {
      ...Object.fromEntries(Object.entries(cmdOrig).reverse()),
      payload: Object.fromEntries(Object.entries(cmdOrig.payload).reverse()),
    } as ExpenseCreateIntent;
    const replayOriginal = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(cmdOrig),
      canonicalIntentJson: canonOrig,
      faultMode: "none",
    });
    const replayReordered = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(reorderedOrig),
      canonicalIntentJson: canonicalizeControlDocument(reorderedOrig),
      faultMode: "none",
    });

    const conflictCmd: ExpenseCreateIntent = {
      ...cmdOrig,
      payload: { ...cmdOrig.payload, amount_cents: 8636 },
    };
    const conflictResult = await bridge.submitExpenseCreate({
      scenario,
      principal: SYNTHETIC_PRINCIPAL,
      rawCommandJson: JSON.stringify(conflictCmd),
      canonicalIntentJson: canonicalizeControlDocument(conflictCmd),
      faultMode: "none",
    });

    const stateFinal = await bridge.inspectCreateState({ scenario, pageOffset: 0, pageLimit: CREATE_PAGE_LIMIT });
    renderCreateState(stateFinal);
    return { rejectNew, replayOriginal, replayReordered, conflictResult, stateFinal };
  },
  holdWriterLock: (options: {
    scenario: ScenarioName;
    operationId: string;
    intentJson: string;
    amountCents: number;
    expectedRevision: number;
    commitOnRelease: boolean;
  }) => bridge.holdWriterLock(options),
  releaseWriterLock: (scenario: ScenarioName) => bridge.releaseWriterLock({ scenario }),
  holdCreateWriterLock: (scenario: CreateScenarioName) => bridge.holdCreateWriterLock({ scenario }),
  releaseCreateWriterLock: (scenario: CreateScenarioName) => bridge.releaseCreateWriterLock({ scenario }),
};

function setTripEntryError(message: string | null): void {
  if (!message) {
    tripEntryErrorEl.textContent = "";
    tripEntryErrorEl.classList.add("hidden");
  } else {
    tripEntryErrorEl.textContent = message;
    tripEntryErrorEl.classList.remove("hidden");
  }
}

function showTripLedgerView(): void {
  tripEntryViewEl.classList.add("hidden");
  tripLedgerViewEl.classList.remove("hidden");
  setTripEntryError(null);
}

function openTripEntryForm(): void {
  if (!currentTripState?.initialized) return;
  const { travelId, branchId, headRevisionId } = currentTripState;
  tripDraftOperationId = `op-${crypto.randomUUID()}`;
  tripDraftEntityId = `exp-${crypto.randomUUID()}`;
  tripEntryTitleEl.value = "";
  tripEntryAmountYuanEl.value = "";
  tripEntryCategoryEl.value = "meal";
  tripEntryNotesEl.value = "";
  tripEntryContextEl.textContent = `旅行 ${travelId} · 分支 ${branchId} · 当前基线 ${headRevisionId}`;
  setTripEntryError(null);
  tripLedgerViewEl.classList.add("hidden");
  tripEntryViewEl.classList.remove("hidden");
}

const manualSyncFixture = document.querySelector('meta[name="travelflow-manual-sync-fixture"]') !== null;
let syncReady = false;
let pagePaused = false;
let syncNotice = "";
let ledgerRefreshNeeded = false;

const scopeStatus = byId<HTMLParagraphElement>("trip-scope-status");
const scopeRefresh = byId<HTMLButtonElement>("trip-scope-refresh");
const scopeReasons: Record<string, string> = {
  exchange_scope_mismatch: "桌面授权目标与本机绑定不同，已暂停交换，保留原账本、快照和待发记录",
  scope_device_mismatch: "桌面返回的配对设备与本机不同，已暂停交换",
  invalid_exchange_scope: "桌面授权资料校验失败，已暂停交换",
  HTTP_403_exchange_not_authorized: "等待桌面授权此设备使用本机绑定的旅行",
  HTTP_403_device_revoked: "桌面已撤销此设备，已停止交换，请重新配对",
  HTTP_401_unauthorized: "配对凭据失效，请重新配对",
  HTTP_404_target_not_found: "桌面授权的旅行或分支已删除，已暂停交换",
  HTTP_409_grant_version_mismatch: "桌面授权版本已变更，本轮交换已暂停，将重新核对目标和权限",
  scope_grant_version_changed: "交换期间桌面授权版本已变更，将重新核对后再处理",
  HTTP_504_exchange_timeout: "桌面处理超时，结果待核实。已保留本机记录，将重新核对授权",
  HTTP_503_device_exchange_busy: "桌面正在完成同一设备的交换，稍后将重新核对授权",
  HTTP_409_target_unavailable: "桌面授权的旅行或分支当前不可用，已暂停交换",
  HTTP_503_exchange_not_enabled: "桌面尚未开启旅行交换，已暂停交换",
  HTTP_404_not_found: "桌面不支持授权范围查询，请检查桌面版本",
  scope_permission_can_write: "桌面未授权消费写入，保留本机待发记录",
  scope_lookup_required: "此笔消费可能已经投递，请在桌面开启回执查询以恢复确认",
};
function presentScope(result: ForegroundSyncResult) {
  if (!managerPairing) return;
  const check = result.scopeCheck;
  if (interruptedExchange(result)) {
    delete scopeStatus.dataset.grantVersion;
    scopeStatus.dataset.state = "error";
    scopeStatus.textContent = (scopeReasons[result.reason!] ?? "本次连接中断，将重新核对桌面授权") + `（${result.reason}）`;
    return;
  }
  if (check?.state === "checked" && check.permissions) {
    const p = check.permissions;
    const label = (allowed: boolean) => allowed ? "已授权" : "未授权";
    scopeStatus.dataset.state = "checked";
    scopeStatus.dataset.grantVersion = check.grantVersion ?? "";
    scopeStatus.textContent = `授权目标一致 · ${check.travelTitle} · ${check.branchTitle} · 写入${label(p.can_write)} · 回执查询${label(p.can_lookup_receipt)} · 消费快照${label(p.can_read_expense_snapshot)} · 行程快照${label(p.can_read_itinerary_snapshot)}`;
  } else if (check || result.reason === "HTTP_403_device_revoked" || result.reason === "HTTP_401_unauthorized") {
    delete scopeStatus.dataset.grantVersion;
    const code = check?.reason ?? result.reason ?? "unknown";
    scopeStatus.dataset.state = check?.state ?? (code === "HTTP_403_device_revoked" ? "revoked" : "unpaired");
    scopeStatus.textContent = (scopeReasons[code] ?? "暂时无法核对桌面授权，已暂停交换并保留本机数据") + `（${code}）`;
  }
}
scopeRefresh.onclick = async () => {
  if (!navigator.onLine) {
    delete scopeStatus.dataset.grantVersion;
    scopeStatus.dataset.state = "offline";
    scopeStatus.textContent = "当前离线，联网后将重新核对授权";
    return;
  }
  scopeRefresh.disabled = true;
  try {
    const check = await pairing.checkExchangeScope();
    presentScope(check);
    if (check.scopeCheck?.state === "checked" && check.scopeCheck.grantVersion) wakeLedgerSync();
  } catch {
    scopeStatus.dataset.state = "error";
    scopeStatus.textContent = "暂时无法核对桌面授权，保留本机数据";
  } finally {
    scopeRefresh.disabled = false;
  }
};

function syncMessage(result: ForegroundSyncResult): string {
  if (result.reason === "HTTP_504_exchange_timeout" || result.reason === "delivery_unconfirmed")
    return `本次投递结果待核实，已保留本机记录，将查询原操作回执（${result.reason}）`;
  if (result.reason && scopeReasons[result.reason]) return scopeReasons[result.reason] + `（${result.reason}）`;
  if (result.state === "blocked") {
    const reason = result.reason ?? "";
    const message = reason.includes("revoked") ? "桌面已撤销授权"
      : reason.includes("conflict") || reason.includes("pending") ? "本地与桌面的修改需要核对"
      : "请核对桌面连接和授权";
    return `${message}，已暂停自动同步（${reason}）`;
  }
  if (result.state === "retry") return "等待重新连接或核实回执";
  if (result.state === "unpaired" && result.reason?.includes("not_authorized")) return "等待桌面授权";
  return "";
}

const enqueueExchange = createExchangeQueue(() => pairing.checkExchangeScope());

const snapshotStatus = byId<HTMLParagraphElement>("trip-snapshot-status");
const itineraryStatus = byId<HTMLParagraphElement>("trip-itinerary-status");

function snapshotReader(options: {
  label: string;
  grant: string;
  status: HTMLParagraphElement;
  refresh: HTMLButtonElement;
  exchange: () => Promise<ForegroundSyncResult>;
  cached: () => boolean;
}) {
  const { label, grant, status, refresh } = options;
  let needsRead = false;
  const sync = createForegroundSync({
    pollMs: 15000,
    available: () => syncReady && managerPairing && !!currentTripState?.initialized && !manualSyncFixture
      && !pagePaused && !document.hidden && navigator.onLine,
    exchange: () => enqueueExchange(options.exchange),
    present: async (result) => {
      presentScope(result);
      const reason = result.reason;
      if (result.state === "synced") {
        needsRead ||= !!result.changed;
        if (needsRead || !options.cached()) {
          renderOfflineTripLedger(await bridge.inspectOfflineTripLedger());
          needsRead = false;
        }
        status.dataset.state = "saved";
        status.textContent = `已保存桌面${label}，可离线查看`;
      } else if (reason === "HTTP_403_unauthorized" || reason?.startsWith("scope_permission_can_read_")) {
        status.dataset.state = "unauthorized";
        status.textContent = `请在桌面管理页开启${grant}。本机账目已保留。`;
      } else if (reason === "HTTP_403_exchange_not_authorized") {
        status.dataset.state = "unauthorized";
        status.textContent = `请先在桌面管理页授权本次旅行，再开启${grant}。`;
      } else if (reason) {
        status.dataset.state = reason === "HTTP_403_device_revoked" ? "revoked" : "error";
        status.textContent = reason === "HTTP_403_device_revoked" ? `桌面已撤销此设备，已保存的${label}仍可查看`
          : reason === "HTTP_404_not_found" ? `当前桌面版本尚不支持${label}快照`
          : `未能更新桌面${label}快照，已保存的数据仍可查看（${reason}）`;
      }
      refresh.disabled = result.state === "blocked";
    },
  });
  refresh.onclick = () => {
    if (!navigator.onLine) {
      status.dataset.state = "offline";
      status.textContent = options.cached() ? `手机处于离线状态，正在显示已保存的桌面${label}` : `手机处于离线状态，请联网后读取桌面${label}`;
      return;
    }
    void sync.wake();
  };
  return sync;
}

const snapshotSync = snapshotReader({
  label: "消费", grant: "消费快照读取授权", status: snapshotStatus, refresh: byId("trip-snapshot-refresh"),
  exchange: () => pairing.refreshExpenseSnapshot(), cached: () => !!currentTripState?.desktopSnapshot,
});

const itinerarySync = snapshotReader({
  label: "行程", grant: "行程读取授权", status: itineraryStatus, refresh: byId("trip-itinerary-refresh"),
  exchange: () => pairing.refreshItinerarySnapshot(), cached: () => !!currentTripState?.itinerarySnapshot,
});

const foregroundSync = createForegroundSync({
  available: () => syncReady && !!currentTripState?.initialized && !manualSyncFixture && !pagePaused && !document.hidden && navigator.onLine,
  exchange: () => managerPairing ? enqueueExchange(() => pairing.syncForeground()) : pairing.syncForeground(),
  present: async (result) => {
    presentScope(result);
    const notice = syncMessage(result);
    ledgerRefreshNeeded ||= !!result.changed;
    if (notice !== syncNotice || ledgerRefreshNeeded) {
      syncNotice = notice;
      // Keep the message visible even if the follow-up ledger read temporarily fails.
      if (currentTripState) renderOfflineTripLedger(currentTripState);
      if (ledgerRefreshNeeded) {
        renderOfflineTripLedger(await bridge.inspectOfflineTripLedger());
        ledgerRefreshNeeded = false;
        if (!interruptedExchange(result)) void snapshotSync.wake();
      }
    }
  },
});

function wakeLedgerSync() {
  scheduleGrantCheck();
  void foregroundSync.wake();
  void snapshotSync.wake();
  void itinerarySync.wake();
}

function stopLedgerTimers() {
  clearTimeout(grantTimer);
  foregroundSync.cancelTimer();
  snapshotSync.cancelTimer();
  itinerarySync.cancelTimer();
}

function pauseForegroundSync() {
  pagePaused = true;
  stopLedgerTimers();
}
function resumeForegroundSync() {
  pagePaused = false;
  wakeLedgerSync();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopLedgerTimers();
  else wakeLedgerSync();
});
document.addEventListener("pause", pauseForegroundSync);
document.addEventListener("resume", resumeForegroundSync);
window.addEventListener("pagehide", pauseForegroundSync);
window.addEventListener("pageshow", resumeForegroundSync);
window.addEventListener("offline", () => {
  stopLedgerTimers();
  delete scopeStatus.dataset.grantVersion;
  scopeStatus.dataset.state = "offline";
  scopeStatus.textContent = "当前离线，联网后将重新核对授权";
});
window.addEventListener("online", wakeLedgerSync);

let showItinerary = false;
let renderedItineraryDigest = "";
const ledgerSwitch = byId<HTMLButtonElement>("trip-show-ledger");
const itinerarySwitch = byId<HTMLButtonElement>("trip-show-itinerary");
function renderTripView() {
  const bound = managerPairing && !!currentTripState?.initialized;
  const active = bound && showItinerary;
  byId("trip-scope").classList.toggle("hidden", !bound);
  byId("trip-view-switch").classList.toggle("hidden", !bound);
  byId("offline-trip-section").classList.toggle("hidden", active);
  byId("trip-itinerary").classList.toggle("hidden", !active);
  itinerarySwitch.setAttribute("aria-pressed", String(active));
  ledgerSwitch.setAttribute("aria-pressed", String(!active));
  itinerarySwitch.dataset.variant = active ? "primary" : "secondary";
  ledgerSwitch.dataset.variant = active ? "secondary" : "primary";
  if (!active) return;
  const snapshot = currentTripState?.itinerarySnapshot;
  if (snapshot && renderedItineraryDigest !== snapshot.snapshot_sha256) {
    renderItinerary(snapshot, byId("trip-itinerary-days"), byId("trip-itinerary-summary"), byId("trip-itinerary-coverage"));
    renderedItineraryDigest = snapshot.snapshot_sha256;
  }
  if (!itineraryStatus.dataset.state) {
    if (snapshot) {
      itineraryStatus.dataset.state = "saved";
      itineraryStatus.textContent = "正在显示本机已保存的桌面行程";
    } else {
      itineraryStatus.textContent = "尚未保存桌面行程";
    }
  }
}
ledgerSwitch.onclick = () => {
  showItinerary = false;
  renderTripView();
};
itinerarySwitch.onclick = () => {
  showItinerary = true;
  renderTripView();
  void itinerarySync.wake();
};

function renderOfflineTripLedger(state: OfflineTripLedgerState): void {
  currentTripState = state;
  renderTripView();
  byId("trip-snapshot").classList.toggle("hidden", !managerPairing || !state.initialized);
  tripOpenEntryBtn.disabled = !state.initialized;
  if (!state.initialized) {
    tripMetaEl.textContent = "尚未连接旅行。请粘贴桌面管理页的配对资料，核对旅行后开始记账。";
    tripSummaryEl.textContent = "";
    tripSyncStatusEl.textContent = "";
    tripExpenseEmptyEl.classList.add("hidden");
    tripExpenseListEl.replaceChildren();
    return;
  }
  const snapshot = state.desktopSnapshot;
  const matches = new Set(state.snapshotLocalMatches);
  const locals = new Map(state.expenses.map(row => [row.operation_id, row]));
  const rows: Array<{ item: SnapshotExpense | OfflineTripExpenseRow; local?: OfflineTripExpenseRow; remote?: SnapshotExpense }> = [];
  for (const remote of snapshot?.expenses ?? []) {
    const op = remote.origin.origin_operation?.operation_id;
    const local = op && matches.has(op) ? locals.get(op) : undefined;
    rows.push({ item: local && local.delivery_state !== "confirmed" ? local : remote, local, remote });
    if (local) locals.delete(local.operation_id);
  }
  for (const local of locals.values()) rows.push({ item: local, local });
  const summary =
    state.expenses.length > 0
      ? summarizeLedger({
          expenses: state.expenses.map((item) => ({ id: item.id, amount_cents: item.amount_cents })),
          adjustments: [],
        })
      : { paid_cents: 0 };
  const totalCents = summary.paid_cents;
  const travelId = state.travelId ?? OFFLINE_TRAVEL_ID;
  const branchId = state.branchId ?? OFFLINE_BRANCH_ID;
  const headRevisionId = state.headRevisionId ?? OFFLINE_INITIAL_REVISION_ID;
  const baselineSource = state.baselineSource ?? OFFLINE_BASELINE_SOURCE;

  tripMetaEl.textContent =
    `${ledgerTitle ? ledgerTitle + " · 旅行" : "虚构旅行"} ${travelId} · 分支 ${ledgerBranchTitle ? ledgerBranchTitle + " · " : ""}${branchId} · 头版本 ${headRevisionId} · 起始基线 ${state.revisions[0]?.revision_id ?? OFFLINE_INITIAL_REVISION_ID}（来源：${baselineSource}）`;
  if (snapshot) {
    const differingAmounts = rows.filter(({ local, remote }) =>
      local && remote && local.amount_cents !== remote.amount_cents).length;
    const amounts = snapshotAmounts(snapshot, locals.size, differingAmounts);
    tripSummaryEl.textContent = amounts.summary;
    byId("trip-snapshot-totals").textContent = `桌面版本 ${snapshot.revision_id} · ${amounts.totals}`;
    byId("trip-snapshot-coverage").textContent = amounts.notice;
    if (!snapshotStatus.dataset.state) {
      snapshotStatus.dataset.state = "saved";
      snapshotStatus.textContent = "正在显示本机已保存的桌面消费快照";
    }
  } else {
    tripSummaryEl.textContent = `${managerPairing ? "本机" : ""}共 ${state.expenseCount} 笔 · 合计 ¥${formatCentsToYuan(totalCents)}`;
    if (!snapshotStatus.dataset.state) snapshotStatus.textContent = "尚未保存桌面消费快照";
  }

  if (state.outboxCount === 0) {
    tripSyncStatusEl.dataset.tone = state.expenseCount ? "success" : "pending";
    if (state.expenseCount > 0) tripSyncStatusEl.textContent = `对端已确认 · ${snapshot ? "本机新增 " : "共 "}${state.expenseCount} 笔`;
    else tripSyncStatusEl.textContent = "本机账本已就绪";
  } else {
    tripSyncStatusEl.dataset.tone = "warning";
    tripSyncStatusEl.textContent = `已保存在本机 · 待同步 ${state.outboxCount} 笔`;
  }

  if (syncNotice) {
    tripSyncStatusEl.dataset.tone = "warning";
    tripSyncStatusEl.textContent += " · " + syncNotice;
  }

  tripExpenseListEl.innerHTML = "";
  if (rows.length === 0) {
    tripExpenseEmptyEl.classList.remove("hidden");
    return;
  }
  tripExpenseEmptyEl.classList.add("hidden");
  for (const { item, local, remote } of rows) {
    const li = document.createElement("li");
    li.className = "trip-item";
    li.dataset.entityId = item.id;
    li.dataset.operationId = local?.operation_id ?? "";
    li.dataset.deliveryState = local?.delivery_state ?? "snapshot";

    const topRow = document.createElement("div");
    topRow.className = "trip-row";

    const titleSpan = document.createElement("span");
    titleSpan.className = "trip-item-title";
    titleSpan.textContent = item.title;

    const amountSpan = document.createElement("span");
    amountSpan.className = "trip-item-title";
    amountSpan.textContent = rowAmount(local?.amount_cents ?? item.amount_cents, remote?.amount_cents);

    topRow.append(titleSpan, amountSpan);

    const subRow = document.createElement("div");
    subRow.className = "trip-row trip-item-sub";

    const detailSpan = document.createElement("span");
    const categoryLabel = CATEGORY_LABELS[item.category] ?? item.category;
    const paidOnText = item.paid_on === null ? "未知" : item.paid_on;
    const notesSuffix = item.notes ? ` · 备注：${item.notes}` : "";
    detailSpan.textContent = `类别：${categoryLabel} · 付款日：${paidOnText}${notesSuffix}`;

    const badge = document.createElement("span");
    badge.className = "tf-badge";
    const pending = local && local.delivery_state !== "confirmed";
    badge.dataset.tone = pending ? "amber" : "slate";
    badge.textContent = pending ? "已保存在本机 · 待同步" : local ? "对端已确认" : "";
    if (remote) {
      const source = snapshotOrigin[remote.origin.source_kind];
      badge.textContent += (badge.textContent ? " · " : "") + source + "来源 · 快照只读";
      if (remote.created_at) detailSpan.textContent += " · 创建：" + remote.created_at;
      if (remote.updated_at) detailSpan.textContent += " · 更新：" + remote.updated_at;
    }

    subRow.append(detailSpan, badge);
    li.append(topRow, subRow);
    tripExpenseListEl.appendChild(li);
    if (!manualSyncFixture || !local) continue;
    const actions = document.createElement("div");
    actions.className = "trip-actions";
    for (const lookup of [false, true]) {
      const button = document.createElement("button");
      button.className = "tf-button";
      button.id = (lookup ? "trip-query-" : "trip-send-") + local.operation_id;
      button.textContent = lookup ? "查询桌面回执" : local.delivery_state === "confirmed" ? "重投原文" : "发送到桌面";
      button.onclick = async () => {
        tripSyncStatusEl.textContent = lookup ? "正在查询桌面回执…" : "正在发送已保存的原文…";
        for (const control of actions.querySelectorAll("button")) control.disabled = true;
        try {
          const result = await pairing.exchangeExpense({ operationId: local.operation_id, lookup });
          renderOfflineTripLedger(await bridge.inspectOfflineTripLedger());
          tripSyncStatusEl.textContent += " · " + (lookup ? "查询确认" : result.replayed ? "原回执重放" : "投递确认") + " " + result.revision;
        } catch (error) {
          const code = (error as {code?: string}).code ?? "exchange_failed";
          tripSyncStatusEl.textContent = code === "delivery_unconfirmed" ? "未收到桌面回包，请查询回执 (delivery_unconfirmed)"
            : "未取得本次确认 (" + code + ")";
        } finally {
          for (const control of actions.querySelectorAll("button")) control.disabled = false;
        }
      };
      actions.append(button);
    }
    li.append(actions);
  }
}

tripOpenEntryBtn.addEventListener("click", () => {
  openTripEntryForm();
});

tripEntryCancelBtn.addEventListener("click", () => {
  tripDraftOperationId = null;
  tripDraftEntityId = null;
  showTripLedgerView();
});

tripEntrySaveBtn.addEventListener("click", () => {
  if (tripSaveInFlight) {
    return;
  }
  const attemptSeq = ++tripSaveAttemptSeq;
  tripLastAttempt = {
    seq: attemptSeq,
    outcome: "in_flight",
    error: null,
    operationId: tripDraftOperationId,
    resultRevisionId: null,
  };
  tripSaveInFlight = true;
  tripEntrySaveBtn.disabled = true;
  tripEntrySaveBtn.setAttribute("aria-busy", "true");
  setTripEntryError(null);

  void (async () => {
    try {
      const title = validateExpenseTitle(tripEntryTitleEl.value);
      const amountCents = parseDecimalYuanToCents(tripEntryAmountYuanEl.value);
      const category = tripEntryCategoryEl.value;
      const notes = validateExpenseNotes(tripEntryNotesEl.value);

      const state = currentTripState ?? (await bridge.inspectOfflineTripLedger());
      if (!state.initialized || !state.datasetId || !state.travelId || !state.branchId || !state.headRevisionId || !offlineSourceDevice)
        throw new Error("请先核对旅行并完成配对");
      const { datasetId, travelId, branchId, headRevisionId: expectedRevisionId } = state;
      const operationId = tripDraftOperationId ?? `op-${crypto.randomUUID()}`;
      const entityId = tripDraftEntityId ?? `exp-${crypto.randomUUID()}`;
      tripDraftOperationId = operationId;
      tripDraftEntityId = entityId;

      const command = buildOfflineExpenseCreateIntent({
        datasetId,
        sourceDeviceId: offlineSourceDevice,
        operationId,
        travelId,
        branchId,
        entityId,
        expectedRevisionId,
        title,
        amountCents,
        category,
        notes,
      });
      const rawCommandJson = JSON.stringify(command);
      const canonicalIntentJson = canonicalizeControlDocument(command);
      const saveResult = await bridge.saveOfflineTripExpense({
        rawCommandJson,
        canonicalIntentJson,
      });
      if (!saveResult.accepted) {
        const msg = `保存失败：${saveResult.error ?? "unknown_error"}`;
        setTripEntryError(msg);
        tripLastAttempt = {
          seq: attemptSeq,
          outcome: "save_error",
          error: msg,
          operationId,
          resultRevisionId: null,
        };
        return;
      }

      const refreshed = await bridge.inspectOfflineTripLedger();
      renderOfflineTripLedger(refreshed);
      tripDraftOperationId = null;
      tripDraftEntityId = null;
      showTripLedgerView();
      void foregroundSync.wake();
      tripLastAttempt = {
        seq: attemptSeq,
        outcome: "saved",
        error: null,
        operationId,
        resultRevisionId: saveResult.result_revision_id ?? null,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setTripEntryError(msg);
      tripLastAttempt = {
        seq: attemptSeq,
        outcome: "validation_error",
        error: msg,
        operationId: tripDraftOperationId,
        resultRevisionId: null,
      };
    } finally {
      tripSaveInFlight = false;
      tripEntrySaveBtn.removeAttribute("aria-busy");
      tripEntrySaveBtn.disabled = false;
    }
  })();
});

(window as unknown as Record<string, unknown>).__travelflowOfflineEntry = {
  inspect: async () => {
    const state = await bridge.inspectOfflineTripLedger();
    renderOfflineTripLedger(state);
    return state;
  },
  receiveDesktopCommand: async (raw: string) => {
    const result = await bridge.receiveDesktopCommand({ raw });
    renderOfflineTripLedger(await bridge.inspectOfflineTripLedger());
    return result;
  },
  confirmDelivery: async (operationId: string, response: unknown) => {
    const result = await bridge.confirmOfflineDelivery({ operationId, response });
    renderOfflineTripLedger(await bridge.inspectOfflineTripLedger());
    return result;
  },
  exportOutboxCommands: () => bridge.exportOfflineOutboxCommands(),
  submitRawCommand: (rawCommand: Record<string, unknown>) =>
    bridge.saveOfflineTripExpense({
      rawCommandJson: JSON.stringify(rawCommand),
      canonicalIntentJson: canonicalizeControlDocument(rawCommand as unknown as ExpenseCreateIntent),
    }),
  submitRawStrings: (rawCommandJson: string, canonicalIntentJson: string) =>
    bridge.saveOfflineTripExpense({ rawCommandJson, canonicalIntentJson }),
  getUiState: () => ({
    ledgerViewVisible: !showItinerary && !tripLedgerViewEl.classList.contains("hidden"),
    entryViewVisible: !showItinerary && !tripEntryViewEl.classList.contains("hidden"),
    metaText: tripMetaEl.textContent ?? "",
    summaryText: tripSummaryEl.textContent ?? "",
    syncStatusText: tripSyncStatusEl.textContent ?? "",
    errorText: tripEntryErrorEl.classList.contains("hidden") ? "" : (tripEntryErrorEl.textContent ?? ""),
    titleValue: tripEntryTitleEl.value,
    notesValue: tripEntryNotesEl.value,
    saveAttemptSeq: tripSaveAttemptSeq,
    lastAttempt: tripLastAttempt,
    renderedItems: Array.from(tripExpenseListEl.querySelectorAll("li")).map((li) => ({
      entityId: li.dataset.entityId ?? "",
      operationId: li.dataset.operationId ?? "",
      deliveryState: li.dataset.deliveryState ?? "",
      text: li.textContent ?? "",
    })),
  }),
};

async function init(): Promise<void> {
  try {
    if (!Capacitor.isNativePlatform()) {
      throw new Error("P1 bridge receipt prototype requires Android native runtime");
    }
    const fixtureResponse = await fetch("./p1-desktop-expense-create.json");
    if (!fixtureResponse.ok) {
      throw new Error(`Failed to load desktop create fixture: ${fixtureResponse.status}`);
    }
    desktopCreateFixture = (await fixtureResponse.json()) as DesktopCreateFixture;
    const seedFile = await fetch("./offline-trip-seed.json");
    if (!seedFile.ok) throw new Error("Cannot load isolated trip context");
    const seed = await seedFile.json();
    managerPairing = !seed && !manualSyncFixture;
    if (managerPairing) {
      await loadRuntimeLedger();
    } else if (seed) {
      offlineSourceDevice = seed.sourceDeviceId;
      renderOfflineTripLedger(await bridge.initOfflineTripLedger(seed));
    } else {
      // The historical transport-only fixture doesn't bind a travel ledger.
      renderOfflineTripLedger(await bridge.inspectOfflineTripLedger());
    }
    pairPreview.classList.toggle("hidden", !managerPairing);
    pairRead.classList.toggle("hidden", managerPairing);
    pairPreview.disabled = !managerPairing;
    pairBegin.disabled = managerPairing;
    if (managerPairing) {
      pairBegin.textContent = "旅行一致，请求配对";
      const claim = await pairing.recoverClaim();
      if (claim.sas) {
        pendingSas = claim.sas;
        claimAttempted = true;
        pairStatus.textContent = showRecoveredClaim(claim) || "上次领取结果待核实，请继续确认；若凭据已领取但尚未保存就关闭了应用，请重新配对";
        updateClaimControls();
      }
    }
    const state = await refreshState();
    const createState = await bridge.inspectCreateState({ scenario: currentCreateScenario() });
    renderCreateState(createState);
    runtimeEl.textContent = `Android原生桥已就绪（PID ${state.callerPid}）`;
    runtimeEl.dataset.ready = "true";
    setControlsEnabled(true);
    syncReady = true;
    wakeLedgerSync();
  } catch (error) {
    runtimeEl.textContent = "原生桥初始化失败";
    errorEl.textContent = error instanceof Error ? error.message : String(error);
  }
}

void init();

interface RecoveredClaim {
  sas?: string;
  hasToken?: boolean;
  needsTokenSave?: boolean;
  trip?: ManagerTrip;
  sourceDeviceId?: string;
  scopeCheck?: ForegroundSyncResult["scopeCheck"];
}

const pairing = registerPlugin<{
  syncForeground(): Promise<ForegroundSyncResult>;
  refreshExpenseSnapshot(): Promise<ForegroundSyncResult>;
  refreshItinerarySnapshot(): Promise<ForegroundSyncResult>;
  checkExchangeScope(): Promise<ForegroundSyncResult>;
  pullPatch(): Promise<{ available: boolean; replayed: boolean; revision: string; rawSha256: string }>;
  confirmPatch(): Promise<{ alreadyConfirmed: boolean }>;
  preview(data: { display: string }): Promise<{ trip: ManagerTrip; sourceDeviceId: string }>;
  begin(data: { display: string; runtime?: boolean }): Promise<{ sas: string }>;
  recoverClaim(): Promise<RecoveredClaim>;
  cancelPairing(): Promise<void>;
  confirm(): Promise<void>;
  exchangeExpense(data: { operationId: string; lookup: boolean }): Promise<{ revision: string; replayed: boolean }>;
  readTrip(): Promise<{ trip: { title: string; travel_id: string; sample_expense_amount_cents: number } }>;
}>("DesktopPairing");
const displayInfo = document.querySelector<HTMLInputElement>("#pair-display")!;
const pairPreview = byId<HTMLButtonElement>("pair-preview");
const pairTripReview = byId<HTMLParagraphElement>("pair-trip-review");
const pairSource = byId<HTMLDivElement>("pair-source");
const pairSourceId = byId<HTMLOutputElement>("pair-source-id");
let reviewedDisplay = "";
const pairBegin = document.querySelector<HTMLButtonElement>("#pair-begin")!;
const pairConfirm = document.querySelector<HTMLButtonElement>("#pair-confirm")!;
const pairCancel = byId<HTMLButtonElement>("pair-cancel");
const pairRead = document.querySelector<HTMLButtonElement>("#pair-read")!;
const pairStatus = document.querySelector<HTMLElement>("#pair-status")!;
const patchPull = document.querySelector<HTMLButtonElement>("#patch-pull")!;
const patchConfirm = document.querySelector<HTMLButtonElement>("#patch-confirm")!;
patchPull.classList.toggle("hidden", !manualSyncFixture);
patchConfirm.classList.toggle("hidden", !manualSyncFixture);
let hasPatchReceipt = false;
let pendingSas = "";
let claimAttempted = false;
let awaitingAuthorization = false;
let pairingBusy = false;
let grantTimer: ReturnType<typeof setTimeout> | undefined;

function tripReviewText(trip: ManagerTrip) {
  const branch = trip.branch_title ? trip.branch_title + " · " : "";
  return `${trip.title} · 旅行 ${trip.travel_id} · 分支 ${branch}${trip.branch_id} · 数据集 ${trip.dataset_id} · 当前版本 ${trip.current_revision_id}`;
}

function scheduleGrantCheck() {
  clearTimeout(grantTimer);
  if (awaitingAuthorization && !pagePaused && !document.hidden && navigator.onLine) {
    grantTimer = setTimeout(() => {
      if (awaitingAuthorization && !pagePaused && !document.hidden && navigator.onLine) void finishPairing();
    }, 5000);
  }
}

function showRecoveredClaim(claim: RecoveredClaim, reason?: string): string {
  if (!claim.hasToken) return "";
  if (claim.needsTokenSave) {
    awaitingAuthorization = false;
    pairStatus.dataset.state = "retry-credential-save";
    return "凭据已领取，但尚未保存。请保持应用打开，恢复存储后重试保存；若已关闭应用，请从桌面获取新资料重新配对。";
  }
  if (currentTripState?.initialized && !claim.scopeCheck && reason !== "HTTP_403_exchange_not_authorized") {
    return reason ? `新凭据已领取，请继续保存连接 (${reason})` : "新凭据已领取，请继续保存连接";
  }
  awaitingAuthorization = true;
  if (claim.trip) {
    pairTripReview.textContent = tripReviewText(claim.trip);
    pairTripReview.classList.remove("hidden");
  }
  pairSourceId.textContent = claim.sourceDeviceId || offlineSourceDevice;
  pairSource.classList.remove("hidden");
  const mismatch = reason === "exchange_scope_mismatch" || claim.scopeCheck?.state === "mismatch";
  pairStatus.dataset.state = mismatch ? "scope-mismatch" : "awaiting-authorization";
  if (mismatch) {
    const target = [claim.scopeCheck?.travelTitle, claim.scopeCheck?.branchTitle].filter(Boolean).join(" · ");
    return `桌面授权的目标${target ? "（" + target + "）" : ""}与核对资料不一致。请在桌面改为上方旅行、分支及本机业务来源 ID。原账本和待发记录已保留。`;
  }
  if (reason && reason !== "HTTP_403_exchange_not_authorized")
    return `新凭据已领取，暂时无法核对桌面授权（${reason}）。本机将重新核对。`;
  return "凭据已领取，等待桌面授权。请在桌面为上方旅行、分支填写本机业务来源 ID。";
}

function updateClaimControls(): void {
  const active = managerPairing && !!pendingSas;
  displayInfo.disabled = active;
  pairPreview.disabled = !managerPairing || active;
  pairCancel.classList.toggle("hidden", !active);
  pairCancel.disabled = !active;
  pairCancel.textContent = claimAttempted ? "重新开始配对" : "取消配对";
  pairConfirm.disabled = !pendingSas;
  pairConfirm.textContent = pairStatus.dataset.state === "retry-credential-save" ? "重试保存凭据" : awaitingAuthorization ? "重新核对桌面授权" : "核对码一致，确认配对";
}

async function loadRuntimeLedger(): Promise<void> {
  const ledger = await bridge.openRuntimeLedger();
  offlineSourceDevice = ledger.sourceDeviceId;
  ledgerTitle = ledger.trip?.title ?? "";
  ledgerBranchTitle = ledger.trip?.branch_title ?? "";
  if (ledger.trip) {
    pairTripReview.textContent = tripReviewText(ledger.trip);
    pairTripReview.classList.remove("hidden");
    pairStatus.dataset.state = "bound";
  }
  pairSourceId.textContent = ledger.sourceDeviceId;
  pairSource.classList.toggle("hidden", !ledger.initialized || !ledger.sourceDeviceId);
  renderOfflineTripLedger(ledger);
}

function clearReview(): void {
  reviewedDisplay = "";
  pendingSas = "";
  claimAttempted = false;
  awaitingAuthorization = false;
  clearTimeout(grantTimer);
  delete pairStatus.dataset.state;
  pairTripReview.textContent = "";
  pairTripReview.classList.add("hidden");
  pairConfirm.disabled = true;
  pairBegin.disabled = managerPairing;
}

displayInfo.addEventListener("input", () => {
  if (!managerPairing || pendingSas) return;
  clearReview();
  pairStatus.textContent = "";
});

async function pairingAction(action: () => Promise<string>) {
  if (pairingBusy) return;
  pairingBusy = true;
  pairCancel.disabled = displayInfo.disabled = pairPreview.disabled = true;
  patchPull.disabled = patchConfirm.disabled = pairBegin.disabled = pairConfirm.disabled = pairRead.disabled = true;
  if (!awaitingAuthorization) pairStatus.textContent = "连接中…";
  try {
    pairStatus.textContent = await action();
  } catch (error) {
    const code = (error as {code?: string}).code || "pairing_failed";
    const messages: Record<string, string> = {
      pin_mismatch: "桌面证书指纹不符，已拒绝连接",
      not_paired: "请先完成双方确认",
      HTTP_409_awaiting_desktop_confirm: "请先在桌面核对并批准配对",
      HTTP_403_device_revoked: "桌面已撤销此设备",
      claim_unconfirmed: "领取回包未收到，请继续确认以核实结果",
      claim_pending: "上次领取尚未结束，请继续确认或重新开始配对",
      HTTP_409_token_already_delivered: "桌面已发出一次性凭据。请重新开始配对，使用桌面新生成的配对资料恢复连接",
      HTTP_404_request_not_found: "桌面已结束该请求，请重新开始配对并获取新资料",
      invalid_display: "请粘贴管理页提供的完整配对资料",
      invalid_trip: "配对资料缺少有效的旅行信息",
      trip_scope_conflict: "这份配对资料与本机账本的旅行、数据集或分支不同。原账本及待同步记录已保留，请使用原旅行的配对资料",
    };
    if (code === "HTTP_409_awaiting_desktop_confirm") claimAttempted = false;
    pairStatus.textContent = (messages[code] ?? (managerPairing && claimAttempted ? "配对尚未完成，请继续确认；若请求已过期，请使用新的配对资料" : "连接失败")) + " (" + code + ")"
      + (pendingSas ? " · 核对码 " + pendingSas : "");
  } finally {
    pairingBusy = false;
    scheduleGrantCheck();
    updateClaimControls();
    pairBegin.disabled = managerPairing && (!reviewedDisplay || !!pendingSas);
    patchPull.disabled = pairRead.disabled = false;
    patchConfirm.disabled = !hasPatchReceipt;
    pairConfirm.disabled = !pendingSas;
  }
}
pairPreview.onclick = () => pairingAction(async () => {
  clearReview();
  const display = displayInfo.value.trim();
  const { trip } = await pairing.preview({ display });
  reviewedDisplay = display;
  pairTripReview.textContent = tripReviewText(trip);
  pairTripReview.classList.remove("hidden");
  return "请与桌面管理页核对旅行";
});
pairBegin.onclick = () => pairingAction(async () => {
  pendingSas = "";
  const display = managerPairing ? reviewedDisplay : displayInfo.value.trim();
  if (managerPairing && (!display || display !== displayInfo.value.trim())) {
    clearReview();
    return "请重新识别并核对旅行";
  }
  displayInfo.value = "";
  reviewedDisplay = "";
  const { sas } = await pairing.begin({ display, runtime: managerPairing });
  pendingSas = sas;
  return "请与桌面核对 " + sas;
});
pairCancel.onclick = () => pairingAction(async () => {
  await pairing.cancelPairing();
  const attempted = claimAttempted;
  clearReview();
  if (managerPairing) await loadRuntimeLedger();
  return attempted ? "请从桌面生成新配对资料，再次核对旅行" : "已取消配对";
});
function finishPairing() {
  return pairingAction(async () => {
    claimAttempted = managerPairing;
    try {
      await pairing.confirm();
    } catch (error) {
      if (managerPairing) {
        const claim = await pairing.recoverClaim();
        const message = showRecoveredClaim(claim, (error as {code?: string}).code);
        if (message) return message;
      }
      throw error;
    }
    if (managerPairing) {
      clearReview();
      await loadRuntimeLedger();
    }
    foregroundSync.paired();
    snapshotSync.paired();
    itinerarySync.paired();
    hasPatchReceipt = false;
    pendingSas = "";
    return managerPairing ? "配对已完成" : "配对已完成";
  });
}
pairConfirm.onclick = finishPairing;
pairRead.onclick = () => pairingAction(async () => {
  const { trip } = await pairing.readTrip();
  return trip.title + " · " + trip.travel_id + " · 样例消费 ¥" + formatCentsToYuan(trip.sample_expense_amount_cents);
});

patchPull.onclick = () => pairingAction(async () => {
  hasPatchReceipt = false;
  delete patchPull.dataset.rawSha256;
  const result = await pairing.pullPatch();
  if (!result.available) return "暂无待领更正";
  patchPull.dataset.rawSha256 = result.rawSha256;
  hasPatchReceipt = true;
  renderOfflineTripLedger(await bridge.inspectOfflineTripLedger());
  return (result.replayed ? "更正已处理，已读回原回执 " : "已更新原消费，待交回回执 ") + result.revision;
});
patchConfirm.onclick = () => pairingAction(async () => {
  const result = await pairing.confirmPatch();
  return result.alreadyConfirmed ? "桌面已确认同一份回执" : "桌面已收到更正回执";
});
