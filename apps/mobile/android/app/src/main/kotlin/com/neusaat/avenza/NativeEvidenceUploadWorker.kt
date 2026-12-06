package com.neusaat.avenza

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

/** Uploads the native spool even when no Flutter engine is alive. */
class NativeEvidenceUploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val prefs = applicationContext.getSharedPreferences(NativeFieldTrackingService.PREFS, Context.MODE_PRIVATE)
        val started = android.os.SystemClock.elapsedRealtime()
        var diagnosticTenant: String? = null
        var diagnosticUser: String? = null
        var diagnosticSession: String? = null
        val store = NativeEvidenceStore(applicationContext)
        val owner = java.util.UUID.randomUUID().toString()
        if (!store.acquire(owner, System.currentTimeMillis())) { store.close(); return Result.success() }
        return try {
          repeat(4) {
            val selected = store.eligibleSession(System.currentTimeMillis()) ?: return Result.success()
            val all = store.pending(100, session = selected)
            val ticket = store.generation(selected)
            if (all.isEmpty()) {
                WorkManager.getInstance(applicationContext).cancelUniqueWork(UNIQUE_PERIODIC)
                return Result.success()
            }
            diagnosticTenant=all.first()["tenantId"] as? String
            diagnosticUser=all.first()["userId"] as? String
            val sessionId = all.first()["sessionId"] as String
            diagnosticSession = sessionId
            val knownDenial = prefs.getString("error:$sessionId", null)
            if (knownDenial in listOf("evidence_http_401", "evidence_http_403")) {
                store.holdCredentials(sessionId, knownDenial!!)
                return@repeat
            }
            // Each session retains its own upload-only credential after checkout.
            val rows = all.filter { it["sessionId"] == sessionId }
            val legacyOwner = prefs.getString("session", null) == sessionId
            val token = prefs.getString("token:$sessionId", null)
                ?: if (legacyOwner) prefs.getString(NativeFieldTrackingService.KEY_TOKEN, null) else null
            val base = (prefs.getString("base:$sessionId", null)
                ?: if (legacyOwner) prefs.getString(NativeFieldTrackingService.KEY_API_BASE, null) else null)?.trimEnd('/')
            if (token == null || base == null) {
                store.holdCredentials(sessionId, "evidence_credential_unavailable")
                return@repeat
            }
            val points = JSONArray()
            rows.forEach { row ->
                points.put(JSONObject().apply {
                    put("sequence", row["sequence"])
                    put("segmentId", row["segmentId"])
                    put("lat", row["latitude"])
                    put("lng", row["longitude"])
                    put("accuracy", row["accuracy"])
                    put("speed", row["speed"])
                    put("heading", row["heading"])
                    put("isMocked", row["isMocked"])
                    put("capturedAt", java.time.Instant.ofEpochMilli(row["capturedAt"] as Long).toString())
                })
            }
            val watermark = store.watermark(sessionId)
            val body = JSONObject().apply {
                MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"nativePendingCount",(watermark["pending"] ?: 0L).toDouble())
                MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"nativeOldestPendingMs",if((watermark["oldest"] ?: 0L)>0) maxOf(0L,System.currentTimeMillis()-watermark["oldest"]!!).toDouble() else 0.0)
                put("points", points)
                put("diagnostics", JSONObject().apply {
                    put("captureState", if (prefs.getBoolean("active", false)) "recording" else "stopped")
                    put("uploadState", "retrying")
                    put("highestCapturedSequence", watermark["highest"])
                    put("pendingPoints", watermark["pending"])
                    put("oldestPendingCapturedAt", java.time.Instant.ofEpochMilli(watermark["oldest"] ?: 0L).toString())
                    put("serviceRestartCount", prefs.getInt(NativeFieldTrackingService.KEY_RESTARTS, 0))
                })
            }
            val encodedBody=body.toString().toByteArray(Charsets.UTF_8)
            val diagnosticNetwork=MobileDiagnostics.connectionType(applicationContext)
            MobileDiagnostics.record(applicationContext,diagnosticTenant,diagnosticUser,mapOf("connectionObservations" to 1.0),diagnosticNetwork)
            val uploadStarted=android.os.SystemClock.elapsedRealtime()
            MobileDiagnostics.record(applicationContext,diagnosticTenant,diagnosticUser,store.recordAttempt(sessionId,ticket,System.currentTimeMillis()),diagnosticNetwork)
            var outcomeStatus: Int? = null
            var transportFailure: String? = null
            var phase="connect"
            var requestId: String? = null
            var connection: HttpURLConnection? = null
            val response: String
            try {
                connection = URL("$base/field-days/$sessionId/evidence-background").openConnection() as HttpURLConnection
                connection.requestMethod = "POST"
                connection.connectTimeout = 15_000
                connection.readTimeout = 30_000
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setRequestProperty("x-field-evidence-token", token)
                connection.setRequestProperty("x-field-transport-capability", "field_transport_v1")
                val output=connection.outputStream
                phase="send"
                output.use { it.write(encodedBody) }
                phase="receive"
                val code=connection.responseCode
                requestId=connection.getHeaderField("x-request-id")
                if (code !in 200..299) {
                    outcomeStatus=code
                    prefs.edit().putString("error:$sessionId", "evidence_http_$code").apply()
                    if (code in listOf(401, 403)) {
                        store.holdCredentials(sessionId, "evidence_http_$code")
                    } else if (code in listOf(400, 410, 422)) {
                        store.reject(rows.map { it["id"] as String }, "evidence_http_$code")
                    }
                    store.defer(sessionId, System.currentTimeMillis(), retryAfterMillis(connection.getHeaderField("Retry-After")))
                    return@repeat
                }
                response=connection.inputStream.bufferedReader().use { it.readText() }
                outcomeStatus=code
            } catch(error:Throwable) {
                // A partially read 200 is a transport failure, not a completed response.
                if(error !is java.util.concurrent.CancellationException) transportFailure=ConnectionMetrics.failure(error,phase)
                throw error
            } finally {
                connection?.disconnect()
                if(outcomeStatus!=null || transportFailure!=null) {
                    val duration=android.os.SystemClock.elapsedRealtime()-uploadStarted
                    val metrics=ConnectionMetrics.request(duration,outcomeStatus,transportFailure,false).toMutableMap()
                    metrics["requestBytes"]=encodedBody.size.toDouble()
                    metrics["uploadAttempts"]=1.0
                    MobileDiagnostics.record(applicationContext,diagnosticTenant,diagnosticUser,metrics,diagnosticNetwork,
                        if(duration>=1000 || outcomeStatus==null || outcomeStatus!!>=400) requestId else null,
                        if(outcomeStatus==null) "network" else if(outcomeStatus!!>=400) "http" else "slow",
                        "$sessionId:${rows.joinToString(",") { it["sequence"].toString() }}")
                }
            }
            MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"responseBytes",response.toByteArray(Charsets.UTF_8).size.toDouble())
            val receipt = JSONObject(response)
            receipt.optJSONObject("transportPolicy")?.let { policy ->
                val batched=policy.optInt("version") == 1 && policy.optString("mode") == "batch_15m"
                store.configure(sessionId,batched,System.currentTimeMillis(),android.provider.Settings.Secure.getString(applicationContext.contentResolver,android.provider.Settings.Secure.ANDROID_ID))
                if(prefs.getString("session",null)==sessionId) prefs.edit().putBoolean("batched_transport",batched).putBoolean("stationary_pilot",batched && policy.optBoolean("stationaryPilot")).apply()
            }
            val rejected = receipt.optJSONArray("rejected") ?: JSONArray()
            val reasons = (0 until rejected.length()).map { rejected.getJSONObject(it).optString("reason") }
            for (index in 0 until rejected.length()) {
                val rejection = rejected.getJSONObject(index)
                val reason = rejection.optString("reason")
                if (reason != "segment_not_synced") store.reject(rows.filter {
                    it["sequence"] == rejection.optInt("sequence")
                }.map { it["id"] as String }, reason)
            }
            val acknowledged = receipt.optJSONArray("acknowledgedSequences") ?: JSONArray()
            MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"rejected",rejected.length().toDouble())
            MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"acknowledged",acknowledged.length().toDouble())
            val sequences = buildSet { for (index in 0 until acknowledged.length()) add(acknowledged.getInt(index)) }
            val accepted=rows.filter { sequences.contains(it["sequence"] as Int) }
            val deleted=store.delete(accepted.map { it["id"] as String })
            MobileDiagnostics.record(applicationContext,diagnosticTenant,diagnosticUser,
                ConnectionMetrics.delivery(accepted.filter { deleted.contains(it["id"]) }.map { it["capturedAt"] as Long },System.currentTimeMillis()))
            val remaining=maxOf(0L,(watermark["pending"] ?: 0L)-sequences.size)
            MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"nativePendingCount",remaining.toDouble())
            if(remaining==0L) MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"nativeOldestPendingMs",0.0)
            // Persist acknowledgements first, then yield to WorkManager backoff.
            // Repeating the loop would immediately resend the same blocked points.
            val dependencyWait = EvidenceReceiptPolicy.shouldDefer(reasons)
            MobileDiagnostics.record(applicationContext,diagnosticTenant,diagnosticUser,mapOf(
                "evidenceDependencyWait" to reasons.count { it == "segment_not_synced" }.toDouble(),
                "evidenceTerminalRejected" to reasons.count { it != "segment_not_synced" }.toDouble(),
                "evidenceOutsideCheckin" to reasons.count { it == "outside_checkin" }.toDouble(),
                "evidenceSequenceConflict" to reasons.count { it == "sequence_payload_conflict" }.toDouble()))
            if (dependencyWait) {
                prefs.edit().putString("error:$sessionId", "segment_not_synced").apply()
                store.defer(sessionId, System.currentTimeMillis())
                return@repeat
            }
            if (sequences.isEmpty() && rejected.length() == 0) {
                prefs.edit().putString("error:$sessionId", receipt.optJSONArray("rejected")?.toString() ?: "no_acknowledgements").apply()
                store.defer(sessionId, System.currentTimeMillis())
                return@repeat
            }
            store.succeeded(sessionId, ticket, System.currentTimeMillis())
            prefs.edit().remove("error:$sessionId").putLong("received:$sessionId", System.currentTimeMillis()).apply()
          }
          Result.success()
        } catch (error: Throwable) {
            if (error is java.util.concurrent.CancellationException) throw error
            diagnosticSession?.let { prefs.edit().putString("error:$it", "evidence_transport_unavailable").apply() }
            diagnosticSession?.let { store.defer(it, System.currentTimeMillis()) }
            Result.success()
        } finally {
            MobileDiagnostics.event(applicationContext,diagnosticTenant,diagnosticUser,"workerMs",(android.os.SystemClock.elapsedRealtime()-started).toDouble())
            store.release(owner)
            val next=store.nextWake(System.currentTimeMillis())
            if(next != null && next <= 1000) {
                // A business event can arrive while this worker is finishing.
                // KEEP would lose that wakeup behind the still-running urgent job.
                val continuation=OneTimeWorkRequestBuilder<NativeEvidenceUploadWorker>()
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                    .setInitialDelay(1,TimeUnit.SECONDS).build()
                WorkManager.getInstance(applicationContext).enqueueUniqueWork(UNIQUE_NOW,ExistingWorkPolicy.APPEND_OR_REPLACE,continuation)
            }
            else if(next != null) scheduleContinuation(applicationContext, next, inputData.getBoolean("scheduled",false))
            else WorkManager.getInstance(applicationContext).cancelUniqueWork(UNIQUE_PERIODIC)
            store.close()
        }
    }

    companion object {
        private const val UNIQUE_NOW = "avenza.field_evidence_upload_now"
        private const val UNIQUE_PERIODIC = "avenza.field_evidence_upload_periodic"

        private fun retryAfterMillis(value: String?): Long {
            if(value == null) return 0
            return value.toLongOrNull()?.let { maxOf(0,it.coerceAtMost(86400)*1000) }
                ?: runCatching { maxOf(0,java.time.ZonedDateTime.parse(value,java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli()-System.currentTimeMillis()) }.getOrDefault(0)
        }
        private fun scheduleContinuation(context: Context, delay: Long, append: Boolean = false) {
            val prefs=context.getSharedPreferences(NativeFieldTrackingService.PREFS,Context.MODE_PRIVATE)
            val target=System.currentTimeMillis()+delay
            // Repeated captures request the same persisted deadline. Avoid
            // replacing unchanged work; allow a shorter retry deadline to win.
            if(!append && kotlin.math.abs(prefs.getLong("scheduled_upload_target",0)-target)<2000) return
            prefs.edit().putLong("scheduled_upload_target",target).apply()
            val request = OneTimeWorkRequestBuilder<NativeEvidenceUploadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setInitialDelay(delay, TimeUnit.MILLISECONDS)
                .setInputData(androidx.work.workDataOf("scheduled" to true)).build()
            // The running scheduled worker appends its successor. Other triggers
            // may replace a stale delayed wakeup; the database lease and immutable
            // acknowledgments protect any race with a worker that just started.
            WorkManager.getInstance(context).enqueueUniqueWork("avenza.field_evidence_scheduled", if(append) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE, request)
        }
        fun enqueue(context: Context) {
            val delay = NativeEvidenceStore(context).use { it.nextWake(System.currentTimeMillis()) } ?: return
            if(delay > 1000) { scheduleContinuation(context,delay); return }
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
            val now = OneTimeWorkRequestBuilder<NativeEvidenceUploadWorker>()
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(UNIQUE_NOW, ExistingWorkPolicy.KEEP, now)
            val periodic = PeriodicWorkRequestBuilder<NativeEvidenceUploadWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                UNIQUE_PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                periodic,
            )
        }
    }
}
