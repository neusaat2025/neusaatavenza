package com.neusaat.avenza

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.IBinder
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import java.util.UUID

/**
 * Native owner of Android field-day capture.
 *
 * The previous location foreground service delivered fixes to Dart. If the
 * Flutter engine was frozen by One UI or recreated after a swipe-away, no row
 * reached the Dart SQLite outbox. This service persists the fix itself first;
 * Flutter merely drains the spool later. START_STICKY plus persisted session
 * metadata lets Android recreate capture without an Activity or Dart engine.
 */
class NativeFieldTrackingService : Service(), LocationListener {
    private lateinit var locations: LocationManager
    private lateinit var store: NativeEvidenceStore
    private var lastUploadScheduled = 0L
    private var stationary = false
    private var captureRunning = false
    private val stationaryEvidence = StationaryEvidence()
    private var registeredListener: LocationListener? = null
    private data class CaptureBinding(val session: String, val segment: String, val tenant: String?, val user: String?, val started: Long, val run: String?, var ended: Long? = null)
    private var captureBinding: CaptureBinding? = null
    private val prefs by lazy { getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    override fun onCreate() {
        super.onCreate()
        locations = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        store = NativeEvidenceStore(this)
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            MobileDiagnostics.event(this,prefs.getString(KEY_TENANT,null),prefs.getString(KEY_USER,null),"trackingMs",0.0,false)
            prefs.edit().putBoolean(KEY_ACTIVE, false).apply()
            stopCapture()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_START) {
            val nextSession = intent.getStringExtra(EXTRA_SESSION)
            val previousSession = prefs.getString(KEY_SESSION, null)
            val sameSession = nextSession != null && nextSession == previousSession
            val sameSegment = sameSession && intent.getStringExtra(EXTRA_SEGMENT) == prefs.getString(KEY_SEGMENT, null)
            if (!sameSegment) { stationaryEvidence.reset(); stationary = false }
            val token = intent.getStringExtra(EXTRA_TOKEN)
            val batched = intent.getBooleanExtra("batched_transport", false)
            if (nextSession != null) store.configure(nextSession, batched, System.currentTimeMillis(), Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID))
            prefs.edit().putBoolean("stationary_pilot", intent.getBooleanExtra("stationary_pilot", false)).putBoolean("batched_transport", batched).apply()
            prefs.edit().putBoolean("adaptive_capture", intent.getBooleanExtra("adaptive_capture", false))
                .putInt("moving_seconds", if(batched) 30 else safeInterval(intent.getIntExtra("moving_seconds", 30), 30))
                .putInt("stationary_seconds", safeInterval(intent.getIntExtra("stationary_seconds", 120), 120))
                .putInt("upload_seconds", safeInterval(intent.getIntExtra("upload_seconds", 120), 120)).apply()
            if (nextSession != null && token != null && token != prefs.getString("token:$nextSession", null)) {
                store.recoverCredentials(nextSession)
            }
            if (nextSession != null && token != null) prefs.edit()
                .putString("token:$nextSession", token)
                .putString("base:$nextSession", intent.getStringExtra(EXTRA_API_BASE))
                .remove("error:$nextSession").apply()
            if (sameSegment && captureRunning && prefs.getBoolean(KEY_ACTIVE, false)) {
                NativeEvidenceUploadWorker.enqueue(this)
                return START_STICKY
            }
            prefs.edit()
                .putBoolean(KEY_ACTIVE, true)
                .putString(KEY_SESSION, nextSession)
                .putString(KEY_SEGMENT, intent.getStringExtra(EXTRA_SEGMENT))
                .putLong("segment_started", intent.getLongExtra("segment_started", System.currentTimeMillis()))
                .putString(KEY_TENANT, intent.getStringExtra(EXTRA_TENANT))
                .putString(KEY_USER, intent.getStringExtra(EXTRA_USER))
                .putString(KEY_API_BASE, intent.getStringExtra(EXTRA_API_BASE))
                .putString(KEY_TOKEN, intent.getStringExtra(EXTRA_TOKEN))
                .putInt(KEY_SEQUENCE, if (sameSession) {
                    maxOf(prefs.getInt(KEY_SEQUENCE, 0), intent.getIntExtra(EXTRA_SEQUENCE, 0))
                } else {
                    intent.getIntExtra(EXTRA_SEQUENCE, 0)
                })
                .putInt(KEY_RESTARTS, if (sameSession) prefs.getInt(KEY_RESTARTS, 0) else 0)
                .putString(KEY_RUN, UUID.randomUUID().toString())
                .apply()
            MobileDiagnostics.event(this,prefs.getString(KEY_TENANT,null),prefs.getString(KEY_USER,null),"serviceStarts")
        } else if (prefs.getBoolean(KEY_ACTIVE, false)) {
            prefs.edit()
                .putInt(KEY_RESTARTS, prefs.getInt(KEY_RESTARTS, 0) + 1)
                .putString(KEY_RUN, UUID.randomUUID().toString())
                .apply()
            MobileDiagnostics.event(this,prefs.getString(KEY_TENANT,null),prefs.getString(KEY_USER,null),"serviceRestarts")
        }
        if (!prefs.getBoolean(KEY_ACTIVE, false) || prefs.getString(KEY_SESSION, null).isNullOrBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }
        MobileDiagnostics.event(this,prefs.getString(KEY_TENANT,null),prefs.getString(KEY_USER,null),"trackingMs",0.0,true)
        startForeground(NOTIFICATION_ID, notification())
        startCapture()
        return START_STICKY
    }

    private fun startCapture() {
        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return
        stopCapture()
        val binding = CaptureBinding(prefs.getString(KEY_SESSION,null) ?: return, prefs.getString(KEY_SEGMENT,null) ?: return,
            prefs.getString(KEY_TENANT,null),prefs.getString(KEY_USER,null),prefs.getLong("segment_started",0),prefs.getString(KEY_RUN,null))
        captureBinding = binding
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                // Retain the original ownership and boundary for callbacks queued before checkout.
                persistLocation(location, binding)
            }
        }
        registeredListener = listener
        val provider = if (locations.isProviderEnabled(LocationManager.GPS_PROVIDER)) LocationManager.GPS_PROVIDER else LocationManager.NETWORK_PROVIDER
        for (provider in listOf(provider)) {
            if (runCatching { locations.isProviderEnabled(provider) }.getOrDefault(false)) {
                val intervalSeconds = if (stationary) {
                    if (prefs.getBoolean("stationary_pilot", false)) 120
                    else maxOf(prefs.getInt("moving_seconds", 30), prefs.getInt("stationary_seconds", 120))
                } else prefs.getInt("moving_seconds", 30)
                captureRunning = runCatching { locations.requestLocationUpdates(provider, intervalSeconds * 1000L, 0f, listener) }.isSuccess || captureRunning
            }
        }
    }

    private fun stopCapture() {
        captureRunning = false
        captureBinding?.let { if(it.ended == null) it.ended = System.currentTimeMillis() }
        registeredListener?.let { runCatching { locations.removeUpdates(it) } }
        registeredListener = null
    }

    override fun onLocationChanged(location: Location) { captureBinding?.let { persistLocation(location,it) } }
    private fun persistLocation(location: Location, binding: CaptureBinding) {
        val capturedAt = if (location.time > 0) location.time else System.currentTimeMillis()
        if (!EvidenceTransportPolicy.withinSegment(capturedAt, binding.started, true) || (binding.ended != null && capturedAt > binding.ended!!)) return
        val sessionId = binding.session
        val segmentId = binding.segment
        MobileDiagnostics.event(this,binding.tenant,binding.user,"locationCallbacks",1.0,stationary)
        MobileDiagnostics.event(this,binding.tenant,binding.user,if(location.accuracy<=100) "accuracyGood" else "accuracyWeak")
        val currentSession = prefs.getString(KEY_SESSION, null) == sessionId
        val sequence = if (currentSession) prefs.getInt(KEY_SEQUENCE, 0) + 1 else 1

        val id = "$sessionId:$sequence"
        val row = hashMapOf<String, Any?>(
            "id" to id,
            "sessionId" to sessionId,
            "segmentId" to segmentId,
            "sequence" to sequence,
            "tenantId" to binding.tenant,
            "userId" to binding.user,
            "deviceId" to Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID),
            "serviceRunId" to binding.run,
            "latitude" to location.latitude,
            "longitude" to location.longitude,
            "accuracy" to location.accuracy.toDouble(),
            "speed" to location.speed.toDouble(),
            "heading" to location.bearing.toDouble(),
            "isMocked" to location.isFromMockProvider,
            "capturedAt" to capturedAt,
        )
        try { store.append(row) } catch (error: Exception) {
            prefs.edit().putString("error:$sessionId", "local_storage_write_failed").commit()
            // No success callback or sequence advance for evidence that did not reach disk.
            return
        }
        if (currentSession) prefs.edit().putInt(KEY_SEQUENCE, row["sequence"] as Int).apply()
        TrackingReliabilityPlugin.emitNativeLocation(row)
        val elapsed = android.os.SystemClock.elapsedRealtime()
        if (lastUploadScheduled == 0L || elapsed - lastUploadScheduled >= prefs.getInt("upload_seconds", 120) * 1000L) {
            lastUploadScheduled = elapsed
            NativeEvidenceUploadWorker.enqueue(this)
        }
        // Only enter a slower cadence after a reliable low-speed fix. Weak
        // GPS must never be mistaken for evidence that the device is still.
        if (binding !== captureBinding || binding.ended != null) return
        val nextStationary = if (prefs.getBoolean("stationary_pilot", false)) stationaryEvidence.accept(StationaryEvidence.Fix(capturedAt, location.latitude, location.longitude, location.accuracy, if(location.hasSpeed()) location.speed else null)) else prefs.getBoolean("adaptive_capture", false) && location.hasSpeed() && location.accuracy <= 100 && location.speed < 0.5f
        if (stationary != nextStationary) { stationary = nextStationary; startCapture() }
    }

    @Suppress("DEPRECATION")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
    override fun onProviderEnabled(provider: String) { startCapture() }
    override fun onProviderDisabled(provider: String) { startCapture() }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onDestroy() { stopCapture(); store.close(); super.onDestroy() }

    private fun createChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Field day tracking", NotificationManager.IMPORTANCE_LOW))
    }

    private fun notification() = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_avenza)
        .setColor(getColor(R.color.notification_brand))
        .setContentTitle("Avenza field day active")
        .setContentText("GPS is recording locally and will sync automatically.")
        .setOngoing(true)
        .setContentIntent(PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        ))
        .build()

    companion object {
        private fun safeInterval(value: Int, fallback: Int) = if (value in 30..240) value else fallback
        const val ACTION_START = "com.neusaat.avenza.FIELD_TRACKING_START"
        const val ACTION_STOP = "com.neusaat.avenza.FIELD_TRACKING_STOP"
        const val EXTRA_SESSION = "session"
        const val EXTRA_SEGMENT = "segment"
        const val EXTRA_TENANT = "tenant"
        const val EXTRA_USER = "user"
        const val EXTRA_SEQUENCE = "sequence"
        const val EXTRA_API_BASE = "api_base"
        const val EXTRA_TOKEN = "evidence_token"
        const val PREFS = "native_field_tracking"
        private const val KEY_ACTIVE = "active"
        private const val KEY_SESSION = "session"
        private const val KEY_SEGMENT = "segment"
        private const val KEY_TENANT = "tenant"
        private const val KEY_USER = "user"
        private const val KEY_SEQUENCE = "sequence"
        private const val KEY_RUN = "run"
        const val KEY_API_BASE = "api_base"
        const val KEY_TOKEN = "evidence_token"
        const val KEY_RESTARTS = "service_restarts"
        private const val CHANNEL = "avenza_field_tracking"
        private const val NOTIFICATION_ID = 4107
    }
}

