// A write-only grant can deliver a fresh command. Recovery needs receipt lookup permission.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

export async function checkWriteOnlyScope({ command, cold, airplane, save, sql, ledger, scope, grant, trace, until, waitText, work, desk }) {
  const wire = () => sql("SELECT hex(raw_command_json) FROM outbox_wire ORDER BY outbox_seq DESC LIMIT 1");
  const sent = () => sql("SELECT possibly_sent FROM outbox_wire ORDER BY outbox_seq DESC LIMIT 1");
  await airplane(true);
  await grant(true, false);
  await save("仅写权限的车票", "3.21");
  const raw = wire();
  assert.ok(raw.length);
  assert.equal(sent(), "0");
  assert.equal((await ledger()).outboxCount, 1);
  const start = trace().length;
  writeFileSync(path.join(work, "drop-fresh-create"), "", { flag: "wx" });
  await airplane(false);
  await scope();
  await until("write-only POST committed", () => existsSync(path.join(work, "fresh-create-committed")));
  await cold();
  await scope();
  await waitText("trip-sync-status", "scope_lookup_required");
  const readback = await command("status");
  assert.equal(readback.expenseCount, desk.expenseCount + 1);
  assert.equal(readback.paidCents, desk.paidCents + 321);
  assert.equal(sent(), "1");
  assert.equal(wire(), raw);
  assert.equal((await ledger()).outboxCount, 1);
  assert.ok(!trace().slice(start).some(line => line.startsWith("/exchange/receipt-lookup ")));

  // Only independent lookup is allowed now; it must recover the committed receipt without another POST.
  await grant(false, true);
  await scope();
  await until("lookup-only confirmation of lost response", async () => (await ledger()).outboxCount === 0);
  const requests = trace().slice(start);
  assert.deepEqual(requests.filter(line => line.startsWith("/exchange/expense-create ")), ["/exchange/expense-create 200 interrupted"]);
  assert.ok(requests.includes("/exchange/receipt-lookup 200"));
  assert.equal(wire(), raw);
  assert.equal((await ledger()).syncedDesktopRevisionId, readback.head);
  return { head: readback.head, count: readback.expenseCount, paid: readback.paidCents, posts: 1, pending: 0 };
}
