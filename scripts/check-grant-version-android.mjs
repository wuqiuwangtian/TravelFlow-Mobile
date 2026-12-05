// Hold only a previously valid test scope response. Each business endpoint still executes on the pinned Windows server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export async function checkGrantVersion({ cdp, command, cold, airplane, save, sql, ledger, waitText, source, work, ref, apkSha, trip }) {
  const file = name => path.join(work, name);
  const trace = () => !existsSync(file("version-audit.jsonl")) ? [] :
    readFileSync(file("version-audit.jsonl"), "ascii").trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const scopePath = "/exchange/scope";
  const create = "/exchange/expense-create", lookup = "/exchange/receipt-lookup", pull = "/exchange/expense-patch/pull";
  const ack = "/exchange/expense-patch/confirm";
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  function snapshot() {
    return ["expense_snapshot", "itinerary_snapshot"].map(table => {
      const bytes = Buffer.from(sql("SELECT hex(body) FROM " + table), "hex");
      assert.ok(bytes.length);
      return hash(bytes);
    });
  }
  const wire = () => sql("SELECT hex(o.raw_command_json),hex(w.raw_command_json),w.intent_sha256 FROM outbox o JOIN outbox_wire w ON o.seq=w.outbox_seq ORDER BY o.seq");
  const tap = id => cdp().tap(id);
  async function until(label, read) {
    for (let i = 0; i < 120; ++i) {
      const value = await read();
      if (value) return value;
      await sleep(400);
    }
    throw Error(label + " / " + JSON.stringify(trace().slice(-8)));
  }
  const scope = async () => {
    const ready = () => cdp().evaluate("!document.querySelector('#trip-scope-refresh').disabled");
    await until("scope button enabled", ready);
    await tap("trip-scope-refresh");
    await until("scope refresh completed", ready);
  };
  function oldReply(start, route, saved) {
    return trace().slice(start).find(r => r.route === route && r.status === 409 &&
      r.error === "grant_version_mismatch" && r.version?.[0] === saved);
  }
  const original = { travel: trip.travel_id, branch: trip.branch_id };
  const otherTrip = await command("seed-second-trip");
  const other = { travel: otherTrip.travel_id, branch: otherTrip.main_branch_id };
  const base = JSON.parse(readFileSync("vendor/contracts/expense-create-v0.1.0/normative-vectors.json")).defaults.base_command;
  base.operation = { dataset_id: trip.dataset_id, source_device_id: source, operation_id: "fixture-b-bus" };
  base.target = { travel_id: other.travel, branch_id: other.branch, entity_id: "fixture-b-ticket" };
  base.expected_revision_id = otherTrip.main_revision_id;
  Object.assign(base.payload, { title: "杭州机场大巴", amount_cents: 2500 });
  const seeded = await command("fixture-create", { command: base });
  const edited = await command("fixture-edit", { revision: seeded.head, entity: base.target.entity_id, amount: "28.00" });
  const queue = async branch => (await command("branch-queue", { branch })).rows;
  const bQueue = await queue(other.branch);
  assert.equal(bQueue.length, 1);
  assert.equal(bQueue[0][1], "unsent");

  await command("grant", { source });
  await command("grant-snapshot");
  await command("itinerary-permission", { allow: true });
  await scope();
  await waitText("trip-summary", "合计 ¥86.35");
  await tap("trip-show-itinerary");
  await tap("trip-itinerary-refresh");
  await until("both A caches saved", async () => (await ledger()).itinerarySnapshot);
  await tap("trip-show-ledger");
  await airplane(true);
  const held = file("held-scope");
  copyFileSync(file("observed-scope"), held);
  const a1 = JSON.parse(readFileSync(held)).scope;
  assert.equal(a1.travel_id, original.travel);
  assert.ok(Object.values(a1.permissions).every(Boolean));
  await save("机场地铁票", "17.23");
  const saved = await ledger(), raw = wire(), caches = snapshot();
  assert.equal(saved.outboxCount, 1);
  const pending = saved.outbox[0];
  assert.ok(raw.length);
  const preserve = async () => {
    assert.deepEqual(snapshot(), caches);
    assert.equal(wire(), raw);
    const current = await ledger();
    assert.equal(current.outboxCount, 1);
    assert.equal(current.outbox[0].operation_id, pending.operation_id);
    assert.equal(current.expenses[0].desktop_revision_id, saved.expenses[0].desktop_revision_id);
  };
  await command("select-target", other);
  const b = await command("rebind", { ...other, source, snapshots: true });
  assert.deepEqual([b.head, b.expenseCount, b.paidCents], [edited.head, 2, 17800]);
  const startB = trace().length;
  const route = await airplane(false);
  await scope();
  // The normal worker handles pending creates first. Exercise its same native pull entry independently.
  await cdp().evaluate(`(async () => { const p = (await import('./capacitor-core.js')).Capacitor.Plugins.DesktopPairing;
      try { await p.pullPatch(); } catch (e) { return String(e.message); } })()`);
  const staleB = await until("stale A pull against B rejected", () => oldReply(startB, pull, a1.grant_version));
  await until("stale A lookup rejected", () => oldReply(startB, lookup, a1.grant_version));
  const bVersion = trace().slice(startB).find(r => r.route === scopePath && r.actual !== a1.grant_version).actual;
  assert.deepEqual(await queue(other.branch), bQueue);
  await preserve();
  await airplane(true);
  rmSync(held);
  await airplane(false);
  await scope();
  await waitText("trip-scope-status", "exchange_scope_mismatch");
  await preserve();
  await airplane(true);
  // A -> B -> A. Reuse the exact old body with its valid digest and invalidated generation.
  writeFileSync(held, JSON.stringify({ ...JSON.parse(readFileSync(file("observed-scope"))), scope: a1 }));
  await command("select-target", original);
  await command("rebind", { ...original, source, snapshots: true });
  const startA2 = trace().length;
  await airplane(false);
  await scope();
  const staleA = await until("stale first A grant rejected by restored A", () => oldReply(startA2, lookup, a1.grant_version));
  const a2 = trace().slice(startA2).find(r => r.route === scopePath && r.actual !== a1.grant_version).actual;
  assert.equal(new Set([a1.grant_version, bVersion, a2]).size, 3);
  await preserve();
  await airplane(true);
  rmSync(held);
  writeFileSync(file("unsupported-version"), "");
  const unsupportedStart = trace().length;
  await airplane(false);
  await scope();
  await until("scope negotiation unavailable", () => trace().slice(unsupportedStart).some(r => r.error === "unsupported_scope_version"));
  await cold();
  await scope();
  assert.ok(trace().slice(unsupportedStart).every(r => r.route === scopePath));
  await preserve();
  writeFileSync(file("timeout-create"), "");
  rmSync(file("unsupported-version"));
  const restoreStart = trace().length;
  await scope();
  await until("create committed, timeout delivered", () => existsSync(file("postcommit-pause")));
  await cold();
  assert.equal((await ledger()).outboxCount, 1);
  assert.equal(wire(), raw);
  const committed = await until("desktop read after timeout", async () => {
    const d = await command("status");
    return d.expenseCount === 2 && d;
  });
  assert.equal(committed.paidCents, 10358);
  rmSync(file("postcommit-pause"));
  await scope();
  const confirmed = await until("receipt recovered after cold start", async () => {
    const l = await ledger();
    return l.outboxCount === 0 && l.expenses[0]?.desktop_revision_id && l;
  });
  assert.equal(confirmed.syncedDesktopRevisionId, committed.head);
  const messages = trace().slice(restoreStart);
  const posts = messages.filter(r => r.route === create);
  assert.deepEqual(posts.map(r => [r.status, r.error, r.version]), [[504, "exchange_timeout", [a2]]]);
  assert.ok(messages.slice(messages.indexOf(posts[0]) + 1).some(r => r.route === lookup && r.status === 200 && r.version[0] === a2));
  assert.equal(wire(), raw);

  const correction = await command("fixture-edit", { revision: committed.head, entity: pending.entity_id, amount: "21.50" });
  await scope();
  await until("real A patch confirmed", async () => (await queue(original.branch))[0]?.[1] === "confirmed");
  const final = await ledger();
  assert.equal(final.expenses[0].amount_cents, 2150);
  // The create receipt retains its original revision. The branch tracks the later desktop patch.
  assert.equal(final.expenses[0].desktop_revision_id, committed.head);
  assert.equal(final.syncedDesktopRevisionId, correction.head);
  const desk = await until("corrected A head visible", async () => {
    const d = await command("status"); return d.head === correction.head && d;
  });
  assert.deepEqual([desk.expenseCount, desk.paidCents], [2, 10785]);
  assert.deepEqual(await queue(other.branch), bQueue);
  const all = trace();
  for (const r of all) {
    if (r.route === scopePath) assert.deepEqual(r.negotiated, ["0.1.0-candidate.2"]);
    else {
      assert.equal(r.version?.length, 1);
      assert.match(r.version[0], /^gv-[a-f0-9]{12}-[1-9][0-9]*$/);
    }
  }
  const paths = [...new Set(all.filter(r => r.route !== scopePath).map(r => r.route))].sort();
  assert.deepEqual(paths, [create, lookup, pull, ack, "/exchange/expense-snapshot", "/exchange/itinerary-snapshot"].sort());
  console.log(JSON.stringify({ desktop: ref, apkSha, route, original, other, versions: [a1.grant_version, bVersion, a2],
    stalePull: staleB.status, staleRestoredLookup: staleA.status, bQueue, bHead: b.head, caches, commandHash: hash(raw),
    operation: pending.operation_id, timeout: posts[0].status, creates: posts.length, lookupRecoveredHead: committed.head,
    confirmedAfterTimeout: committed.paidCents, finalA: [desk.head, desk.expenseCount, desk.paidCents], paths }));
}
