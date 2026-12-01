// The Android projection uses these same formatting functions after native validation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const output = mkdtempSync(path.join(os.tmpdir(), "travelflow-snapshot-display-"));
try {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "--target", "ES2022", "--module", "ESNext",
    "--moduleResolution", "bundler", "--skipLibCheck", "--outDir", output, "prototypes/p1-bridge-receipt/web/expense-snapshot.ts"]);
  const { snapshotAmounts, rowAmount } = await import(pathToFileURL(path.join(output, "expense-snapshot.js")));
  const vectors = JSON.parse(readFileSync("vendor/contracts/expense-snapshot-candidate/normative-vectors.json", "utf8"));
  const labels = {
    paid_cents: "实付", refunded_cents: "已退款", reimbursed_cents: "已报销",
    pending_refund_cents: "待退款", pending_reimbursement_cents: "待报销",
    net_expense_cents: "净支出", net_outlay_cents: "净实付", over_recovered_cents: "超额收回",
  };
  let rendered = 0;
  for (const vector of vectors.scenarios) {
    const snapshot = vector.expected.response.snapshot;
    if (!snapshot) continue;
    const { summary, notice, totals } = snapshotAmounts(snapshot, 0, 0);
    const fields = totals.split(" · ");
    for (const [key, label] of Object.entries(labels)) {
      const cents = snapshot.ledger_summary[key];
      const absolute = cents === null ? null : BigInt(Math.abs(cents));
      const value = cents === null ? "未知" : (cents < 0 ? "−¥" : "¥")
        + (absolute / 100n) + "." + String(absolute % 100n).padStart(2, "0");
      assert.ok(fields.includes(label + "：" + value), vector.id + " " + key);
    }
    if (!snapshot.ledger_summary.is_complete_trip_total) assert.ok(!summary.includes("合计"));
    if (!snapshot.coverage.is_complete_trip_ledger) assert.ok(notice);
    if (snapshot.ledger_summary.paid_cents === null) assert.match(summary, /全部实付未知/);
    rendered++;
  }
  assert.equal(rendered, 8);
  // A desktop correction can reach local SQLite while the displayed snapshot is still older;
  // its opaque revision ID cannot order these two reads. Both versions remain identifiable.
  assert.equal(rowAmount(2150, 1723), "本机 ¥21.50 · 快照 ¥17.23");
  assert.equal(rowAmount(2150, 2150), "¥21.50");
  const snapshot = vectors.scenarios[1].expected.response.snapshot;
  const { summary } = snapshotAmounts(snapshot, 0, 1);
  assert.match(summary, /桌面快照 1 笔 · 实付 ¥86.35 · 1 笔快照金额与本机不同/);
  console.log("通过 8 组快照金额展示及本机更正与缓存金额不一致的展示检查");
} finally {
  rmSync(output, { recursive: true, force: true });
}
