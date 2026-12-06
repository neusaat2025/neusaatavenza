package com.neusaat.avenza

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/** Avi only holds focus for a user-triggered brief. Never resumes on focus gain. */
class AviAudioFocusPlugin(engine: FlutterEngine, context: Context) : AudioManager.OnAudioFocusChangeListener {
    private val channel = MethodChannel(engine.dartExecutor.binaryMessenger, "com.neusaat.avenza/avi_audio")
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val handler = Handler(Looper.getMainLooper())
    private var request: AudioFocusRequest? = null
    private var held = false

    init {
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "request" -> result.success(acquire())
                "release" -> { release(); result.success(null) }
                else -> result.notImplemented()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun acquire(): Boolean {
        release()
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val next = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).setUsage(AudioAttributes.USAGE_MEDIA).build())
                .setWillPauseWhenDucked(true)
                .setAcceptsDelayedFocusGain(false)
                .setOnAudioFocusChangeListener(this, handler)
                .build()
            request = next
            audio.requestAudioFocus(next)
        } else {
            audio.requestAudioFocus(this, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        }
        held = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        return held
    }

    override fun onAudioFocusChange(focusChange: Int) {
        if (focusChange < 0) {
            release()
            handler.post { channel.invokeMethod("interrupted", null) }
        }
    }

    @Suppress("DEPRECATION")
    fun release() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            request?.let { audio.abandonAudioFocusRequest(it) }
        } else if (held) {
            audio.abandonAudioFocus(this)
        }
        held = false
        request = null
    }

    fun dispose() { release(); channel.setMethodCallHandler(null) }
}
