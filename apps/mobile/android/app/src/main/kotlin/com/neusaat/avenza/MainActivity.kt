package com.neusaat.avenza

import android.content.Context
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterFragmentActivity() {
    private var aviAudio: AviAudioFocusPlugin? = null

    /**
     * One engine for the life of the process, not of this screen.
     *
     * By default the engine — and with it the Dart tracker, its timers and its
     * upload queue — died with the activity. Swiping the app away during a field
     * day therefore stopped route recording until the app was reopened, which is
     * how a rep's trail went silent for an hour while they were driving. The
     * location foreground service already keeps the process alive; keeping the
     * engine too means the tracker keeps running and uploading.
     */
    override fun provideFlutterEngine(context: Context): FlutterEngine? = retainedEngine

    /** Kept only while a field day is recording; otherwise behave as before. */
    override fun shouldDestroyEngineWithHost(): Boolean {
        val keep = TrackingReliabilityPlugin.keepAlive
        if (!keep) retainedEngine = null
        return !keep
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        if (retainedEngine !== flutterEngine) {
            // First time this engine is seen: register channels once.
            retainedEngine = flutterEngine
            LocationIntegrityPlugin.register(flutterEngine, applicationContext)
            DeviceProfilePlugin.register(flutterEngine, applicationContext)
            TrackingReliabilityPlugin.register(flutterEngine, applicationContext)
        }
        aviAudio?.dispose()
        aviAudio = AviAudioFocusPlugin(flutterEngine, applicationContext)
    }

    override fun onResume() {
        super.onResume()
        MobileDiagnostics.lifecycle(applicationContext,true)
    }

    override fun onPause() {
        MobileDiagnostics.lifecycle(applicationContext,false)
        aviAudio?.release()
        super.onPause()
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        aviAudio?.dispose()
        aviAudio = null
        super.cleanUpFlutterEngine(flutterEngine)
    }

    companion object {
        /** The engine that outlives a swiped-away screen while tracking runs. */
        @Volatile
        private var retainedEngine: FlutterEngine? = null
    }
}
