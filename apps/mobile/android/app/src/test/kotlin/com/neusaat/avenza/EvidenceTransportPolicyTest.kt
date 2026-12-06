package com.neusaat.avenza
import org.junit.Assert.*
import org.junit.Test

class EvidenceTransportPolicyTest {
    @Test fun deadlineIsStableAcrossRestartAndSpreadAcrossInstallations() {
        val now=1_700_000_000_000L
        val due=EvidenceTransportPolicy.firstDeadline(now,"device-a")
        assertTrue(due > now && due <= now+900_000)
        assertEquals(due,EvidenceTransportPolicy.firstDeadline(now,"device-a"))
        assertNotEquals(due,EvidenceTransportPolicy.firstDeadline(now,"device-b"))
    }
    @Test fun retriesAreBoundedAndRespectServerInstructions() {
        assertEquals(30_000,EvidenceTransportPolicy.backoff(0,0.0))
        assertEquals(900_000,EvidenceTransportPolicy.backoff(20,.2))
        assertEquals(1_800_000,EvidenceTransportPolicy.backoff(0,0.0,1_800_000))
    }
    @Test fun cachedFixCannotBeAssignedToNewSegment() {
        assertFalse(EvidenceTransportPolicy.withinSegment(999,1000,true))
        assertFalse(EvidenceTransportPolicy.withinSegment(1001,1000,false))
        assertTrue(EvidenceTransportPolicy.withinSegment(1000,1000,true))
    }
    private fun fix(at:Long,lat:Double=12.0,accuracy:Float=10f,speed:Float?=0f)=StationaryEvidence.Fix(at,lat,77.0,accuracy,speed)
    @Test fun requiresThreeReliableFixesOverOneMinuteAndResumesImmediately() {
        val state=StationaryEvidence()
        assertFalse(state.accept(fix(1000)))
        assertFalse(state.accept(fix(31000)))
        assertTrue(state.accept(fix(61000)))
        assertFalse(state.accept(fix(91000,speed=1f)))
        assertFalse(state.accept(fix(121000)))
    }
    @Test fun weakUnknownOrDisplacedFixCannotEstablishStationarity() {
        for (bad in listOf(fix(61000,accuracy=51f),fix(61000,accuracy=Float.NaN),fix(61000,speed=null),fix(61000,lat=12.001),fix(31000))) {
            val state=StationaryEvidence()
            state.accept(fix(1000));state.accept(fix(31000))
            assertFalse(state.accept(bad))
            assertFalse(state.accept(fix(91000)))
        }
    }
}
