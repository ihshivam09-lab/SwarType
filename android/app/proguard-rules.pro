# Swar Type Release R8 / ProGuard Hardening Rules
# Obfuscates & shrinks Android Java/Kotlin bytecode while preserving Capacitor reflection hooks.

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

# Keep WebView JavaScript interfaces
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Suppress harmless warnings from optional dependencies
-dontwarn com.getcapacitor.**
-dontwarn org.apache.cordova.**
