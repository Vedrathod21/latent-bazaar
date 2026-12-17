package org.latentbazaar.worker

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import org.latentbazaar.worker.networking.StreamTransferClient
import org.latentbazaar.worker.onnx.OnnxMobileRunner
import java.util.concurrent.TimeUnit

class ComputeForegroundService : Service() {
    companion object {
        const val ACTION_STATUS = "org.latentbazaar.worker.STATUS"
        const val EXTRA_COORD_URL = "coord_url"
        const val EXTRA_NODE_ID = "node_id"
        private const val CHANNEL_ID = "latent_bazaar_worker"
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()
    private val streamClient = StreamTransferClient(client)
    private lateinit var onnxRunner: OnnxMobileRunner

    override fun onCreate() {
        super.onCreate()
        onnxRunner = OnnxMobileRunner(applicationContext)
        onnxRunner.loadModel()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val coordUrl = (intent?.getStringExtra(EXTRA_COORD_URL) ?: "http://127.0.0.1:3000").trimEnd('/')
        val nodeId = intent?.getStringExtra(EXTRA_NODE_ID) ?: "android-01"
        startForeground(101, buildNotification("Connected to $coordUrl as $nodeId"))

        scope.launch {
            registerNode(coordUrl, nodeId)
            while (isActive) {
                try {
                    val battery = readBatteryPct()
                    val thermal = readThermalState()
                    if (battery < 15 || thermal == "critical" || thermal == "serious") {
                        emitStatus("Paused safety guard (battery=$battery%, thermal=$thermal)")
                        delay(5000)
                        continue
                    }
                    val task = claimTask(coordUrl, nodeId, battery, thermal)
                    if (task != null) {
                        processAndComplete(coordUrl, nodeId, task, battery, thermal)
                    } else {
                        delay(2000)
                    }
                } catch (e: Exception) {
                    emitStatus("Worker error: ${e.message}")
                    delay(4000)
                }
            }
        }
        return START_STICKY
    }

    private fun registerNode(coordUrl: String, nodeId: String) {
        val body = JSONObject().apply {
            put("node_id", nodeId)
            put("device", "${Build.MANUFACTURER}-${Build.MODEL}")
            put("battery_pct", readBatteryPct())
            put("thermal_state", readThermalState())
            put("peer_id", "peer-$nodeId")
            put("capabilities", JSONArray(listOf("cpu", "tiny_conv", "seeded_hash", "grayscale_pixel", "onnx_mobile")))
        }
        postJson("$coordUrl/nodes/register", body)
        emitStatus("Registered $nodeId at $coordUrl")
    }

    private fun claimTask(coordUrl: String, nodeId: String, battery: Int, thermal: String): JSONObject? {
        val body = JSONObject().apply {
            put("node_id", nodeId)
            put("battery_pct", battery)
            put("thermal_state", thermal)
        }
        val resp = postJson("$coordUrl/tasks/claim", body)
        return resp.optJSONObject("task")
    }

    private fun processAndComplete(
        coordUrl: String,
        nodeId: String,
        task: JSONObject,
        battery: Int,
        thermal: String
    ) {
        val taskId = task.getString("task_id")
        val imgB64 = task.optString("image_base64", "")
        val inputCid = task.optString("input_cid", "")
        val imgBytes = when {
            imgB64.isNotEmpty() -> Base64.decode(imgB64, Base64.DEFAULT)
            inputCid.isNotEmpty() -> streamClient.fetchHttpBlob(coordUrl, inputCid) ?: ByteArray(0)
            else -> ByteArray(0)
        }
        val workload = task.optString("workload", "tiny_conv")
        val outBytes = if (workload == "grayscale_pixel") {
            TinyConvRunner.runGrayscalePixel(imgBytes)
        } else {
            val copy = imgBytes.copyOf()
            if (copy.size > 20) {
                copy[10] = ((copy[10].toInt() + 1) and 0xFF).toByte()
                copy[15] = ((copy[15].toInt() + 2) and 0xFF).toByte()
            }
            copy
        }
        val outCid = streamClient.putBlob(coordUrl, outBytes)
        val outB64 = Base64.encodeToString(outBytes, Base64.NO_WRAP)
        val outSha = TinyConvRunner.sha256Hex(outBytes)
        val seed = task.optString("seed", "")

        val resultHash = when (workload) {
            "seeded_hash" -> TinyConvRunner.runSeededHash(imgBytes, seed)
            "grayscale_pixel" -> TinyConvRunner.runSeededHash(outBytes, seed)
            "onnx_mobile" -> onnxRunner.runInferenceHash(imgBytes) ?: TinyConvRunner.combineSeededTiny(imgBytes, seed)
            else -> TinyConvRunner.combineSeededTiny(imgBytes, seed)
        }

        val completeBody = JSONObject().apply {
            put("node_id", nodeId)
            if (outCid != null) {
                put("output_cid", outCid)
            } else {
                put("output_base64", outB64)
            }
            put("output_sha256", outSha)
            put("result_hash", resultHash)
            put("battery_pct", battery)
            put("thermal_state", thermal)
        }
        val res = postJson("$coordUrl/tasks/$taskId/complete", completeBody)
        val earned = res.optDouble("credits_earned", 0.0)
        val balance = res.optDouble("node_balance", 0.0)
        emitStatus("Completed $taskId (+$earned cr · balance=$balance cr)")
    }

    private fun postJson(url: String, payload: JSONObject): JSONObject {
        val req = Request.Builder()
            .url(url)
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()
        client.newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            return if (raw.isNotEmpty()) JSONObject(raw) else JSONObject()
        }
    }

    private fun readBatteryPct(): Int {
        val bm = getSystemService(BATTERY_SERVICE) as BatteryManager
        val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        return if (pct in 0..100) pct else 85
    }

    private fun readThermalState(): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = getSystemService(POWER_SERVICE) as PowerManager
            return when (pm.currentThermalStatus) {
                PowerManager.THERMAL_STATUS_NONE, PowerManager.THERMAL_STATUS_LIGHT -> "nominal"
                PowerManager.THERMAL_STATUS_MODERATE -> "fair"
                PowerManager.THERMAL_STATUS_SEVERE -> "serious"
                else -> "critical"
            }
        }
        return "nominal"
    }

    private fun emitStatus(msg: String) {
        sendBroadcast(Intent(ACTION_STATUS).putExtra("message", msg))
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Latent Bazaar Compute", NotificationManager.IMPORTANCE_LOW)
            )
        }
    }

    private fun buildNotification(text: String): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder.setContentTitle("Latent Bazaar Worker")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .build()
    }

    override fun onDestroy() {
        scope.cancel()
        onnxRunner.close()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
