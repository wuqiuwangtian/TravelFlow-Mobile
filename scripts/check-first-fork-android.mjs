// Exercise the fixed Windows manager and the ordinary Android first-pair / offline-entry screens.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const paths = work => readFileSync(path.join(work, "first-pair-paths.txt"), "utf8").trim().split(/\r?\n/);
const counts = state => [state.head, state.expenseCount, state.paidCents];

export async function grantFirstFork({ pairState, cold, ledger, text, command, second, source, trip, work }) {
  assert.deepEqual([trip.travel_id, trip.branch_id, trip.current_revision_id],
    [second.travel_id, second.fork_branch_id, second.fork_revision_id]);
  await cold();
  await pairState("awaiting-authorization");
  assert.equal((await text("pair-source-id")).trim(), source);
  assert.equal((await ledger()).initialized, false);
  await command("select-target", { travel: second.travel_id, branch: second.main_branch_id });
  await command("grant", { source });
  await pairState("scope-mismatch");
  assert.equal((await ledger()).initialized, false);
  assert.ok((await text("pair-status")).includes(second.main_branch_title));
  assert.ok(paths(work).filter(p => p.startsWith("/exchange/")).every(p => p.startsWith("/exchange/scope ")));
  const target = { travel: second.travel_id, branch: second.fork_branch_id };
  await command("select-target", target);
  await command("rebind", { ...target, source, snapshots: true });
}

export async function checkFirstFork({ cold, ledger, text, waitText, command, save, airplane, second, work,
  initial, main, first, ref, apkSha, source, sql, rejectedDifferentTrip, travelPage }) {
  const fork = { travel: second.travel_id, branch: second.fork_branch_id };
  const other = { travel: second.travel_id, branch: second.main_branch_id };
  for (const name of [second.title, second.fork_branch_title]) assert.ok((await text("pair-trip-review")).includes(name));
  await waitText("trip-summary", "合计 ¥42.00");
  const cached = (await ledger()).desktopSnapshot;
  assert.deepEqual([cached.travel_id, cached.branch_id, cached.expenses[0].id],
    [fork.travel, fork.branch, second.fork_expense_id]);
  await airplane(true);
  await cold();
  await waitText("trip-summary", "合计 ¥42.00");
  assert.ok((await text("pair-trip-review")).includes(second.fork_branch_title));
  await save("西溪地铁", "17.23");
  const pending = (await ledger()).outbox[0];
  assert.deepEqual([pending.source_device_id, pending.command.target.branch_id], [source, fork.branch]);
  await command("select-target", other);
  const foreign = (await command("pairing", { fresh: true })).display;
  assert.equal(foreign.trip.branch_id, other.branch);
  await rejectedDifferentTrip(foreign, false);
  await command("select-target", fork);
  const route = await airplane(false);
  await waitText("trip-sync-status", "对端已确认");
  await cold();
  await waitText("trip-summary", "合计 ¥59.23");
  const phone = await ledger();
  assert.equal(phone.outboxCount, 0);
  assert.equal(sql("SELECT count(*) FROM outbox"), "1");
  const final = await command("status");
  assert.deepEqual(counts(final), [phone.syncedDesktopRevisionId, initial.expenseCount + 1, initial.paidCents + 1723]);
  if (travelPage) {
    const expense = { ...fork, title: "西溪地铁", entity: pending.entity_id, operation: pending.operation_id };
    await airplane(true);
    const editPage = await command("travel-page-edit", { ...expense, before: "17.23", amount: "21.50" });
    const receiptState = () => command("travel-page-receipts", expense);
    const unsent = await receiptState();
    assert.equal(unsent.createReceipts, 1);
    assert.deepEqual(unsent.patches.map(p => p.delivery_state), ["unsent"]);
    await airplane(false);
    let confirmed;
    for (let i = 0; i < 90; i++) {
      confirmed = await receiptState();
      if (confirmed.patches[0]?.delivery_state === "confirmed") break;
      await sleep(500);
    }
    assert.deepEqual(confirmed.patches.map(p => p.delivery_state), ["confirmed"]);
    await command("restart");
    const readPage = await command("travel-page-read", { ...expense, amount: "21.50" });
    const reopened = await command("status");
    assert.deepEqual([reopened.expenseCount, reopened.paidCents], [2, 6350]);
    await cold();
    await waitText("trip-summary", "合计 ¥63.50");
    const mobile = await ledger();
    assert.equal(mobile.syncedDesktopRevisionId, reopened.head);
    assert.equal(mobile.outboxCount, 0);
    const item = mobile.expenses.find(e => e.id === pending.entity_id);
    assert.equal(item.amount_cents, 2150);
    assert.equal(sql("SELECT count(*) FROM received_patches"), "1");
    assert.deepEqual(await receiptState(), confirmed);
    assert.equal(confirmed.pending, 0);
    assert.deepEqual([readPage.amount, readPage.summary], [editPage.amount, editPage.summary]);
    assert.equal(confirmed.patches[0].confirmed_mobile_revision_id, mobile.headRevisionId);
    const finalTrace = paths(work);
    assert.equal(finalTrace.filter(p => p === "/exchange/expense-create 200").length, 1);
    assert.ok(finalTrace.includes("/exchange/expense-patch/confirm 200"));
    console.log(JSON.stringify({ corrected: expense.entity, desktopRevision: reopened.head,
      mobileRevision: mobile.headRevisionId, afterReopen: [reopened.expenseCount, reopened.paidCents],
      travelPageSummary: readPage.summary, desktopPending: confirmed.pending, confirmedPatch: confirmed.patches[0], createReceipts: confirmed.createReceipts, mobilePending: mobile.outboxCount }));
  }
  assert.deepEqual(counts(await command("select-target", other)), counts(main));
  const defaultTrip = { travel: "92ba6a148a17", branch: "f4f921d01f4e" };
  assert.deepEqual(counts(await command("select-target", defaultTrip)), counts(first));
  const log = paths(work);
  assert.equal(log.filter(p => p === "/exchange/expense-create 200").length, 1);
  assert.equal(log.filter(p => p === "/pair/complete 200").length, 1);
  assert.ok(!log.some(p => p.startsWith("/trip/fictional ")));
  console.log(JSON.stringify({ ref, apkSha, route, fork, names: [second.title, second.fork_branch_title],
    source, pending: phone.outboxCount, operation: pending.operation_id, before: counts(initial), after: counts(final),
    other: counts(main), default: counts(first), createPosts: 1, credentialClaims: 1 }));
}
