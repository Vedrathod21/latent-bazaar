package org.latentbazaar.worker

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import kotlin.math.floor
import kotlin.math.sqrt

/**
 * Byte-compatible Kotlin port of src/workload.ts (runTinyConv, combineSeededTiny, runSeededHash).
 */
object TinyConvRunner {
    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun hexToBytes(hex: String): ByteArray {
        val clean = hex.trim()
        if (clean.isEmpty()) return ByteArray(0)
        return ByteArray(clean.length / 2) { i ->
            clean.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    fun runSeededHash(image: ByteArray, seedHex: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        md.update(image)
        md.update(hexToBytes(seedHex))
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    fun runGrayscalePixel(image: ByteArray): ByteArray {
        val out = ByteArray(image.size)
        var i = 0
        while (i + 2 < image.size) {
            val r = image[i].toInt() and 0xFF
            val g = image[i + 1].toInt() and 0xFF
            val b = image[i + 2].toInt() and 0xFF
            val lum = kotlin.math.round(0.299 * r + 0.587 * g + 0.114 * b).toInt().toByte()
            out[i] = lum
            out[i + 1] = lum
            out[i + 2] = lum
            i += 3
        }
        while (i < image.size) {
            out[i] = image[i]
            i++
        }
        return out
    }

    fun runTinyConv(image: ByteArray): String {
        if (image.isEmpty()) {
            return sha256Hex("empty".toByteArray(Charsets.UTF_8))
        }
        var w = floor(sqrt(image.size.toDouble())).toInt()
        if (w < 8) w = 8
        var h = image.size / w
        if (h < 1) h = 1

        val kernel = doubleArrayOf(-1.0, 0.0, 1.0)
        val channels = 8
        val features = DoubleArray(channels)

        for (c in 0 until channels) {
            var sum = 0.0
            var count = 0
            val offset = c * 3
            for (y in 1 until h - 1) {
                for (x in 1 until w - 1) {
                    val idx = y * w + x
                    if (idx + 1 >= image.size) break
                    var acc = 0.0
                    for (k in -1..1) {
                        val pi = idx + k
                        if (pi < 0 || pi >= image.size) continue
                        val sample = (image[(pi + offset) % image.size].toInt() and 0xFF).toDouble()
                        acc += sample * kernel[k + 1]
                    }
                    if (acc < 0.0) acc = 0.0
                    sum += acc
                    count++
                }
            }
            if (count > 0) {
                features[c] = sum / count.toDouble()
            }
        }

        val buf = ByteBuffer.allocate(channels * 8).order(ByteOrder.LITTLE_ENDIAN)
        for (f in features) {
            buf.putDouble(f)
        }
        return sha256Hex(buf.array())
    }

    fun combineSeededTiny(image: ByteArray, seedHex: String): String {
        val featureHash = runTinyConv(image)
        val md = MessageDigest.getInstance("SHA-256")
        md.update(featureHash.toByteArray(Charsets.UTF_8))
        md.update(hexToBytes(seedHex))
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}
