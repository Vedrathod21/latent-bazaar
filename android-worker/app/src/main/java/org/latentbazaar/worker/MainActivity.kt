package org.latentbazaar.worker

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    private lateinit var logView: TextView

    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val msg = intent?.getStringExtra("message") ?: return
            logView.append("\n$msg")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val coordInput = EditText(this).apply {
            hint = "Coordinator URL (e.g. http://192.168.1.50:3000)"
            setText("http://127.0.0.1:3000")
        }
        val nodeInput = EditText(this).apply {
            hint = "Node ID"
            setText("android-01")
        }
        val startBtn = Button(this).apply { text = "Start Compute Node" }
        val stopBtn = Button(this).apply { text = "Stop Compute Node" }
        logView = TextView(this).apply {
            text = "Latent Bazaar Android Worker v0.4.0\nConfigure Coordinator URL and start worker."
            setPadding(0, 24, 0, 0)
        }

        startBtn.setOnClickListener {
            val svc = Intent(this, ComputeForegroundService::class.java).apply {
                putExtra(ComputeForegroundService.EXTRA_COORD_URL, coordInput.text.toString())
                putExtra(ComputeForegroundService.EXTRA_NODE_ID, nodeInput.text.toString())
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svc)
            } else {
                startService(svc)
            }
        }
        stopBtn.setOnClickListener {
            stopService(Intent(this, ComputeForegroundService::class.java))
            logView.append("\nWorker stopped.")
        }

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 48, 48, 48)
            addView(coordInput)
            addView(nodeInput)
            addView(startBtn)
            addView(stopBtn)
            addView(logView)
        }
        setContentView(layout)
    }

    override fun onResume() {
        super.onResume()
        val filter = IntentFilter(ComputeForegroundService.ACTION_STATUS)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(statusReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(statusReceiver, filter)
        }
    }

    override fun onPause() {
        unregisterReceiver(statusReceiver)
        super.onPause()
    }
}
