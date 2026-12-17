package org.latentbazaar.worker

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

/**
 * Latent Bazaar v0.2 — Entry Activity
 * Starts the ComputeForegroundService and finishes.
 * Cloud Dynasty
 */
class MainActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Log.i("LatentBazaar", "Starting ComputeForegroundService — Cloud Dynasty v0.2")
        val intent = Intent(this, ComputeForegroundService::class.java)
        ContextCompat.startForegroundService(this, intent)
        // Optional: show a simple status UI later
        finish()
    }
}
