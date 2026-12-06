package com.neusaat.avenza
import org.junit.Assert.*
import org.junit.Test
class EvidenceReceiptPolicyTest {
    @Test fun mixedAcknowledgementWaitsForSegmentInsteadOfImmediatelyResubmitting() {
        assertTrue(EvidenceReceiptPolicy.shouldDefer(listOf("segment_not_synced")))
    }
    @Test fun terminalRejectionsDoNotBlockDrainingOtherRows() {
        assertFalse(EvidenceReceiptPolicy.shouldDefer(listOf("outside_checkin", "sequence_payload_conflict")))
        assertFalse(EvidenceReceiptPolicy.shouldDefer(emptyList()))
    }
}
