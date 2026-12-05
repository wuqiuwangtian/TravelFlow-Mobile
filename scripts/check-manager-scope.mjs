// Drive the ordinary paired Android ledger and the native Windows manager's target picker.
import { checkWriteOnlyScope } from "./check-write-only-scope.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export async function checkManagerScope({ cdp, command, cold, airplane, save, sql, ledger, waitText,
  source, initial, work, ref, apkSha, trip, deviceId, initialScopeRequests }) {
  const file = path.join(work, "scope-audit.txt");
  const trace = () => existsSync(file) ? readFileSync(file, "utf8").trim().split(/\r?\n/).filter(Boolean) : [];
  const cut = path.join(work, "truncate-scope");
  const tap = id => cdp().tap(id);
  const scope = async () => {
    const ready = () => cdp().evaluate("!document.getElementById('trip-scope-refresh').disabled");
    await until("scope refresh button ready", ready);
    await tap("trip-scope-refresh");
    await until("scope refresh completed", ready);
  };
  const status = () => cdp().evaluate("document.getElementById('trip-scope-status').textContent");
  async function until(label, read) {
    for (let i = 0; i < 100; i++) {
      const value = await read();
      if (value) return value;
      await sleep(500);
    }
    throw Error(label + " / scope " + await status() + " / recent exchange " + trace().slice(-15).join(", "));
  }
  const statusHas = str => until(str, async () => (await status()).includes(str));
  const digest = data => createHash("sha256").update(data).digest("hex");
  function preserved() {
    return {
      commands: digest(sql("SELECT hex(o.raw_command_json),hex(w.raw_command_json),w.intent_sha256 FROM outbox o JOIN outbox_wire w ON o.seq=w.outbox_seq ORDER BY o.seq")),
      expenses: digest(Buffer.from(sql("SELECT hex(body) FROM expense_snapshot"), "hex")),
      itinerary: digest(Buffer.from(sql("SELECT hex(body) FROM itinerary_snapshot"), "hex")),
      mapping: sql("SELECT hex(trip_json),source_device_id FROM manager_binding"),
    };
  }
  const original = { travel: trip.travel_id, branch: trip.branch_id };
  const grant = (canWrite, canLookup) => command("scope-permissions", { grant: {
    device_id: deviceId, source_device_id: source, dataset_id: trip.dataset_id, travel_id: trip.travel_id,
    branch_id: trip.branch_id, can_write: canWrite, can_lookup_receipt: canLookup,
    can_read_expense_snapshot: false, can_read_itinerary_snapshot: false,
  } });
  function onlyScope(start, reason) {
    const records = trace().slice(start);
    assert.ok(records.length, reason + " must reach the scope endpoint");
    assert.deepEqual(records.filter(line => !line.startsWith("/exchange/scope ")), [], reason);
    return records.length;
  }
  const audit = {};
  // First pairing now checks the scope before the initial ledger can open.
  assert.ok(initialScopeRequests.includes("/exchange/scope 403"));
  assert.ok(initialScopeRequests.every(line => line.startsWith("/exchange/scope ")));
  audit.ungranted = initialScopeRequests.length;
  const second = await command("seed-second-trip");
  const other = { travel: second.travel_id, branch: second.main_branch_id };
  await command("grant-snapshot");
  await scope();
  await waitText("trip-summary", "合计 ¥86.35");
  assert.ok(!trace().some(line => line.startsWith("/exchange/itinerary-snapshot ")));
  await command("itinerary-permission", { allow: true });
  await tap("trip-show-itinerary");
  await tap("trip-itinerary-refresh");
  await until("initial itinerary cached", async () => (await ledger()).itinerarySnapshot);
  await tap("trip-show-ledger");
  await airplane(true);
  await save("机场地铁票", "17.23");
  const selected = await command("select-target", other);
  assert.equal(selected.grantScopes[0].travel, trip.travel_id);
  assert.equal(selected.grantScopes[0].branch, trip.branch_id);
  assert.equal(selected.paidCents, second.main_expense_amount_cents);
  const title = "已改名的隔离旅行";
  await command("rename-trip", { travel: trip.travel_id, title });
  const route = await airplane(false);
  await scope();
  await statusHas(title);
  await until("single receipt in original scope", async () => { const l = await ledger(); return l.outboxCount === 0 && l.expenses[0]?.desktop_revision_id; });
  await waitText("trip-summary", "共 2 笔 · 合计 ¥103.58");
  assert.equal((await command("status")).head, selected.head);
  await airplane(true);
  await save("市内公交票", "6.50");
  const saved = preserved();
  const before = await ledger();
  assert.equal(before.outboxCount, 1);
  assert.ok(before.itinerarySnapshot && before.desktopSnapshot);
  const pendingId = before.outbox.find(e => e.delivery_state !== "confirmed")?.operation_id;
  assert.ok(pendingId);
  let cursor = trace().length;
  await command("rebind", { ...other, source });
  await airplane(false);
  await scope();
  await statusHas("exchange_scope_mismatch");
  await cold();
  await scope();
  await statusHas("exchange_scope_mismatch");
  assert.deepEqual(preserved(), saved);
  audit.rebound = onlyScope(cursor, "different grant after cold restart");
  const afterRebind = await command("status");
  assert.deepEqual([afterRebind.head, afterRebind.expenseCount, afterRebind.paidCents],
    [selected.head, selected.expenseCount, selected.paidCents]);
  const a = await command("select-target", original);
  assert.equal(a.grantScopes[0].branch, other.branch);
  assert.deepEqual([a.expenseCount, a.paidCents], [2, 10358]);
  cursor = trace().length;
  await command("archive-trip", { travel: other.travel });
  await scope();
  await statusHas("target_unavailable");
  assert.deepEqual(preserved(), saved);
  audit.archived = onlyScope(cursor, "archived grant");
  writeFileSync(cut, "interrupt");
  await command("rebind", { ...original, source, snapshots: true });
  cursor = trace().length;
  await scope();
  await until("scope query interrupted", () => trace().slice(cursor).some(line => line.endsWith(" interrupted")));
  await cold();
  await scope();
  await until("interrupted scope after restart", () => trace().slice(cursor).filter(line => line.endsWith(" interrupted")).length >= 2);
  assert.equal((await ledger()).outboxCount, 1);
  assert.deepEqual(preserved(), saved);
  audit.interrupted = onlyScope(cursor, "lost scope response");
  await grant(false, true);
  rmSync(cut);
  cursor = trace().length;
  await scope();
  await statusHas(title);
  await until("validated limited grant", () => trace().slice(cursor).includes("/exchange/scope 200"));
  await sleep(1500);
  assert.ok(!trace().slice(cursor).some(line => /^\/exchange\/(expense-create|expense-snapshot|itinerary-snapshot|expense-patch\/confirm) /.test(line)));
  assert.equal((await ledger()).outboxCount, 1);
  assert.deepEqual(preserved(), saved);
  // The regular manager UI grants both write and receipt lookup when the user updates the travel grant.
  cursor = trace().length;
  await command("update-current", { ...original, source, snapshots: true });
  await scope();
  await until("original pending receipt", async () => { const l = await ledger(); return l.outboxCount === 0 && l.expenses[1]?.desktop_revision_id; });
  await cold();
  await scope();
  assert.equal(preserved().commands, saved.commands);
  const paid = await ledger();
  const desk = await until("desktop UI accounting", async () => {
    const now = await command("status");
    return now.head === paid.syncedDesktopRevisionId && now;
  });
  assert.deepEqual([desk.expenseCount, desk.paidCents, paid.totalCents, paid.receiptCount, paid.outboxCount], [3, 11008, 2373, 2, 0]);
  assert.equal(trace().slice(cursor).filter(line => line.startsWith("/exchange/expense-create 2")).length, 1);
  const writeOnly = await checkWriteOnlyScope({command, cold, airplane, save, sql, ledger, scope, grant, trace, until, waitText, work, desk});
  await airplane(true);
  await save("撤销后仍保存在本机", "1.00");
  const revokedSaved = preserved();
  cursor = trace().length;
  await command("revoke");
  await airplane(false);
  await scope();
  await statusHas("device_revoked");
  await cold();
  assert.deepEqual(preserved(), revokedSaved);
  audit.revoked = onlyScope(cursor, "revoked credential");
  const revoked = await ledger();
  assert.equal(revoked.outboxCount, 1);
  assert.equal((await command("status")).head, writeOnly.head);
  console.log(JSON.stringify({ writeOnly, desktop: ref, apkSha, route, original, other, renamed: title, initialPaid: initial.paidCents,
    unchangedOtherPaid: selected.paidCents, unchangedOtherHead: selected.head, pendingId,
    preservedCommandsHash: saved.commands, preservedExpenseCacheHash: saved.expenses, preservedItineraryHash: saved.itinerary,
    scopesWithoutBusinessRequests: audit, restoredDesktopCount: desk.expenseCount, restoredDesktopPaid: desk.paidCents,
    restoredHead: desk.head, restoredMobilePaid: paid.totalCents, restoredMobileReceipts: paid.receiptCount, pendingAfterRevoke: revoked.outboxCount }));
}
