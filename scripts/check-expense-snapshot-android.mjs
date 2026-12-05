// Foreground Android/Windows snapshot acceptance in the paired manager's isolated trip.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { waitForCondition } from "./check-p1-offline-entry-android.mjs";

export async function checkExpenseSnapshot({ cdp, command, cold, airplane, save, sql, ledger, waitText,
  source, initial, work, ref, apkSha, upgrade }) {
  const read = id => cdp().evaluate(`document.getElementById(${JSON.stringify(id)}).textContent`);
  const rows = () => cdp().evaluate(`[...document.querySelectorAll('#trip-expense-list li')].map(el => ({
    id: el.dataset.entityId, state: el.dataset.deliveryState, text: el.textContent }))`);
  const wire = () => sql("SELECT hex(o.raw_command_json),hex(w.raw_command_json),w.intent_sha256 FROM outbox o JOIN outbox_wire w ON o.seq=w.outbox_seq ORDER BY o.seq");
  const refresh = async () => { await cdp().tap("trip-snapshot-refresh"); };
  const wait = (expression, label) => waitForCondition(cdp(), expression, label, 70000);
  const checkCold = async expected => {
    await cold();
    await waitText("trip-summary", expected);
    return (await ledger()).desktopSnapshot;
  };
  assert.deepEqual([initial.expenseCount, initial.paidCents], [1, 8635]);
  if (upgrade) await command("grant", { source });
  const assertReadPaused = () => {
    const trace = readFileSync(path.join(work, "paths.log"), "utf8").trim().split(/\r?\n/);
    assert.ok(trace.includes("/exchange/scope 200"));
    assert.ok(!trace.some(line => line.startsWith("/exchange/expense-snapshot ")), "snapshot fetched without permission");
  };
  if (!upgrade) {
    await refresh();
    await waitText("trip-snapshot-status", "请在桌面管理页开启消费快照读取授权");
    assert.equal((await ledger()).desktopSnapshot, null);
    assertReadPaused();
    await command("grant-snapshot");
    await refresh();
    await waitText("trip-summary", "合计 ¥86.35");
    await airplane(true);
    const cache = await checkCold("合计 ¥86.35");
    assert.equal(cache.expenses[0].origin.source_kind, "desktop_local");
    assert.deepEqual((await rows()).map(r => r.id), [cache.expenses[0].id]);
  } else {
    assert.equal(sql("PRAGMA user_version"), "4");
    await airplane(true);
  }
  await save("机场地铁票", "17.23");
  const pending = (await ledger()).outbox[0];
  const bytes = wire();
  assert.ok(bytes);
  if (upgrade) {
    await upgrade();
    assert.equal(sql("PRAGMA user_version"), "7");
    assert.equal(wire(), bytes);
    assert.equal((await ledger()).outbox[0].operation_id, pending.operation_id);
  } else {
    writeFileSync(path.join(work, "drop-create"), "");
    writeFileSync(path.join(work, "hold-lookup"), "");
  }
  const route = await airplane(false);
  if (upgrade) {
    await waitText("trip-snapshot-status", "请在桌面管理页开启消费快照读取授权");
    await waitText("trip-sync-status", "对端已确认");
    assert.equal((await ledger()).desktopSnapshot, null);
    assertReadPaused();
    await command("grant-snapshot");
  } else {
    const stop = Date.now() + 60000;
    while (!existsSync(path.join(work, "dropped-create"))) {
      if (Date.now() > stop) throw Error("Desktop create did not reach the post-commit drop fixture");
      await sleep(150);
    }
    await cold();
  }
  await refresh();
  await waitText("trip-summary", "共 2 笔 · 合计 ¥103.58");
  const merged = await ledger();
  const snap = merged.desktopSnapshot;
  const local = snap.expenses.find(r => r.origin.source_kind === "mobile_self");
  assert.equal(local.id, pending.entity_id);
  assert.deepEqual(local.origin.origin_operation, { dataset_id: pending.dataset_id, source_device_id: source, operation_id: pending.operation_id });
  assert.deepEqual(merged.snapshotLocalMatches, [pending.operation_id]);
  assert.equal(merged.outboxCount, upgrade ? 0 : 1);
  assert.deepEqual((await rows()).map(r => r.id), snap.expenses.map(r => r.id));
  assert.equal(wire(), bytes);
  if (!upgrade) {
    assert.equal((await rows()).find(r => r.id === pending.entity_id).state, "pending_send");
    rmSync(path.join(work, "hold-lookup"));
    await cdp().evaluate("window.dispatchEvent(new Event('online'))");
  }
  await waitText("trip-sync-status", "对端已确认");
  const paid = await ledger();
  assert.equal(paid.outboxCount, 0);
  assert.equal(paid.receiptCount, 1);
  assert.equal(paid.revisionCount, 2);
  assert.equal(wire(), bytes);
  assert.equal(paid.expenses[0].desktop_revision_id, snap.revision_id);
  const desktop = await command("status");
  assert.deepEqual([desktop.expenseCount, desktop.paidCents, desktop.head], [2, 10358, snap.revision_id]);
  const trace = readFileSync(path.join(work, "paths.log"), "utf8").trim().split(/\r?\n/);
  assert.equal(trace.filter(line => line === "/exchange/expense-create 200").length, 1);
  assert.ok(!trace.includes("/exchange/expense-snapshot 403"));
  assert.ok(trace.includes("/exchange/expense-snapshot 200"));
  assert.ok(trace.slice(trace.indexOf("/exchange/expense-create 200") + 1).includes("/exchange/receipt-lookup 200") || upgrade);
  await airplane(true);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await checkCold("共 2 笔 · 合计 ¥103.58"), snap);
    assert.equal((await rows()).length, 2);
    assert.equal(wire(), bytes);
  }
  console.log(JSON.stringify({ snapshotMode: upgrade ? "upgrade 3948ac3" : "clean / lost create response",
    desktopCommit: ref, apkSha, route, before: initial.paidCents, expenseIds: snap.expenses.map(r => r.id),
    count: desktop.expenseCount, paidCents: desktop.paidCents, op: pending.operation_id, head: desktop.head,
    pendingDuringSnapshot: merged.outboxCount, immutableBytesSha256: createHash("sha256").update(bytes).digest("hex"),
    pendingAfterConfirmation: paid.outboxCount, coldOpens: 2 }));
  if (upgrade) return;
  const part = await command("partial-snapshot-fixture", { revision: snap.revision_id });
  await airplane(false);
  await refresh();
  await waitText("trip-summary", "全部实付未知");
  await airplane(true);
  const partial = await checkCold("全部实付未知");
  assert.equal(partial.revision_id, part.revision);
  const totals = await read("trip-snapshot-totals");
  for (const label of ["实付", "已退款", "已报销", "净实付"]) assert.ok(totals.includes(label + "：未知"));
  assert.equal(partial.ledger_summary.paid_cents, null);
  assert.equal(partial.ledger_summary.refunded_cents, null);
  assert.equal(partial.ledger_summary.net_outlay_cents, null);
  assert.equal(partial.ledger_summary.included_cny_paid_cents, 10359);
  assert.equal(partial.ledger_summary.excluded_expense_count, 1);
  assert.equal(partial.ledger_summary.excluded_adjustment_count, 1);
  console.log(JSON.stringify({ partialAfterColdOpen: await read("trip-summary"), totals,
    coverage: await read("trip-snapshot-coverage"), revision: partial.revision_id }));
}
