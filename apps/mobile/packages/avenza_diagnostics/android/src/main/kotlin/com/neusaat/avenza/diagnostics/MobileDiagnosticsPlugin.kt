package com.neusaat.avenza.diagnostics
import io.flutter.embedding.engine.plugins.FlutterPlugin
import com.neusaat.avenza.MobileDiagnostics
class MobileDiagnosticsPlugin: FlutterPlugin {
    override fun onAttachedToEngine(binding:FlutterPlugin.FlutterPluginBinding) {
        MobileDiagnostics.register(binding.binaryMessenger,binding.applicationContext)
    }
    override fun onDetachedFromEngine(binding:FlutterPlugin.FlutterPluginBinding) = Unit
}
