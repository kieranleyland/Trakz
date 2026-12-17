// One shared gate for upstream APIs with a monthly request allowance (e.g. c2c Live Train Formation &
// Capacity: 750 hits a month). The hub Durable Object is a single instance, so it can count every request
// the site makes, whichever server a visitor reaches. State: { at, body, lease, month, n }.

/** Decide whether the caller may fetch upstream now. Returns { state, lease } (state is the new state). */
export function gate(state, now, { ttlMs, cap, leaseMs = 60_000 }) {
  const s = { ...(state || {}) };
  const month = new Date(now).toISOString().slice(0, 7);
  if (s.month !== month) { s.month = month; s.n = 0; }
  const fresh = s.at && now - s.at < ttlMs;
  const leased = s.lease && now - s.lease < leaseMs;
  if (fresh || leased || (s.n || 0) >= cap) return { state: s, lease: false };
  s.lease = now;
  s.n = (s.n || 0) + 1;
  return { state: s, lease: true };
}

/** Store what the leaseholder fetched. A failed fetch keeps the old body and tries again after retryMs. */
export function settle(state, now, body, { ttlMs, retryMs }) {
  const s = { ...(state || {}), lease: 0 };
  if (body) { s.at = now; s.body = body; } else s.at = now - ttlMs + retryMs;
  return s;
}