class NativeEvidenceStore(private val context: Context) : SQLiteOpenHelper(context, "field_evidence_spool.db", null, 4), java.io.Closeable {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""
            CREATE TABLE points (
              id TEXT PRIMARY KEY, session_id TEXT NOT NULL, segment_id TEXT NOT NULL,
              sequence INTEGER NOT NULL, tenant_id TEXT, user_id TEXT, device_id TEXT,
              service_run_id TEXT, lat REAL NOT NULL, lng REAL NOT NULL,
              accuracy REAL NOT NULL, speed REAL, heading REAL, is_mocked INTEGER NOT NULL,
              captured_at INTEGER NOT NULL, terminal_error TEXT
            )
        """.trimIndent())
        db.execSQL("CREATE INDEX points_pending ON points(tenant_id, user_id, session_id, sequence)")
        db.execSQL("CREATE TABLE sequences (session_id TEXT PRIMARY KEY, last_sequence INTEGER NOT NULL)")
        createScheduling(db)
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) db.execSQL("CREATE TABLE IF NOT EXISTS sequences (session_id TEXT PRIMARY KEY, last_sequence INTEGER NOT NULL)")
        if (oldVersion < 3) db.execSQL("ALTER TABLE points ADD COLUMN terminal_error TEXT")
        if (oldVersion < 4) createScheduling(db)
    }

    // Serialize in-process capture callbacks across helper instances as well as
    // using a transaction. SQLite remains the durable sequence authority.
    private companion object { val allocationLock = Any() }
    fun append(row: MutableMap<String, Any?>) = synchronized(allocationLock) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val session = row["sessionId"] as String
            val previous = db.rawQuery("SELECT last_sequence FROM sequences WHERE session_id = ?", arrayOf(session)).use {
                if (it.moveToFirst()) it.getInt(0) else 0
            }
            val maximum = db.rawQuery("SELECT MAX(sequence) FROM points WHERE session_id = ?", arrayOf(session)).use {
                if (it.moveToFirst()) it.getInt(0) else 0
            }
            val sequence = maxOf(previous + 1, maximum + 1, row["sequence"] as Int)
            row["sequence"] = sequence
            row["id"] = "$session:$sequence"
            insert(row)
            db.execSQL("INSERT OR REPLACE INTO sequences(session_id, last_sequence) VALUES (?, ?)", arrayOf<Any>(session, sequence))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun insert(row: Map<String, Any?>) {
        val values = ContentValues().apply {
            put("id", row["id"] as String); put("session_id", row["sessionId"] as String)
            put("segment_id", row["segmentId"] as String); put("sequence", row["sequence"] as Int)
            put("tenant_id", row["tenantId"] as String?); put("user_id", row["userId"] as String?)
            put("device_id", row["deviceId"] as String?); put("service_run_id", row["serviceRunId"] as String?)
            put("lat", row["latitude"] as Double); put("lng", row["longitude"] as Double)
            put("accuracy", row["accuracy"] as Double); put("speed", row["speed"] as Double)
            put("heading", row["heading"] as Double); put("is_mocked", if (row["isMocked"] == true) 1 else 0)
            put("captured_at", row["capturedAt"] as Long)
        }
        writableDatabase.insertWithOnConflict("points", null, values, SQLiteDatabase.CONFLICT_IGNORE).also {
            check(it != -1L) { "Location could not be persisted" }
        }
    }

    fun pending(limit: Int, includeRejected: Boolean = false, session: String? = null): List<Map<String, Any?>> {
        val rows = mutableListOf<Map<String, Any?>>()
        readableDatabase.query("points", null, listOfNotNull(if (includeRejected) null else "terminal_error IS NULL", if (session != null) "session_id = ?" else null).joinToString(" AND ").ifEmpty { null }, if (session != null) arrayOf(session) else null, null, null, "session_id, sequence", limit.toString()).use { cursor ->
            while (cursor.moveToNext()) rows += mapOf(
                "id" to cursor.getString(cursor.getColumnIndexOrThrow("id")),
                "sessionId" to cursor.getString(cursor.getColumnIndexOrThrow("session_id")),
                "segmentId" to cursor.getString(cursor.getColumnIndexOrThrow("segment_id")),
                "sequence" to cursor.getInt(cursor.getColumnIndexOrThrow("sequence")),
                "tenantId" to cursor.getString(cursor.getColumnIndexOrThrow("tenant_id")),
                "userId" to cursor.getString(cursor.getColumnIndexOrThrow("user_id")),
                "deviceId" to cursor.getString(cursor.getColumnIndexOrThrow("device_id")),
                "serviceRunId" to cursor.getString(cursor.getColumnIndexOrThrow("service_run_id")),
                "latitude" to cursor.getDouble(cursor.getColumnIndexOrThrow("lat")),
                "longitude" to cursor.getDouble(cursor.getColumnIndexOrThrow("lng")),
                "accuracy" to cursor.getDouble(cursor.getColumnIndexOrThrow("accuracy")),
                "speed" to cursor.getDouble(cursor.getColumnIndexOrThrow("speed")),
                "heading" to cursor.getDouble(cursor.getColumnIndexOrThrow("heading")),
                "isMocked" to (cursor.getInt(cursor.getColumnIndexOrThrow("is_mocked")) == 1),
                "capturedAt" to cursor.getLong(cursor.getColumnIndexOrThrow("captured_at")),
            )
        }
        return rows
    }

    fun delete(ids: List<String>): Set<String> {
        val deleted=mutableSetOf<String>()
        val db = writableDatabase
        db.beginTransaction()
        try {
            ids.forEach { if(db.delete("points", "id = ?", arrayOf(it))>0) deleted.add(it) }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        return deleted
    }

    fun reject(ids: List<String>, reason: String) {
        ids.forEach { writableDatabase.execSQL("UPDATE points SET terminal_error = ? WHERE id = ?", arrayOf(reason, it)) }
    }
    fun holdCredentials(session: String, reason: String) {
        require(reason in listOf("evidence_http_401", "evidence_http_403", "evidence_credential_unavailable"))
        writableDatabase.execSQL("UPDATE points SET terminal_error=? WHERE session_id=? AND terminal_error IS NULL",arrayOf(reason,session))
    }

    fun health(tenant: String, user: String): Map<String, Any?> {
        var pending = 0
        var rejected = 0
        val issues = mutableListOf<Map<String, Any?>>()
        readableDatabase.rawQuery("SELECT terminal_error, COUNT(*) FROM points WHERE tenant_id = ? AND user_id = ? GROUP BY terminal_error", arrayOf(tenant, user)).use {
            while (it.moveToNext()) {
                if (it.isNull(0)) pending += it.getInt(1) else {
                    rejected += it.getInt(1)
                    issues += mapOf("reason" to it.getString(0), "count" to it.getInt(1))
                }
            }
        }
        val prefs = context.getSharedPreferences(NativeFieldTrackingService.PREFS, Context.MODE_PRIVATE)
        val uploadError = readableDatabase.rawQuery("SELECT DISTINCT session_id FROM points WHERE tenant_id = ? AND user_id = ? AND terminal_error IS NULL", arrayOf(tenant, user)).use {
            var error: String? = null
            while (it.moveToNext()) { error = error ?: prefs.getString("error:${it.getString(0)}", null) }
            error
        }
        return mapOf("pending" to pending, "rejected" to rejected, "issues" to issues, "uploadError" to uploadError)
    }

    fun watermark(session: String): Map<String, Long> = readableDatabase.rawQuery(
        "SELECT COUNT(*), MIN(captured_at), MAX(sequence) FROM points WHERE session_id = ? AND terminal_error IS NULL", arrayOf(session)
    ).use { cursor ->
        cursor.moveToFirst()
        mapOf("pending" to cursor.getLong(0), "oldest" to cursor.getLong(1), "highest" to cursor.getLong(2))
    }

    private fun createScheduling(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS upload_schedule (session_id TEXT PRIMARY KEY, batched INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0, last_attempt INTEGER NOT NULL DEFAULT 0, business_at INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT 'routine')")
        db.execSQL("CREATE TABLE IF NOT EXISTS upload_lease (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)")
    }
    fun configure(session: String, batched: Boolean, now: Long, installation: String) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.execSQL("INSERT OR IGNORE INTO upload_schedule(session_id, batched, due_at) VALUES (?, ?, ?)", arrayOf<Any>(session, if(batched) 1 else 0, if(batched) EvidenceTransportPolicy.firstDeadline(now,installation) else 0))
            // A config refresh must not reset a deadline. Rollback may bring it forward.
            db.execSQL("UPDATE upload_schedule SET due_at = CASE WHEN batched != ? THEN ? ELSE due_at END, batched = ? WHERE session_id = ?", arrayOf<Any>(if(batched) 1 else 0, if(batched) EvidenceTransportPolicy.firstDeadline(now,installation) else now, if(batched) 1 else 0, session))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }
    fun requestBusiness(tenant: String, user: String, now: Long) {
        writableDatabase.execSQL("UPDATE upload_schedule SET due_at = ?, business_at = CASE WHEN business_at=0 THEN ? ELSE business_at END, reason='business', generation = generation + 1 WHERE session_id IN (SELECT session_id FROM points WHERE tenant_id = ? AND user_id = ?)", arrayOf<Any>(now, now, tenant, user))
        val prefs=context.getSharedPreferences(NativeFieldTrackingService.PREFS,Context.MODE_PRIVATE)
        val session=prefs.getString("session",null)
        if(session != null && prefs.getString("tenant",null)==tenant && prefs.getString("user",null)==user && watermark(session)["pending"] == 0L) {
            writableDatabase.execSQL("UPDATE upload_schedule SET due_at=? + CASE WHEN batched=1 THEN 900000 ELSE 0 END, generation=generation+1 WHERE session_id=?",arrayOf<Any>(now,session))
        }
    }
    fun acquire(owner: String, now: Long): Boolean {
        val db=writableDatabase; db.beginTransaction()
        return try {
            db.execSQL("DELETE FROM upload_lease WHERE expires_at <= ?", arrayOf(now))
            val inserted=db.insertWithOnConflict("upload_lease",null,ContentValues().apply {put("id",1);put("owner",owner);put("expires_at",now+300_000)},SQLiteDatabase.CONFLICT_IGNORE)
            db.setTransactionSuccessful(); inserted != -1L
        } finally {db.endTransaction()}
    }
    fun release(owner: String) { writableDatabase.delete("upload_lease","owner = ?",arrayOf(owner)) }
    fun eligibleSession(now: Long): String? = readableDatabase.rawQuery("SELECT p.session_id FROM points p LEFT JOIN upload_schedule s ON s.session_id=p.session_id WHERE p.terminal_error IS NULL AND COALESCE(s.due_at,0)<=CAST(? AS INTEGER) AND COALESCE(s.retry_at,0)<=CAST(? AS INTEGER) GROUP BY p.session_id ORDER BY COALESCE(s.last_attempt,0), MIN(p.captured_at) LIMIT 1",arrayOf(now.toString(),now.toString())).use {if(it.moveToFirst()) it.getString(0) else null}
    fun generation(session: String): Long = readableDatabase.rawQuery("SELECT generation FROM upload_schedule WHERE session_id=?",arrayOf(session)).use {if(it.moveToFirst()) it.getLong(0) else 0}
    fun succeeded(session: String, ticket: Long, now: Long) {
        val remaining=watermark(session)["pending"] ?: 0L
        writableDatabase.execSQL("UPDATE upload_schedule SET attempts=0, retry_at=0, reason=CASE WHEN generation != ? THEN reason WHEN ? > 0 THEN 'backlog' ELSE 'routine' END, last_attempt=?, due_at=CASE WHEN generation != ? THEN due_at WHEN ? > 0 THEN ? ELSE ? + CASE WHEN batched=1 THEN 900000 ELSE 0 END END WHERE session_id=?",arrayOf<Any>(ticket,remaining,now,ticket,remaining,now+1000,now,session))
    }
    fun defer(session: String, now: Long, retryAfter: Long = 0) {
        writableDatabase.execSQL("INSERT OR IGNORE INTO upload_schedule(session_id) VALUES (?)",arrayOf(session))
        val attempts=readableDatabase.rawQuery("SELECT attempts FROM upload_schedule WHERE session_id=?",arrayOf(session)).use {it.moveToFirst();it.getInt(0)}
        val delay=EvidenceTransportPolicy.backoff(attempts,Math.random()*.2,retryAfter)
        writableDatabase.execSQL("UPDATE upload_schedule SET attempts=attempts+1, reason='retry', retry_at=?, last_attempt=? WHERE session_id=?",arrayOf<Any>(now+delay,now,session))
    }
    fun recordAttempt(session: String, ticket: Long, now: Long): Map<String, Double> {
        val values=mutableMapOf<String,Double>()
        readableDatabase.rawQuery("SELECT business_at, reason FROM upload_schedule WHERE session_id=?",arrayOf(session)).use {
            if(it.moveToFirst()) {
                val metric=when(it.getString(1)) {"business" -> "businessUploadAttempts"; "retry" -> "retryUploadAttempts"; "backlog" -> "backlogUploadAttempts"; else -> "routineUploadAttempts"}
                values[metric]=1.0
                val requested=it.getLong(0)
                if(requested>0 && requested<=now) {
                    values["businessUploadStarts"]=1.0
                    values["businessUploadStartMs"]=(now-requested).toDouble()
                    values["businessUploadStartWithin1m"]=if(now-requested<=60_000) 1.0 else 0.0
                }
            }
        }
        writableDatabase.execSQL("UPDATE upload_schedule SET business_at=0 WHERE session_id=? AND generation=?",arrayOf<Any>(session,ticket))
        return values
    }
    fun nextWake(now: Long): Long? = readableDatabase.rawQuery("SELECT MIN(MAX(COALESCE(s.due_at,0),COALESCE(s.retry_at,0))) FROM points p LEFT JOIN upload_schedule s ON s.session_id=p.session_id WHERE p.terminal_error IS NULL",null).use {if(it.moveToFirst() && !it.isNull(0)) maxOf(1000,it.getLong(0)-now) else null}

    fun credentialSessions(tenant: String, user: String): List<String> = readableDatabase.rawQuery(
        "SELECT DISTINCT session_id FROM points WHERE tenant_id=? AND user_id=? AND terminal_error IN ('evidence_http_401','evidence_credential_unavailable') LIMIT 10",arrayOf(tenant,user)
    ).use { c -> buildList {while(c.moveToNext()) add(c.getString(0))} }

    fun recoverCredentials(session: String) {
        writableDatabase.execSQL("UPDATE points SET terminal_error = NULL WHERE session_id = ? AND terminal_error IN ('evidence_http_401', 'evidence_credential_unavailable')", arrayOf(session))
        val prefs=context.getSharedPreferences(NativeFieldTrackingService.PREFS,Context.MODE_PRIVATE)
        if(prefs.getString("error:$session",null) in listOf("evidence_http_401","evidence_credential_unavailable")) {
            prefs.edit().remove("error:$session").apply()
        }
    }
}
