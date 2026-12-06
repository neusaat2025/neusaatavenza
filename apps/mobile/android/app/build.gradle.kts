import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Applied only when the Firebase config is present and is for this app.
//
// The plugin fails the build outright if `google-services.json` is missing, so
// applying it unconditionally would break a fresh clone and any CI job without
// the secret. Absent the file, `Firebase.initializeApp()` throws at runtime and
// NotificationsService catches it — the app runs, just without push.
//
// The file must name this app's package. A copy left over from another app's
// Firebase project (the Medigrand one used `com.medigrand.mgavenza`) is skipped
// with a warning, so push can never be sent through someone else's project.
val googleServices = file("google-services.json")
if (googleServices.exists() && googleServices.readText().contains("\"com.neusaat.avenza\"")) {
    apply(plugin = "com.google.gms.google-services")
} else if (googleServices.exists()) {
    logger.warn("WARNING: android/app/google-services.json is not for com.neusaat.avenza — ignored; push is off in this build.")
}

// Phase 6 - load release signing config from key.properties (gitignored).
// Layout (next to this file): android/key.properties
//   storeFile=/abs/path/to/upload-keystore.jks
//   storePassword=...
//   keyAlias=upload
//   keyPassword=...
val keystorePropertiesFile = rootProject.file("key.properties")
val keystoreProperties = Properties()
val hasReleaseKeystore = keystorePropertiesFile.exists()
if (hasReleaseKeystore) {
    keystoreProperties.load(FileInputStream(keystorePropertiesFile))
} else {
    logger.warn(
        "WARNING: android/key.properties not found — release builds will be signed " +
            "with DEBUG keys. Play Console rejects debug-signed uploads.",
    )
}

// An app bundle is only ever built to upload to Play, and Play rejects
// debug-signed artifacts. Failing here costs seconds; the silent debug
// fallback costs a full build plus a ~90 MB upload before Play says no.
// `assembleRelease` keeps the fallback so `flutter run --release` still works
// on a machine that has no keystore provisioned.
gradle.taskGraph.whenReady {
    // Match the app-bundle task exactly. A loose "starts with bundle, ends
    // with Release" test also catches every plugin module's
    // `bundleLibCompileToJarRelease`, which would fail plain APK builds too.
    //
    // Derived from `android.productFlavors` until the flavors were removed —
    // which left the set empty, so this matched nothing and the guard below
    // silently stopped running. With no flavors there is exactly one task.
    val buildingBundle = allTasks.any { it.path == ":app:bundleRelease" }
    if (buildingBundle && !hasReleaseKeystore) {
        throw GradleException(
            "Refusing to build a release app bundle without android/key.properties — " +
                "the output would be signed with debug keys and Play Console will reject it. " +
                "Create android/key.properties with storeFile / storePassword / keyAlias / keyPassword.",
        )
    }
}

android {
    testOptions.unitTests.all {
        it.jvmArgs("--add-opens=java.base/java.lang=ALL-UNNAMED", "--add-opens=java.base/java.util=ALL-UNNAMED", "--add-opens=java.base/java.io=ALL-UNNAMED", "--add-opens=java.base/jdk.internal.access=ALL-UNNAMED")
    }
    namespace = "com.neusaat.avenza"
    compileSdk = 36
    ndkVersion = "28.2.13676358"

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
        isCoreLibraryDesugaringEnabled = true
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_11.toString()
    }

    defaultConfig {
        applicationId = "com.neusaat.avenza"
        minSdk = 26  // local llama.cpp runtime requires Android 8+
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName

        // The manifest's android:label points at @string/app_name, and this is
        // the only definition of it — there is no strings.xml. It lived in the
        // product flavors until those were removed, so it has to be declared
        // here or the manifest references a resource that does not exist.
        resValue("string", "app_name", "Neusaat Avenza")
    }

    // No product flavors.
    //
    // `dev` and `staging` suffixed the applicationId to `.dev` / `.staging`,
    // which broke every debug build: the Google Services plugin refuses to
    // build a package name that has no client in google-services.json, and only
    // `com.neusaat.avenza` is registered in the Firebase project.
    //
    // They were removed rather than registered because they carried nothing —
    // no per-environment API URL, no separate config, only a different app
    // name. Environment selection is `.env` via flutter_dotenv, which is
    // independent of the build variant. No script or deploy doc invoked
    // `--flavor`; the one caller was the Android Studio run configuration in
    // `.run/`, which kept requesting `assembleProdDebug` after the flavor it
    // named was gone. That option has been removed from it.
    //
    // The trade-off: every build now installs as the same package, so a debug
    // build replaces a production install on the same device rather than
    // sitting beside it. Reintroducing separate identities means registering
    // each suffixed package in Firebase first, or the build fails exactly as it
    // did here.

    signingConfigs {
        create("release") {
            val storeFilePath = keystoreProperties["storeFile"] as String?
            if (storeFilePath != null) {
                storeFile = file(storeFilePath)
                storePassword = keystoreProperties["storePassword"] as String?
                keyAlias = keystoreProperties["keyAlias"] as String?
                keyPassword = keystoreProperties["keyPassword"] as String?
            }
        }
    }

    buildTypes {
        release {
            // Use release keystore when key.properties is present, otherwise
            // fall back to debug keys so `flutter run --release` still works
            // on dev machines that haven't provisioned the keystore yet.
            signingConfig = if (keystorePropertiesFile.exists()) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
}

flutter {
    source = "../.."
}
