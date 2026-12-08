package org.travelflow.p1bridge;

import android.database.Cursor;
import android.database.DatabaseUtils;
import android.database.sqlite.SQLiteDatabase;
import android.os.Process;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Isolated offline travel ledger store for Work Package D sender-side entry:
 * commits expense, revision, durable receipt and pending-send 0.1.0 command in one SQLite transaction.
 */
final class OfflineTripLedgerStore {
    static final String CONTRACT_ID = "travelflow.expense-create";
    static final String CONTRACT_VERSION = "0.1.0";
    static final String CANDIDATE_VERSION = "0.2.0-candidate.2";
    static final String DELIVERY_STATE_PENDING_SEND = "pending_send";
    static final int MAX_BRANCH_EXPENSES = 2000;
    static final int MAX_CANONICAL_BYTES = 65536;
    private static final Set<String> VALID_CATEGORIES = new HashSet<>(
            Arrays.asList("transport", "lodging", "meal", "ticket", "shopping", "other"));
    private static final Set<String> COMMAND_KEYS = new HashSet<>(
            Arrays.asList("profile", "kind", "operation", "target", "expected_revision_id", "payload"));
    private static final Set<String> QUERY_KEYS = new HashSet<>(Arrays.asList("profile", "kind", "operation"));
    private static final Set<String> PATCH_KEYS = new HashSet<>(Arrays.asList(
            "profile", "kind", "operation", "target", "expected_revision_id", "source_revision_id", "patch"));
    private static final Set<String> OPERATION_KEYS = new HashSet<>(
            Arrays.asList("dataset_id", "source_device_id", "operation_id"));
    private static final Set<String> TARGET_KEYS = new HashSet<>(
            Arrays.asList("travel_id", "branch_id", "entity_id"));
    private static final Set<String> PAYLOAD_KEYS = new HashSet<>(Arrays.asList(
            "title", "amount_cents", "currency", "paid_on", "category", "day",
            "activity_id", "notes", "receipt_ids", "allow_shared_receipts",
            "budget_item_id", "settles_budget"));
    private static final Set<Integer> TITLE_WHITESPACE = new HashSet<>(Arrays.asList(
            0x20, 0xA0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
            0x2007, 0x2008, 0x2009, 0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000));

    private OfflineTripLedgerStore() {}

    static File ledgerDir(File filesDir) {
        return new File(filesDir, "p1-offline-trip-ledger");
    }

    static void ensureInitialized(
            File dir,
            String datasetId,
            String travelId,
            String branchId,
            String initialRevisionId,
            String baselineSource
    ) throws Exception {
        initialize(dir, datasetId, travelId, branchId, initialRevisionId, baselineSource, null, null, null);
    }

