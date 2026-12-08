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

    private static void rejectScope(String raw, String device, String code) throws Exception {
        try { ExchangeScope.parse(raw, device); }
        catch (IllegalArgumentException expected) {
            check(code.equals(expected.getMessage()), "wrong scope rejection " + expected);
            return;
        }
        throw new AssertionError("accepted invalid scope");
    }

    private static void checkScopes(File dir, JSONObject cases) throws Exception {
        JSONArray scopes = cases.getJSONArray("scopes");
        JSONArray canonical = cases.getJSONArray("scopeRaw");
        for (int i = 0; i < canonical.length(); i++) {
            String raw = canonical.getString(i);
            JSONObject expected = new JSONObject(raw).getJSONObject("scope");
            JSONObject scope = ExchangeScope.parse(raw, expected.getString("paired_device_id"));
            check(expected.getString("scope_sha256").equals(scope.getString("scope_sha256")), "scope digest " + i);
        }
        JSONObject first = scopes.getJSONObject(0).getJSONObject("scope");
        String device = first.getString("paired_device_id");
        JSONObject trip = new JSONObject(cases.getJSONObject("trip").toString());
        for (String key : new String[]{"dataset_id", "travel_id", "branch_id"}) trip.put(key, first.getString(key));
        OfflineTripLedgerStore.bindManager(dir, trip, first.getString("source_device_id"), new byte[]{1});
        for (int i = 0; i < scopes.length(); i++) {
            JSONObject reply = scopes.getJSONObject(i);
            if (reply.getBoolean("ok") && "0.1.0-candidate.2".equals(reply.optString("contract_version"))) {
                JSONObject body = reply.getJSONObject("scope");
                JSONObject scope = ExchangeScope.parse(reply.toString(), body.getString("paired_device_id"));
                check(OfflineTripLedgerStore.matchesExchangeScope(dir, scope) == first.getString("travel_id").equals(body.getString("travel_id")), "local scope " + i);
            } else rejectScope(reply.toString(), device, "invalid_exchange_scope");
        }
        for (String key : new String[]{"dataset_id", "travel_id", "branch_id", "source_device_id"}) {
            JSONObject changed = new JSONObject(first.toString()).put(key, first.getString(key) + "-different");
            check(!OfflineTripLedgerStore.matchesExchangeScope(dir, changed), "scope mismatch " + key);
        }
        JSONArray badFlags = cases.getJSONArray("invalidScopeFlags");
        for (int i = 0; i < badFlags.length(); i++)
            rejectScope(badFlags.getJSONObject(i).toString(), device, "invalid_exchange_scope");
        JSONArray badVersions = cases.getJSONArray("invalidGrantVersions");
        for (int i = 0; i < badVersions.length(); i++)
            rejectScope(badVersions.getJSONObject(i).toString(), device, "invalid_exchange_scope");
        JSONObject changedVersion = new JSONObject(scopes.getJSONObject(0).toString());
        changedVersion.getJSONObject("scope").put("grant_version", "gv-a1b2c3d4e5f6-3");
        rejectScope(changedVersion.toString(), device, "invalid_exchange_scope");
        JSONObject invalid = new JSONObject(scopes.getJSONObject(0).toString());
        invalid.getJSONObject("scope").put("scope_sha256", "wrong");
        rejectScope(invalid.toString(), device, "invalid_exchange_scope");
        rejectScope(scopes.getJSONObject(0).toString(), "other-paired-device", "scope_device_mismatch");
        System.out.println("Exchange scope: " + canonical.length() + " canonical digests, " + scopes.length()
                + " normative responses, four integer flags, four local identity mismatches, credential and digest checked");
    }

    public static void main(String[] args) throws Exception {
        File dir = new File(args[0], "ledger");
        String rawCases = new String(Files.readAllBytes(new File(args[0], "cases.json").toPath()), StandardCharsets.UTF_8);
        JSONObject cases = new JSONObject(rawCases);
        checkScopes(new File(args[0], "scope-ledger"), cases);
        JSONArray vectors = cases.getJSONArray("responses");
        for (int i = 0; i < 8; i++) {
            JSONObject reply = vectors.getJSONObject(i);
            JSONObject parsed = ExpenseSnapshot.parse(reply.toString());
            check(parsed.getString("snapshot_sha256").equals(reply.getJSONObject("snapshot").getString("snapshot_sha256")), "ES0" + (i + 1));
        }

        JSONArray itineraries = cases.getJSONArray("itinerary");
        for (int i = 0; i < itineraries.length(); i++) {
            JSONObject reply = itineraries.getJSONObject(i);
            File isolated = new File(args[0], "itinerary-" + i);
            if (reply.getBoolean("ok")) {
                JSONObject snapshot = reply.getJSONObject("snapshot");
                JSONObject binding = new JSONObject(cases.getJSONObject("trip").toString());
                for (String field : new String[]{"dataset_id", "travel_id", "branch_id"})
                    binding.put(field, snapshot.getString(field));
                OfflineTripLedgerStore.bindManager(isolated, binding, "android-business-A", new byte[]{1});
                check(OfflineTripLedgerStore.importItinerarySnapshot(isolated, reply.toString()), "itinerary adoption " + i);
                JSONObject saved = OfflineTripLedgerStore.inspectLedger(isolated).getJSONObject("itinerarySnapshot");
                check(snapshot.getString("snapshot_sha256").equals(saved.getString("snapshot_sha256")), "itinerary digest " + i);
                check(!OfflineTripLedgerStore.importItinerarySnapshot(isolated, reply.toString()), "duplicate itinerary " + i);
            } else {
                try {
                    OfflineTripLedgerStore.importItinerarySnapshot(isolated, reply.toString());
                } catch (IllegalArgumentException expected) {
                    continue;
                }
                throw new AssertionError("Accepted rejected itinerary " + i);
            }
        }
        File itineraryDir = new File(args[0], "itinerary-1"); // IS02
        JSONObject renamed = cases.getJSONObject("renamed");
        check(OfflineTripLedgerStore.importItinerarySnapshot(itineraryDir, renamed.toString()), "title updated");
        check(!OfflineTripLedgerStore.importItinerarySnapshot(itineraryDir, renamed.toString()), "title replay");
        String afterRename = sql(itineraryDir, "SELECT hex(body) FROM itinerary_snapshot WHERE id=1");
        for (String conflict : new String[]{"branchRenamed", "activitiesReordered"}) {
            try {
                OfflineTripLedgerStore.importItinerarySnapshot(itineraryDir, cases.getJSONObject(conflict).toString());
                throw new AssertionError("Accepted same-version " + conflict);
            } catch (IllegalArgumentException expected) {
                check("itinerary_revision_conflict".equals(expected.getMessage()), "wrong rejection for " + conflict);
            }
            check(afterRename.equals(sql(itineraryDir, "SELECT hex(body) FROM itinerary_snapshot WHERE id=1")),
                    "renamed cache overwritten by " + conflict);
        }
        System.out.println("Same-version rename, replay, branch title and activity order checks passed");
        System.out.println("Day itinerary vectors IS01–06 adopted and reopened; IS07 rejected");

        JSONObject trip = cases.getJSONObject("trip");
        OfflineTripLedgerStore.bindManager(dir, trip, "android-business-A", new byte[]{1});
        reject(dir, vectors.getJSONObject(8), "invalid_expense_snapshot");
        check(OfflineTripLedgerStore.importSnapshot(dir, vectors.getJSONObject(1).toString()), "first adoption");
        JSONObject command = cases.getJSONObject("command");
        String op = command.getJSONObject("operation").getString("operation_id");
        check(OfflineTripLedgerStore.saveOfflineExpense(dir, command.toString(), cases.getString("canonical")).getBoolean("accepted"), "pending save");
        File exportDir = new File(args[0], "export-ledger");
        OfflineTripLedgerStore.bindManager(exportDir, trip, "android-business-A", new byte[]{1});
        check(OfflineTripLedgerStore.saveOfflineExpense(exportDir, command.toString(), cases.getString("canonical"))
                .getBoolean("accepted"), "export fixture save");
        check(OfflineTripLedgerStore.exportOutboxCommands(exportDir).getInt("count") == 1, "export frozen command");
        check(OfflineTripLedgerStore.firstDeliveryBytes(exportDir, op) == null, "no blind delivery after export");
        OfflineTripLedgerStore.deliveryBytes(dir, op, true);
        byte[] originalWire = OfflineTripLedgerStore.firstDeliveryBytes(dir, op);
        check(originalWire != null, "fresh write-only command");
        check(OfflineTripLedgerStore.firstDeliveryBytes(dir, op) == null, "uncertain write-only replay");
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
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN pinned_contract_version");
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN applied_onto_revision_id");
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN awaiting_desktop_revision");
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN possibly_sent");
            db.execSQL("CREATE TRIGGER advance_create_confirmation AFTER UPDATE OF delivery_state ON outbox "
                    + "WHEN NEW.delivery_state='confirmed' AND OLD.delivery_state!='confirmed' BEGIN "
                    + "UPDATE branch_head SET synced_desktop_revision_id=NEW.desktop_revision_id WHERE id=1; END");
            db.setVersion(6);
        }
        OfflineTripLedgerStore.ensureInitialized(dir, trip.getString("dataset_id"), trip.getString("travel_id"),
                trip.getString("branch_id"), trip.getString("current_revision_id"), "fixture");
        check(OfflineTripLedgerStore.firstDeliveryBytes(dir, op) == null, "pre-upgrade frozen command is uncertain");
        check(Arrays.equals(originalWire, OfflineTripLedgerStore.deliveryBytes(dir, op, false)), "legacy wire on v8 upgrade");
        check("0.1.0".equals(sql(dir, "SELECT pinned_contract_version FROM outbox_wire")), "legacy wire version on upgrade");
        // v6 adds only the itinerary cache table. Recreate the v5 schema around a
        // real expense snapshot and a frozen pending command, then reopen normally.
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN pinned_contract_version");
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN applied_onto_revision_id");
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN awaiting_desktop_revision");
            db.execSQL("ALTER TABLE outbox_wire DROP COLUMN possibly_sent");
            db.execSQL("CREATE TRIGGER advance_create_confirmation AFTER UPDATE OF delivery_state ON outbox "
                    + "WHEN NEW.delivery_state='confirmed' AND OLD.delivery_state!='confirmed' BEGIN "
                    + "UPDATE branch_head SET synced_desktop_revision_id=NEW.desktop_revision_id WHERE id=1; END");
            db.execSQL("DROP TABLE itinerary_snapshot");
            db.setVersion(5);
        }
        OfflineTripLedgerStore.ensureInitialized(dir, trip.getString("dataset_id"), trip.getString("travel_id"),
                trip.getString("branch_id"), trip.getString("current_revision_id"), "fixture");
        JSONObject migrated = OfflineTripLedgerStore.inspectLedger(dir);
        check("8".equals(sql(dir, "PRAGMA user_version")), "migration version");
        check(migrated.isNull("itinerarySnapshot"), "unexpected itinerary on upgrade");
        check(hash.equals(migrated.getJSONObject("desktopSnapshot").getString("snapshot_sha256")), "expense cache on upgrade");
        check(local.equals(migrated.getJSONArray("outbox").toString()), "pending command on upgrade");
        check(Arrays.equals(originalWire, OfflineTripLedgerStore.deliveryBytes(dir, op, false)), "wire on upgrade");
        System.out.println("v5/v6 cache and pending wire preserved after v8 migration");
        System.out.println("ES01–08 verified, ES09 rejected; first wire baseline, pending receipt dedup, duplicate refresh and five rollback cases passed");
    }
}
