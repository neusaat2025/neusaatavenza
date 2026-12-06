package com.neusaat.avenza

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import java.io.File
import android.provider.Settings
import android.telephony.TelephonyManager
import android.telephony.CellInfoGsm
import android.telephony.CellInfoLte
import android.telephony.CellInfoWcdma
import androidx.core.content.ContextCompat
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * Native helpers used by Dart `LocationIntegrityService` to gather signals that
 * Flutter plugins cannot observe directly (developer options, fake-location
 * package presence, MCC, cell tower id).
 *
 * Channel: `pharmarep/location_integrity`
 * Methods:
 *   - isDevModeEnabled()  -> Bool
 *   - isPackageInstalled(pkg: String) -> Bool
 *   - isVpnActive() -> Bool
 *   - getNetworkCountryCode() -> String?  (ISO 3166-1 alpha-2, lowercase)
 *   - getCellLocation() -> Map<String, Any?>? { mcc, mnc, cellId, lac }
 */
object LocationIntegrityPlugin {
    private const val CHANNEL = "pharmarep/location_integrity"

    // Well-known mock-location apps. Used by the Dart layer as a soft signal;
    // detection here is purely "is it installed", not "is it active".
    private val MOCK_PACKAGES = listOf(
        "com.lexa.fakegps",
        "com.incorporateapps.fakegps.fre",
        "com.blogspot.newapphorizons.fakegps",
        "com.gsmartstudio.fakegps",
        "com.evezzon.fakegps",
        "com.theappninjas.fakegpsjoystick",
        "com.fakegps.mock",
        "ru.gavrikov.mocklocations"
    )

    fun register(engine: FlutterEngine, context: Context) {
        val channel = MethodChannel(engine.dartExecutor.binaryMessenger, CHANNEL)
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "isDevModeEnabled" -> result.success(isDevModeEnabled(context))
                "isPackageInstalled" -> {
                    val pkg = call.argument<String>("package")
                    if (pkg.isNullOrBlank()) {
                        result.success(false)
                    } else {
                        result.success(isPackageInstalled(context, pkg))
                    }
                }
                "anyMockPackageInstalled" ->
                    result.success(MOCK_PACKAGES.any { isPackageInstalled(context, it) })
                "isVpnActive" -> result.success(isVpnActive(context))
                "isProbablyEmulator" -> result.success(isProbablyEmulator())
                "isProbablyRooted" -> result.success(isProbablyRooted())
                "getNetworkCountryCode" -> result.success(getNetworkCountryCode(context))
                "getCellLocation" -> result.success(getCellLocation(context))
                else -> result.notImplemented()
            }
        }
    }

    private fun isDevModeEnabled(context: Context): Boolean = try {
        Settings.Global.getInt(
            context.contentResolver,
            Settings.Global.DEVELOPMENT_SETTINGS_ENABLED,
            0
        ) == 1
    } catch (_: Throwable) {
        false
    }

    private fun isPackageInstalled(context: Context, pkg: String): Boolean = try {
        context.packageManager.getPackageInfo(pkg, 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    } catch (_: Throwable) {
        false
    }

    private fun getNetworkCountryCode(context: Context): String? = try {
        val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
        tm?.networkCountryIso?.lowercase()?.ifBlank { null }
    } catch (_: Throwable) {
        null
    }

    /**
     * Checks the active Android network, rather than guessing from interface
     * names. TRANSPORT_VPN covers user VPN apps (including Turbo VPN), always-on
     * VPN, and work-profile VPN connections.
     */
    private fun isVpnActive(context: Context): Boolean = try {
        val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        val network = manager.activeNetwork ?: return false
        manager.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
    } catch (_: Throwable) {
        false
    }

    private fun isProbablyEmulator(): Boolean =
        Build.FINGERPRINT.startsWith("generic") ||
        Build.FINGERPRINT.contains("emulator", ignoreCase = true) ||
        Build.MODEL.contains("Emulator", ignoreCase = true) ||
        Build.MODEL.contains("Android SDK built for", ignoreCase = true) ||
        Build.MANUFACTURER.contains("Genymotion", ignoreCase = true) ||
        Build.PRODUCT.contains("sdk", ignoreCase = true)

    private fun isProbablyRooted(): Boolean = try {
        Build.TAGS?.contains("test-keys") == true || listOf(
            "/system/app/Superuser.apk", "/system/xbin/su", "/system/bin/su",
            "/sbin/su", "/su/bin/su", "/data/local/xbin/su"
        ).any { File(it).exists() }
    } catch (_: Throwable) {
        false
    }

    private fun getCellLocation(context: Context): Map<String, Any?>? {
        val hasPerm = ContextCompat.checkSelfPermission(
            context, Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasPerm) return null
        return try {
            val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
                ?: return null
            @Suppress("MissingPermission")
            val info = tm.allCellInfo?.firstOrNull() ?: return null
            when (info) {
                is CellInfoGsm -> {
                    val id = info.cellIdentity
                    mapOf(
                        "type" to "gsm",
                        "mcc" to id.mccString,
                        "mnc" to id.mncString,
                        "cellId" to id.cid,
                        "lac" to id.lac
                    )
                }
                is CellInfoLte -> {
                    val id = info.cellIdentity
                    mapOf(
                        "type" to "lte",
                        "mcc" to id.mccString,
                        "mnc" to id.mncString,
                        "cellId" to id.ci,
                        "lac" to id.tac
                    )
                }
                is CellInfoWcdma -> {
                    val id = info.cellIdentity
                    mapOf(
                        "type" to "wcdma",
                        "mcc" to id.mccString,
                        "mnc" to id.mncString,
                        "cellId" to id.cid,
                        "lac" to id.lac
                    )
                }
                else -> null
            }
        } catch (_: SecurityException) {
            null
        } catch (_: Throwable) {
            null
        }
    }
}
