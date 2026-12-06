package com.neusaat.avenza

import android.app.ActivityManager
import android.content.Context
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.StatFs
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

object DeviceProfilePlugin {
    private const val CHANNEL = "com.neusaat.avenza/device_profile"

    fun register(engine: FlutterEngine, context: Context) {
        MethodChannel(engine.dartExecutor.binaryMessenger, CHANNEL).setMethodCallHandler { call, result ->
            if (call.method != "getProfile") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            try {
                val activityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                val memoryInfo = ActivityManager.MemoryInfo()
                activityManager.getMemoryInfo(memoryInfo)
                val storage = StatFs(context.filesDir.absolutePath)
                val battery = context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
                val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
                result.success(
                    mapOf(
                        "totalRamBytes" to memoryInfo.totalMem,
                        "availableRamBytes" to memoryInfo.availMem,
                        "freeStorageBytes" to storage.availableBytes,
                        "cpuCores" to Runtime.getRuntime().availableProcessors(),
                        "batteryPercent" to battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY),
                        "thermalStatus" to if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) power.currentThermalStatus else 0,
                    ),
                )
            } catch (error: Throwable) {
                result.error("PROFILE_FAILED", error.message, null)
            }
        }
    }
}
