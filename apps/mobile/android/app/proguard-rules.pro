# Phase 6 - keep Flutter / plugin classes intact under R8.
# Flutter ships sane defaults via the gradle plugin; these rules cover the
# native plugins we use.

# Flutter wrapper
-keep class io.flutter.app.** { *; }
-keep class io.flutter.plugin.**  { *; }
-keep class io.flutter.util.**  { *; }
-keep class io.flutter.view.**  { *; }
-keep class io.flutter.**  { *; }
-keep class io.flutter.plugins.**  { *; }
-dontwarn io.flutter.embedding.**

# Geolocator + image_picker keep rules are bundled with the plugins.

# google_mlkit_text_recognition exposes optional script recognizers from one
# Android bridge. Only the bundled Latin recognizer is used by PharmaRep.
-dontwarn com.google.mlkit.vision.text.chinese.**
-dontwarn com.google.mlkit.vision.text.devanagari.**
-dontwarn com.google.mlkit.vision.text.japanese.**
-dontwarn com.google.mlkit.vision.text.korean.**

# Sentry strips line info we want to keep for crash reports.
-keepattributes SourceFile,LineNumberTable
-keep public class * extends java.lang.Exception

# Local llama.cpp bridge and native callbacks.
-keep class com.write4me.llama_flutter_android.** { *; }
-keep class kotlin.jvm.functions.Function1
-keepclassmembers class * implements kotlin.jvm.functions.Function1 {
    public java.lang.Object invoke(java.lang.Object);
}
-keepclasseswithmembernames class * {
    native <methods>;
}
