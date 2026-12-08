// The normal Android ledger and Windows travel page run against a disposable ordinary source DB.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const version = "0.2.0-candidate.2";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

export async function checkCreateV020({ scenario, cold, ledger, waitText, command, save, airplane, stopMobile, trip, work, ref, apkSha, sql }) {
  const marker = name => path.join(work, name);
  const set = name => writeFileSync(marker(name), "");
  const clear = name => rmSync(marker(name), { force: true });
  const log = marker("create-v020-http.jsonl");
  const traces = () => existsSync(log) ? readFileSync(log, "utf8").trim().split(/\r?\n/).filter(Boolean).map(x => JSON.parse(x)) : [];
  const until = async (label, check) => {
    const deadline = Date.now() + 70000;
    while (Date.now() < deadline) {
      const result = await check();
      if (result) return result;
      await sleep(200);
    }
    throw Error(label + " / recent HTTPS " + JSON.stringify(traces().slice(-8)));
  };
  const state = async () => {
    const { branches, receipts, outbound } = await command("candidate-source-read");
    return { ...branches.fork, receipts, outbound };
  };
  const wireRows = () => sql("SELECT o.operation_id,hex(w.raw_command_json),w.expected_revision_id,w.intent_sha256,"
    + "w.pinned_contract_version,w.possibly_sent,w.applied_onto_revision_id,w.awaiting_desktop_revision,o.desktop_revision_id,o.delivery_state "
    + "FROM outbox o JOIN outbox_wire w ON w.outbox_seq=o.seq ORDER BY o.seq").split("\n").filter(Boolean)
    .map(row => {
      const [operation, raw, base, intent, pinned, sent, applied, deferred, result, delivery] = row.split("|");
      return { operation, rawSha256: digest(Buffer.from(raw, "hex")), base, intent, pinned, sent, applied, deferred, result, delivery };
    });
  const localOriginal = () => sql("SELECT operation_id,hex(raw_command_json),intent_sha256 FROM outbox ORDER BY seq");
  const nextBase = () => sql("SELECT desktop_revision_id FROM revisions WHERE revision_id=(SELECT head_revision_id FROM branch_head)");
  const target = { travel: trip.travel_id, branch: trip.branch_id };

  await save("西溪旧车票", "17.23");
  await waitText("trip-sync-status", "对端已确认");
  const first = (await ledger()).expenses[0];
  const r0 = first.desktop_revision_id;
  assert.ok(r0);
  assert.equal((await ledger()).syncedDesktopRevisionId, r0);
  assert.equal(wireRows()[0].pinned, version);
  assert.deepEqual((await state()).receipts.map(r => r.merge_mode), ["fast_forward"]);

  await stopMobile();
  await airplane(true);
  await cold();
  if (scenario === "blocked") {
    await command("travel-page-add", { ...target, count: 2, title: "桌面独立车票", amount: "2.00", afterTotal: "¥61.23" });
  }
  await command("travel-page-edit", { ...target, title: "西溪旧车票", before: "17.23", amount: "21.50",
    ...(scenario === "blocked" ? { count: 3, beforeTotal: "¥61.23", afterTotal: "¥65.50" } : {}) });
  const patched = await state();
  assert.equal(patched.outbound.length, 1);
  const [p1] = patched.outbound;
  assert.equal(p1.delivery_state, "unsent");
  await save("离线公交", "3.50");
  await save("离线船票", "6.50");
  const original = localOriginal();
  const [e2, e3] = (await ledger()).expenses.slice(1);
  assert.deepEqual(wireRows().map(r => r.pinned), [version, ""]);

  if (scenario === "blocked") {
    const frozen = wireRows()[1];
    const route = await airplane(false);
    await waitText("trip-sync-status", "outbound_patch_order_conflict");
    await cold();
    await waitText("trip-sync-status", "outbound_patch_order_conflict");
    const phone = await ledger();
    assert.deepEqual([phone.expenseCount, phone.totalCents, phone.outboxCount, phone.syncedDesktopRevisionId], [3, 2723, 2, r0]);
    assert.equal(localOriginal(), original);
    assert.deepEqual(wireRows()[1], { ...frozen, pinned: version, sent: "1" });
    assert.deepEqual(await state(), patched);
    assert.ok(traces().some(t => t.operation === e2.operation_id && t.route === "/exchange/expense-create" && t.status === 409));
    assert.ok(!traces().some(t => t.operation === e3.operation_id));
    console.log(JSON.stringify({ scenario, ref, apkSha, route, desktop: patched, android: { count: phone.expenseCount,
      cents: phone.totalCents, pending: phone.outboxCount, synced: phone.syncedDesktopRevisionId, wire: wireRows() } }));
    return;
  }

  assert.equal(p1.expected_revision_id, r0);
  const r1 = p1.source_revision_id;
  set("hold-patch-pull");
  set("before-" + e2.operation_id);
  set("after-" + e3.operation_id);
  const route = await airplane(false);
  await until("E2 interrupted before commit", () => traces().some(t => t.operation === e2.operation_id && t.status === "drop_before_commit"));
  await stopMobile();
  await airplane(true);
  await cold();
  assert.equal((await ledger()).outboxCount, 2);
  assert.equal(localOriginal(), original);
  await airplane(false);
  await until("E3 committed but reply dropped", () => traces().some(t => t.operation === e3.operation_id && t.status === "drop_after_commit"));
  await stopMobile();
  await airplane(true);
  await cold();
  const uncertain = await ledger();
  assert.deepEqual([uncertain.expenseCount, uncertain.totalCents, uncertain.outboxCount, uncertain.syncedDesktopRevisionId], [3, 2723, 1, r0]);
  assert.equal(localOriginal(), original);
  const frozen = wireRows();
  const createAttempts = traces().filter(t => t.route === "/exchange/expense-create" && t.operation === e2.operation_id);
  assert.deepEqual(createAttempts.map(t => [t.status, t.version, t.sha256]),
    ["drop_before_commit", 200].map(status => [status, version, frozen[1].rawSha256]));
  assert.equal(frozen[1].applied, r1);
  assert.equal(frozen[1].deferred, "1");
  assert.equal(frozen[2].pinned, version);
  assert.equal(frozen[2].base, frozen[1].result);
  assert.equal(frozen[2].sent, "1");
  const written = await state();
  assert.deepEqual([written.expenseCount, written.paidCents, written.receipts.length], [4, 7350, 3]);
  assert.deepEqual(written.outbound, patched.outbound);

  if (scenario === "disabled") {
    set("disable-create-v020");
    await command("candidate-restart-lan");
  }
  const renewed = traces().length;
  clear("hold-create-lookup");
  await airplane(false);
  await until("E3 lookup confirms original operation", async () => (await ledger()).outboxCount === 0);
  const staged = await ledger();
  assert.equal(staged.syncedDesktopRevisionId, r0);
  assert.deepEqual(staged.expenses.map(e => e.amount_cents), [1723, 350, 650]);
  assert.equal(localOriginal(), original);
  const stagedRows = wireRows();
  const r2 = stagedRows[1].result;
  const r3 = stagedRows[2].result;
  assert.deepEqual(stagedRows[2], { ...frozen[2], result: r3, delivery: "confirmed", deferred: "1", applied: scenario === "disabled" ? "" : r2 });
  assert.equal(r3, written.head);
  for (const [i, applied] of [[1, r1], [2, r2]]) {
    const wire = stagedRows[i];
    const receipt = written.receipts.find(r => r.operation_id === wire.operation);
    assert.deepEqual([receipt.intent_sha256, receipt.base_revision_id, receipt.applied_onto_revision_id, receipt.result_version_id, receipt.merge_mode],
      [wire.intent, wire.base, applied, wire.result, i === 1 ? "ancestor_append" : "fast_forward"]);
  }
  const recovery = traces().slice(renewed).filter(t => t.operation === e3.operation_id);
  assert.deepEqual(recovery.map(t => [t.route, t.version, t.status]), scenario === "disabled"
    ? [["/exchange/receipt-lookup", version, 400], ["/exchange/receipt-lookup", "0.1.0", 200]]
    : [["/exchange/receipt-lookup", version, 200]]);
  assert.ok(!traces().some(t => t.route.endsWith("-snapshot")));

  clear("hold-patch-pull");
  await until("old patch confirmed and create mappings adopted", async () => {
    const phone = await ledger();
    return phone.syncedDesktopRevisionId === r3 && phone.totalCents === 3150 && (await state()).outbound[0].delivery_state === "confirmed";
  });
  assert.deepEqual(wireRows().map(r => r.deferred), ["0", "0", "0"]);
  assert.equal(nextBase(), r3, "subsequent local saves inherit the adopted desktop head");
  assert.equal(sql("SELECT count(*) FROM received_patches"), "1");

  await command("travel-page-edit", { ...target, count: 4, title: "离线船票", before: "6.50", amount: "8.00",
    beforeTotal: "¥73.50", afterTotal: "¥75.00" });
  await until("follow-up patch confirmed", async () => (await ledger()).totalCents === 3300
    && (await state()).outbound.filter(p => p.delivery_state === "confirmed").length === 2);
  await stopMobile();
  await airplane(true);
  await cold();
  const mobile = await ledger();
  const desktop = await state();
  assert.deepEqual([mobile.expenseCount, mobile.totalCents, mobile.outboxCount, mobile.syncedDesktopRevisionId], [3, 3300, 0, desktop.head]);
  assert.deepEqual([desktop.expenseCount, desktop.paidCents, desktop.receipts.length], [4, 7500, 3]);
  assert.ok(desktop.outbound.every(p => p.delivery_state === "confirmed"));
  const patches = sql("SELECT receipt_json FROM received_patches ORDER BY rowid").split("\n").map(s => JSON.parse(s));
  assert.deepEqual(patches.map(p => p.synced_desktop_revision_id), [r1, desktop.head]);
  assert.deepEqual(desktop.outbound.find(p => p.expected_revision_id === r3).confirmed_mobile_revision_id, mobile.headRevisionId);
  assert.equal(localOriginal(), original);
  console.log(JSON.stringify({ scenario, ref, apkSha, route, revisions: { r0, r1, r2, r3, final: desktop.head },
    wireRetries: createAttempts, recovery, staged: { synced: staged.syncedDesktopRevisionId, wire: stagedRows },
    desktop, android: { count: mobile.expenseCount, cents: mobile.totalCents, pending: mobile.outboxCount,
      synced: mobile.syncedDesktopRevisionId, patchReceipts: patches.length } }));
}
