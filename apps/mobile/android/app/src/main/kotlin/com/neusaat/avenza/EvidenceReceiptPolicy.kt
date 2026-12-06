package com.neusaat.avenza

/** A successful HTTP response can still be waiting for an offline check-in. */
object EvidenceReceiptPolicy {
    fun shouldDefer(reasons: List<String>) = "segment_not_synced" in reasons
}
