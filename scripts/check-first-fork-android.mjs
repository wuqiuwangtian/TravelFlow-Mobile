// Exercise the fixed Windows manager and the ordinary Android first-pair / offline-entry screens.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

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
  initial, main, first, ref, apkSha, source, sql, rejectedDifferentTrip }) {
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
