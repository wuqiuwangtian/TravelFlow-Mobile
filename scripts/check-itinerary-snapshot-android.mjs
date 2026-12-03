// Read only the manager's isolated Windows test trip and the explicitly selected API 35 AVD.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { waitForCondition } from "./check-p1-offline-entry-android.mjs";

export async function checkItinerarySnapshot({ cdp, command, cold, airplane, save, sql, ledger, waitText, source, initial, work, ref, apkSha }) {
  const vectors = JSON.parse(readFileSync("vendor/contracts/itinerary-day-snapshot-candidate/normative-vectors.json", "utf8")).scenarios;
  const go = id => cdp().tap(id);
  const wait = (expression, label) => waitForCondition(cdp(), expression, label, 65000);
  const trip = () => go("trip-show-itinerary");
  const refresh = () => go("trip-itinerary-refresh");
  const state = name => wait(`document.querySelector('#trip-itinerary-status').dataset.state === ${JSON.stringify(name)}`, "itinerary " + name);
  const showLedger = () => go("trip-show-ledger");
  const days = () => cdp().evaluate(`[...document.querySelectorAll('#trip-itinerary-days [data-day]')].map(el => ({
    day: Number(el.dataset.day), date: el.querySelector('.itinerary-date')?.textContent,
    activities: [...el.querySelectorAll('[data-activity-id]')].map(item => ({ id: item.dataset.activityId, title: item.querySelector('.itinerary-title').textContent,
      time: item.querySelector('.itinerary-time')?.textContent ?? "", place: item.querySelector('.itinerary-place')?.textContent ?? "",
      offset: item.querySelector('.itinerary-offset')?.textContent ?? "" }))
  }))`);
  const bytes = () => createHash("sha256").update(sql("SELECT hex(body) FROM itinerary_snapshot WHERE id=1")).digest("hex");
  const raw = () => sql("SELECT hex(o.raw_command_json),hex(w.raw_command_json),w.intent_sha256 FROM outbox o JOIN outbox_wire w ON o.seq=w.outbox_seq ORDER BY o.seq");
  await command("grant", { source });
  await command("grant-snapshot");
  await waitText("trip-summary", "合计 ¥86.35");
  await trip();
  await refresh();
  await waitText("trip-itinerary-status", "请在桌面管理页开启行程读取授权");
  assert.equal((await ledger()).itinerarySnapshot, null);
  await command("itinerary-permission", { allow: true });
  await refresh();
  await state("saved");
  const base = (await ledger()).itinerarySnapshot;
  assert.equal(base.revision_id, initial.head);
  const first = await days();
  const normativeDays = vectors.find(v => v.id === "IS02").expected.response.snapshot.days;
  assert.deepEqual(first.map(d => [d.day, d.activities.map(a => a.id)]), normativeDays.map(d => [d.day, d.activities.map(a => a.id)]));
  assert.ok(first.every(d => !d.date));
  const firstBytes = bytes();
  await airplane(true);
  await cold();
  await trip();
  assert.deepEqual(await days(), first);
  assert.equal(bytes(), firstBytes);

  // Revoke only the itinerary permission, then use both existing expense permissions.
  await command("itinerary-permission", { allow: false });
  await showLedger();
  await save("机场地铁票", "17.23");
  const pending = (await ledger()).outbox[0];
  const wireBefore = raw();
  const route = await airplane(false);
  await waitText("trip-sync-status", "对端已确认");
  await waitText("trip-summary", "共 2 笔 · 合计 ¥103.58");
  const paid = await ledger();
  assert.equal(paid.outboxCount, 0);
  assert.equal(paid.desktopSnapshot.expenses.find(e => e.origin.source_kind === "mobile_self").origin.origin_operation.operation_id, pending.operation_id);
  assert.equal(raw(), wireBefore);
  await trip();
  await refresh();
  await waitText("trip-itinerary-status", "请在桌面管理页开启行程读取授权");
  assert.equal(bytes(), firstBytes);
  assert.deepEqual(await days(), first);
  const desktop = await command("status");
  assert.equal(desktop.paidCents, 10358);
  assert.equal(desktop.expenseCount, 2);
  assert.equal(desktop.head, paid.syncedDesktopRevisionId);

  // This source intentionally has a nonchronological order, an empty day, missing fields and one excluded activity.
  const sourceDays = [
    { day: 2, title: "自由休息日", activities: [] },
    { day: 1, title: "夜行测试", activities: [
      { id: "z-untimed", kind: "other", title: "自由活动" },
      { id: "night", kind: "transport", title: "次日夜车", start_time: "23:45", start_day_offset: 1, place_name: "北京站" },
      { id: "a-early", kind: "meal", title: "早餐", start_time: "08:30" },
      { id: "invalid-time", kind: "other", title: "缺损记录", start_time: "30:01" },
    ] },
  ];
  await command("itinerary-days-fixture", { revision: desktop.head, days: sourceDays });
  await command("itinerary-permission", { allow: true });
  await refresh();
  await wait("document.querySelector('#trip-itinerary-days [data-activity-id=\"z-untimed\"]') !== null", "updated partial itinerary");
  const latest = (await ledger()).itinerarySnapshot;
  assert.equal(latest.revision_id, desktop.head);
  assert.equal(latest.summary.empty_day_count, 1);
  assert.equal(latest.summary.excluded_activity_count, 1);
  assert.equal(latest.coverage.status, "partial_activities");
  const view = await days();
  assert.deepEqual(view.map(d => d.day), [2, 1]);
  assert.deepEqual(view[0].activities, []);
  assert.deepEqual(view[1].activities.map(a => a.id), ["z-untimed", "night", "a-early"]);
  assert.equal(view[1].activities[0].time, "");
  assert.equal(view[1].activities[0].place, "");
  assert.equal(view[1].activities[1].time, "23:45");
  assert.equal(view[1].activities[1].place, "北京站");
  assert.match(view[1].activities[1].offset, /\+\s*1\s*天/);
  const coverage = await cdp().evaluate("document.getElementById('trip-itinerary-coverage').textContent");
  assert.match(coverage, /1/);
  const summary = () => cdp().evaluate("document.getElementById('trip-itinerary-summary').textContent");
  const beforeRename = bytes();
  assert.notEqual(beforeRename, firstBytes);
  const newTitle = latest.travel_title + " · 秋日重游";
  const rename = await command("rename-trip", { travel: latest.travel_id, title: newTitle });
  assert.equal(rename.title, newTitle);
  await refresh();
  await waitText("trip-itinerary-summary", newTitle);
  const renamedSummary = await summary();
  const renamed = (await ledger()).itinerarySnapshot;
  assert.notEqual(renamed.snapshot_sha256, latest.snapshot_sha256);
  assert.deepEqual(renamed, { ...latest, travel_title: newTitle, snapshot_sha256: renamed.snapshot_sha256 });
  const lastBytes = bytes();
  assert.notEqual(lastBytes, beforeRename);
  await airplane(true);
  await cold();
  await trip();
  await waitText("trip-itinerary-summary", newTitle);
  assert.equal(bytes(), lastBytes);
  assert.deepEqual(await days(), view);
  await airplane(false);
  const branch = vectors.find(v => v.id === "IS01").expected.response;
  assert.notEqual(branch.snapshot.branch_id, latest.branch_id);
  writeFileSync(path.join(work, "wrong-branch.json"), JSON.stringify(branch));
  const errors = {};
  for (const [mode, expected] of [["truncate", null], ["old", "itinerary_revision_conflict"], ["contract", "invalid_itinerary_snapshot"], ["branch", "itinerary_scope_mismatch"], ["activity", "itinerary_revision_conflict"]]) {
    writeFileSync(path.join(work, "itinerary-fault"), mode);
    await refresh();
    if (expected) await waitText("trip-itinerary-status", expected);
    else await state("error");
    errors[mode] = await cdp().evaluate("document.getElementById('trip-itinerary-status').textContent");
    assert.equal(bytes(), lastBytes);
    assert.equal(await summary(), renamedSummary);
    assert.deepEqual(await days(), view);
  }
  await airplane(true);
  await cold();
  await trip();
  assert.deepEqual(await days(), view);
  assert.equal(await summary(), renamedSummary);
  assert.equal(bytes(), lastBytes);
  assert.equal(raw(), wireBefore);
  rmSync(path.join(work, "itinerary-fault"));
  console.log(JSON.stringify({ desktop: ref, apkSha, route, originalRevision: base.revision_id,
    originalDays: first.length, renamedFrom: latest.travel_title, renamedTo: renamed.travel_title, cachedRevision: renamed.revision_id,
    revisionSeq: renamed.revision_seq, beforeRenameSha256: latest.snapshot_sha256, snapshotSha256: renamed.snapshot_sha256,
    sourceDayOrder: view.map(d => d.day), activities: view[1].activities, coverage, errors,
    coldCacheHexTextSha256: lastBytes, expenseCount: desktop.expenseCount, paidCents: desktop.paidCents, pending: paid.outboxCount }));
}
