package com.neusaat.avenza

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * What keeps a field day's route recording when Android would rather it didn't.
 *
 *  - `setKeepAlive`: while a field day is recording, swiping the app away must
 *    not end it. [MainActivity] reads [keepAlive] to keep the Flutter engine —
 *    and so the tracker — running after its screen is gone; the location
 *    foreground service keeps the process alive.
 *  - Battery optimisation: phone makers' battery managers freeze apps that are
 *    not exempt, which is the most common reason a rep's trail goes silent.
 *  - Auto-start: Xiaomi, Oppo, Vivo, Realme and others have their own switch on
 *    top of Android's, reachable only through vendor screens.
 */
object TrackingReliabilityPlugin {
    private const val CHANNEL = "com.neusaat.avenza/tracking_reliability"

    @Volatile
    var keepAlive: Boolean = false
        private set
    @Volatile private var channel: MethodChannel? = null

    fun emitNativeLocation(row: Map<String, Any?>) {
        channel?.invokeMethod("nativeLocation", row)
    }

    fun register(engine: FlutterEngine, context: Context) {
        val methodChannel = MethodChannel(engine.dartExecutor.binaryMessenger, CHANNEL)
        channel = methodChannel
        methodChannel.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "setKeepAlive" -> {
                        keepAlive = call.argument<Boolean>("active") == true
                        result.success(null)
                    }
                    "isIgnoringBatteryOptimizations" -> result.success(isIgnoring(context))
                    "requestIgnoreBatteryOptimizations" -> result.success(requestIgnore(context))
                    "openAutoStartSettings" -> result.success(openAutoStart(context))
                    "manufacturer" -> result.success(Build.MANUFACTURER.lowercase())
                    "isBackgroundRestricted" -> {
                        val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                        result.success(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && manager.isBackgroundRestricted)
                    }
                    "startNativeTracking" -> {
                        val intent = Intent(context, NativeFieldTrackingService::class.java)
                            .setAction(NativeFieldTrackingService.ACTION_START)
                            .putExtra(NativeFieldTrackingService.EXTRA_SESSION, call.argument<String>("sessionId"))
                            .putExtra(NativeFieldTrackingService.EXTRA_SEGMENT, call.argument<String>("segmentId"))
                            .putExtra(NativeFieldTrackingService.EXTRA_TENANT, call.argument<String>("tenantId"))
                            .putExtra(NativeFieldTrackingService.EXTRA_USER, call.argument<String>("userId"))
                            .putExtra(NativeFieldTrackingService.EXTRA_SEQUENCE, call.argument<Int>("initialSequence") ?: 0)
                            .putExtra(NativeFieldTrackingService.EXTRA_API_BASE, call.argument<String>("apiBaseUrl"))
                            .putExtra(NativeFieldTrackingService.EXTRA_TOKEN, call.argument<String>("evidenceToken"))
                            .putExtra("batched_transport", call.argument<Boolean>("batchedTransport") == true)
                            .putExtra("stationary_pilot", call.argument<Boolean>("stationaryPilot") == true)
                            .putExtra("segment_started", call.argument<Number>("segmentStartedAt")?.toLong() ?: 0L)
                            .putExtra("adaptive_capture", call.argument<Boolean>("adaptiveCapture") == true)
                            .putExtra("moving_seconds", call.argument<Int>("movingIntervalSeconds") ?: 30)
                            .putExtra("stationary_seconds", call.argument<Int>("stationaryIntervalSeconds") ?: 120)
                            .putExtra("upload_seconds", call.argument<Int>("nativeUploadIntervalSeconds") ?: 120)
                        ContextCompat.startForegroundService(context, intent)
                        result.success(true)
                    }
                    "stopNativeTracking" -> {
                        context.startService(Intent(context, NativeFieldTrackingService::class.java).setAction(NativeFieldTrackingService.ACTION_STOP))
                        result.success(true)
                    }
                    "pendingNativePoints" -> {
                        val limit = call.argument<Int>("limit") ?: 500
                        result.success(NativeEvidenceStore(context).use { it.pending(limit) })
                    }
                    "uploadNativeEvidence" -> {
                        val tenant=call.argument<String>("tenantId")
                        val user=call.argument<String>("userId")
                        if(call.argument<Boolean>("businessEvent") == true && tenant != null && user != null) {
                            NativeEvidenceStore(context).use { it.requestBusiness(tenant,user,System.currentTimeMillis()) }
                        }
                        NativeEvidenceUploadWorker.enqueue(context)
                        result.success(null)
                    }
                    "refreshEvidenceCredential" -> {
                        val session = call.argument<String>("sessionId") ?: error("Missing session")
                        val token = call.argument<String>("token") ?: error("Missing credential")
                        val prefs = context.getSharedPreferences(NativeFieldTrackingService.PREFS, Context.MODE_PRIVATE)
                        if (prefs.getString("token:$session", null) != token) {
                            NativeEvidenceStore(context).use { it.recoverCredentials(session) }
                        }
                        prefs.edit().putString("token:$session", token)
                            .putString("base:$session", call.argument<String>("apiBaseUrl")).apply()
                        NativeEvidenceUploadWorker.enqueue(context)
                        result.success(null)
                    }
                    "evidenceCredentialSessions" -> {
                        result.success(NativeEvidenceStore(context).use { it.credentialSessions(call.argument<String>("tenantId") ?: "", call.argument<String>("userId") ?: "") })
                    }
                    "nativeEvidenceHealth" -> {
                        result.success(NativeEvidenceStore(context).use {
                            it.health(call.argument<String>("tenantId") ?: "", call.argument<String>("userId") ?: "")
                        })
                    }
                    "ackNativePoints" -> {
                        val ids = call.argument<List<String>>("ids") ?: emptyList()
                        NativeEvidenceStore(context).use { it.delete(ids) }
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            } catch (error: Throwable) {
                result.error("RELIABILITY_FAILED", error.message, null)
            }
        }
    }

    private fun isIgnoring(context: Context): Boolean {
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        return power.isIgnoringBatteryOptimizations(context.packageName)
    }

    @SuppressLint("BatteryLife") // A field-force tracker is a documented exemption case.
    private fun requestIgnore(context: Context): Boolean {
        if (isIgnoring(context)) return true
        val direct = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
            .setData(Uri.parse("package:${context.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (start(context, direct)) return true
        // Some vendors remove the direct dialog; the list screen still works.
        return start(context, Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Vendor auto-start screens, most common first. False when none exists. */
    private fun openAutoStart(context: Context): Boolean {
        val candidates = listOf(
            ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
            ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
            ComponentName("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"),
            ComponentName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"),
            ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
            ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"),
            ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
            ComponentName("com.oneplus.security", "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity"),
            ComponentName("com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"),
        )
        for (component in candidates) {
            if (start(context, Intent().setComponent(component).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))) return true
        }
        // Fall back to the app's own settings page, where most vendors put the switch too.
        return start(
            context,
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                .setData(Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    private fun start(context: Context, intent: Intent): Boolean = try {
        context.startActivity(intent)
        true
    } catch (_: Throwable) {
        false
    }
}
