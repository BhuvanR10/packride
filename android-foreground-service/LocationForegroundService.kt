package app.packride.tracker

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * True continuous background GPS tracking using Android Foreground Location Service.
 *
 * Guarantees:
 * - Continues receiving & uploading live GPS updates when the user switches apps,
 *   locks the phone, or turns off the screen.
 * - Independent of WebView JavaScript lifecycle (direct native HTTPS POST).
 * - Persistent notification keeps the user clearly informed that tracking is active,
 *   with an immediate Stop action button.
 * - Stops itself automatically if the Host ends & purges the trip (HTTP 403/404/410).
 * - Does NOT fabricate or emit fake locations when the phone is powered off.
 */
class LocationForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "packride_live_location"
        const val NOTIFICATION_ID = 4201

        const val ACTION_START = "app.packride.tracker.START_TRACKING"
        const val ACTION_STOP = "app.packride.tracker.STOP_TRACKING"
        const val ACTION_UPDATE_MODE = "app.packride.tracker.UPDATE_MODE"

        const val EXTRA_TRIP_ID = "trip_id"
        const val EXTRA_TRIP_NAME = "trip_name"
        const val EXTRA_TRIP_CODE = "trip_code"
        const val EXTRA_PARTICIPANT_ID = "participant_id"
        const val EXTRA_API_BASE_URL = "api_base_url"
        const val EXTRA_AUTH_TOKEN = "auth_token"
        const val EXTRA_MODE = "mode"

        private const val PREFS_NAME = "packride_fg_prefs"
        @Volatile var isRunning: Boolean = false
        @Volatile var lastFixTimestamp: Long = 0L
    }

    private lateinit var fusedClient: FusedLocationProviderClient
    private var locationCallback: LocationCallback? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val uploadBusy = AtomicBoolean(false)

    @Volatile private var tripId: String = ""
    @Volatile private var tripName: String = "Active Trip"
    @Volatile private var tripCode: String = ""
    @Volatile private var participantId: String = ""
    @Volatile private var apiBaseUrl: String = ""
    @Volatile private var authToken: String = ""
    @Volatile private var trackingMode: String = "accurate"

    private var lastSentLocation: Location? = null
    private var lastSentAtMs: Long = 0L
    @Volatile private var pendingLocation: Location? = null

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                clearPersistedConfig()
                stopSelfCleanly()
                return START_NOT_STICKY
            }
            ACTION_UPDATE_MODE -> {
                trackingMode = intent.getStringExtra(EXTRA_MODE) ?: "accurate"
                persistConfig()
                restartLocationUpdates()
                return START_STICKY
            }
            ACTION_START -> {
                tripId = intent.getStringExtra(EXTRA_TRIP_ID) ?: ""
                tripName = intent.getStringExtra(EXTRA_TRIP_NAME) ?: "Active Trip"
                tripCode = intent.getStringExtra(EXTRA_TRIP_CODE) ?: ""
                participantId = intent.getStringExtra(EXTRA_PARTICIPANT_ID) ?: ""
                apiBaseUrl = (intent.getStringExtra(EXTRA_API_BASE_URL) ?: "").trimEnd('/')
                authToken = intent.getStringExtra(EXTRA_AUTH_TOKEN) ?: ""
                trackingMode = intent.getStringExtra(EXTRA_MODE) ?: "accurate"
                persistConfig()
            }
            null -> {
                // Service restarted by Android (START_STICKY) after memory reclamation
                restorePersistedConfig()
            }
        }

        if (tripId.isBlank() || participantId.isBlank() || apiBaseUrl.isBlank() || authToken.isBlank()) {
            stopSelfCleanly()
            return START_NOT_STICKY
        }

        val notification = buildNotification("Live GPS active · $tripName")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        acquireWakeLock()
        isRunning = true
        restartLocationUpdates()

        return START_STICKY
    }

    private fun buildLocationRequest(): LocationRequest {
        val isSaver = trackingMode == "saver"
        val intervalMs = if (isSaver) 15_000L else 4_000L
        val minIntervalMs = if (isSaver) 8_000L else 2_000L
        val minDistM = if (isSaver) 25f else 8f
        val priority = if (isSaver) Priority.PRIORITY_BALANCED_POWER_ACCURACY else Priority.PRIORITY_HIGH_ACCURACY

        return LocationRequest.Builder(priority, intervalMs)
            .setMinUpdateIntervalMillis(minIntervalMs)
            .setMinUpdateDistanceMeters(minDistM)
            .setWaitForAccurateLocation(false)
            .build()
    }

    private fun restartLocationUpdates() {
        locationCallback?.let { fusedClient.removeLocationUpdates(it) }

        val callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                val loc = result.lastLocation ?: return
                handleNewLocation(loc)
            }
        }
        locationCallback = callback

        try {
            fusedClient.requestLocationUpdates(
                buildLocationRequest(),
                callback,
                Looper.getMainLooper()
            )
        } catch (_: SecurityException) {
            stopSelfCleanly()
        }
    }

    private fun handleNewLocation(loc: Location) {
        // Filter wildly inaccurate fixes once we already have a baseline
        if (lastSentLocation != null && loc.hasAccuracy() && loc.accuracy > 200f) {
            return
        }

        val now = System.currentTimeMillis()
        val prev = lastSentLocation
        val isSaver = trackingMode == "saver"
        val minDistM = if (isSaver) 25f else 8f
        val minIntervalMs = if (isSaver) 15_000L else 4_000L
        val heartbeatMs = 30_000L

        if (prev != null) {
            val movedM = prev.distanceTo(loc)
            val dtMs = now - lastSentAtMs
            // Reject impossible teleport spikes (> 75 m/s ~ 270 km/h)
            if (dtMs > 0 && movedM / (dtMs / 1000f) > 75f) return

            // Skip redundant uploads when stationary, while still sending periodic heartbeat
            if (movedM < minDistM && dtMs < heartbeatMs && dtMs < minIntervalMs) {
                return
            }
        }

        lastFixTimestamp = now
        pendingLocation = loc
        flushPendingUpload()
    }

    private fun flushPendingUpload() {
        if (!uploadBusy.compareAndSet(false, true)) return
        ioExecutor.execute {
            try {
                while (true) {
                    val loc = pendingLocation ?: break
                    pendingLocation = null
                    val shouldStop = uploadLocation(loc)
                    if (shouldStop) {
                        clearPersistedConfig()
                        stopSelfCleanly()
                        break
                    }
                    lastSentLocation = loc
                    lastSentAtMs = System.currentTimeMillis()
                    updateNotificationText(
                        "Live GPS · ${String.format("%.4f, %.4f", loc.latitude, loc.longitude)}"
                    )
                }
            } finally {
                uploadBusy.set(false)
            }
        }
    }

    /**
     * Returns true if the server signaled that this trip has ended/purged or access was revoked.
     */
    private fun uploadLocation(loc: Location): Boolean {
        val endpoint = "$apiBaseUrl/api/trips/$tripId/location"
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 8000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $authToken")
            }

            val payload = JSONObject().apply {
                put("participant_id", participantId)
                put("latitude", loc.latitude)
                put("longitude", loc.longitude)
                if (loc.hasAccuracy()) put("accuracy", loc.accuracy.toDouble())
                if (loc.hasSpeed()) put("speed", loc.speed.toDouble())
                if (loc.hasBearing()) put("heading", loc.bearing.toDouble())
                put("source", "native-android")
            }

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(payload.toString())
                writer.flush()
            }

            val code = conn.responseCode
            // Trip ended & purged, or participant removed -> shut down service & clear notification
            if (code == 403 || code == 404 || code == 410) {
                return true
            }
            // If transient network/5xx error, retain latest fix to retry on next update
            if (code >= 500 && pendingLocation == null) {
                pendingLocation = loc
            }
            false
        } catch (_: Exception) {
            if (pendingLocation == null) {
                pendingLocation = loc
            }
            false
        } finally {
            conn?.disconnect()
        }
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PackRide::LocationWakeLock").apply {
            setReferenceCounted(false)
            // Renewed safely with 12-hour max ceiling so phone doesn't hang forever
            acquire(12 * 60 * 60 * 1000L)
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    private fun stopSelfCleanly() {
        isRunning = false
        locationCallback?.let { fusedClient.removeLocationUpdates(it) }
        locationCallback = null
        releaseWakeLock()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "PackRide Live Trip Tracking",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps your live bike location shared with your active trip while screen is locked."
                setShowBadge(false)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = packageManager.getLaunchIntentForPackage(packageName)
        val openPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val stopIntent = Intent(this, LocationForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("PackRide · $tripName${if (tripCode.isNotBlank()) " ($tripCode)" else ""}")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setContentIntent(openPending)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Sharing", stopPending)
            .build()
    }

    private fun updateNotificationText(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification(text))
    }

    private fun persistConfig() {
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putString(EXTRA_TRIP_ID, tripId)
            .putString(EXTRA_TRIP_NAME, tripName)
            .putString(EXTRA_TRIP_CODE, tripCode)
            .putString(EXTRA_PARTICIPANT_ID, participantId)
            .putString(EXTRA_API_BASE_URL, apiBaseUrl)
            .putString(EXTRA_AUTH_TOKEN, authToken)
            .putString(EXTRA_MODE, trackingMode)
            .apply()
    }

    private fun restorePersistedConfig() {
        val p = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        tripId = p.getString(EXTRA_TRIP_ID, "") ?: ""
        tripName = p.getString(EXTRA_TRIP_NAME, "Active Trip") ?: "Active Trip"
        tripCode = p.getString(EXTRA_TRIP_CODE, "") ?: ""
        participantId = p.getString(EXTRA_PARTICIPANT_ID, "") ?: ""
        apiBaseUrl = p.getString(EXTRA_API_BASE_URL, "") ?: ""
        authToken = p.getString(EXTRA_AUTH_TOKEN, "") ?: ""
        trackingMode = p.getString(EXTRA_MODE, "accurate") ?: "accurate"
    }

    private fun clearPersistedConfig() {
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
    }

    override fun onDestroy() {
        isRunning = false
        locationCallback?.let { fusedClient.removeLocationUpdates(it) }
        releaseWakeLock()
        ioExecutor.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
