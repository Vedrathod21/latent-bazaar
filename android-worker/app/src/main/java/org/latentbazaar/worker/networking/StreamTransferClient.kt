package org.latentbazaar.worker.networking

import android.util.Base64
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest

/**
 * Length-prefixed TCP frame client (/latentbazaar/transfer/1.0.0) with HTTP /stream fallback.
 */
class StreamTransferClient(private val httpClient: OkHttpClient) {
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    fun fetchTcpFrame(addr: String, cid: String, timeoutMs: Int = 5000): ByteArray? {
        val lastColon = addr.lastIndexOf(':')
        if (lastColon <= 0) return null
        val host = addr.substring(0, lastColon)
        val port = addr.substring(lastColon + 1).toIntOrNull() ?: return null
        return try {
            Socket().use { socket ->
                socket.connect(InetSocketAddress(host, port), timeoutMs)
                socket.soTimeout = timeoutMs
                val reqBytes = "GET $cid".toByteArray(Charsets.UTF_8)
                val out = DataOutputStream(socket.getOutputStream())
                out.writeInt(reqBytes.size)
                out.write(reqBytes)
                out.flush()

                val inp = DataInputStream(socket.getInputStream())
                val len = inp.readInt()
                if (len <= 0 || len > (16 shl 20)) return null
                val payload = ByteArray(len)
                inp.readFully(payload)
                payload
            }
        } catch (_: Exception) {
            null
        }
    }

    fun fetchHttpBlob(coordUrl: String, cid: String): ByteArray? {
        val req = Request.Builder().url("$coordUrl/stream/get?cid=$cid").get().build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            val raw = resp.body?.string().orEmpty()
            if (raw.isEmpty()) return null
            val b64 = JSONObject(raw).optString("data_base64", "")
            return if (b64.isNotEmpty()) Base64.decode(b64, Base64.DEFAULT) else null
        }
    }

    fun putBlob(coordUrl: String, data: ByteArray): String? {
        val digest = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        val cid = "bafy-${digest.substring(0, 24)}"
        val payload = JSONObject().apply {
            put("cid", cid)
            put("data_base64", Base64.encodeToString(data, Base64.NO_WRAP))
        }
        val req = Request.Builder()
            .url("$coordUrl/stream/put")
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()
        httpClient.newCall(req).execute().use { resp ->
            return if (resp.isSuccessful) cid else null
        }
    }
}
