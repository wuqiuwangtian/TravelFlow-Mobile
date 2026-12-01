package org.travelflow.p1bridge;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Validates the pinned read-only response before it can replace a cached ledger. */
final class ExpenseSnapshot {
    private static final long SAFE = 9007199254740991L;
    private static final Set<String> CATEGORIES = new HashSet<>(Arrays.asList(
            "transport", "lodging", "meal", "ticket", "shopping", "other"));

    private static void require(boolean condition) {
        if (!condition) throw new IllegalArgumentException("invalid_expense_snapshot");
    }

    private static String text(JSONObject obj, String field) throws Exception {
        Object value = obj.get(field);
        require(value instanceof String);
        return (String) value;
    }

    private static long integer(JSONObject obj, String field, long min, long max) throws Exception {
        Object value = obj.get(field);
        require(value instanceof Long || value instanceof Integer);
        long n = ((Number) value).longValue();
        require(n >= min && n <= max);
        return n;
    }

    private static JSONArray strings(JSONObject obj, String field) throws Exception {
        JSONArray values = obj.getJSONArray(field);
        for (int i = 0; i < values.length(); i++) require(values.get(i) instanceof String);
        return values;
    }

    // The strict parser rejects duplicate keys and retains exact integers before digesting.
    static JSONObject parse(String raw) throws Exception {
        Map<String, Object> envelope = OfflineTripLedgerStore.parseSnapshotEnvelope(raw);
        require(Boolean.TRUE.equals(envelope.get("ok"))
                && "read_only".equals(envelope.get("access_mode"))
                && "travelflow.expense-snapshot-candidate".equals(envelope.get("contract_id"))
                && "0.1.0-candidate.1".equals(envelope.get("contract_version"))
                && envelope.containsKey("shared_contract_version") && envelope.get("shared_contract_version") == null
                && envelope.get("snapshot") instanceof Map);
        Map<?, ?> snapshot = (Map<?, ?>) envelope.get("snapshot");
        Object digest = snapshot.remove("snapshot_sha256");
        StringBuilder canonical = new StringBuilder();
        OfflineTripLedgerStore.appendCanonicalValue(canonical, snapshot);
        String document = "{\"canonical_profile\":\"p1-host-intent-c14n-1\",\"channel\":\"snapshot\",\"intent\":"
                + canonical + "}";
        require(BridgeCreateLedgerStore.sha256Hex(document).equals(digest));
        JSONObject body = new JSONObject(canonical.toString()).put("snapshot_sha256", digest);
        for (String field : Arrays.asList("dataset_id", "travel_id", "branch_id", "revision_id"))
            require(!text(body, field).isEmpty());
        integer(body, "revision_seq", 0, SAFE);
        JSONArray rows = body.getJSONArray("expenses");
        Set<String> ids = new HashSet<>();
        long included = 0;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            String id = text(row, "id");
            require(!id.isEmpty() && ids.add(id));
            String title = text(row, "title");
            require(!title.trim().isEmpty() && title.codePointCount(0, title.length()) <= 100
                    && "CNY".equals(row.get("currency")) && Boolean.FALSE.equals(row.get("mobile_editable"))
                    && CATEGORIES.contains(text(row, "category")));
            text(row, "notes");
            for (String field : Arrays.asList("paid_on", "created_at", "updated_at"))
                require(row.get(field) == JSONObject.NULL || row.get(field) instanceof String);
            strings(row, "unsupported_fields");
            included += integer(row, "amount_cents", 1, 9999999999L);
            require(included <= SAFE);
            JSONObject origin = row.getJSONObject("origin");
            String kind = text(origin, "source_kind");
            if ("mobile_self".equals(kind)) {
                JSONObject operation = origin.getJSONObject("origin_operation");
                require(body.get("dataset_id").equals(operation.get("dataset_id")));
                require(!text(operation, "source_device_id").isEmpty() && !text(operation, "operation_id").isEmpty());
            } else {
                require(("desktop_local".equals(kind) || "mobile_other".equals(kind))
                        && origin.get("origin_operation") == JSONObject.NULL);
            }
        }
        validateSummary(body, included, rows.length());
        return body;
    }

    private static void validateSummary(JSONObject body, long paid, int count) throws Exception {
        JSONObject summary = body.getJSONObject("ledger_summary");
        JSONObject coverage = body.getJSONObject("coverage");
        int excluded = coverage.getJSONArray("excluded_expenses").length();
        int excludedAdj = coverage.getJSONArray("excluded_adjustments").length();
        long adjustments = integer(coverage, "adjustment_count", excludedAdj, SAFE);
        int omitted = strings(coverage, "omitted_expense_fields").length();
        boolean complete = excluded == 0 && excludedAdj == 0;
        String status = excluded > 0 ? "partial_expenses" : adjustments > 0 ? "partial_ledger"
                : omitted > 0 ? "partial_fields" : "complete";
        require(status.equals(coverage.get("status")) && "CNY".equals(summary.get("currency"))
                && Boolean.valueOf(excluded == 0).equals(coverage.get("is_complete_expense_set"))
                && Boolean.valueOf(excludedAdj == 0).equals(coverage.get("is_complete_adjustment_set"))
                && Boolean.valueOf(excluded == 0 && adjustments == 0).equals(coverage.get("is_complete_trip_ledger"))
                && Boolean.valueOf(complete).equals(summary.get("is_complete_trip_total")));
        integer(summary, "included_expense_count", count, count);
        integer(summary, "excluded_expense_count", excluded, excluded);
        integer(summary, "total_expense_count", (long) count + excluded, (long) count + excluded);
        integer(summary, "excluded_adjustment_count", excludedAdj, excludedAdj);
        integer(summary, "included_cny_paid_cents", paid, paid);
        if (excluded == 0) integer(summary, "paid_cents", paid, paid);
        else require(summary.get("paid_cents") == JSONObject.NULL);
        for (String field : Arrays.asList("refunded_cents", "reimbursed_cents", "pending_refund_cents",
                "pending_reimbursement_cents")) {
            if (excludedAdj == 0) integer(summary, field, 0, SAFE);
            else require(summary.get(field) == JSONObject.NULL);
        }
        if (complete) {
            long net = integer(summary, "net_expense_cents", -SAFE, SAFE);
            long outlay = integer(summary, "net_outlay_cents", -SAFE, SAFE);
            require(net == paid - summary.getLong("refunded_cents")
                    && outlay == net - summary.getLong("reimbursed_cents"));
            integer(summary, "over_recovered_cents", 0, SAFE);
        } else {
            for (String field : Arrays.asList("net_expense_cents", "net_outlay_cents", "over_recovered_cents"))
                require(summary.get(field) == JSONObject.NULL);
        }
    }
}
