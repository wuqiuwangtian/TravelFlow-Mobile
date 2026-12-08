package org.travelflow.p1bridge;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Proxy;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.json.JSONObject;

@CapacitorPlugin(name = "DesktopPairing")
public class DesktopPairingPlugin extends Plugin {
    private static final String LEGACY_FIXTURE = "legacy-seeded-fixture";
    private static final String ALIAS = "travelflow.isolated.desktop.v1";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean inForeground = true;
    private JSONObject pending;
    private JSONObject lastPatchQuery;
    // Per native call, used only for display. Every business request obtains its own fresh scope.
    private JSObject scopeReport;
    private final SecureRandom random = new SecureRandom();

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) result.append(String.format(Locale.ROOT, "%02x", b));
        return result.toString();
    }

    private static class PinMismatch extends CertificateException {}
    private static class Failure extends Exception {
        final String code;
        Failure(String code) { super(code); this.code = code; }
    }

    private static class ScopeFailure extends Failure {
        ScopeFailure(String code) { super(code); }
    }

    private static JSONObject request(JSONObject peer, String route, JSONObject body, boolean authenticated) throws Exception {
        return requestBytes(peer, route, body == null ? null : body.toString().getBytes(StandardCharsets.UTF_8), authenticated, null);
    }

    private static JSONObject requestBytes(JSONObject peer, String route, byte[] body, boolean authenticated, String grantVersion) throws Exception {
        return requestBytes(peer, route, body, authenticated, grantVersion, null);
    }

    private static JSONObject requestBytes(JSONObject peer, String route, byte[] body, boolean authenticated,
            String grantVersion, String expenseVersion) throws Exception {
        JSONObject reply = new JSONObject(requestText(peer, route, body, authenticated, 32768, grantVersion, expenseVersion));
        if (!reply.getBoolean("ok")) throw httpFailure(200, reply);
        return reply;
    }

    private static Failure httpFailure(int status, JSONObject reply) {
        String code = reply.optString("error");
        return new Failure("HTTP_" + status + "_" + (code.matches("[a-z_]{1,48}") ? code : "rejected"));
    }

    private static String requestText(JSONObject peer, String route, byte[] body, boolean authenticated,
            int maxResponseBytes, String grantVersion) throws Exception {
        return requestText(peer, route, body, authenticated, maxResponseBytes, grantVersion, null);
    }

    private static String requestText(JSONObject peer, String route, byte[] body, boolean authenticated,
            int maxResponseBytes, String grantVersion, String expenseVersion) throws Exception {
        String pin = peer.getString("pin");
        X509TrustManager trust = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException("client certificates unsupported");
            }
            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                try {
                    if (chain == null || chain.length == 0 ||
                        !pin.equals(hex(MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()))))
                        throw new PinMismatch();
                    chain[0].checkValidity();
                } catch (java.security.NoSuchAlgorithmException e) { throw new CertificateException(e); }
            }
        };
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{trust}, null);
        URL url = new URL("https", peer.getString("host"), peer.getInt("port"), route);
        HttpsURLConnection conn = (HttpsURLConnection) url.openConnection(Proxy.NO_PROXY);
        try {
            conn.setSSLSocketFactory(tls.getSocketFactory());
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setUseCaches(false);
            if (authenticated) {
                conn.setRequestProperty("Authorization", "Bearer " + peer.getString("token"));
                conn.setRequestProperty("X-Device-Id", peer.getString("device"));
            }
            if ("/exchange/scope".equals(route)) {
                conn.setRequestProperty("X-Exchange-Scope-Version", ExchangeScope.VERSION);
            } else if (route.startsWith("/exchange/")) {
                if (grantVersion == null || (LEGACY_FIXTURE.equals(grantVersion) && peer.optBoolean("manager")))
                    throw new Failure("grant_version_required");
                if (!LEGACY_FIXTURE.equals(grantVersion)) conn.setRequestProperty("X-Exchange-Grant-Version", grantVersion);
            }
            if (expenseVersion != null) conn.setRequestProperty("X-Exchange-Expense-Create-Version", expenseVersion);
            if (body != null) {
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = conn.getOutputStream()) { out.write(body); }
            }
            int status = conn.getResponseCode();
            try (InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                if (stream == null) throw new Failure("invalid_response");
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buf = new byte[2048];
                int n;
                while ((n = stream.read(buf)) != -1) {
                    if (bytes.size() + n > maxResponseBytes) throw new Failure("invalid_response");
                    bytes.write(buf, 0, n);
                }
                String text;
                try {
                    text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes.toByteArray())).toString();
                } catch (java.nio.charset.CharacterCodingException invalid) {
                    throw new Failure("invalid_response");
                }
                if (status != 200) throw httpFailure(status, new JSONObject(text));
                return text;
            }
        } finally { conn.disconnect(); }
    }

    private AtomicFile file() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "desktop-pairing.gcm"));
    }
    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (create && !store.containsAlias(ALIAS)) {
            KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            gen.generateKey();
        }
        return (SecretKey) store.getKey(ALIAS, null);
    }
    private File ledgerDir() { return OfflineTripLedgerStore.ledgerDir(getContext().getFilesDir()); }

    private byte[] encrypt(JSONObject peer) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] ciphertext = cipher.doFinal(peer.toString().getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        return ByteBuffer.allocate(iv.length + ciphertext.length).put(iv).put(ciphertext).array();
    }

    private AtomicFile claimFile() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "manager-claim.gcm"));
    }

    private static void writeAtomic(AtomicFile f, byte[] data) throws IOException {
        FileOutputStream out = f.startWrite();
        try {
            out.write(data);
            f.finishWrite(out);
        } catch (IOException e) { f.failWrite(out); throw e; }
    }

    private JSONObject readClaim() throws Exception {
        byte[] data;
        try { data = claimFile().readFully(); }
        catch (java.io.FileNotFoundException e) { return null; }
        return decrypt(data);
    }

    private void save(JSONObject peer) throws Exception {
        byte[] data = encrypt(peer);
        if (peer.optBoolean("manager")) {
            OfflineTripLedgerStore.updateManagerCredential(ledgerDir(), data);
            return;
        }
        writeAtomic(file(), data);
    }
    private JSONObject saved() throws Exception {
        byte[] data = OfflineTripLedgerStore.managerCredential(ledgerDir());
        if (data != null) return decrypt(data).put("manager", true);
        try { return decrypt(file().readFully()); }
        catch (java.io.FileNotFoundException e) { throw new Failure("not_paired"); }
    }
    private JSONObject decrypt(byte[] data) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, Arrays.copyOf(data, 12)));
        return new JSONObject(new String(cipher.doFinal(data, 12, data.length - 12), StandardCharsets.UTF_8));
    }

    private interface Action { JSObject run() throws Exception; }
    private void execute(PluginCall call, Action action) {
        worker.execute(() -> {
            scopeReport = null;
            try { call.resolve(action.run()); }
            catch (Exception e) {
                String code = e instanceof Failure ? ((Failure)e).code : "pairing_failed";
                for (Throwable t = e; t != null; t = t.getCause()) if (t instanceof PinMismatch) code = "pin_mismatch";
                call.reject(code, code);
            }
        });
    }
    private JSONObject material(PluginCall call, boolean manager) throws Exception {
        try {
            JSONObject info = OfflineTripLedgerStore.parsePairingDisplay(call.getString("display", ""));
            JSONObject session = info.getJSONObject("pairing_session");
            Object port = info.opt("lan_port");
            String pin = info.getString("cert_sha256");
            if (!"travelflow-lan-pairing/0-draft".equals(info.opt("protocol"))
                    || !android.util.Patterns.IP_ADDRESS.matcher(info.getString("lan_host")).matches()
                    || !(port instanceof Number) || ((Number)port).longValue() < 1 || ((Number)port).longValue() > 65535
                    || !pin.matches("[0-9a-f]{64}") || !pin.equals(session.opt("cert_sha256"))
                    || !(session.opt("pairing_session_id") instanceof String)
                    || !session.getString("pairing_session_id").matches("[0-9a-f]{32}")
                    || !(session.opt("pairing_code") instanceof String) || !session.getString("pairing_code").matches("[0-9]{6}"))
                throw new Failure("invalid_display");
            if (manager) {
                for (String key : new String[]{"pairing_session_id", "pairing_code", "expires_at"})
                    if (!(info.opt(key) instanceof String) || !info.getString(key).equals(session.opt(key)))
                        throw new Failure("invalid_display");
                java.time.OffsetDateTime.parse(info.getString("expires_at"));
                JSONObject trip = info.getJSONObject("trip");
                for (String key : new String[]{"dataset_id", "travel_id", "branch_id", "current_revision_id"})
                    if (OfflineTripLedgerStore.validCreateIdentifier(trip.opt(key)) == null || trip.getString(key).trim().isEmpty())
                        throw new Failure("invalid_display");
                if (!(trip.opt("title") instanceof String) || trip.getString("title").trim().isEmpty()
                        || trip.getString("title").length() > 256 || trip.getString("title").matches("(?s).*\\p{Cc}.*"))
                    throw new Failure("invalid_display");
                if (trip.length() != 5 || session.length() != 4 || info.length() != 9) throw new Failure("invalid_display");
            }
            return info;
        } catch (Exception e) { throw new Failure("invalid_display"); }
    }

    private void checkManagerScope(JSONObject info) throws Exception {
        if (!OfflineTripLedgerStore.compatibleTrip(ledgerDir(), info.getJSONObject("trip")))
            throw new Failure("trip_scope_conflict");
        try {
            JSONObject old = saved();
            if (!info.getString("cert_sha256").equals(old.getString("pin"))) throw new Failure("pin_mismatch");
        } catch (Failure e) {
            if (!e.code.equals("not_paired")) throw e;
        }
    }

    private JSObject displayTrip(JSONObject info) throws Exception {
        JSObject result = new JSObject();
        result.put("trip", info.getJSONObject("trip"));
        result.put("sourceDeviceId", OfflineTripLedgerStore.businessSource(getContext()));
        return result;
    }

    // Remember the pairing identity even if the very first claim reply never reaches this installation.
    private String managerDevice(String pin) throws Exception {
        try {
            JSONObject old = saved();
            if (!pin.equals(old.getString("pin"))) throw new Failure("pin_mismatch");
            return old.getString("device");
        } catch (Failure e) {
            if (!e.code.equals("not_paired")) throw e;
        }
        android.content.SharedPreferences ids = getContext().getSharedPreferences("desktop-pairing-identities", 0);
        String id = ids.getString(pin, null);
        if (id != null) return id;
        id = UUID.randomUUID().toString();
        if (!ids.edit().putString(pin, id).commit()) throw new IOException("Cannot save pairing identity");
        return id;
    }

    @PluginMethod public void recoverClaim(PluginCall call) {
        execute(call, () -> {
            // A failed first save leaves only the pre-claim request on disk.
            // Its token-bearing in-memory successor is authoritative for this session.
            JSONObject claim = pending != null && pending.has("material")
                    && pending.getJSONObject("peer").has("token") ? pending : readClaim();
            JSObject result = new JSObject();
            if (claim != null) {
                boolean memoryOnlyToken = claim == pending && !claim.optBoolean("tokenSaved");
                pending = claim;
                result.put("sas", claim.getJSONObject("complete").getString("sas_code"));
                boolean hasToken = claim.getJSONObject("peer").has("token");
                result.put("hasToken", hasToken);
                result.put("needsTokenSave", hasToken && memoryOnlyToken);
                result.put("trip", claim.getJSONObject("material").getJSONObject("trip"));
                result.put("sourceDeviceId", claim.has("sourceDeviceId") ? claim.getString("sourceDeviceId")
                        : OfflineTripLedgerStore.businessSource(getContext()));
                if (claim.has("scopeCheck")) result.put("scopeCheck", claim.getJSONObject("scopeCheck"));
            }
            return result;
        });
    }

    @PluginMethod public void cancelPairing(PluginCall call) {
        execute(call, () -> {
            pending = null;
            claimFile().delete();
            return new JSObject();
        });
    }

    @PluginMethod public void preview(PluginCall call) {
        execute(call, () -> {
            if (readClaim() != null) throw new Failure("claim_pending");
            pending = null;
            JSONObject info = material(call, true);
            checkManagerScope(info);
            return displayTrip(info);
        });
    }

    @PluginMethod public void begin(PluginCall call) {
        execute(call, () -> {
            if (readClaim() != null) throw new Failure("claim_pending");
            pending = null;
            boolean manager = call.getBoolean("runtime", false);
            JSONObject info = material(call, manager);
            if (manager) checkManagerScope(info);
            else if (OfflineTripLedgerStore.managerCredential(ledgerDir()) != null) throw new Failure("trip_scope_conflict");
            JSONObject session = info.getJSONObject("pairing_session");
            String host = info.getString("lan_host"), pin = info.getString("cert_sha256");
            String sid = session.getString("pairing_session_id"), code = session.getString("pairing_code");
            int port = info.getInt("lan_port");
            JSONObject peer = new JSONObject().put("host", host).put("port", port).put("pin", pin);
            String device = manager ? managerDevice(pin) : UUID.randomUUID().toString();
            if (!manager && file().getBaseFile().exists()) {
                JSONObject old = saved();
                if (pin.equals(old.getString("pin"))) device = old.getString("device");
            }
            peer.put("device", device);
            byte[] nonceBytes = new byte[16];
            random.nextBytes(nonceBytes);
            String nonce = hex(nonceBytes);
            JSONObject reply = request(peer, "/pair/request", new JSONObject().put("pairing_session_id", sid)
                    .put("pairing_code", code).put("device_id", device).put("device_name", android.os.Build.MODEL)
                    .put("client_nonce", nonce), false);
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(code.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] digest = mac.doFinal(String.join("|", pin, sid, device, nonce, reply.getString("server_nonce")).getBytes(StandardCharsets.UTF_8));
            String sas = String.format(Locale.ROOT, "%06d", Integer.toUnsignedLong(ByteBuffer.wrap(digest).getInt()) % 1000000);
            if (!sas.equals(reply.getString("sas_code"))) throw new Failure("sas_mismatch");
            pending = new JSONObject().put("peer", peer).put("complete", new JSONObject()
                    .put("request_id", reply.getString("request_id")).put("client_nonce", nonce)
                    .put("device_id", device).put("sas_code", sas));
            JSObject result = new JSObject();
            if (manager) {
                result = displayTrip(info);
                pending.put("material", info).put("sourceDeviceId", result.getString("sourceDeviceId"));
            }
            result.put("sas", sas);
            return result;
        });
    }
    @PluginMethod public void confirm(PluginCall call) {
        execute(call, () -> {
            if (pending == null) throw new Failure("no_pending_request");
            JSONObject peer = pending.getJSONObject("peer");
            JSONObject info = pending.optJSONObject("material");
            if (info != null) checkManagerScope(info);
            // Token delivery is one-shot. Retry a failed verification or local commit with the
            // verified token held by this same pending session until binding succeeds.
            if (!peer.has("token")) {
                if (info != null) writeAtomic(claimFile(), encrypt(pending));
                JSONObject reply;
                try {
                    reply = request(peer, "/pair/complete", pending.getJSONObject("complete"), false);
                } catch (Failure e) {
                    if (info != null && e.code.equals("HTTP_409_awaiting_desktop_confirm")) claimFile().delete();
                    throw e;
                } catch (IOException e) {
                    if (info != null) throw new Failure("claim_unconfirmed");
                    throw e;
                }
                if (!peer.getString("device").equals(reply.getString("device_id")) ||
                    !peer.getString("pin").equals(reply.getString("cert_sha256")) ||
                    !reply.getString("device_token").matches("[A-Za-z0-9_-]{43}")) throw new Failure("invalid_credential");
                peer.put("token", reply.getString("device_token"));
            }
            if (info == null) save(peer);
            else {
                // Do not consume the one-shot credential again after a cold start or a corrected grant.
                if (!pending.optBoolean("tokenSaved")) {
                    pending.put("tokenSaved", true);
                    try { writeAtomic(claimFile(), encrypt(pending)); }
                    catch (Exception e) { pending.remove("tokenSaved"); throw e; }
                }
                String source = OfflineTripLedgerStore.businessSource(getContext());
                if (pending.has("sourceDeviceId") && !source.equals(pending.getString("sourceDeviceId")))
                    throw new Failure("exchange_scope_mismatch");
                JSONObject reviewed = info.getJSONObject("trip");
                JSONObject trip = new JSONObject(reviewed.toString());
                // An established same-target manager binding was already checked in checkManagerScope().
                // Re-pair replaces its rotated credential and preserves its offline ledger and display names.
                JSONObject bound = OfflineTripLedgerStore.managerTrip(ledgerDir());
                if (bound == null) {
                    JSONObject granted = firstGrant(peer, reviewed, source);
                    trip.put("title", granted.getString("travel_title")).put("branch_title", granted.getString("branch_title"));
                } else if (bound.has("branch_title")) {
                    trip.put("branch_title", bound.getString("branch_title"));
                }
                peer.put("manager", true);
                OfflineTripLedgerStore.bindManager(ledgerDir(), trip, source, encrypt(peer));
                claimFile().delete();
            }
            lastPatchQuery = null;
            pending = null;
            return new JSObject();
        });
    }
    @PluginMethod public void readTrip(PluginCall call) {
        execute(call, () -> {
            JSONObject trip = request(saved(), "/trip/fictional", null, true).getJSONObject("trip");
            if (!trip.getBoolean("fictional_only")) throw new Failure("invalid_trip");
            JSObject result = new JSObject();
            result.put("trip", trip);
            return result;
        });
    }
    private JSONObject fetchScope(JSONObject peer) throws Exception {
        String raw = requestText(peer, "/exchange/scope", null, true, 32768, null);
        try { return ExchangeScope.parse(raw, peer.getString("device")); }
        catch (IllegalArgumentException invalid) {
            throw new ScopeFailure("scope_device_mismatch".equals(invalid.getMessage()) ? "scope_device_mismatch" : "invalid_exchange_scope");
        }
    }

    private JSONObject firstGrant(JSONObject peer, JSONObject trip, String source) throws Exception {
        JSONObject report = new JSONObject();
        try {
            JSONObject scope = fetchScope(peer);
            report.put("travelTitle", scope.getString("travel_title")).put("branchTitle", scope.getString("branch_title"));
            if (!source.equals(scope.getString("source_device_id"))) throw new ScopeFailure("exchange_scope_mismatch");
            for (String field : new String[]{"dataset_id", "travel_id", "branch_id"})
                if (!trip.getString(field).equals(scope.getString(field))) throw new ScopeFailure("exchange_scope_mismatch");
            return scope;
        } catch (Exception e) {
            String code = syncError(e);
            report.put("state", code.endsWith("_mismatch") ? "mismatch" : "waiting").put("reason", code);
            if (!report.toString().equals(pending.optString("scopeCheck"))) {
                pending.put("scopeCheck", report);
                writeAtomic(claimFile(), encrypt(pending));
            }
            throw new ScopeFailure(code);
        }
    }

    private String requireScope(JSONObject peer, String permission) throws ScopeFailure {
        // The historical seed-only harness uses the older exchange contract. The manager flag is
        // inside the saved encrypted credential; callers cannot turn this check off on a binding.
        if (!peer.optBoolean("manager")) {
            // A normal unseeded APK upgraded from the file-backed prototype must fail closed too.
            try (InputStream fixture = getContext().getAssets().open("public/offline-trip-seed.json")) {
                // The generic APK packages the JSON literal null; only a generated seed is an object.
                if (fixture.read() == '{') return LEGACY_FIXTURE;
                throw new ScopeFailure("manager_binding_required");
            }
            catch (IOException absent) { throw new ScopeFailure("manager_binding_required"); }
        }
        scopeReport = new JSObject();
        String code;
        try {
            JSONObject scope = fetchScope(peer);
            scopeReport.put("travelTitle", scope.getString("travel_title"));
            scopeReport.put("branchTitle", scope.getString("branch_title"));
            if (!OfflineTripLedgerStore.matchesExchangeScope(ledgerDir(), scope)) {
                throw new ScopeFailure("exchange_scope_mismatch");
            }
            JSONObject permissions = scope.getJSONObject("permissions");
            scopeReport.put("permissions", permissions);
            scopeReport.put("state", "checked");
            scopeReport.put("expenseCreateV020", scope.optBoolean("expense_create_v020"));
            String version = scope.getString("grant_version");
            scopeReport.put("grantVersion", version);
            if (permission == null || permissions.getBoolean(permission)) return version;
            throw new ScopeFailure("scope_permission_" + permission);
        } catch (ScopeFailure failure) {
            code = failure.code;
        } catch (IllegalArgumentException invalid) {
            code = "scope_device_mismatch".equals(invalid.getMessage()) ? "scope_device_mismatch" : "invalid_exchange_scope";
        } catch (Exception e) {
            code = syncError(e);
        }
        if (!scopeReport.has("state")) {
            String state = code.endsWith("_mismatch") ? "mismatch"
                    : code.equals("HTTP_403_device_revoked") ? "revoked"
                    : code.equals("HTTP_401_unauthorized") || code.equals("HTTP_403_exchange_not_authorized") ? "unpaired"
                    : code.equals("HTTP_404_target_not_found") || code.equals("HTTP_409_target_unavailable")
                            || code.equals("HTTP_503_exchange_not_enabled") ? "unavailable" : "error";
            scopeReport.put("state", state);
        }
        scopeReport.put("reason", code);
        throw new ScopeFailure(code);
    }

    private void verifyForAdoption(JSONObject peer, String permission, String usedVersion) throws ScopeFailure {
        String current = requireScope(peer, permission);
        if (!usedVersion.equals(current)) throw new ScopeFailure("scope_grant_version_changed");
    }

    @PluginMethod public void checkExchangeScope(PluginCall call) {
        execute(call, () -> {
            if (!inForeground || readClaim() != null) return syncResult("retry", "claim_pending", false);
            JSONObject peer = saved();
            if (!peer.optBoolean("manager")) throw new Failure("manager_binding_required");
            try { requireScope(peer, null); }
            catch (ScopeFailure e) { return syncResult("retry", e.code, false); }
            return syncResult("idle", null, false);
        });
    }

    private JSObject exchangeExpense(JSONObject peer, File dir, String op, boolean lookup, boolean firstSendOnly) throws Exception {
        String permission = lookup ? "can_lookup_receipt" : "can_write";
        String version = requireScope(peer, permission);
        boolean manager = peer.optBoolean("manager");
        boolean supportsCandidate = manager && scopeReport.optBoolean("expenseCreateV020");
        String pinned = OfflineTripLedgerStore.pinDeliveryVersion(dir, op, supportsCandidate);
        if (pinned == null) throw new Failure("wire_not_ready");
        if (!lookup && OfflineTripLedgerStore.CANDIDATE_VERSION.equals(pinned) && !supportsCandidate)
            throw new Failure("HTTP_400_unsupported_contract_version");
        byte[] payload = firstSendOnly ? OfflineTripLedgerStore.firstDeliveryBytes(dir, op)
                : OfflineTripLedgerStore.deliveryBytes(dir, op, lookup);
        if (firstSendOnly && payload == null) throw new ScopeFailure("scope_lookup_required");
        if (payload == null) throw new Failure("wire_not_ready");
        JSONObject reply;
        boolean legacyRecovery = false;
        String route = lookup ? "/exchange/receipt-lookup" : "/exchange/expense-create";
        try {
            try {
                reply = requestBytes(peer, route, payload, true, version, manager ? pinned : null);
            } catch (Failure failure) {
                if (!lookup || supportsCandidate || !OfflineTripLedgerStore.CANDIDATE_VERSION.equals(pinned)
                        || !failure.code.equals("HTTP_400_unsupported_contract_version")
                        || !OfflineTripLedgerStore.possiblySent(dir, op)) throw failure;
                verifyForAdoption(peer, permission, version);
                if (scopeReport.optBoolean("expenseCreateV020")) throw failure;
                reply = requestBytes(peer, route, payload, true, version, OfflineTripLedgerStore.CONTRACT_VERSION);
                legacyRecovery = true;
            }
        } catch (javax.net.ssl.SSLException e) {
            throw e;
        } catch (IOException e) {
            throw new Failure("delivery_unconfirmed");
        }
        if (lookup && "unknown".equals(reply.optString("state")) && "storage_busy".equals(reply.optString("reason")))
            throw new Failure("storage_busy");
        if (lookup && "not_found_at_settled_read".equals(reply.optString("state"))
                && reply.has("receipt") && reply.isNull("receipt")) {
            if (legacyRecovery) throw new Failure("HTTP_400_unsupported_contract_version");
            if (OfflineTripLedgerStore.CANDIDATE_VERSION.equals(pinned)
                    && !pinned.equals(reply.opt("contract_version"))) throw new Failure("receipt_mismatch");
            throw new Failure("receipt_not_found");
        }
        verifyForAdoption(peer, permission, version);
        if (!OfflineTripLedgerStore.confirmDelivery(dir, op, reply,
                legacyRecovery ? OfflineTripLedgerStore.CONTRACT_VERSION : pinned, legacyRecovery).getBoolean("accepted"))
            throw new Failure("receipt_mismatch");
        JSObject result = new JSObject();
        result.put("revision", reply.getJSONObject("receipt").getString("result_revision_id"));
        result.put("replayed", reply.optBoolean("replayed", false));
        return result;
    }

    private JSObject deliverPending(JSONObject peer, File dir, String op) throws Exception {
        boolean firstSendOnly = false;
        try {
            return exchangeExpense(peer, dir, op, true, false);
        } catch (Failure e) {
            if (e.code.equals("scope_permission_can_lookup_receipt")) firstSendOnly = true;
            else if (!e.code.equals("receipt_not_found")) throw e;
        }
        if (!inForeground) throw new Failure("delivery_unconfirmed");
        return exchangeExpense(peer, dir, op, false, firstSendOnly);
    }

    @PluginMethod public void exchangeExpense(PluginCall call) {
        execute(call, () -> {
            JSONObject peer = saved();
            String op = call.getString("operationId", "");
            boolean lookup = call.getBoolean("lookup", false);
            if (!lookup && peer.optBoolean("manager")) return deliverPending(peer, ledgerDir(), op);
            return exchangeExpense(peer, ledgerDir(), op, lookup, false);
        });
    }

    @PluginMethod public void pullPatch(PluginCall call) {
        execute(call, () -> pullPatch(saved()));
    }

    private JSObject pullPatch(JSONObject peer) throws Exception {
        String version = requireScope(peer, "can_write");
        org.json.JSONArray items = requestBytes(peer, "/exchange/expense-patch/pull", "{}".getBytes(StandardCharsets.UTF_8), true, version)
                .getJSONArray("items");
        JSObject result = new JSObject();
        result.put("available", items.length() > 0);
        lastPatchQuery = null;
        File dir = OfflineTripLedgerStore.ledgerDir(getContext().getFilesDir());
        if (OfflineTripLedgerStore.hasDeferredCreateRevisions(dir)) {
            verifyForAdoption(peer, "can_write", version);
            result.put("advanced", OfflineTripLedgerStore.finishCreateRevisions(dir, items.length() == 0));
        }
        if (items.length() == 0) return result;
        // Process the oldest command first; the desktop retains it until explicit confirmation.
        JSONObject item = items.getJSONObject(0);
        String raw = item.getString("raw_command_json");
        verifyForAdoption(peer, "can_write", version);
        JSObject applied = OfflineTripLedgerStore.receiveDesktopCommand(dir, raw, item);
        if (!applied.getBoolean("ok")) throw new Failure(applied.getString("error"));
        JSONObject receipt = applied.getJSONObject("receipt");
        lastPatchQuery = new JSONObject().put("profile", "p1-host-query-1").put("kind", "receipt.lookup")
                .put("operation", receipt.getJSONObject("operation"));
        result.put("replayed", applied.getBoolean("replayed"));
        result.put("revision", receipt.getString("result_revision_id"));
        result.put("rawSha256", BridgeCreateLedgerStore.sha256Hex(raw));
        return result;
    }

    @PluginMethod public void confirmPatch(PluginCall call) {
        execute(call, () -> confirmPatch(saved()));
    }

    private JSObject confirmPatch(JSONObject peer) throws Exception {
        if (lastPatchQuery == null) throw new Failure("pull_required");
        File dir = OfflineTripLedgerStore.ledgerDir(getContext().getFilesDir());
        JSONObject lookup = OfflineTripLedgerStore.receiveDesktopCommand(dir, lastPatchQuery.toString());
        JSONObject receipt = lookup.optJSONObject("receipt");
        if (receipt == null) throw new Failure("receipt_not_found");
        String version = requireScope(peer, "can_write");
        JSONObject reply = requestBytes(peer, "/exchange/expense-patch/confirm",
                lookup.toString().getBytes(StandardCharsets.UTF_8), true, version);
        if (!reply.getBoolean("confirmed") || !receipt.getString("result_revision_id")
                .equals(reply.getJSONObject("record").getString("confirmed_mobile_revision_id")))
            throw new Failure("receipt_mismatch");
        if (OfflineTripLedgerStore.hasDeferredCreateRevisions(dir)) {
            verifyForAdoption(peer, "can_write", version);
            OfflineTripLedgerStore.finishCreateRevisions(dir, false);
        }
        JSObject result = new JSObject();
        result.put("alreadyConfirmed", reply.getBoolean("already_confirmed"));
        return result;
    }

    @Override protected void handleOnPause() {
        inForeground = false;
        super.handleOnPause();
    }

    @Override protected void handleOnResume() {
        super.handleOnResume();
        inForeground = true;
    }

    private JSObject syncResult(String state, String reason, boolean changed) {
        JSObject result = new JSObject();
        result.put("state", state);
        if ("HTTP_409_grant_version_mismatch".equals(reason) || "scope_grant_version_changed".equals(reason)
                || "HTTP_504_exchange_timeout".equals(reason) || "HTTP_503_device_exchange_busy".equals(reason)) {
            scopeReport = new JSObject();
            scopeReport.put("state", "error");
            scopeReport.put("reason", reason);
        }
        if (scopeReport != null) result.put("scopeCheck", scopeReport);
        result.put("changed", changed);
        if (reason != null) result.put("reason", reason);
        return result;
    }

    private interface ImportSnapshot { boolean apply(File dir, String raw) throws Exception; }

    @PluginMethod public void refreshExpenseSnapshot(PluginCall call) {
        refreshSnapshot(call, "/exchange/expense-snapshot", "can_read_expense_snapshot", OfflineTripLedgerStore::importSnapshot);
    }

    @PluginMethod public void refreshItinerarySnapshot(PluginCall call) {
        refreshSnapshot(call, "/exchange/itinerary-snapshot", "can_read_itinerary_snapshot", OfflineTripLedgerStore::importItinerarySnapshot);
    }

    private void refreshSnapshot(PluginCall call, String route, String permission, ImportSnapshot adopt) {
        execute(call, () -> {
            if (!inForeground || readClaim() != null) return syncResult("idle", null, false);
            try {
                JSONObject peer = saved();
                // A create conflict only blocks that write path. A revoked credential blocks both.
                String halt = peer.optString("syncStop");
                if (halt.equals("HTTP_403_device_revoked") || halt.equals("HTTP_401_unauthorized"))
                    return syncResult("blocked", halt, false);
                String version = requireScope(peer, permission);
                String raw = requestText(peer, route, null, true, 4 * 1024 * 1024, version);
                verifyForAdoption(peer, permission, version);
                boolean changed = adopt.apply(ledgerDir(), raw);
                return syncResult("synced", null, changed);
            } catch (Exception e) {
                String code = syncError(e);
                if (code.equals("scope_permission_" + permission)) return syncResult("idle", code, false);
                if (code.equals("not_paired")) return syncResult("unpaired", code, false);
                if (code.equals("HTTP_403_unauthorized") || code.equals("HTTP_403_exchange_not_authorized"))
                    return syncResult("idle", code, false);
                if (code.equals("HTTP_401_unauthorized") || code.equals("HTTP_403_device_revoked"))
                    return syncResult("blocked", code, false);
                if (e instanceof IllegalArgumentException && Arrays.asList("snapshot_scope_mismatch",
                        "snapshot_revision_conflict", "snapshot_identity_conflict", "invalid_expense_snapshot",
                        "itinerary_scope_mismatch", "itinerary_revision_conflict", "invalid_itinerary_snapshot")
                        .contains(e.getMessage())) code = e.getMessage();
                return syncResult("retry", code, false);
            }
        });
    }

    @PluginMethod public void syncForeground(PluginCall call) {
        execute(call, () -> {
            if (!inForeground) return syncResult("idle", null, false);
            if (readClaim() != null) return syncResult("retry", "claim_pending", false);
            JSONObject peer;
            try { peer = saved(); }
            catch (Failure e) {
                if (e.code.equals("not_paired")) return syncResult("unpaired", null, false);
                throw e;
            }
            if (peer.has("syncStop") && !(peer.optBoolean("manager") && isMutableGrantError(peer.getString("syncStop"))))
                return syncResult("blocked", peer.getString("syncStop"), false);
            File dir = OfflineTripLedgerStore.ledgerDir(getContext().getFilesDir());
            if (!new File(dir, "store.db").isFile()) return syncResult("idle", null, false);
            boolean changed = false;
            try {
                String op = OfflineTripLedgerStore.firstPendingOperation(dir);
                if (op != null) {
                    deliverPending(peer, dir, op);
                    changed = true;
                }
                if (inForeground && OfflineTripLedgerStore.firstPendingOperation(dir) == null) {
                    JSObject pulled = pullPatch(peer);
                    changed |= pulled.optBoolean("advanced") || pulled.getBoolean("available");
                    if (pulled.optBoolean("available") && inForeground) confirmPatch(peer);
                }
                if (inForeground && !peer.optBoolean("exchangeGranted")) save(peer.put("exchangeGranted", true));
                return syncResult(changed ? "synced" : "idle", null, changed);
            } catch (Exception e) {
                String code = syncError(e);
                if (peer.optBoolean("manager") && (e instanceof ScopeFailure || isMutableGrantError(code))
                        && !code.equals("HTTP_401_unauthorized") && !code.equals("HTTP_403_device_revoked"))
                    return syncResult("retry", code, changed);
                if ("HTTP_403_exchange_not_authorized".equals(code) && !peer.optBoolean("exchangeGranted"))
                    return syncResult("unpaired", code, changed);
                if ("delivery_unconfirmed".equals(code) || "storage_busy".equals(code)
                        || "HTTP_400_unsupported_contract_version".equals(code)
                        || "HTTP_400_storage_busy".equals(code) || code.startsWith("HTTP_5"))
                    return syncResult("retry", code, changed);
                // Persist the halt with this credential before notifying the page. Re-pairing creates a fresh grant.
                save(peer.put("syncStop", code));
                return syncResult("blocked", code, changed);
            }
        });
    }

    private static boolean isMutableGrantError(String code) {
        return code.equals("HTTP_409_grant_version_mismatch") || code.equals("HTTP_403_exchange_not_authorized") || code.equals("HTTP_403_unauthorized")
                || code.equals("HTTP_404_target_not_found") || code.equals("HTTP_409_target_unavailable");
    }

    private static String syncError(Exception e) {
        if (e instanceof Failure) return ((Failure)e).code;
        for (Throwable cause = e; cause != null; cause = cause.getCause()) {
            if (cause instanceof PinMismatch) return "pin_mismatch";
            if (cause instanceof CertificateException) return "invalid_certificate";
        }
        if (e instanceof IOException) return "delivery_unconfirmed";
        if (e instanceof android.database.sqlite.SQLiteDatabaseLockedException) return "storage_busy";
        if (e instanceof org.json.JSONException) return "invalid_response";
        return "local_sync_failed";
    }

    @Override protected void handleOnDestroy() {
        worker.shutdownNow();
        super.handleOnDestroy();
    }
}
