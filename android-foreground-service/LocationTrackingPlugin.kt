package app.packride.tracker

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

@CapacitorPlugin(
    name = "PackRideLocation",
    permissions = [
        Permission(
            alias = "location",
            strings = [
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ]
        ),
        Permission(
            alias = "backgroundLocation",
            strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]
        ),
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS]
        )
    ]
)
class LocationTrackingPlugin : Plugin() {

    private var pendingStartCall: PluginCall? = null

    @PluginMethod
    fun startTracking(call: PluginCall) {
        if (!hasFineLocation()) {
            pendingStartCall = call
            requestPermissionForAlias("location", call, "onLocationPermissionResult")
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasNotificationPermission()) {
            pendingStartCall = call
            requestPermissionForAlias("notifications", call, "onNotificationPermissionResult")
            return
        }
        launchService(call)
    }

    @PermissionCallback
    private fun onLocationPermissionResult(call: PluginCall) {
        if (!hasFineLocation()) {
            call.reject("Location permission is required for live GPS tracking.")
            pendingStartCall = null
            return
        }
        // On Android 10+, request "Allow all the time" for true locked-screen tracking
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !hasBackgroundLocation()) {
            requestPermissionForAlias("backgroundLocation", call, "onBackgroundResult")
            return
        }
        launchService(call)
    }

    @PermissionCallback
    private fun onNotificationPermissionResult(call: PluginCall) {
        // Proceed even if user declines notifications (service still runs foreground type=location)
        launchService(call)
    }

    @PermissionCallback
    private fun onBackgroundResult(call: PluginCall) {
        // Start foreground tracking regardless; foreground service still works with while-in-use permission
        launchService(call)
    }

    private fun launchService(call: PluginCall) {
        val intent = Intent(context, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_START
            putExtra(LocationForegroundService.EXTRA_TRIP_ID, call.getString("tripId") ?: "")
            putExtra(LocationForegroundService.EXTRA_TRIP_NAME, call.getString("tripName") ?: "Active Trip")
            putExtra(LocationForegroundService.EXTRA_TRIP_CODE, call.getString("tripCode") ?: "")
            putExtra(LocationForegroundService.EXTRA_PARTICIPANT_ID, call.getString("participantId") ?: "")
            putExtra(LocationForegroundService.EXTRA_API_BASE_URL, call.getString("apiBaseUrl") ?: "")
            putExtra(LocationForegroundService.EXTRA_AUTH_TOKEN, call.getString("authToken") ?: "")
            putExtra(LocationForegroundService.EXTRA_MODE, call.getString("mode") ?: "accurate")
        }
        ContextCompat.startForegroundService(context, intent)
        pendingStartCall = null
        call.resolve(JSObject().put("started", true))
    }

    @PluginMethod
    fun stopTracking(call: PluginCall) {
        val intent = Intent(context, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_STOP
        }
        context.startService(intent)
        call.resolve(JSObject().put("stopped", true))
    }

    @PluginMethod
    fun updateMode(call: PluginCall) {
        val mode = call.getString("mode") ?: "accurate"
        val intent = Intent(context, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_UPDATE_MODE
            putExtra(LocationForegroundService.EXTRA_MODE, mode)
        }
        context.startService(intent)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val res = JSObject().apply {
            put("running", LocationForegroundService.isRunning)
            put("permissionGranted", hasFineLocation())
            put("backgroundPermissionGranted", hasBackgroundLocation())
            put("batteryOptimizationIgnored", isBatteryOptimizationIgnored())
            put("lastTimestamp", LocationForegroundService.lastFixTimestamp)
        }
        call.resolve(res)
    }

    @PluginMethod
    fun requestBatteryExemption(call: PluginCall) {
        if (isBatteryOptimizationIgnored()) {
            call.resolve(JSObject().put("requested", false))
            return
        }
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:${context.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        call.resolve(JSObject().put("requested", true))
    }

    private fun hasFineLocation(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    private fun hasBackgroundLocation(): Boolean =
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) true
        else ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    private fun hasNotificationPermission(): Boolean =
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) true
        else ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    private fun isBatteryOptimizationIgnored(): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }
}