    private static void initialize(File dir, String datasetId, String travelId, String branchId,
            String initialRevisionId, String baselineSource, JSONObject trip, String source, byte[] credential) throws Exception {
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IllegalStateException("Failed to create offline trip ledger directory");
        }
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, true)) {
            db.beginTransaction();
            try {
                if (db.getVersion() > 8) throw new IllegalStateException("Offline ledger requires a newer app");
                db.execSQL("CREATE TABLE IF NOT EXISTS branch_head("
                        + "id INTEGER PRIMARY KEY CHECK(id=1), "
                        + "dataset_id TEXT NOT NULL, "
                        + "travel_id TEXT NOT NULL, "
                        + "branch_id TEXT NOT NULL, "
                        + "head_revision_id TEXT NOT NULL, "
                        + "baseline_source TEXT NOT NULL)");
                db.execSQL("CREATE TABLE IF NOT EXISTS revisions("
                        + "seq INTEGER PRIMARY KEY AUTOINCREMENT, "
                        + "revision_id TEXT NOT NULL UNIQUE, "
                        + "parent_revision_id TEXT, "
                        + "snapshot_json TEXT NOT NULL)");
                db.execSQL("CREATE TABLE IF NOT EXISTS expenses("
                        + "seq INTEGER PRIMARY KEY AUTOINCREMENT, "
                        + "entity_id TEXT NOT NULL UNIQUE, "
                        + "title TEXT NOT NULL, "
                        + "amount_cents INTEGER NOT NULL, "
                        + "currency TEXT NOT NULL, "
                        + "paid_on TEXT, "
                        + "category TEXT NOT NULL, "
                        + "day INTEGER, "
                        + "activity_id TEXT, "
                        + "notes TEXT NOT NULL, "
                        + "receipt_ids_json TEXT NOT NULL, "
                        + "allow_shared_receipts INTEGER NOT NULL, "
                        + "budget_item_id TEXT, "
                        + "settles_budget INTEGER NOT NULL, "
                        + "operation_id TEXT NOT NULL)");
                db.execSQL("CREATE TABLE IF NOT EXISTS receipts("
                        + "dataset_id TEXT NOT NULL, "
                        + "source_device_id TEXT NOT NULL, "
                        + "operation_id TEXT NOT NULL, "
                        + "intent_json TEXT NOT NULL, "
                        + "effect TEXT NOT NULL, "
                        + "result_revision_id TEXT NOT NULL REFERENCES revisions(revision_id), "
                        + "PRIMARY KEY(dataset_id, source_device_id, operation_id))");
                db.execSQL("CREATE TABLE IF NOT EXISTS outbox("
                        + "seq INTEGER PRIMARY KEY AUTOINCREMENT, "
                        + "dataset_id TEXT NOT NULL, "
                        + "source_device_id TEXT NOT NULL, "
                        + "operation_id TEXT NOT NULL, "
                        + "entity_id TEXT NOT NULL, "
                        + "expected_revision_id TEXT NOT NULL, "
                        + "result_revision_id TEXT NOT NULL REFERENCES revisions(revision_id), "
                        + "raw_command_json TEXT NOT NULL, "
                        + "canonical_intent_json TEXT NOT NULL, "
                        + "intent_sha256 TEXT NOT NULL, "
                        + "delivery_state TEXT NOT NULL, "
                        + "UNIQUE(dataset_id, source_device_id, operation_id), "
                        + "FOREIGN KEY(dataset_id, source_device_id, operation_id) "
                        + "REFERENCES receipts(dataset_id, source_device_id, operation_id))");

                long headCount = BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM branch_head", null);
                if (headCount == 0) {
                    db.execSQL("INSERT INTO revisions(revision_id, parent_revision_id, snapshot_json) VALUES(?,?,?)",
                            new Object[]{initialRevisionId, null, "{\"expenses\":[]}"});
                    db.execSQL("INSERT INTO branch_head VALUES(1,?,?,?,?,?)",
                            new Object[]{datasetId, travelId, branchId, initialRevisionId, baselineSource});
                }
                if (readHeadIfScopeMatches(db, datasetId, travelId, branchId) == null
                        || !initialRevisionId.equals(DatabaseUtils.stringForQuery(db,
                                "SELECT revision_id FROM revisions ORDER BY seq LIMIT 1", null))) {
                    throw new IllegalStateException("Offline trip has a different initial context");
                }
                // Older isolated ledgers have only local result_revision_id.
                if (db.getVersion() == 0) {
                    db.execSQL("ALTER TABLE outbox ADD COLUMN desktop_revision_id TEXT");
                    db.setVersion(1);
                }
                if (db.getVersion() == 1) {
                    db.execSQL("ALTER TABLE branch_head ADD COLUMN synced_desktop_revision_id TEXT");
                    db.execSQL("UPDATE branch_head SET synced_desktop_revision_id=("
                            + "SELECT desktop_revision_id FROM outbox WHERE delivery_state='confirmed' ORDER BY seq DESC LIMIT 1)");
                    db.execSQL("CREATE TABLE received_patches(dataset_id TEXT NOT NULL, source_device_id TEXT NOT NULL, "
                            + "operation_id TEXT NOT NULL, canonical_intent TEXT NOT NULL, receipt_json TEXT NOT NULL, "
                            + "PRIMARY KEY(dataset_id,source_device_id,operation_id))");
                    // A replay of an old create confirmation must never rewind the branch mapping.
                    db.execSQL("CREATE TRIGGER advance_create_confirmation AFTER UPDATE OF delivery_state ON outbox "
                            + "WHEN NEW.delivery_state='confirmed' AND OLD.delivery_state!='confirmed' BEGIN "
                            + "UPDATE branch_head SET synced_desktop_revision_id=NEW.desktop_revision_id WHERE id=1; END");
                    db.setVersion(2);
                }
                if (db.getVersion() == 2) {
                    migrateWireSnapshots(db);
                    db.setVersion(3);
                }
                if (db.getVersion() == 3) {
                    db.execSQL("CREATE TABLE manager_binding(id INTEGER PRIMARY KEY CHECK(id=1), trip_json TEXT NOT NULL, "
                            + "source_device_id TEXT NOT NULL, credential BLOB NOT NULL)");
                    db.setVersion(4);
                }
                if (db.getVersion() == 4) {
                    db.execSQL("CREATE TABLE expense_snapshot(id INTEGER PRIMARY KEY CHECK(id=1), revision_id TEXT NOT NULL, "
                            + "revision_seq INTEGER NOT NULL, snapshot_sha256 TEXT NOT NULL, body BLOB NOT NULL)");
                    db.execSQL("CREATE TABLE snapshot_items(entity_id TEXT PRIMARY KEY NOT NULL, self_operation_id TEXT UNIQUE)");
                    db.setVersion(5);
                }
                if (db.getVersion() == 5) {
                    db.execSQL("CREATE TABLE itinerary_snapshot(id INTEGER PRIMARY KEY CHECK(id=1), revision_id TEXT NOT NULL, "
                            + "revision_seq INTEGER NOT NULL, snapshot_sha256 TEXT NOT NULL, body BLOB NOT NULL)");
                    db.setVersion(6);
                }
                if (db.getVersion() == 6) {
                    db.execSQL("ALTER TABLE outbox_wire ADD COLUMN possibly_sent INTEGER NOT NULL DEFAULT 0 CHECK(possibly_sent IN (0,1))");
                    // Older envelopes could already have been exported or sent before the app stopped.
                    db.execSQL("UPDATE outbox_wire SET possibly_sent=1");
                    db.setVersion(7);
                }
                if (db.getVersion() == 7) {
                    db.execSQL("DROP TRIGGER advance_create_confirmation");
                    db.execSQL("ALTER TABLE outbox_wire ADD COLUMN pinned_contract_version TEXT");
                    db.execSQL("ALTER TABLE outbox_wire ADD COLUMN applied_onto_revision_id TEXT");
                    db.execSQL("ALTER TABLE outbox_wire ADD COLUMN awaiting_desktop_revision INTEGER NOT NULL DEFAULT 0");
                    db.execSQL("UPDATE outbox_wire SET pinned_contract_version='0.1.0' WHERE possibly_sent=1 "
                            + "OR outbox_seq IN (SELECT seq FROM outbox WHERE delivery_state='confirmed')");
                    db.execSQL("UPDATE branch_head SET synced_desktop_revision_id=(SELECT desktop_revision_id "
                            + "FROM revisions WHERE parent_revision_id IS NULL) WHERE synced_desktop_revision_id IS NULL");
                    db.setVersion(8);
                }
                if (trip != null) {
                    db.execSQL("INSERT OR REPLACE INTO manager_binding(id,trip_json,source_device_id,credential) VALUES(1,?,?,?)",
                            new Object[]{trip.toString(), source, credential});
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        }
    }

    static JSONObject parsePairingDisplay(String raw) throws Exception {
        if (raw.getBytes(StandardCharsets.UTF_8).length > 16384) throw new IllegalArgumentException();
        Map<String, Object> info = asObject(new StrictJsonParser(raw).parseDocument());
        if (info == null) throw new IllegalArgumentException();
        return new JSONObject(info);
    }

    // A missing database (or an interrupted first transaction) has no travel identity.
    private static JSONObject storedScope(File dir) throws Exception {
        if (!new File(dir, "store.db").isFile()) return null;
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            if (BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='branch_head'", null) == 0)
                return null;
            try (Cursor row = db.rawQuery("SELECT dataset_id,travel_id,branch_id,baseline_source,"
                    + "(SELECT revision_id FROM revisions ORDER BY seq LIMIT 1) FROM branch_head WHERE id=1", null)) {
                if (!row.moveToFirst()) throw new IllegalStateException("Missing ledger scope");
                return new JSONObject().put("dataset_id", row.getString(0)).put("travel_id", row.getString(1))
                        .put("branch_id", row.getString(2)).put("baseline_source", row.getString(3))
                        .put("current_revision_id", row.getString(4));
            }
        }
    }

    static boolean compatibleTrip(File dir, JSONObject trip) throws Exception {
        JSONObject local = storedScope(dir);
        if (local == null) return true;
        for (String field : new String[]{"dataset_id", "travel_id", "branch_id"})
            if (!local.getString(field).equals(trip.getString(field))) return false;
        return true;
    }

    static synchronized String businessSource(android.content.Context context) throws Exception {
        File dir = ledgerDir(context.getFilesDir());
        if (storedScope(dir) != null) {
            try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
                if (db.getVersion() >= 4) {
                    try (Cursor row = db.rawQuery("SELECT source_device_id FROM manager_binding WHERE id=1", null)) {
                        if (row.moveToFirst()) return row.getString(0);
                    }
                }
                try (Cursor row = db.rawQuery("SELECT DISTINCT source_device_id FROM outbox", null)) {
                    if (row.getCount() > 1) throw new IllegalStateException("Ledger has ambiguous business source");
                    if (row.moveToFirst()) return row.getString(0);
                }
            }
        }
        android.content.SharedPreferences prefs = context.getSharedPreferences("mobile-business-identity", 0);
        String id = prefs.getString("source_device_id", null);
        if (id != null) return id;
        id = "mobile-" + UUID.randomUUID();
        if (!prefs.edit().putString("source_device_id", id).commit()) throw new java.io.IOException("Cannot persist business identity");
        return id;
    }

    static void bindManager(File dir, JSONObject trip, String source, byte[] credential) throws Exception {
        JSONObject local = storedScope(dir);
        String baseline = local == null ? trip.getString("current_revision_id") : local.getString("current_revision_id");
        initialize(dir, trip.getString("dataset_id"), trip.getString("travel_id"), trip.getString("branch_id"),
                baseline, local == null ? "desktop manager" : local.getString("baseline_source"), trip, source, credential);
    }

    static JSONObject managerTrip(File dir) throws Exception {
        if (!new File(dir, "store.db").isFile()) return null;
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            if (db.getVersion() < 4) return null;
            try (Cursor row = db.rawQuery("SELECT trip_json FROM manager_binding WHERE id=1", null)) {
                return row.moveToFirst() ? new JSONObject(row.getString(0)) : null;
            }
        }
    }

    static byte[] managerCredential(File dir) {
        if (!new File(dir, "store.db").isFile()) return null;
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            if (db.getVersion() < 4) return null;
            try (Cursor row = db.rawQuery("SELECT credential FROM manager_binding WHERE id=1", null)) {
                return row.moveToFirst() ? row.getBlob(0) : null;
            }
        }
    }

    static void updateManagerCredential(File dir, byte[] credential) {
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            android.content.ContentValues values = new android.content.ContentValues();
            values.put("credential", credential);
            if (db.update("manager_binding", values, "id=1", null) != 1) throw new IllegalStateException("Missing manager binding");
        }
    }

    static JSObject openRuntimeLedger(android.content.Context context) throws Exception {
        File dir = ledgerDir(context.getFilesDir());
        JSONObject local = storedScope(dir);
        if (local != null) {
            ensureInitialized(dir, local.getString("dataset_id"), local.getString("travel_id"), local.getString("branch_id"),
                    local.getString("current_revision_id"), local.getString("baseline_source"));
        }
        JSObject result = local == null ? emptyLedger() : inspectLedger(dir);
        result.put("sourceDeviceId", businessSource(context));
        if (local != null) {
            try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false);
                 Cursor row = db.rawQuery("SELECT trip_json FROM manager_binding WHERE id=1", null)) {
                if (row.moveToFirst()) result.put("trip", new JSONObject(row.getString(0)));
            }
        }
        return result;
    }

    private static void migrateWireSnapshots(SQLiteDatabase db) throws Exception {
        db.execSQL("ALTER TABLE revisions ADD COLUMN desktop_revision_id TEXT");
        db.execSQL("UPDATE revisions SET desktop_revision_id=revision_id WHERE parent_revision_id IS NULL");
        db.execSQL("UPDATE revisions SET desktop_revision_id=(SELECT o.desktop_revision_id FROM outbox o "
                + "WHERE o.result_revision_id=revisions.revision_id AND o.delivery_state='confirmed') "
                + "WHERE revision_id IN (SELECT result_revision_id FROM outbox WHERE delivery_state='confirmed')");
        try (Cursor patches = db.rawQuery("SELECT receipt_json FROM received_patches", null)) {
            while (patches.moveToNext()) {
                JSONObject receipt = new JSONObject(patches.getString(0));
                db.execSQL("UPDATE revisions SET desktop_revision_id=? WHERE revision_id=?",
                        new Object[]{receipt.getString("synced_desktop_revision_id"), receipt.getString("result_revision_id")});
            }
        }
        db.execSQL("CREATE TABLE outbox_wire(outbox_seq INTEGER PRIMARY KEY REFERENCES outbox(seq), "
                + "expected_revision_id TEXT NOT NULL, raw_command_json TEXT NOT NULL, "
                + "canonical_intent_json TEXT NOT NULL, intent_sha256 TEXT NOT NULL)");
        // Every v2 command was already exportable and may have reached a receiver.
        db.execSQL("INSERT INTO outbox_wire SELECT seq,expected_revision_id,raw_command_json,canonical_intent_json,"
                + "intent_sha256 FROM outbox");
    }

    // Called in the same transaction that saves a child or confirms its exact parent.
    private static void freezeReadyCommands(SQLiteDatabase db, String parent) throws Exception {
        try (Cursor rows = db.rawQuery("SELECT o.seq,r.desktop_revision_id,o.raw_command_json,o.canonical_intent_json,"
                + "o.intent_sha256 FROM outbox o JOIN revisions r ON r.revision_id=o.expected_revision_id "
                + "LEFT JOIN outbox_wire w ON w.outbox_seq=o.seq WHERE o.expected_revision_id=? "
                + "AND r.desktop_revision_id IS NOT NULL AND w.outbox_seq IS NULL", new String[]{parent})) {
            while (rows.moveToNext()) {
                String desktopParent = rows.getString(1);
                // A patch profile can admit a desktop version outside the create profile.
                // Keep the local save and its dependency if no valid create envelope can be formed.
                if (validCreateIdentifier(desktopParent) == null) continue;
                String raw = rows.getString(2);
                String canonical = rows.getString(3);
                String hash = rows.getString(4);
                if (!parent.equals(desktopParent)) {
                    Map<String, Object> command = asObject(new StrictJsonParser(raw).parseDocument());
                    command.put("expected_revision_id", desktopParent);
                    StringBuilder wire = new StringBuilder();
                    appendCanonicalValue(wire, command);
                    raw = wire.toString();
                    canonical = canonicalizeControlDocument(command);
                    if (raw.getBytes(StandardCharsets.UTF_8).length > MAX_CANONICAL_BYTES
                            || canonical.getBytes(StandardCharsets.UTF_8).length > MAX_CANONICAL_BYTES)
                        throw new IllegalArgumentException("canonical_bytes");
                    hash = BridgeCreateLedgerStore.sha256Hex(canonical);
                }
                db.execSQL("INSERT INTO outbox_wire(outbox_seq,expected_revision_id,raw_command_json,canonical_intent_json,"
                        + "intent_sha256) VALUES(?,?,?,?,?)", new Object[]{rows.getLong(0), desktopParent, raw, canonical, hash});
            }
        }
    }

    private static final class StrictJsonError extends Exception {
        final String code;

        StrictJsonError(String code) {
            super(code);
            this.code = code;
        }
    }

    private static final class StrictJsonParser {
        private static final int MAX_DEPTH = 16;
        private final String src;
        private final boolean snapshotNumbers;
        private int pos = 0;

        StrictJsonParser(String src) {
            this(src, false);
        }

        StrictJsonParser(String src, boolean snapshotNumbers) {
            this.src = src;
            this.snapshotNumbers = snapshotNumbers;
        }

        Object parseDocument() throws StrictJsonError {
            skipWs();
            Object val = parseValue(0);
            skipWs();
            if (pos != src.length()) {
                throw new StrictJsonError("invalid_json");
            }
            return val;
        }

        private void skipWs() {
            while (pos < src.length()) {
                char c = src.charAt(pos);
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                    pos++;
                } else {
                    break;
                }
            }
        }

        private Object parseValue(int depth) throws StrictJsonError {
            if (depth > MAX_DEPTH) {
                throw new StrictJsonError("invalid_json");
            }
            if (pos >= src.length()) {
                throw new StrictJsonError("invalid_json");
            }
            char c = src.charAt(pos);
            if (c == '{') return parseObject(depth + 1);
            if (c == '[') return parseArray(depth + 1);
            if (c == '"') return parseString();
            if (c == 't') return parseLiteral("true", Boolean.TRUE);
            if (c == 'f') return parseLiteral("false", Boolean.FALSE);
            if (c == 'n') return parseLiteral("null", null);
            if (c == '-' || (c >= '0' && c <= '9')) return parseNumber();
            throw new StrictJsonError("invalid_json");
        }

        private Map<String, Object> parseObject(int depth) throws StrictJsonError {
            pos++; // '{'
            skipWs();
            TreeMap<String, Object> map = new TreeMap<>();
            if (pos < src.length() && src.charAt(pos) == '}') {
                pos++;
                return map;
            }
            while (true) {
                skipWs();
                if (pos >= src.length() || src.charAt(pos) != '"') {
                    throw new StrictJsonError("invalid_json");
                }
                String key = parseString();
                if (map.containsKey(key)) {
                    throw new StrictJsonError("duplicate_key");
                }
                skipWs();
                if (pos >= src.length() || src.charAt(pos) != ':') {
                    throw new StrictJsonError("invalid_json");
                }
                pos++;
                skipWs();
                Object value = parseValue(depth);
                map.put(key, value);
                skipWs();
                if (pos >= src.length()) {
                    throw new StrictJsonError("invalid_json");
                }
                char next = src.charAt(pos++);
                if (next == '}') {
                    return map;
                }
                if (next != ',') {
                    throw new StrictJsonError("invalid_json");
                }
            }
        }

        private List<Object> parseArray(int depth) throws StrictJsonError {
            pos++; // '['
            skipWs();
            List<Object> list = new ArrayList<>();
            if (pos < src.length() && src.charAt(pos) == ']') {
                pos++;
                return list;
            }
            while (true) {
                skipWs();
                list.add(parseValue(depth));
                skipWs();
                if (pos >= src.length()) {
                    throw new StrictJsonError("invalid_json");
                }
                char next = src.charAt(pos++);
                if (next == ']') {
                    return list;
                }
                if (next != ',') {
                    throw new StrictJsonError("invalid_json");
                }
            }
        }

        private String parseString() throws StrictJsonError {
            pos++; // '"'
            StringBuilder sb = new StringBuilder();
            while (pos < src.length()) {
                char c = src.charAt(pos++);
                if (c == '"') {
                    String result = sb.toString();
                    for (int i = 0; i < result.length(); ) {
                        int cp = result.codePointAt(i);
                        if (cp >= 0xD800 && cp <= 0xDFFF) {
                            throw new StrictJsonError("unicode");
                        }
                        i += Character.charCount(cp);
                    }
                    return result;
                }
                if (c < 0x20) {
                    throw new StrictJsonError("invalid_json");
                }
                if (c == '\\') {
                    if (pos >= src.length()) {
                        throw new StrictJsonError("invalid_json");
                    }
                    char esc = src.charAt(pos++);
                    switch (esc) {
                        case '"': sb.append('"'); break;
                        case '\\': sb.append('\\'); break;
                        case '/': sb.append('/'); break;
                        case 'b': sb.append('\b'); break;
                        case 'f': sb.append('\f'); break;
                        case 'n': sb.append('\n'); break;
                        case 'r': sb.append('\r'); break;
                        case 't': sb.append('\t'); break;
                        case 'u': {
                            if (pos + 4 > src.length()) {
                                throw new StrictJsonError("invalid_json");
                            }
                            int code = 0;
                            for (int i = 0; i < 4; i++) {
                                char hex = src.charAt(pos++);
                                int digit = hex < 128 ? Character.digit(hex, 16) : -1;
                                if (digit < 0) {
                                    throw new StrictJsonError("invalid_json");
                                }
                                code = (code << 4) | digit;
                            }
                            sb.append((char) code);
                            break;
                        }
                        default:
                            throw new StrictJsonError("invalid_json");
                    }
                } else {
                    sb.append(c);
                }
            }
            throw new StrictJsonError("invalid_json");
        }

        private Object parseLiteral(String literal, Object value) throws StrictJsonError {
            if (!src.startsWith(literal, pos)) {
                throw new StrictJsonError("invalid_json");
            }
            pos += literal.length();
            return value;
        }

        private Number parseNumber() throws StrictJsonError {
            int start = pos;
            if (src.charAt(pos) == '-') {
                pos++;
                if (pos >= src.length()) {
                    throw new StrictJsonError("invalid_json");
                }
            }
            if (src.charAt(pos) == '0') {
                pos++;
                if (pos < src.length() && src.charAt(pos) >= '0' && src.charAt(pos) <= '9') {
                    throw new StrictJsonError("invalid_json");
                }
            } else if (src.charAt(pos) >= '1' && src.charAt(pos) <= '9') {
                while (pos < src.length() && src.charAt(pos) >= '0' && src.charAt(pos) <= '9') {
                    pos++;
                }
            } else {
                throw new StrictJsonError("invalid_json");
            }
            if (pos < src.length() && src.charAt(pos) == '.') {
                pos++;
                if (pos >= src.length() || src.charAt(pos) < '0' || src.charAt(pos) > '9') {
                    throw new StrictJsonError("invalid_json");
                }
                while (pos < src.length() && src.charAt(pos) >= '0' && src.charAt(pos) <= '9') {
                    pos++;
                }
            }
            if (pos < src.length() && (src.charAt(pos) == 'e' || src.charAt(pos) == 'E')) {
                pos++;
                if (pos < src.length() && (src.charAt(pos) == '+' || src.charAt(pos) == '-')) {
                    pos++;
                }
                if (pos >= src.length() || src.charAt(pos) < '0' || src.charAt(pos) > '9') {
                    throw new StrictJsonError("invalid_json");
                }
                while (pos < src.length() && src.charAt(pos) >= '0' && src.charAt(pos) <= '9') {
                    pos++;
                }
            }
            if (pos - start > 64) throw new StrictJsonError("resource_number");
            // Unlike control intents, the pinned snapshot requires JSON integer tokens
            // in the exact range the receiving WebView can represent.
            if (snapshotNumbers) {
                try {
                    long value = Long.parseLong(src.substring(start, pos));
                    if (value >= -9007199254740991L && value <= 9007199254740991L) return value;
                } catch (NumberFormatException invalid) {
                    throw new StrictJsonError("integer_range");
                }
                throw new StrictJsonError("integer_range");
            }
            // The control contract accepts different spellings of the same exact integer.
            // Check the scale and range before materializing any power of ten.
            try {
                BigDecimal exact = new BigDecimal(src.substring(start, pos)).stripTrailingZeros();
                if (exact.scale() > 0 || exact.compareTo(BigDecimal.valueOf(Long.MAX_VALUE)) > 0
                        || exact.compareTo(BigDecimal.valueOf(Long.MIN_VALUE)) < 0) {
                    throw new StrictJsonError("integer_range");
                }
                return exact.longValueExact();
            } catch (NumberFormatException | ArithmeticException error) {
                throw new StrictJsonError("integer_range");
            }
        }
    }

    static Map<String, Object> parseSnapshotEnvelope(String raw) throws Exception {
        Map<String, Object> object = asObject(new StrictJsonParser(raw, true).parseDocument());
        if (object == null) throw new IllegalArgumentException("invalid_json");
        return object;
    }

    static JSONObject verifiedSnapshotBody(String raw, String contract, String channel, String error) throws Exception {
        Map<String, Object> envelope = parseSnapshotEnvelope(raw);
        if (!Boolean.TRUE.equals(envelope.get("ok")) || !"read_only".equals(envelope.get("access_mode"))
                || !contract.equals(envelope.get("contract_id")) || !"0.1.0-candidate.1".equals(envelope.get("contract_version"))
                || !envelope.containsKey("shared_contract_version") || envelope.get("shared_contract_version") != null
                || !(envelope.get("snapshot") instanceof Map)) throw new IllegalArgumentException(error);
        return verifiedBody((Map<?, ?>) envelope.get("snapshot"), channel, "snapshot_sha256", error);
    }

    static JSONObject verifiedBody(Map<?, ?> body, String channel, String digestKey, String error) throws Exception {
        Object digest = body.remove(digestKey);
        StringBuilder canonical = new StringBuilder();
        appendCanonicalValue(canonical, body);
        String document = "{\"canonical_profile\":\"p1-host-intent-c14n-1\",\"channel\":\"" + channel
                + "\",\"intent\":" + canonical + "}";
        if (!BridgeCreateLedgerStore.sha256Hex(document).equals(digest)) throw new IllegalArgumentException(error);
        return new JSONObject(canonical.toString()).put(digestKey, digest);
    }

    static void appendCanonicalValue(StringBuilder sb, Object value) {
        if (value == null) {
            sb.append("null");
        } else if (value instanceof Boolean) {
            sb.append(((Boolean) value) ? "true" : "false");
        } else if (value instanceof Long) {
            sb.append(((Long) value).longValue());
        } else if (value instanceof String) {
            appendJsonString(sb, (String) value);
        } else if (value instanceof List<?>) {
            sb.append('[');
            List<?> list = (List<?>) value;
            for (int i = 0; i < list.size(); i++) {
                if (i > 0) sb.append(',');
                appendCanonicalValue(sb, list.get(i));
            }
            sb.append(']');
        } else if (value instanceof Map<?, ?>) {
            sb.append('{');
            @SuppressWarnings("unchecked")
            Map<String, Object> map = (Map<String, Object>) value;
            TreeMap<String, Object> sorted = new TreeMap<>(map);
            boolean first = true;
            for (Map.Entry<String, Object> entry : sorted.entrySet()) {
                if (!first) sb.append(',');
                first = false;
                appendJsonString(sb, entry.getKey());
                sb.append(':');
                appendCanonicalValue(sb, entry.getValue());
            }
            sb.append('}');
        } else {
            throw new IllegalArgumentException("Unsupported canonical value");
        }
    }

    private static String canonicalizeControlDocument(Map<String, Object> command) {
        TreeMap<String, Object> doc = new TreeMap<>();
        doc.put("canonical_profile", "p1-host-intent-c14n-1");
        doc.put("channel", "control");
        doc.put("intent", command);
        StringBuilder sb = new StringBuilder();
        appendCanonicalValue(sb, doc);
        return sb.toString();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asObject(Object raw) {
        return raw instanceof Map<?, ?> ? (Map<String, Object>) raw : null;
    }

    private static boolean hasExactKeys(Map<String, Object> obj, Set<String> expected) {
        return obj != null && obj.size() == expected.size() && expected.containsAll(obj.keySet());
    }

    private static String validateIdentifier(Map<String, Object> obj, String key) {
        return validCreateIdentifier(obj.get(key));
    }

    static String validCreateIdentifier(Object raw) {
        if (!(raw instanceof String)) {
            return null;
        }
        String value = (String) raw;
        int scalars = 0;
        for (int i = 0; i < value.length(); ) {
            int cp = value.codePointAt(i);
            if (cp >= 0xD800 && cp <= 0xDFFF) {
                return null;
            }
            if (cp < 0x20 || cp == 0xFEFF || (cp >= 0x7F && cp <= 0x9F)) {
                return null;
            }
            scalars++;
            i += Character.charCount(cp);
        }
        if (scalars == 0 || scalars > 256
                || value.getBytes(StandardCharsets.UTF_8).length > 1024) {
            return null;
        }
        return value;
    }

    private static String validateTextField(Object raw, int maxScalars, boolean isTitle) {
        if (!(raw instanceof String)) {
            return "type";
        }
        String value = (String) raw;
        int scalars = 0;
        boolean hasNonWhitespace = false;
        for (int i = 0; i < value.length(); ) {
            int cp = value.codePointAt(i);
            if (cp >= 0xD800 && cp <= 0xDFFF) {
                return "unicode";
            }
            if (cp == 0xFEFF || (cp >= 0x7F && cp <= 0x9F)
                    || (cp < 0x20 && (isTitle || (cp != 9 && cp != 10 && cp != 13)))) {
                return "text_control";
            }
            if (isTitle && !TITLE_WHITESPACE.contains(cp)) {
                hasNonWhitespace = true;
            }
            scalars++;
            i += Character.charCount(cp);
        }
        if (scalars > maxScalars || (isTitle && scalars == 0)) {
            return "text_length";
        }
        if (isTitle && !hasNonWhitespace) {
            return "title_blank";
        }
        return null;
    }

    static JSObject saveOfflineExpense(
            File dir,
            String rawCommandJson,
            String canonicalIntentJson
    ) throws Exception {
        if (rawCommandJson.getBytes(StandardCharsets.UTF_8).length > MAX_CANONICAL_BYTES
                || canonicalIntentJson.getBytes(StandardCharsets.UTF_8).length > MAX_CANONICAL_BYTES) {
            return rejected("canonical_bytes");
        }
        final Object parsedDoc;
        try {
            parsedDoc = new StrictJsonParser(rawCommandJson).parseDocument();
        } catch (StrictJsonError error) {
            return rejected(error.code);
        }
        Map<String, Object> command = asObject(parsedDoc);
        if (!hasExactKeys(command, COMMAND_KEYS)) {
            return rejected("shape");
        }
        if (!"p1-host-control-1".equals(command.get("profile"))
                || !"expense.create".equals(command.get("kind"))) {
            return rejected("unsupported_command");
        }
        Map<String, Object> op = asObject(command.get("operation"));
        Map<String, Object> target = asObject(command.get("target"));
        Map<String, Object> payload = asObject(command.get("payload"));
        if (!hasExactKeys(op, OPERATION_KEYS)
                || !hasExactKeys(target, TARGET_KEYS)
                || !hasExactKeys(payload, PAYLOAD_KEYS)) {
            return rejected("shape");
        }

        String datasetId = validateIdentifier(op, "dataset_id");
        String sourceDeviceId = validateIdentifier(op, "source_device_id");
        String operationId = validateIdentifier(op, "operation_id");
        String travelId = validateIdentifier(target, "travel_id");
        String branchId = validateIdentifier(target, "branch_id");
        String entityId = validateIdentifier(target, "entity_id");
        String expectedRevisionId = validateIdentifier(command, "expected_revision_id");

        if (datasetId == null || sourceDeviceId == null || operationId == null
                || travelId == null || branchId == null || entityId == null
                || expectedRevisionId == null || operationId.equals(entityId)) {
            return rejected("invalid_identity");
        }

        Object rawAmount = payload.get("amount_cents");
        if (!(rawAmount instanceof Number)) {
            return rejected("type");
        }
        if (!(rawAmount instanceof Long)) {
            return rejected("integer_range");
        }
        long amountCents = ((Long) rawAmount).longValue();
        if (!BridgeLedgerStore.isValidAmountCents(amountCents)) {
            return rejected("integer_range");
        }

        String titleError = validateTextField(payload.get("title"), 100, true);
        if (titleError != null) {
            return rejected(titleError);
        }
        String title = (String) payload.get("title");

        String notesError = validateTextField(payload.get("notes"), 1000, false);
        if (notesError != null) {
            return rejected(notesError);
        }
        String notes = (String) payload.get("notes");

        Object rawCurrency = payload.get("currency");
        if (!"CNY".equals(rawCurrency)) {
            return rejected("unsupported_capability");
        }
        String currency = "CNY";
        if (payload.get("paid_on") != null
                || payload.get("day") != null
                || payload.get("activity_id") != null
                || payload.get("budget_item_id") != null) {
            return rejected("unsupported_capability");
        }
        Object rawCategory = payload.get("category");
        if (!(rawCategory instanceof String) || !VALID_CATEGORIES.contains(rawCategory)) {
            return rejected("invalid_field");
        }
        String category = (String) rawCategory;
        Object rawReceipts = payload.get("receipt_ids");
        if (!(rawReceipts instanceof List<?>)) {
            return rejected("type");
        }
        if (!((List<?>) rawReceipts).isEmpty()) {
            return rejected("unsupported_capability");
        }
        Object rawAllowShared = payload.get("allow_shared_receipts");
        Object rawSettles = payload.get("settles_budget");
        if (!(rawAllowShared instanceof Boolean) || !(rawSettles instanceof Boolean)) {
            return rejected("type");
        }
        if (Boolean.TRUE.equals(rawSettles)) {
            return rejected("invalid_field");
        }

        String canonicalVerified = canonicalizeControlDocument(command);
        if (canonicalVerified.getBytes(StandardCharsets.UTF_8).length > MAX_CANONICAL_BYTES) {
            return rejected("canonical_bytes");
        }
        if (!canonicalVerified.equals(canonicalIntentJson)) {
            return rejected("non_canonical_intent");
        }

        boolean allowSharedReceipts = (Boolean) rawAllowShared;
        String intentSha256 = BridgeCreateLedgerStore.sha256Hex(canonicalVerified);

        String resultRevisionId = null;
        String deliveryState = DELIVERY_STATE_PENDING_SEND;
        boolean replayed = false;
        String rejectError = null;

        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransactionNonExclusive();
            try {
                String currentHead = readHeadIfScopeMatches(db, datasetId, travelId, branchId);
                if (currentHead == null || BridgeLedgerStore.queryLong(db,
                        "SELECT COUNT(*) FROM manager_binding WHERE source_device_id != ?", new String[]{sourceDeviceId}) > 0) {
                    rejectError = "scope_mismatch";
                }

                if (rejectError == null) {
                    try (Cursor row = db.rawQuery(
                            "SELECT r.intent_json, r.result_revision_id, o.delivery_state FROM receipts r "
                                    + "JOIN outbox o USING(dataset_id,source_device_id,operation_id) "
                                    + "WHERE dataset_id=? AND source_device_id=? AND operation_id=?",
                            new String[]{datasetId, sourceDeviceId, operationId})) {
                        if (row.moveToFirst()) {
                            if (!canonicalVerified.equals(row.getString(0))) {
                                rejectError = "intent_conflict";
                            } else {
                                replayed = true;
                                resultRevisionId = row.getString(1);
                                deliveryState = row.getString(2);
                            }
                        }
                    }
                }

                if (rejectError == null && !replayed) {
                    if (!expectedRevisionId.equals(currentHead)) {
                        rejectError = "baseline_conflict";
                    } else if (BridgeLedgerStore.queryLong(
                            db, "SELECT EXISTS(SELECT 1 FROM expenses WHERE entity_id=?) "
                                    + "OR EXISTS(SELECT 1 FROM snapshot_items WHERE entity_id=?)", new String[]{entityId, entityId}) > 0) {
                        rejectError = "entity_exists";
                    } else if (BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM snapshot_items WHERE self_operation_id=?",
                            new String[]{operationId}) > 0) {
                        rejectError = "intent_conflict";
                    } else if (BridgeLedgerStore.queryLong(
                            db, "SELECT count(*) FROM expenses", null) >= MAX_BRANCH_EXPENSES) {
                        rejectError = "expense_count";
                    } else {
                        resultRevisionId = "local-rev-" + UUID.randomUUID().toString();
                        db.execSQL(
                                "INSERT INTO expenses(entity_id, title, amount_cents, currency, paid_on, category, "
                                        + "day, activity_id, notes, receipt_ids_json, allow_shared_receipts, "
                                        + "budget_item_id, settles_budget, operation_id) "
                                        + "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                                new Object[]{
                                        entityId,
                                        title,
                                        amountCents,
                                        currency,
                                        null,
                                        category,
                                        null,
                                        null,
                                        notes,
                                        "[]",
                                        allowSharedReceipts ? 1 : 0,
                                        null,
                                        0,
                                        operationId,
                                });
                        String snapshotJson = buildSnapshotJson(db);
                        db.execSQL(
                                "INSERT INTO revisions(revision_id, parent_revision_id, snapshot_json) VALUES(?,?,?)",
                                new Object[]{resultRevisionId, currentHead, snapshotJson});
                        db.execSQL(
                                "UPDATE branch_head SET head_revision_id=? WHERE id=1",
                                new Object[]{resultRevisionId});
                        db.execSQL(
                                "INSERT INTO receipts(dataset_id, source_device_id, operation_id, intent_json, effect, result_revision_id) "
                                        + "VALUES(?,?,?,?,?,?)",
                                new Object[]{datasetId, sourceDeviceId, operationId, canonicalVerified, "changed", resultRevisionId});
                        db.execSQL(
                                "INSERT INTO outbox(dataset_id, source_device_id, operation_id, entity_id, "
                                        + "expected_revision_id, result_revision_id, raw_command_json, "
                                        + "canonical_intent_json, intent_sha256, delivery_state) "
                                        + "VALUES(?,?,?,?,?,?,?,?,?,?)",
                                new Object[]{
                                        datasetId,
                                        sourceDeviceId,
                                        operationId,
                                        entityId,
                                        expectedRevisionId,
                                        resultRevisionId,
                                        rawCommandJson,
                                        canonicalVerified,
                                        intentSha256,
                                        DELIVERY_STATE_PENDING_SEND,
                                });
                        freezeReadyCommands(db, expectedRevisionId);
                        db.setTransactionSuccessful();
                    }
                }
            } finally {
                db.endTransaction();
            }
        }

        if (rejectError != null) {
            return rejected(rejectError);
        }
        JSObject ok = new JSObject();
        ok.put("accepted", true);
        ok.put("replayed", replayed);
        ok.put("operation_id", operationId);
        ok.put("entity_id", entityId);
        ok.put("expected_revision_id", expectedRevisionId);
        ok.put("result_revision_id", resultRevisionId);
        ok.put("intent_sha256", intentSha256);
        ok.put("delivery_state", deliveryState);
        return ok;
    }

    static String firstPendingOperation(File dir) {
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false);
             Cursor row = db.rawQuery("SELECT operation_id FROM outbox WHERE delivery_state=? ORDER BY seq LIMIT 1",
                     new String[]{DELIVERY_STATE_PENDING_SEND})) {
            return row.moveToFirst() ? row.getString(0) : null;
        }
    }

    static byte[] deliveryBytes(File dir, String operationId, boolean lookup) throws Exception {
        return prepareDeliveryBytes(dir, operationId, lookup, false);
    }

    static String pinDeliveryVersion(File dir, String op, boolean supportsCandidate) {
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransactionNonExclusive();
            try {
                String[] key = {op};
                db.execSQL("UPDATE outbox_wire SET pinned_contract_version=CASE WHEN possibly_sent=1 THEN '0.1.0' ELSE ? END "
                        + "WHERE pinned_contract_version IS NULL AND outbox_seq=(SELECT seq FROM outbox WHERE operation_id=?)",
                        new Object[]{supportsCandidate ? CANDIDATE_VERSION : CONTRACT_VERSION, op});
                try (Cursor row = db.rawQuery("SELECT w.pinned_contract_version FROM outbox_wire w JOIN outbox o "
                        + "ON o.seq=w.outbox_seq WHERE o.operation_id=?", key)) {
                    if (!row.moveToFirst()) return null;
                    String version = row.getString(0);
                    db.setTransactionSuccessful();
                    return version;
                }
            } finally { db.endTransaction(); }
        }
    }

    static boolean possiblySent(File dir, String op) {
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            return BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM outbox_wire w JOIN outbox o ON o.seq=w.outbox_seq "
                    + "WHERE w.possibly_sent=1 AND o.operation_id=?", new String[]{op}) == 1;
        }
    }

    // Only for write-only grants. Compare-and-mark inside a transaction before the caller can send.
    static byte[] firstDeliveryBytes(File dir, String operationId) throws Exception {
        return prepareDeliveryBytes(dir, operationId, false, true);
    }

    private static byte[] prepareDeliveryBytes(File dir, String operationId, boolean lookup, boolean firstOnly) throws Exception {
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransactionNonExclusive();
            try (Cursor row = db.rawQuery("SELECT o.dataset_id,o.source_device_id,o.operation_id,CAST(w.raw_command_json AS BLOB),"
                    + "o.seq,w.possibly_sent,o.delivery_state FROM outbox o LEFT JOIN outbox_wire w ON w.outbox_seq=o.seq "
                    + "WHERE o.operation_id=?", new String[]{operationId})) {
                if (row.getCount() != 1 || !row.moveToFirst()) throw new IllegalArgumentException("Missing or ambiguous operation");
                if (row.isNull(3)) return null;
                if (lookup) {
                    JSONObject operation = new JSONObject().put("dataset_id", row.getString(0))
                            .put("source_device_id", row.getString(1)).put("operation_id", row.getString(2));
                    return new JSONObject().put("profile", "p1-host-query-1").put("kind", "receipt.lookup")
                            .put("operation", operation).toString().getBytes(StandardCharsets.UTF_8);
                }
                if (firstOnly && (row.getInt(5) != 0 || !DELIVERY_STATE_PENDING_SEND.equals(row.getString(6)))) return null;
                byte[] bytes = row.getBlob(3);
                if (row.getInt(5) == 0)
                    db.execSQL("UPDATE outbox_wire SET possibly_sent=1 WHERE outbox_seq=?", new Object[]{row.getLong(4)});
                db.setTransactionSuccessful();
                return bytes;
            } finally { db.endTransaction(); }
        }
    }

    static JSObject confirmDelivery(File dir, String operationId, JSONObject response) throws Exception {
        return confirmDelivery(dir, operationId, response, CONTRACT_VERSION, false);
    }

    static JSObject confirmDelivery(File dir, String operationId, JSONObject response,
            String requestedVersion, boolean legacyRecovery) throws Exception {
        JSONObject receipt = response.optJSONObject("receipt");
        if (!Boolean.TRUE.equals(response.opt("ok")) || !"committed".equals(response.opt("state"))
                || receipt == null || !"expense.create".equals(receipt.opt("kind"))
                || !"changed".equals(receipt.opt("effect")) || !"received".equals(receipt.opt("origin_direction"))
                || !"p1-host-intent-c14n-1".equals(receipt.opt("canonical_profile"))) {
            return rejected("receipt_mismatch");
        }
        JSONObject op = receipt.optJSONObject("operation");
        Object remote = receipt.opt("result_revision_id");
        if (op == null || !operationId.equals(op.opt("operation_id"))
                || validCreateIdentifier(remote) == null) return rejected("receipt_mismatch");
        boolean candidate = CANDIDATE_VERSION.equals(requestedVersion);
        if (candidate ? !requestedVersion.equals(response.opt("contract_version"))
                : response.has("contract_version") && !CONTRACT_VERSION.equals(response.opt("contract_version")))
            return rejected("receipt_mismatch");
        String applied = null;
        String base = null;
        if (candidate) {
            if ("v0.2.0".equals(receipt.opt("receipt_format"))) {
                base = validCreateIdentifier(receipt.opt("base_revision_id"));
                applied = validCreateIdentifier(receipt.opt("applied_onto_revision_id"));
                if (base == null || applied == null || remote.equals(applied) || remote.equals(base)
                        || !(base.equals(applied) ? "fast_forward" : "ancestor_append").equals(receipt.opt("merge_mode")))
                    return rejected("receipt_mismatch");
            } else if (!"legacy_0.1.0".equals(receipt.opt("receipt_format"))
                    || !explicitNull(receipt, "merge_mode") || !explicitNull(receipt, "base_revision_id")
                    || !explicitNull(receipt, "applied_onto_revision_id")) {
                return rejected("receipt_mismatch");
            }
        } else if (receipt.has("receipt_format") || receipt.has("merge_mode") || receipt.has("base_revision_id")
                || receipt.has("applied_onto_revision_id")) return rejected("receipt_mismatch");

        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransaction();
            try {
                try (Cursor row = db.rawQuery("SELECT o.seq,o.result_revision_id,o.desktop_revision_id,o.delivery_state,"
                        + "w.expected_revision_id,w.pinned_contract_version,w.possibly_sent,b.synced_desktop_revision_id,w.applied_onto_revision_id "
                        + "FROM outbox o JOIN outbox_wire w ON w.outbox_seq=o.seq "
                        + "JOIN branch_head b ON b.dataset_id=o.dataset_id WHERE o.dataset_id=? AND o.source_device_id=? "
                        + "AND o.operation_id=? AND o.entity_id=? AND w.intent_sha256=? AND b.travel_id=? AND b.branch_id=?",
                        new String[]{op.optString("dataset_id"), op.optString("source_device_id"), operationId,
                            receipt.optString("entity_id"), receipt.optString("intent_sha256"),
                            receipt.optString("travel_id"), receipt.optString("branch_id")})) {
                    if (!row.moveToFirst() || (base != null && !base.equals(row.getString(4))))
                        return rejected("receipt_mismatch");
                    String pinned = row.isNull(5) ? CONTRACT_VERSION : row.getString(5);
                    if (legacyRecovery ? !CANDIDATE_VERSION.equals(pinned) || row.getInt(6) != 1
                            : !requestedVersion.equals(pinned)) return rejected("receipt_mismatch");
                    if ("confirmed".equals(row.getString(3))) {
                        if (!remote.equals(row.getString(2))
                                || (applied != null && !row.isNull(8) && !applied.equals(row.getString(8))))
                            return rejected("receipt_mismatch");
                    } else {
                        long seq = row.getLong(0);
                        String localRevision = row.getString(1);
                        // A strict 0.1.0 commit used its request base. A legacy projection obtained
                        // while recovering a candidate send does not prove where it actually applied.
                        if (!candidate && !legacyRecovery) applied = row.getString(4);
                        boolean advance = applied != null && applied.equals(row.getString(7));
                        db.execSQL("UPDATE outbox_wire SET applied_onto_revision_id=?,awaiting_desktop_revision=? WHERE outbox_seq=?",
                                new Object[]{applied, advance ? 0 : 1, seq});
                        db.execSQL("UPDATE outbox SET delivery_state='confirmed',desktop_revision_id=? WHERE seq=?",
                                new Object[]{remote, seq});
                        db.execSQL("UPDATE revisions SET desktop_revision_id=? WHERE revision_id=?",
                                new Object[]{remote, localRevision});
                        if (advance) db.execSQL("UPDATE branch_head SET synced_desktop_revision_id=? WHERE id=1", new Object[]{remote});
                        freezeReadyCommands(db, localRevision);
                    }
                }
                db.setTransactionSuccessful();
                JSObject result = new JSObject();
                result.put("accepted", true);
                return result;
            } finally {
                db.endTransaction();
            }
        }
    }

    private static boolean explicitNull(JSONObject object, String field) {
        return object.has(field) && object.isNull(field);
    }

    static boolean hasDeferredCreateRevisions(File dir) {
        if (!new File(dir, "store.db").isFile()) return false;
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            return BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM outbox_wire WHERE awaiting_desktop_revision=1", null) != 0;
        }
    }

    static boolean finishCreateRevisions(File dir, boolean desktopQueueEmpty) {
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransaction();
            try {
                if (BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM outbox WHERE delivery_state!='confirmed'", null) != 0)
                    return false;
                List<Long> adopted = new ArrayList<>();
                String synced = DatabaseUtils.stringForQuery(db, "SELECT synced_desktop_revision_id FROM branch_head WHERE id=1", null);
                try (Cursor rows = db.rawQuery("SELECT w.outbox_seq,w.applied_onto_revision_id,o.desktop_revision_id "
                        + "FROM outbox_wire w JOIN outbox o ON o.seq=w.outbox_seq "
                        + "WHERE w.awaiting_desktop_revision=1 ORDER BY w.outbox_seq", null)) {
                    while (rows.moveToNext()) {
                        if (!desktopQueueEmpty && (synced == null || !synced.equals(rows.getString(1)))) break;
                        synced = rows.getString(2);
                        adopted.add(rows.getLong(0));
                    }
                }
                for (long seq : adopted)
                    db.execSQL("UPDATE outbox_wire SET awaiting_desktop_revision=0 WHERE outbox_seq=?", new Object[]{seq});
                if (!adopted.isEmpty()) {
                    db.execSQL("UPDATE branch_head SET synced_desktop_revision_id=? WHERE id=1", new Object[]{synced});
                    // A new local save must build from the adopted branch head. Past create results
                    // remain independently recorded in outbox.desktop_revision_id.
                    db.execSQL("UPDATE revisions SET desktop_revision_id=? WHERE revision_id="
                            + "(SELECT head_revision_id FROM branch_head WHERE id=1)", new Object[]{synced});
                }
                db.setTransactionSuccessful();
                return !adopted.isEmpty();
            } finally { db.endTransaction(); }
        }
    }

    private static JSObject patchError(String error) {
        JSObject response = new JSObject();
        response.put("ok", false);
        response.put("error", error);
        return response;
    }

    private static JSObject patchResult(JSONObject receipt, boolean replayed, boolean lookup) {
        JSObject response = new JSObject();
        response.put("ok", true);
        response.put("state", receipt == null ? "not_found_at_settled_read" : "committed");
        response.put("receipt", receipt == null ? JSONObject.NULL : receipt);
        if (!lookup) response.put("replayed", replayed);
        return response;
    }

    private static boolean patchIdentifier(Object value) {
        if (!(value instanceof String)) return false;
        String text = (String) value;
        return !text.isEmpty() && text.codePointCount(0, text.length()) <= 256
                && text.getBytes(StandardCharsets.UTF_8).length <= 1024;
    }

    // Local bridge transport for the candidate's single authorized desktop fixture.
    static JSObject receiveDesktopCommand(File dir, String raw) throws Exception {
        return receiveDesktopCommand(dir, raw, null);
    }

    static JSObject receiveDesktopCommand(File dir, String raw, JSONObject pulled) throws Exception {
        if (raw.getBytes(StandardCharsets.UTF_8).length > MAX_CANONICAL_BYTES) return patchError("resource_bytes");
        Map<String, Object> cmd;
        try {
            cmd = asObject(new StrictJsonParser(raw).parseDocument());
        } catch (StrictJsonError error) {
            return patchError("invalid_json".equals(error.code) ? "json" : error.code);
        }
        if (cmd == null) return patchError("shape");
        boolean lookup = "receipt.lookup".equals(cmd.get("kind"));
        Set<String> keys = lookup ? QUERY_KEYS : PATCH_KEYS;
        if (!hasExactKeys(cmd, keys)) return patchError("shape");
        if (!(lookup ? "p1-host-query-1" : "p1-host-control-1").equals(cmd.get("profile"))) return patchError("unsupported_profile");
        if (!lookup && !"expense.patch".equals(cmd.get("kind"))) return patchError("unsupported_command");
        Map<String, Object> op = asObject(cmd.get("operation"));
        if (!hasExactKeys(op, OPERATION_KEYS)) return patchError("shape");
        for (String key : OPERATION_KEYS) if (!patchIdentifier(op.get(key))) return patchError("identity");
        if (!"desktop-device-1".equals(op.get("source_device_id"))) return patchError("unauthorized");
        String[] identity = {(String) op.get("dataset_id"), (String) op.get("source_device_id"), (String) op.get("operation_id")};
        Map<String, Object> target = asObject(cmd.get("target"));
        if (!lookup) {
            if (!hasExactKeys(target, TARGET_KEYS) || asObject(cmd.get("patch")) == null) return patchError("shape");
            for (String key : TARGET_KEYS) if (!patchIdentifier(target.get(key))) return patchError("identity");
            if (!patchIdentifier(cmd.get("expected_revision_id")) || !patchIdentifier(cmd.get("source_revision_id")))
                return patchError("identity");
        }
        String canonical = lookup ? null : canonicalizeControlDocument(cmd);
        if (!lookup && canonical.getBytes(StandardCharsets.UTF_8).length > MAX_CANONICAL_BYTES) return patchError("canonical_bytes");
        if (pulled != null && (lookup || !"verification_pending".equals(pulled.opt("delivery_state"))
                || !identity[0].equals(pulled.opt("dataset_id")) || !identity[1].equals(pulled.opt("source_device_id"))
                || !identity[2].equals(pulled.opt("operation_id")) || !target.get("entity_id").equals(pulled.opt("entity_id"))
                || !cmd.get("expected_revision_id").equals(pulled.opt("expected_revision_id"))
                || !cmd.get("source_revision_id").equals(pulled.opt("source_revision_id"))
                || !BridgeCreateLedgerStore.sha256Hex(canonical).equals(pulled.opt("intent_sha256")))) {
            return patchError("patch_envelope_mismatch");
        }
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransaction();
            try (Cursor branch = db.rawQuery("SELECT dataset_id,travel_id,branch_id,head_revision_id,synced_desktop_revision_id "
                    + "FROM branch_head WHERE id=1", null)) {
                if (!branch.moveToFirst() || !identity[0].equals(branch.getString(0))) return patchError("unauthorized");
                if (!lookup && (!branch.getString(1).equals(target.get("travel_id"))
                        || !branch.getString(2).equals(target.get("branch_id")))) return patchError("unauthorized");
                try (Cursor prior = db.rawQuery("SELECT canonical_intent,receipt_json FROM received_patches "
                        + "WHERE dataset_id=? AND source_device_id=? AND operation_id=?", identity)) {
                    if (prior.moveToFirst()) {
                        if (!lookup && !canonical.equals(prior.getString(0))) return patchError("intent_conflict");
                        return patchResult(new JSONObject(prior.getString(1)), true, lookup);
                    }
                }
                if (lookup) return patchResult(null, false, true);
                JSObject result = applyDesktopPatch(db, cmd, canonical, branch.getString(3), branch.getString(4));
                if (result.getBoolean("ok")) db.setTransactionSuccessful();
                return result;
            } finally {
                db.endTransaction();
            }
        }
    }

    private static JSObject applyDesktopPatch(SQLiteDatabase db, Map<String, Object> cmd, String canonical,
            String localRevision, String desktopRevision) throws Exception {
        Map<String, Object> patch = asObject(cmd.get("patch"));
        for (String key : patch.keySet()) {
            if (!"amount_cents".equals(key)) return patchError(PAYLOAD_KEYS.contains(key) ? "unsupported_capability" : "invalid_field");
        }
        Long amount = null;
        if (patch.containsKey("amount_cents")) {
            if (!(patch.get("amount_cents") instanceof Long)) return patchError("type");
            amount = (Long) patch.get("amount_cents");
            if (amount < 1 || amount > 9999999999L) return patchError("integer_range");
        }
        Map<String, Object> target = asObject(cmd.get("target"));
        String entity = (String) target.get("entity_id");
        try (Cursor pending = db.rawQuery("SELECT operation_id FROM outbox WHERE delivery_state!='confirmed' "
                + "ORDER BY (entity_id=?) DESC, seq LIMIT 1", new String[]{entity})) {
            if (pending.moveToFirst()) {
                JSObject blocked = patchError("local_pending_conflict");
                blocked.put("pending_operation_id", pending.getString(0));
                return blocked;
            }
        }
        if (!cmd.get("expected_revision_id").equals(desktopRevision)) {
            JSObject conflict = patchError("baseline_conflict");
            conflict.put("current_synced_revision_id", desktopRevision == null ? JSONObject.NULL : desktopRevision);
            return conflict;
        }
        boolean changed;
        try (Cursor row = db.rawQuery("SELECT amount_cents,currency FROM expenses WHERE entity_id=?", new String[]{entity})) {
            if (!row.moveToFirst()) return patchError("entity_not_found");
            if (!"CNY".equals(row.getString(1))) return patchError("unsupported_capability");
            changed = amount != null && amount != row.getLong(0);
        }
        String source = (String) cmd.get("source_revision_id");
        if (changed == source.equals(desktopRevision)) return patchError("revision_mismatch");
        String revision = localRevision;
        if (changed) {
            revision = "local-rev-" + UUID.randomUUID();
            db.execSQL("UPDATE expenses SET amount_cents=? WHERE entity_id=?", new Object[]{amount, entity});
            db.execSQL("INSERT INTO revisions(revision_id,parent_revision_id,snapshot_json,desktop_revision_id) VALUES(?,?,?,?)",
                    new Object[]{revision, localRevision, buildSnapshotJson(db), source});
            db.execSQL("UPDATE branch_head SET head_revision_id=?,synced_desktop_revision_id=? WHERE id=1",
                    new Object[]{revision, source});
        }
        Map<String, Object> op = asObject(cmd.get("operation"));
        JSONObject receipt = new JSONObject(target);
        receipt.put("operation", new JSONObject(op));
        receipt.put("kind", "expense.patch");
        receipt.put("canonical_profile", "p1-host-intent-c14n-1");
        receipt.put("intent_sha256", BridgeCreateLedgerStore.sha256Hex(canonical));
        receipt.put("origin_direction", "received");
        receipt.put("effect", changed ? "changed" : "no_change");
        receipt.put("result_revision_id", revision);
        receipt.put("synced_desktop_revision_id", source);
        db.execSQL("INSERT INTO received_patches(dataset_id,source_device_id,operation_id,canonical_intent,receipt_json) "
                + "VALUES(?,?,?,?,?)", new Object[]{op.get("dataset_id"), op.get("source_device_id"), op.get("operation_id"),
                    canonical, receipt.toString()});
        return patchResult(receipt, false, false);
    }

    // The snapshot index stores a business operation only for the verified manager-bound source.
    // Imported rows have no FK into local history and never become editable expenses or outbox commands.
    private static final String MATCH_LOCAL_RECEIPT =
            " FROM snapshot_items s JOIN expenses e ON e.entity_id=s.entity_id AND e.operation_id=s.self_operation_id"
            + " JOIN outbox o ON o.entity_id=e.entity_id AND o.operation_id=e.operation_id"
            + " JOIN manager_binding b ON b.source_device_id=o.source_device_id"
            + " JOIN branch_head h ON h.dataset_id=o.dataset_id"
            + " JOIN receipts r ON r.dataset_id=o.dataset_id AND r.source_device_id=o.source_device_id"
            + " AND r.operation_id=o.operation_id AND r.intent_json=o.canonical_intent_json"
            + " AND r.result_revision_id=o.result_revision_id";

    private static String boundSnapshotSource(SQLiteDatabase db, JSONObject snapshot, String error) throws Exception {
        try (Cursor scope = db.rawQuery("SELECT source_device_id FROM manager_binding JOIN branch_head "
                + "ON manager_binding.id=branch_head.id WHERE dataset_id=? AND travel_id=? AND branch_id=?",
                new String[]{snapshot.getString("dataset_id"), snapshot.getString("travel_id"), snapshot.getString("branch_id")})) {
            if (!scope.moveToFirst()) throw new IllegalArgumentException(error);
            return scope.getString(0);
        }
    }

    static boolean matchesExchangeScope(File dir, JSONObject scope) throws Exception {
        if (!new File(dir, "store.db").isFile()) return false;
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            return BridgeLedgerStore.queryLong(db, "SELECT EXISTS(SELECT 1 FROM manager_binding b JOIN branch_head h "
                    + "ON b.id=h.id WHERE h.dataset_id=? AND h.travel_id=? AND h.branch_id=? AND b.source_device_id=?)",
                    new String[]{scope.getString("dataset_id"), scope.getString("travel_id"), scope.getString("branch_id"),
                            scope.getString("source_device_id")}) == 1;
        }
    }

    static boolean importItinerarySnapshot(File dir, String response) throws Exception {
        JSONObject snapshot = ItinerarySnapshot.parse(response);
        String revision = snapshot.getString("revision_id");
        String digest = snapshot.getString("snapshot_sha256");
        long seq = snapshot.getLong("revision_seq");
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransaction();
            try {
                boundSnapshotSource(db, snapshot, "itinerary_scope_mismatch");
                try (Cursor old = db.rawQuery("SELECT revision_seq,revision_id,snapshot_sha256 FROM itinerary_snapshot WHERE id=1", null)) {
                    if (old.moveToFirst()) {
                        if (digest.equals(old.getString(2))) return false;
                        long savedSeq = old.getLong(0);
                        boolean sameRevision = revision.equals(old.getString(1));
                        if (seq == savedSeq && sameRevision) {
                            // Travel titles are session metadata. All versioned fields, including
                            // branch metadata and the ordering of days and activities, must match.
                            JSONObject renamed = readCachedBody(db, "itinerary_snapshot");
                            renamed.put("travel_title", snapshot.getString("travel_title"));
                            renamed.put("snapshot_sha256", digest);
                            if (!BridgeCreateLedgerStore.jsonValuesEqual(renamed, snapshot))
                                throw new IllegalArgumentException("itinerary_revision_conflict");
                        } else if (seq <= savedSeq || sameRevision) {
                            throw new IllegalArgumentException("itinerary_revision_conflict");
                        }
                    }
                }
                db.execSQL("INSERT OR REPLACE INTO itinerary_snapshot(id,revision_id,revision_seq,snapshot_sha256,body) "
                        + "VALUES(1,?,?,?,?)", new Object[]{revision, seq, digest, snapshot.toString().getBytes(StandardCharsets.UTF_8)});
                db.setTransactionSuccessful();
                return true;
            } finally { db.endTransaction(); }
        }
    }

    static boolean importSnapshot(File dir, String response) throws Exception {
        JSONObject snapshot = ExpenseSnapshot.parse(response);
        String revision = snapshot.getString("revision_id");
        String digest = snapshot.getString("snapshot_sha256");
        long seq = snapshot.getLong("revision_seq");
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransaction();
            try {
                String source = boundSnapshotSource(db, snapshot, "snapshot_scope_mismatch");
                try (Cursor old = db.rawQuery("SELECT revision_seq,revision_id,snapshot_sha256 FROM expense_snapshot WHERE id=1", null)) {
                    if (old.moveToFirst()) {
                        if (digest.equals(old.getString(2))) return false;
                        if (seq < old.getLong(0) || (seq == old.getLong(0) && !revision.equals(old.getString(1))))
                            throw new IllegalArgumentException("snapshot_revision_conflict");
                    }
                }

                db.execSQL("DELETE FROM snapshot_items");
                JSONArray rows = snapshot.getJSONArray("expenses");
                try (android.database.sqlite.SQLiteStatement insert = db.compileStatement(
                        "INSERT INTO snapshot_items(entity_id,self_operation_id) VALUES(?,?)")) {
                    for (int i = 0; i < rows.length(); i++) {
                        JSONObject row = rows.getJSONObject(i);
                        JSONObject origin = row.getJSONObject("origin");
                        insert.bindString(1, row.getString("id"));
                        if ("mobile_self".equals(origin.getString("source_kind"))) {
                            JSONObject op = origin.getJSONObject("origin_operation");
                            if (!source.equals(op.getString("source_device_id"))
                                    || !snapshot.getString("dataset_id").equals(op.getString("dataset_id")))
                                throw new IllegalArgumentException("snapshot_scope_mismatch");
                            insert.bindString(2, op.getString("operation_id"));
                        } else insert.bindNull(2);
                        insert.executeInsert();
                    }
                }
                // Fail closed on ID collisions and reuse of a known operation for another expense.
                // A pending local create already has its own durable local receipt. Matching it only
                // suppresses the duplicate display row; snapshot adoption cannot confirm delivery.
                long collisions = BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM snapshot_items s "
                        + "WHERE (EXISTS(SELECT 1 FROM expenses e WHERE e.entity_id=s.entity_id) "
                        + "OR EXISTS(SELECT 1 FROM outbox o WHERE o.operation_id=s.self_operation_id AND o.source_device_id=?)) "
                        + "AND s.entity_id NOT IN (SELECT s.entity_id" + MATCH_LOCAL_RECEIPT + ")", new String[]{source});
                if (collisions != 0) throw new IllegalArgumentException("snapshot_identity_conflict");

                db.execSQL("INSERT OR REPLACE INTO expense_snapshot(id,revision_id,revision_seq,snapshot_sha256,body) VALUES(1,?,?,?,?)",
                        new Object[]{revision, seq, digest, snapshot.toString().getBytes(StandardCharsets.UTF_8)});
                // Before the first local write, the observed desktop revision can seed the first wire command.
                // Never rebase local history, an uncertain send, or a frozen envelope.
                if (validCreateIdentifier(revision) != null) {
                    if (BridgeLedgerStore.queryLong(db, "SELECT (NOT EXISTS(SELECT 1 FROM outbox) "
                            + "AND NOT EXISTS(SELECT 1 FROM expenses) AND NOT EXISTS(SELECT 1 FROM received_patches) "
                            + "AND (SELECT count(*) FROM revisions)=1)", null) == 1) {
                        db.execSQL("UPDATE revisions SET desktop_revision_id=? WHERE parent_revision_id IS NULL", new Object[]{revision});
                        db.execSQL("UPDATE branch_head SET synced_desktop_revision_id=? WHERE id=1", new Object[]{revision});
                    }
                }
                db.setTransactionSuccessful();
                return true;
            } finally { db.endTransaction(); }
        }
    }

    private static void readSnapshot(SQLiteDatabase db, JSObject data) throws Exception {
        JSONObject expense = readCachedBody(db, "expense_snapshot");
        JSONObject itinerary = readCachedBody(db, "itinerary_snapshot");
        data.put("desktopSnapshot", expense == null ? JSONObject.NULL : expense);
        data.put("itinerarySnapshot", itinerary == null ? JSONObject.NULL : itinerary);
        JSArray matches = new JSArray();
        data.put("snapshotLocalMatches", matches);
        if (expense == null) return;
        try (Cursor rows = db.rawQuery("SELECT s.self_operation_id" + MATCH_LOCAL_RECEIPT + " ORDER BY e.seq", null)) {
            while (rows.moveToNext()) matches.put(rows.getString(0));
        }
    }

    private static JSONObject readCachedBody(SQLiteDatabase db, String table) throws Exception {
        long length = BridgeLedgerStore.queryLong(db, "SELECT COALESCE(MAX(length(body)),0) FROM " + table, null);
        if (length == 0) return null;
        // A snapshot can exceed a single Android CursorWindow. Read bounded BLOB slices in this transaction.
        java.io.ByteArrayOutputStream raw = new java.io.ByteArrayOutputStream(Math.toIntExact(length));
        for (long pos = 1; pos <= length; pos += 262144) {
            try (Cursor part = db.rawQuery("SELECT substr(body,?,262144) FROM " + table + " WHERE id=1",
                    new String[]{Long.toString(pos)})) {
                if (!part.moveToFirst()) throw new IllegalStateException("Missing snapshot");
                raw.write(part.getBlob(0));
            }
        }
        return new JSONObject(raw.toString("UTF-8"));
    }

    private static JSObject emptyLedger() {
        JSObject data = new JSObject();
        data.put("callerPid", Process.myPid());
        data.put("initialized", false);
        data.put("desktopSnapshot", JSONObject.NULL);
        data.put("itinerarySnapshot", JSONObject.NULL);
        data.put("snapshotLocalMatches", new JSArray());
        data.put("expenseCount", 0);
        data.put("totalCents", 0L);
        data.put("expenses", new JSArray());
        data.put("revisions", new JSArray());
        data.put("revisionCount", 0);
        data.put("receiptCount", 0);
        data.put("outboxCount", 0);
        data.put("outbox", new JSArray());
        return data;
    }

    static JSObject inspectLedger(File dir) throws Exception {
        if (!new File(dir, "store.db").isFile()) return emptyLedger();
        JSObject data = new JSObject();
        data.put("callerPid", Process.myPid());
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            db.beginTransactionNonExclusive();
            try {
                readLocalLedger(db, data);
                readSnapshot(db, data);
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        }
        return data;
    }

    private static void readLocalLedger(SQLiteDatabase db, JSObject data) throws Exception {
        data.put("initialized", true);
        try (Cursor head = db.rawQuery(
                "SELECT dataset_id, travel_id, branch_id, head_revision_id, baseline_source, synced_desktop_revision_id "
                        + "FROM branch_head WHERE id=1", null)) {
            if (head.moveToFirst()) {
                data.put("datasetId", head.getString(0));
                data.put("travelId", head.getString(1));
                data.put("branchId", head.getString(2));
                data.put("headRevisionId", head.getString(3));
                data.put("baselineSource", head.getString(4));
                data.put("syncedDesktopRevisionId", head.isNull(5) ? JSONObject.NULL : head.getString(5));
            }
        }
        data.put("expenseCount", BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM expenses", null));
        data.put("totalCents", BridgeLedgerStore.queryLong(db, "SELECT COALESCE(SUM(amount_cents), 0) FROM expenses", null));
        data.put("revisionCount", BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM revisions", null));
        data.put("receiptCount", BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM receipts", null));
        data.put("outboxCount", BridgeLedgerStore.queryLong(db, "SELECT count(*) FROM outbox WHERE delivery_state='pending_send'", null));

        JSArray expenses = new JSArray();
        try (Cursor rows = db.rawQuery(
                "SELECT e.entity_id, e.title, e.amount_cents, e.currency, e.paid_on, e.category, "
                        + "e.day, e.activity_id, e.notes, e.receipt_ids_json, e.budget_item_id, "
                        + "e.settles_budget, e.operation_id, o.delivery_state, o.expected_revision_id, "
                        + "o.result_revision_id, o.intent_sha256, o.desktop_revision_id "
                        + "FROM expenses e LEFT JOIN outbox o ON o.operation_id = e.operation_id "
                        + "ORDER BY e.seq", null)) {
            while (rows.moveToNext()) {
                JSObject item = new JSObject();
                item.put("id", rows.getString(0));
                item.put("title", rows.getString(1));
                item.put("amount_cents", rows.getLong(2));
                item.put("currency", rows.getString(3));
                item.put("paid_on", rows.isNull(4) ? JSONObject.NULL : rows.getString(4));
                item.put("category", rows.getString(5));
                item.put("day", rows.isNull(6) ? JSONObject.NULL : rows.getInt(6));
                item.put("activity_id", rows.isNull(7) ? JSONObject.NULL : rows.getString(7));
                item.put("notes", rows.getString(8));
                item.put("receipt_ids", new JSONArray(rows.getString(9)));
                item.put("budget_item_id", rows.isNull(10) ? JSONObject.NULL : rows.getString(10));
                item.put("settles_budget", rows.getInt(11) != 0);
                item.put("operation_id", rows.getString(12));
                item.put("delivery_state", rows.isNull(13) ? DELIVERY_STATE_PENDING_SEND : rows.getString(13));
                item.put("expected_revision_id", rows.isNull(14) ? JSONObject.NULL : rows.getString(14));
                item.put("result_revision_id", rows.isNull(15) ? JSONObject.NULL : rows.getString(15));
                item.put("intent_sha256", rows.isNull(16) ? JSONObject.NULL : rows.getString(16));
                item.put("desktop_revision_id", rows.isNull(17) ? JSONObject.NULL : rows.getString(17));
                expenses.put(item);
            }
        }
        data.put("expenses", expenses);

        JSArray revisions = new JSArray();
        try (Cursor rows = db.rawQuery(
                "SELECT revision_id, parent_revision_id, snapshot_json FROM revisions ORDER BY seq", null)) {
            while (rows.moveToNext()) {
                String rawSnapshot = rows.getString(2);
                JSONObject parsed = new JSONObject(rawSnapshot);
                JSONArray snapshotExpenses = parsed.getJSONArray("expenses");
                long revTotal = 0L;
                for (int i = 0; i < snapshotExpenses.length(); i++) {
                    revTotal += snapshotExpenses.getJSONObject(i).getLong("amount_cents");
                }
                JSObject rev = new JSObject();
                rev.put("revision_id", rows.getString(0));
                rev.put("parent_revision_id", rows.isNull(1) ? JSONObject.NULL : rows.getString(1));
                rev.put("expense_count", snapshotExpenses.length());
                rev.put("total_cents", revTotal);
                rev.put("snapshot_sha256", BridgeCreateLedgerStore.sha256Hex(rawSnapshot));
                revisions.put(rev);
            }
        }
        data.put("revisions", revisions);

        data.put("outbox", readOutboxArray(db, false));
        data.put("journal", DatabaseUtils.stringForQuery(db, "PRAGMA journal_mode", null));
        data.put("sqlite", DatabaseUtils.stringForQuery(db, "SELECT sqlite_version()", null));
    }

    static JSObject exportOutboxCommands(File dir) throws Exception {
        JSObject out = new JSObject();
        out.put("contract_id", CONTRACT_ID);
        out.put("contract_version", CONTRACT_VERSION);
        if (!dir.isDirectory() || !new File(dir, "store.db").isFile()) {
            out.put("initialized", false);
            out.put("count", 0);
            out.put("items", new JSArray());
            return out;
        }
        try (SQLiteDatabase db = BridgeLedgerStore.openStore(dir, false)) {
            out.put("initialized", true);
            try (Cursor head = db.rawQuery(
                    "SELECT dataset_id, travel_id, branch_id, head_revision_id, baseline_source "
                            + "FROM branch_head WHERE id=1", null)) {
                if (head.moveToFirst()) {
                    out.put("dataset_id", head.getString(0));
                    out.put("travel_id", head.getString(1));
                    out.put("branch_id", head.getString(2));
                    out.put("head_revision_id", head.getString(3));
                    out.put("baseline_source", head.getString(4));
                }
            }
            db.beginTransactionNonExclusive();
            try {
                JSArray items = readOutboxArray(db, true);
                db.execSQL("UPDATE outbox_wire SET possibly_sent=1 WHERE possibly_sent=0 AND outbox_seq IN ("
                        + "SELECT seq FROM outbox WHERE delivery_state='pending_send')");
                out.put("count", items.length());
                out.put("items", items);
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        }
        return out;
    }

    private static JSArray readOutboxArray(SQLiteDatabase db, boolean wire) throws Exception {
        JSArray items = new JSArray();
        String command = wire ? "w" : "o";
        String join = wire ? " JOIN outbox_wire w ON w.outbox_seq=o.seq " : " ";
        try (Cursor rows = db.rawQuery("SELECT o.seq,o.dataset_id,o.source_device_id,o.operation_id,o.entity_id,"
                + command + ".expected_revision_id,o.result_revision_id," + command + ".raw_command_json,"
                + command + ".canonical_intent_json," + command + ".intent_sha256,o.delivery_state FROM outbox o"
                + join + "WHERE o.delivery_state='pending_send' ORDER BY o.seq", null)) {
            while (rows.moveToNext()) {
                String datasetId = rows.getString(1);
                String sourceDeviceId = rows.getString(2);
                String operationId = rows.getString(3);
                String rawCommandJson = rows.getString(7);
                JSObject item = new JSObject();
                item.put("seq", rows.getLong(0));
                item.put("dataset_id", datasetId);
                item.put("source_device_id", sourceDeviceId);
                item.put("operation_id", operationId);
                item.put("entity_id", rows.getString(4));
                item.put("expected_revision_id", rows.getString(5));
                item.put("result_revision_id", rows.getString(6));
                item.put("raw_command_json", rawCommandJson);
                item.put("command", new JSONObject(rawCommandJson));
                item.put("canonical_intent_json", rows.getString(8));
                item.put("intent_sha256", rows.getString(9));
                item.put("delivery_state", rows.getString(10));
                JSONObject receiptQuery = new JSONObject()
                        .put("profile", "p1-host-query-1")
                        .put("kind", "receipt.lookup")
                        .put("operation", new JSONObject()
                                .put("dataset_id", datasetId)
                                .put("source_device_id", sourceDeviceId)
                                .put("operation_id", operationId));
                item.put("receipt_query", receiptQuery);
                items.put(item);
            }
        }
        return items;
    }

    private static String readHeadIfScopeMatches(
            SQLiteDatabase db,
            String datasetId,
            String travelId,
            String branchId
    ) {
        try (Cursor headRow = db.rawQuery(
                "SELECT dataset_id, travel_id, branch_id, head_revision_id FROM branch_head WHERE id=1",
                null)) {
            if (!headRow.moveToFirst()) {
                throw new IllegalStateException("Missing branch_head row");
            }
            if (!datasetId.equals(headRow.getString(0))
                    || !travelId.equals(headRow.getString(1))
                    || !branchId.equals(headRow.getString(2))) {
                return null;
            }
            return headRow.getString(3);
        }
    }

    private static String buildSnapshotJson(SQLiteDatabase db) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\"expenses\":[");
        boolean first = true;
        try (Cursor rows = db.rawQuery(
                "SELECT entity_id, title, amount_cents, currency, paid_on, category, day, activity_id, "
                        + "notes, receipt_ids_json, budget_item_id, settles_budget "
                        + "FROM expenses ORDER BY entity_id",
                null)) {
            while (rows.moveToNext()) {
                if (!first) {
                    sb.append(',');
                }
                first = false;
                sb.append("{\"id\":");
                appendJsonString(sb, rows.getString(0));
                sb.append(",\"title\":");
                appendJsonString(sb, rows.getString(1));
                sb.append(",\"amount_cents\":").append(rows.getLong(2));
                sb.append(",\"currency\":");
                appendJsonString(sb, rows.getString(3));
                sb.append(",\"paid_on\":");
                if (rows.isNull(4)) sb.append("null"); else appendJsonString(sb, rows.getString(4));
                sb.append(",\"category\":");
                appendJsonString(sb, rows.getString(5));
                sb.append(",\"day\":");
                if (rows.isNull(6)) sb.append("null"); else sb.append(rows.getInt(6));
                sb.append(",\"activity_id\":");
                if (rows.isNull(7)) sb.append("null"); else appendJsonString(sb, rows.getString(7));
                sb.append(",\"notes\":");
                appendJsonString(sb, rows.getString(8));
                sb.append(",\"receipt_ids\":").append(rows.getString(9));
                sb.append(",\"budget_item_id\":");
                if (rows.isNull(10)) sb.append("null"); else appendJsonString(sb, rows.getString(10));
                sb.append(",\"settles_budget\":").append(rows.getInt(11) != 0 ? "true" : "false");
                sb.append('}');
            }
        }
        sb.append("]}");
        return sb.toString();
    }

    private static void appendJsonString(StringBuilder sb, String value) {
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            switch (ch) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (ch < 0x20) {
                        sb.append(String.format(Locale.US, "\\u%04x", (int) ch));
                    } else {
                        sb.append(ch);
                    }
                    break;
            }
        }
        sb.append('"');
    }

    private static JSObject rejected(String error) {
        JSObject out = new JSObject();
        out.put("accepted", false);
        out.put("error", error);
        return out;
    }
}
