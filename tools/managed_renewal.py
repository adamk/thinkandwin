"""Timing policy for the single managed quote credential owner.

Embed this pure helper in the owner. Call before taking the existing refresh
lock and again with the reloaded generation under that lock. It grants no
authority to a quote reader and never decides whether a quote is tradable.
"""


def managed_renewal_due(saved_at, lifetime, now):
    # Preserve the reader's 90s reserve. Budget another 60s for the owner's
    # next tick, 30s for the exchange and 30s for scheduling and publication.
    # Don't immediately recycle a short-lived replacement on every poll.
    lead = max(90, min(210, lifetime // 2))
    return now >= saved_at + lifetime - lead


def owner_due(state, now):
    """Use the same decision before and after obtaining the writer lock."""
    return managed_renewal_due(int(state.get("saved_at", 0)),
                               int(state.get("expires_in", 1800)), now)


def reuse_after_lock(observed, current, fresh, now):
    """A healthy concurrent replacement wins. Never authorize a stale reader."""
    return bool(fresh(current) and (current != observed or not owner_due(current, now)))
