package com.neusaat.avenza

import android.content.Context
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest=Config.NONE, sdk=[28])
class NativeEvidenceStoreTest {
    private lateinit var context: Context
    @Before fun setup() { context=RuntimeEnvironment.getApplication();context.deleteDatabase("field_evidence_spool.db") }
    private fun point(session:String="s",user:String="u",sequence:Int=1)=hashMapOf<String,Any?>(
        "id" to "$session:$sequence", "sessionId" to session,"segmentId" to "segment-$session","sequence" to sequence,
        "tenantId" to "t","userId" to user,"deviceId" to "device","serviceRunId" to "run",
        "latitude" to 12.0,"longitude" to 77.0,"accuracy" to 10.0,"speed" to 1.0,"heading" to 0.0,"isMocked" to false,"capturedAt" to 1000L)
    @Test fun restartKeepsPayloadSequenceAndUnacknowledgedRows() {
        val row=point()
        NativeEvidenceStore(context).use { it.append(row) }
        NativeEvidenceStore(context).use {
            val before=it.pending(100).single()
            assertEquals(row,before)
            val second=point();it.append(second)
            assertEquals(2,second["sequence"])
            assertEquals(setOf("s:1"),it.delete(listOf("s:1","missing")))
            assertEquals("s:2",it.pending(100).single()["id"])
        }
        NativeEvidenceStore(context).use { val next=point();it.append(next);assertEquals(3,next["sequence"]) }
    }
    @Test fun leaseExcludesOtherWorkersAndRecoversAfterProcessDeath() {
        NativeEvidenceStore(context).use { a -> NativeEvidenceStore(context).use { b ->
            assertTrue(a.acquire("a",1000));assertFalse(b.acquire("b",1001))
            b.release("b");assertFalse(b.acquire("b",1002))
            assertTrue(b.acquire("b",301001));a.release("a");assertFalse(a.acquire("a",301002))
        } }
    }
    @Test fun configRefreshRestartBusinessEventsAndRollbackPreserveQueue() {
        var deadline=0L
        NativeEvidenceStore(context).use {
            it.append(point());it.configure("s",true,1000,"device")
            deadline=1000+it.nextWake(1000)!!
        }
        NativeEvidenceStore(context).use {
            it.configure("s",true,1100,"device")
            assertNull(it.eligibleSession(1100));assertEquals(deadline,1100+it.nextWake(1100)!!)
            it.requestBusiness("t","other",1100);assertNull(it.eligibleSession(1100))
            it.requestBusiness("t","u",1100);assertEquals("s",it.eligibleSession(1100))
            it.configure("s",false,1200,"device");assertEquals("s",it.eligibleSession(1200))
            assertEquals(1,it.pending(100).size)
        }
    }
    @Test fun blockedSessionDoesNotStarveAnotherOwnerAndForbiddenIsNotRefreshed() {
        NativeEvidenceStore(context).use {
            it.append(point("a","u"));it.append(point("b","v"))
            it.defer("a",1000)
            assertEquals("b",it.eligibleSession(1001))
            it.reject(listOf("a:1"),"evidence_http_401")
            it.reject(listOf("b:1"),"evidence_http_403")
            assertEquals(listOf("a"),it.credentialSessions("t","u"))
            assertTrue(it.credentialSessions("t","v").isEmpty())
            it.recoverCredentials("a");it.recoverCredentials("b")
            assertEquals("a",it.pending(100).single()["sessionId"])
            assertEquals(2,it.pending(100,includeRejected=true).size)
        }
    }
    @Test fun additiveUpgradePreservesExistingEvidenceAndSequenceHighWater() {
        NativeEvidenceStore(context).use {
            it.append(point())
            it.writableDatabase.execSQL("DROP TABLE upload_schedule")
            it.writableDatabase.execSQL("DROP TABLE upload_lease")
            it.writableDatabase.version=3
        }
        NativeEvidenceStore(context).use {
            assertEquals("s:1",it.pending(100).single()["id"])
            val next=point();it.append(next);assertEquals(2,next["sequence"])
            assertTrue(it.acquire("upgraded",1000))
        }
    }
    @Test fun lostResponseAndPartialAckLeaveImmutablePayloadForRetry() {
        NativeEvidenceStore(context).use {
            it.append(point());it.append(point())
            val batch=it.pending(100)
            assertEquals(batch,it.pending(100)) // lost response: nothing acknowledged
            it.delete(listOf("s:1"))
            assertEquals(batch[1],it.pending(100).single())
            it.reject(listOf("s:2"),"sequence_payload_conflict")
            assertEquals(batch[1],it.pending(100,includeRejected=true).single())
        }
    }
    @Test fun concurrentAllocatorsNeverReuseASequence() {
        // Open helpers before racing transactions: sqlite4java's Android locale initialization
        // cannot run concurrently (the Android framework implementation is different).
        val stores=(1..4).map { NativeEvidenceStore(context).also { it.writableDatabase } }
        val failures=java.util.Collections.synchronizedList(mutableListOf<Throwable>())
        val threads=stores.map { store -> Thread { try { repeat(20) {store.append(point())} } catch(t:Throwable) {failures.add(t)} } }
        threads.forEach { it.start() };threads.forEach {it.join()};stores.forEach {it.close()}
        assertTrue(failures.toString(),failures.isEmpty())
        NativeEvidenceStore(context).use { store -> assertEquals((1..80).toList(),store.pending(100).map {it["sequence"]}) }
    }
    @Test fun businessEventDuringUploadSurvivesAcknowledgmentAndRetriesWait() {
        NativeEvidenceStore(context).use {
            it.configure("s",true,1000,"device");it.append(point())
            val ticket=it.generation("s")
            it.requestBusiness("t","u",2000)
            it.succeeded("s",ticket,2001)
            assertEquals("s",it.eligibleSession(2001))
            it.defer("s",2001,120_000)
            assertNull(it.eligibleSession(122000))
            assertEquals("s",it.eligibleSession(122001))
        }
    }
    @Test fun credentialFailureHoldsWholeSessionWithoutChangingAnotherOwner() {
        NativeEvidenceStore(context).use {
            repeat(110) { _ -> it.append(point()) };it.append(point("other","v"))
            it.holdCredentials("s","evidence_http_401")
            val prefs=context.getSharedPreferences(NativeFieldTrackingService.PREFS,Context.MODE_PRIVATE)
            prefs.edit().putString("error:s","evidence_http_401").commit()
            assertEquals("other",it.pending(100).single()["sessionId"])
            assertEquals(111,it.pending(200,includeRejected=true).size)
            it.recoverCredentials("s")
            assertEquals(111,it.pending(200).size)
            assertNull(prefs.getString("error:s",null))
        }
    }
}
