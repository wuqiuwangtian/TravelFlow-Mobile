export interface ForegroundSyncResult {
  state: "unpaired" | "idle" | "synced" | "blocked" | "retry";
  reason?: string;
  changed?: boolean;
  scopeCheck?: {
    state: "checked" | "mismatch" | "unavailable" | "unpaired" | "revoked" | "error";
    reason?: string;
    grantVersion?: string;
    travelTitle?: string;
    branchTitle?: string;
    permissions?: Record<"can_write" | "can_lookup_receipt" | "can_read_expense_snapshot" | "can_read_itinerary_snapshot", boolean>;
  };
}

export function interruptedExchange(result: ForegroundSyncResult) {
  return result.reason === "HTTP_409_grant_version_mismatch" || result.reason === "scope_grant_version_changed"
    || result.reason === "HTTP_504_exchange_timeout" || result.reason === "HTTP_503_device_exchange_busy"
    || result.reason === "delivery_unconfirmed";
}

// One foreground wake can schedule writes and two independent snapshot readers. If any
// request loses its grant or its result, discard the other requests from that wake.
// Only a later wake can check the authoritative scope and start another native pass.
export function createExchangeQueue(checkScope: () => Promise<ForegroundSyncResult>) {
  let tail: Promise<void> = Promise.resolve();
  let generation = 0;
  let lastInterruption: ForegroundSyncResult | undefined;
  return (exchange: () => Promise<ForegroundSyncResult>): Promise<ForegroundSyncResult> => {
    const scheduled = generation;
    const next = tail.then(async () => {
      if (scheduled !== generation && lastInterruption) return lastInterruption;
      if (lastInterruption) {
        const check = await checkScope();
        if (check.scopeCheck?.state !== "checked" || !check.scopeCheck.grantVersion) {
          generation++;
          lastInterruption = { ...check, state: check.state === "blocked" ? "blocked" : "retry", changed: false };
          return lastInterruption;
        }
        lastInterruption = undefined;
      }
      const result = await exchange();
      if (interruptedExchange(result)) {
        generation++;
        // Only the completed operation may report its own earlier, committed changes.
        lastInterruption = { ...result, state: "retry", changed: false };
      }
      return result;
    });
    tail = next.then(() => {}, () => {});
    return next;
  };
}

// Each wake can start one pass. A pass re-reads the durable queue, so duplicate
// lifecycle events need no queue of their own. Polling also discovers desktop edits.
export function createForegroundSync(options: {
  pollMs?: number;
  available: () => boolean;
  exchange: () => Promise<ForegroundSyncResult>;
  present: (result: ForegroundSyncResult) => Promise<void>;
}) {
  const pollMs = options.pollMs ?? 5000;
  let delay = pollMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let blocked = false;
  let pairingGeneration = 0;

  function cancelTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  async function wake() {
    cancelTimer();
    if (blocked || running || !options.available()) return;
    running = true;
    const generation = pairingGeneration;
    try {
      const result = await options.exchange();
      if (generation !== pairingGeneration) return;
      blocked = result.state === "blocked";
      delay = result.state === "retry" ? Math.min(delay * 2, 30000) : pollMs;
      await options.present(result);
    } catch {
      delay = Math.min(delay * 2, 30000);
    } finally {
      running = false;
      if (!blocked && options.available()) timer = setTimeout(wake, delay);
    }
  }

  return {
    wake,
    cancelTimer,
    paired() {
      pairingGeneration++;
      blocked = false;
      delay = pollMs;
      void wake();
    },
  };
}
