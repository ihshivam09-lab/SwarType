# Swar Type Release R8 / ProGuard Hardening Rules
# Obfuscates & shrinks Android Java/Kotlin bytecode while preserving Capacitor, WebView,
# Firebase, App Check, and Play Integrity reflection hooks.

-renamesourcefileattribute SourceFile
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Keep Capacitor core & plugin bridge annotations/methods
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod public *;
    @com.getcapacitor.annotation.PermissionCallback public *;
    @com.getcapacitor.annotation.ActivityCallback public *;
}

# Keep Swar Type Android components referenced by AndroidManifest.xml
-keep class com.swartype.app.MainActivity { *; }
-keep class com.swartype.app.VoiceOverlayPlugin { *; }
-keep class com.swartype.app.OverlayService { *; }
-keep class com.swartype.app.VoiceAccessibilityService { *; }
-keep class com.swartype.app.BootReceiver { *; }
-keep class com.swartype.app.SecurityHelper { *; }
-keep class com.swartype.app.BuildConfig { *; }

# Keep WebView JavaScript interfaces
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Firebase, App Check, and Play Integrity classes if bundled
-keep class com.google.firebase.** { *; }
-keep class com.google.android.gms.** { *; }
-keep class com.google.android.play.core.integrity.** { *; }

# Strip debug & verbose logs from release builds
-assumenosideeffects class android.util.Log {
    public static int d(...);
    public static int v(...);
}

# Suppress harmless warnings from optional dependencies
-dontwarn com.getcapacitor.**
-dontwarn org.apache.cordova.**
-dontwarn com.google.firebase.**
-dontwarn com.google.android.gms.**
-dontwarn com.google.android.play.core.integrity.**
