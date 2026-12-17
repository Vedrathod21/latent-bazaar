package org.latentbazaar.worker

import android.app.*
import android.content.Context
import android.content.Intent
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Latent Bazaar v0.2 — Foreground Compute Service
 * Cloud Dynasty
 *
 * Runs as a foreground service so Android does not kill the worker.
 * Reports battery % and thermal state on every claim/complete.
 * Refuses work when battery < 15% or thermal is serious/critical.
 */
class ComputeForegroundService : Service() {

    companion object {
        private const val TAG = "LatentBazaarFG"
        private const val CHANNEL_ID = "latent_bazaar_compute"
        private const val NOTIF_ID = 42
        // Change to coordinator LAN IP for real devices
        const val COORDINATOR = "http://192.168.1.10:8080"
        const val NODE_ID = "phone-01"
    }

    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private var running = false
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LatentBazaar::ComputeLock")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notif = buildNotification("Latent Bazaar Worker", "Waiting for tasks…")
        startForeground(NOTIF_ID, notif)
        if (!running) {
            running = true
            wakeLock?.acquire(10 * 60 * 1000L) // 10 min max chunks
            scope.launch { workerLoop() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        scope.cancel()
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    private suspend fun workerLoop() {
        registerNode()
        while (running) {
            val (battery, thermal) = readDeviceState()
            updateNotification("Battery $battery% · Thermal $thermal")

            if (battery < 15 || thermal == "serious" || thermal == "critical") {
                Log.w(TAG, "Skipping claim — battery=$battery thermal=$thermal")
                delay(30_000)
                continue
            }

            val claimed = claimTask(battery, thermal)
            if (claimed != null) {
                processAndSubmit(claimed, battery, thermal)
            } else {
                delay(3000)
            }
        }
    }

    private fun readDeviceState(): Pair<Int, String> {
        val bm = getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        // Thermal: use PowerManager if available (API 29+), else nominal
        val thermal = try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            when (pm.currentThermalStatus) {
                PowerManager.THERMAL_STATUS_NONE,
                PowerManager.THERMAL_STATUS_LIGHT -> "nominal"
                PowerManager.THERMAL_STATUS_MODERATE -> "fair"
                PowerManager.THERMAL_STATUS_SEVERE -> "serious"
                PowerManager.THERMAL_STATUS_CRITICAL,
                PowerManager.THERMAL_STATUS_EMERGENCY,
                PowerManager.THERMAL_STATUS_SHUTDOWN -> "critical"
                else -> "nominal"
            }
        } catch (e: Exception) {
            "nominal"
        }
        return pct to thermal
    }

    private fun registerNode() {
        val (battery, thermal) = readDeviceState()
        val body = JSONObject().apply {
            put("node_id", NODE_ID)
            put("device", "Android")
            put("battery_pct", battery)
            put("thermal_state", thermal)
        }
        val res = httpPost("/nodes/register", body)
        Log.i(TAG, "Register: $res")
    }

    private fun claimTask(battery: Int, thermal: String): JSONObject? {
        val body = JSONObject().apply {
            put("node_id", NODE_ID)
            put("battery_pct", battery)
            put("thermal_state", thermal)
        }
        val res = httpPost("/tasks/claim", body) ?: return null
        return res.optJSONObject("task")
    }

    private fun processAndSubmit(task: JSONObject, battery: Int, thermal: String) {
        val taskId = task.getString("task_id")
        val imageB64 = task.getString("image_base64")
        Log.i(TAG, "Processing $taskId")
        try {
            val inputBytes = Base64.decode(imageB64, Base64.DEFAULT)
            val outputBytes = simpleProcess(inputBytes)
            val outputB64 = Base64.encodeToString(outputBytes, Base64.NO_WRAP)
            val sha = sha256Hex(outputBytes)
            val body = JSONObject().apply {
                put("node_id", NODE_ID)
                put("output_base64", outputB64)
                put("output_sha256", sha)
                put("battery_pct", battery)
                put("thermal_state", thermal)
            }
            val res = httpPost("/tasks/$taskId/complete", body)
            Log.i(TAG, "Complete: $res")
        } catch (e: Exception) {
            Log.e(TAG, "Process failed", e)
        }
    }

    private fun simpleProcess(input: ByteArray): ByteArray {
        val out = input.copyOf()
        if (out.size > 20) {
            out[10] = ((out[10].toInt() + 1) % 256).toByte()
            out[15] = ((out[15].toInt() + 2) % 256).toByte()
        }
        return out
    }

    private fun sha256Hex(data: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(data)
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun httpPost(path: String, body: JSONObject): JSONObject? {
        return try {
            val url = URL(COORDINATOR + path)
            val conn = url.openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.setRequestProperty("Content-Type", "application/json")
            conn.doOutput = true
            conn.connectTimeout = 8000
            conn.readTimeout = 30000
            OutputStreamWriter(conn.outputStream).use { it.write(body.toString()) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = BufferedReader(InputStreamReader(stream)).readText()
            JSONObject(text)
        } catch (e: Exception) {
            Log.e(TAG, "HTTP error $path", e)
            null
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Latent Bazaar Compute",
                NotificationManager.IMPORTANCE_LOW
            ).apply { description = "Background cinematic compute contribution" }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(title: String, text: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_upload)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIF_ID, buildNotification("Latent Bazaar Worker", text))
    }
}
