package com.neusaat.avenza

import kotlin.math.*

/** Pure policy functions, shared by every native trigger. No GPS subscription. */
object EvidenceTransportPolicy {
    const val INTERVAL = 900_000L
    fun firstDeadline(now: Long, installation: String): Long {
        val offset = Math.floorMod(installation.hashCode().toLong(), INTERVAL)
        return now + INTERVAL - Math.floorMod(now - offset, INTERVAL)
    }
    fun backoff(attempt: Int, jitter: Double, retryAfterMs: Long = 0): Long =
        maxOf(retryAfterMs, minOf(INTERVAL, (30_000L * (1L shl attempt.coerceIn(0, 5)) * (1 + jitter.coerceIn(0.0, 0.2))).toLong()))
    fun withinSegment(captured: Long, started: Long, active: Boolean): Boolean = active && captured >= started
}

class StationaryEvidence {
    private var first: Fix? = null
    private var count = 0
    private var lastAt = Long.MIN_VALUE
    data class Fix(val at: Long, val lat: Double, val lng: Double, val accuracy: Float, val speed: Float?)
    fun accept(fix: Fix): Boolean {
        if (fix.at <= lastAt || !fix.accuracy.isFinite() || !fix.lat.isFinite() || !fix.lng.isFinite() || fix.speed?.isFinite() != true || fix.accuracy <= 0 || fix.accuracy > 50 || fix.speed < 0 || fix.speed >= .5f) {
            reset(); return false
        }
        lastAt = fix.at
        val origin = first
        if (origin == null || fix.at <= origin.at || distance(origin, fix) > 30) {
            first = fix; count = 1; return false
        }
        count++
        return count >= 3 && fix.at - origin.at >= 60_000
    }
    fun reset() { first = null; count = 0; lastAt = Long.MIN_VALUE }
    private fun distance(a: Fix, b: Fix): Double {
        val lat = Math.toRadians(b.lat-a.lat); val lng = Math.toRadians(b.lng-a.lng)
        val h = sin(lat/2).pow(2) + cos(Math.toRadians(a.lat))*cos(Math.toRadians(b.lat))*sin(lng/2).pow(2)
        return 6_371_000 * 2 * asin(sqrt(h.coerceIn(0.0,1.0)))
    }
}
