package org.latentbazaar.worker.onnx

import android.content.Context
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.nio.FloatBuffer
import java.security.MessageDigest

/**
 * ONNX Runtime Mobile inference runner for assets/tiny_stem.onnx.
 * Falls back gracefully if the optional ONNX model asset is not bundled.
 */
class OnnxMobileRunner(private val context: Context) {
    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private var session: OrtSession? = null

    fun loadModel(assetName: String = "tiny_stem.onnx"): Boolean {
        return try {
            val bytes = context.assets.open(assetName).use { it.readBytes() }
            session = env.createSession(bytes)
            true
        } catch (_: Exception) {
            session = null
            false
        }
    }

    fun runInferenceHash(imageBytes: ByteArray): String? {
        val active = session ?: return null
        val inputSize = 3 * 32 * 32
        val floats = FloatArray(inputSize) { idx ->
            val b = imageBytes[idx % imageBytes.size.coerceAtLeast(1)].toInt() and 0xFF
            b / 255.0f
        }
        val shape = longArrayOf(1, 3, 32, 32)
        val tensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(floats), shape)
        tensor.use {
            val inputName = active.inputNames.first()
            active.run(mapOf(inputName to it)).use { outputs ->
                val rawOut = outputs[0].value
                val md = MessageDigest.getInstance("SHA-256")
                md.update(rawOut.toString().toByteArray(Charsets.UTF_8))
                return md.digest().joinToString("") { b -> "%02x".format(b) }
            }
        }
    }

    fun close() {
        session?.close()
        session = null
    }
}
