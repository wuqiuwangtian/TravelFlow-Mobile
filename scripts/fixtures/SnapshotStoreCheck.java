package org.travelflow.p1bridge;

import android.database.sqlite.SQLiteDatabase;
import java.io.File;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;

/** API 35 shell-process regression against the classes from the built mobile APK. */
public final class SnapshotStoreCheck {
    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static void reject(File dir, JSONObject reply, String code) throws Exception {
        try {
            OfflineTripLedgerStore.importSnapshot(dir, reply.toString());
        } catch (IllegalArgumentException e) {
            check(code.equals(e.getMessage()), "Expected " + code + ", got " + e.getMessage());
            return;
        }
        throw new AssertionError("Accepted " + code);
    }

    private static String sql(File dir, String query) {
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            return android.database.DatabaseUtils.stringForQuery(db, query, null);
        }
    }

    public static void main(String[] args) throws Exception {
        File dir = new File(args[0], "ledger");
        String rawCases = new String(Files.readAllBytes(new File(args[0], "cases.json").toPath()), StandardCharsets.UTF_8);
        JSONObject cases = new JSONObject(rawCases);
        JSONArray vectors = cases.getJSONArray("responses");
        for (int i = 0; i < 8; i++) {
            JSONObject reply = vectors.getJSONObject(i);
            JSONObject parsed = ExpenseSnapshot.parse(reply.toString());
            check(parsed.getString("snapshot_sha256").equals(reply.getJSONObject("snapshot").getString("snapshot_sha256")), "ES0" + (i + 1));
        }

        JSONObject trip = cases.getJSONObject("trip");
        OfflineTripLedgerStore.bindManager(dir, trip, "android-business-A", new byte[]{1});
        reject(dir, vectors.getJSONObject(8), "invalid_expense_snapshot");
        check(OfflineTripLedgerStore.importSnapshot(dir, vectors.getJSONObject(1).toString()), "first adoption");
        JSONObject command = cases.getJSONObject("command");
        String op = command.getJSONObject("operation").getString("operation_id");
        check(OfflineTripLedgerStore.saveOfflineExpense(dir, command.toString(), cases.getString("canonical")).getBoolean("accepted"), "pending save");
        byte[] originalWire = OfflineTripLedgerStore.deliveryBytes(dir, op, false);
        check(vectors.getJSONObject(1).getJSONObject("snapshot").getString("revision_id").equals(
                new JSONObject(new String(originalWire, StandardCharsets.UTF_8)).getString("expected_revision_id")), "first wire baseline");
        JSONObject before = OfflineTripLedgerStore.inspectLedger(dir);
        String local = before.getJSONArray("outbox").toString();
        JSONObject self = vectors.getJSONObject(2);
        check(OfflineTripLedgerStore.importSnapshot(dir, self.toString()), "self snapshot");
        check(!OfflineTripLedgerStore.importSnapshot(dir, self.toString()), "idempotent snapshot");
        String hash = self.getJSONObject("snapshot").getString("snapshot_sha256");
        JSONObject after = OfflineTripLedgerStore.inspectLedger(dir);
        check(after.getJSONArray("snapshotLocalMatches").length() == 1 &&
                op.equals(after.getJSONArray("snapshotLocalMatches").getString(0)), "missing local match");
        for (String key : new String[]{"wrongScope", "wrongSource", "wrongEntity", "wrongOperation", "stale"}) {
            String code = key.equals("stale") ? "snapshot_revision_conflict" :
                    key.equals("wrongScope") || key.equals("wrongSource") ? "snapshot_scope_mismatch" : "snapshot_identity_conflict";
            reject(dir, cases.getJSONObject(key), code);
            JSONObject recovered = OfflineTripLedgerStore.inspectLedger(dir);
            check(hash.equals(recovered.getJSONObject("desktopSnapshot").getString("snapshot_sha256")), "prior snapshot lost");
            check(op.equals(recovered.getJSONArray("snapshotLocalMatches").getString(0)), "prior index lost");
        }
        check(local.equals(OfflineTripLedgerStore.inspectLedger(dir).getJSONArray("outbox").toString()), "outbox changed");
        check(Arrays.equals(originalWire, OfflineTripLedgerStore.deliveryBytes(dir, op, false)), "wire changed");
        check("1|1|1".equals(sql(dir, "SELECT (SELECT count(*) FROM receipts)||'|'||(SELECT count(*) FROM expenses)||'|'||"
                + "(SELECT count(*) FROM outbox WHERE delivery_state='pending_send')")), "unexpected financial writes");
        System.out.println("ES01–08 verified, ES09 rejected; first wire baseline, pending receipt dedup, duplicate refresh and five rollback cases passed");
    }
}
