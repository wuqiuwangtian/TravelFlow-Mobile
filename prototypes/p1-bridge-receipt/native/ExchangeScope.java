package org.travelflow.p1bridge;

import java.util.Map;
import org.json.JSONObject;

/** Verify the authenticated desktop's per-device exchange grant before any protected operation. */
final class ExchangeScope {
    static final String VERSION = "0.1.0-candidate.2";
    private static final String INVALID = "invalid_exchange_scope";
    private static final String[] FLAGS = {"can_write", "can_lookup_receipt", "can_read_expense_snapshot", "can_read_itinerary_snapshot"};

    private static void require(boolean ok) {
        if (!ok) throw new IllegalArgumentException(INVALID);
    }

    private static boolean validText(Object value, int maxLength) {
        if (!(value instanceof String)) return false;
        int[] chars = ((String)value).codePoints().toArray();
        int first = 0, end = chars.length;
        while (first < end && blank(chars[first])) first++;
        while (end > first && blank(chars[end - 1])) end--;
        return end > first && end - first <= maxLength;
    }

    private static boolean blank(int c) {
        return Character.isWhitespace(c) || Character.isSpaceChar(c) || c == 0x85;
    }

    static JSONObject parse(String rawResponse, String pairedDeviceId) throws Exception {
        JSONObject scope;
        try {
            Map<String, Object> envelope = OfflineTripLedgerStore.parseSnapshotEnvelope(rawResponse);
            require(envelope.size() == (envelope.containsKey("capabilities") ? 7 : 6) && Boolean.TRUE.equals(envelope.get("ok"))
                    && "travelflow.exchange-scope-candidate".equals(envelope.get("contract_id"))
                    && VERSION.equals(envelope.get("contract_version"))
                    && envelope.containsKey("shared_contract_version") && envelope.get("shared_contract_version") == null
                    && "read_only".equals(envelope.get("access_mode")) && envelope.get("scope") instanceof Map);
            scope = OfflineTripLedgerStore.verifiedBody((Map<?, ?>) envelope.get("scope"), "exchange_scope", "scope_sha256", INVALID);
            require(scope.length() == 10);
            Object grant = scope.get("grant_version");
            require(grant instanceof String && ((String)grant).length() <= 64
                    && ((String)grant).matches("gv-[0-9a-f]{12}-[1-9][0-9]*"));
            for (String field : new String[]{"dataset_id", "travel_id", "branch_id", "source_device_id", "paired_device_id",
                    "travel_title", "branch_title"}) {
                require(validText(scope.get(field), field.endsWith("_title") ? 512 : 256));
            }
            JSONObject permissions = scope.getJSONObject("permissions");
            require(permissions.length() == FLAGS.length);
            for (String flag : FLAGS) require(permissions.get(flag) instanceof Boolean);
            if (envelope.containsKey("capabilities")) {
                require(envelope.get("capabilities") instanceof Map);
                Map<?, ?> capabilities = (Map<?, ?>) envelope.get("capabilities");
                Object versions = capabilities.get("expense_create_versions");
                require(versions instanceof java.util.List
                        && "X-Exchange-Expense-Create-Version".equals(capabilities.get("expense_create_version_header"))
                        && Long.valueOf(131072).equals(capabilities.get("max_raw_body_bytes"))
                        && Long.valueOf(65536).equals(capabilities.get("max_canonical_bytes")));
                scope.put("expense_create_v020", ((java.util.List<?>) versions).contains(OfflineTripLedgerStore.CANDIDATE_VERSION));
            }
        } catch (Exception e) { throw new IllegalArgumentException(INVALID, e); }
        if (!scope.getString("paired_device_id").equals(pairedDeviceId))
            throw new IllegalArgumentException("scope_device_mismatch");
        return scope;
    }
}
