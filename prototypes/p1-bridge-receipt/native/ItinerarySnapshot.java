package org.travelflow.p1bridge;

import java.time.LocalDate;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Checks the desktop day projection without changing day or activity order. */
final class ItinerarySnapshot {
    private static final long SAFE = 9_007_199_254_740_991L;
    private static final String[] DAY_FIELDS = {"day", "date", "title", "activities"};
    private static final String[] ACTIVITY_FIELDS = {"id", "title", "kind", "is_planning_origin", "start_time",
            "start_day_offset", "duration_minutes", "time_is_suggested", "place_name", "city", "address_hint",
            "place", "place_status", "notes"};
    private static final Set<String> KINDS = new HashSet<>(Arrays.asList(
            "attraction", "station", "hotel", "meal", "free_time", "transport", "other"));
    private static final Set<String> PLACE_STATUSES = new HashSet<>(Arrays.asList(
            "pending", "matched", "ambiguous", "not_found", "unavailable"));
    private static final String INVALID = "invalid_itinerary_snapshot";

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException(INVALID);
    }

    private static long number(JSONObject obj, String key, long min, long max) throws Exception {
        Object value = obj.get(key);
        require(value instanceof Long || value instanceof Integer);
        long n = ((Number)value).longValue();
        require(n >= min && n <= max);
        return n;
    }

    private static String text(JSONObject obj, String key, int min, int max) throws Exception {
        Object value = obj.get(key);
        require(value instanceof String);
        String str = (String)value;
        int length = str.codePointCount(0, str.length());
        require(length >= min && length <= max);
        return str;
    }

    private static Set<String> stringSet(JSONObject obj, String key) throws Exception {
        JSONArray items = obj.getJSONArray(key);
        Set<String> values = new HashSet<>();
        for (int i = 0; i < items.length(); i++) {
            Object item = items.get(i);
            require(item instanceof String && values.add((String)item));
        }
        return values;
    }

    private static void activity(JSONObject row, Set<String> ids) throws Exception {
        require(row.length() == ACTIVITY_FIELDS.length + 2 && Boolean.FALSE.equals(row.get("mobile_editable")));
        require(ids.add(text(row, "id", 1, 256)));
        String title = text(row, "title", 1, 100);
        require(title.codePoints().anyMatch(c -> !Character.isWhitespace(c) && !Character.isSpaceChar(c) && c != 0x85));
        require(KINDS.contains(row.get("kind")) && PLACE_STATUSES.contains(row.get("place_status")));
        require(row.get("is_planning_origin") instanceof Boolean && row.get("time_is_suggested") instanceof Boolean);
        if (row.get("start_time") != JSONObject.NULL)
            require(text(row, "start_time", 5, 5).matches("(?:[01][0-9]|2[0-3]):[0-5][0-9]"));
        number(row, "start_day_offset", 0, 60);
        if (row.get("duration_minutes") != JSONObject.NULL) number(row, "duration_minutes", 0, 1440);
        text(row, "place_name", 0, 200);
        text(row, "city", 0, 100);
        text(row, "address_hint", 0, 300);
        text(row, "notes", 0, 2000);
        if (row.get("place") != JSONObject.NULL) {
            JSONObject place = row.getJSONObject("place");
            require(place.length() == 5);
            text(place, "id", 1, 256);
            text(place, "name", 1, 256);
            text(place, "address", 0, 500);
            text(place, "city", 0, 100);
            text(place, "district", 0, 100);
        }
    }

    static JSONObject parse(String raw) throws Exception {
        try {
            JSONObject body = OfflineTripLedgerStore.verifiedSnapshotBody(raw, "travelflow.itinerary-day-snapshot-candidate",
                    "itinerary_snapshot", INVALID);
            verifyDays(body);
            return body;
        } catch (Exception e) { throw new IllegalArgumentException(INVALID, e); }
    }

    private static void verifyDays(JSONObject body) throws Exception {
        require(body.length() == 12);
        for (String key : new String[]{"dataset_id", "travel_id", "branch_id", "revision_id"})
            text(body, key, 1, Integer.MAX_VALUE);
        text(body, "travel_title", 0, Integer.MAX_VALUE);
        text(body, "branch_title", 0, Integer.MAX_VALUE);
        number(body, "revision_seq", -SAFE, SAFE);
        LocalDate departure = null;
        if (body.get("departure_date") != JSONObject.NULL) {
            String value = text(body, "departure_date", 10, 10);
            require(value.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}"));
            departure = LocalDate.parse(value);
            require(departure.getYear() >= 1);
        }
        JSONArray days = body.getJSONArray("days");
        Set<String> ids = new HashSet<>(), dayFields = new HashSet<>(), activityFields = new HashSet<>();
        Map<Integer, Integer> includedCounts = new HashMap<>();
        int empty = 0, withoutTime = 0;
        for (int i = 0; i < days.length(); i++) {
            JSONObject day = days.getJSONObject(i);
            int dayNumber = (int)number(day, "day", 1, 60);
            require(day.length() == DAY_FIELDS.length + 2);
            if (departure == null) require(day.get("date") == JSONObject.NULL);
            else {
                LocalDate expectedDate = departure.plusDays(dayNumber - 1);
                require(expectedDate.getYear() <= 9999 && expectedDate.toString().equals(day.get("date")));
            }
            text(day, "title", 0, 200);
            JSONArray activities = day.getJSONArray("activities");
            int count = activities.length();
            require(includedCounts.put(dayNumber, count) == null);
            number(day, "activity_count", count, count);
            dayFields.addAll(stringSet(day, "unsupported_fields"));
            if (count == 0) empty++;
            for (int j = 0; j < count; j++) {
                JSONObject row = activities.getJSONObject(j);
                activity(row, ids);
                if (row.isNull("start_time")) withoutTime++;
                activityFields.addAll(stringSet(row, "unsupported_fields"));
            }
        }
        JSONObject coverage = body.getJSONObject("coverage");
        JSONArray excluded = coverage.getJSONArray("excluded_activities");
        Map<Integer, Set<Long>> excludedIndices = new HashMap<>();
        for (int i = 0; i < excluded.length(); i++) {
            JSONObject row = excluded.getJSONObject(i);
            int day = (int)number(row, "day", 1, 60);
            require(row.length() == 4 && includedCounts.containsKey(day) && "invalid_activity_record".equals(row.get("reason")));
            require(row.get("id") == JSONObject.NULL || row.get("id") instanceof String);
            require(excludedIndices.computeIfAbsent(day, k -> new HashSet<>()).add(number(row, "index", 0, SAFE)));
        }
        for (Map.Entry<Integer, Set<Long>> entry : excludedIndices.entrySet()) {
            long originalCount = (long)includedCounts.get(entry.getKey()) + entry.getValue().size();
            for (long index : entry.getValue()) require(index < originalCount);
        }

        JSONObject summary = body.getJSONObject("summary");
        require(summary.length() == 6);
        number(summary, "day_count", days.length(), days.length());
        number(summary, "empty_day_count", empty, empty);
        number(summary, "included_activity_count", ids.size(), ids.size());
        number(summary, "excluded_activity_count", excluded.length(), excluded.length());
        long total = (long)ids.size() + excluded.length();
        number(summary, "total_activity_count", total, total);
        number(summary, "missing_time_activity_count", withoutTime, withoutTime);

        require(coverage.length() == 9 && Boolean.TRUE.equals(coverage.get("is_complete_day_set")));
        require(Boolean.valueOf(excluded.length() == 0).equals(coverage.get("is_complete_activity_set")));
        String status = excluded.length() > 0 ? "partial_activities" : dayFields.isEmpty() && activityFields.isEmpty()
                ? "complete" : "partial_fields";
        require(status.equals(coverage.get("status")));
        require(stringSet(coverage, "supported_day_fields").equals(new HashSet<>(Arrays.asList(DAY_FIELDS))));
        require(stringSet(coverage, "supported_activity_fields").equals(new HashSet<>(Arrays.asList(ACTIVITY_FIELDS))));
        require(stringSet(coverage, "omitted_day_fields").equals(dayFields)
                && stringSet(coverage, "omitted_activity_fields").equals(activityFields));
        Set<String> warnings = new HashSet<>();
        if (excluded.length() > 0) warnings.add("excluded_activities_present");
        for (String field : dayFields) warnings.add("day_fields_omitted:" + field);
        for (String field : activityFields) warnings.add("activity_fields_omitted:" + field);
        require(stringSet(coverage, "warnings").equals(warnings));
    }
}
