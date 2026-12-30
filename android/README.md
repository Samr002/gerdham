# Gerdham Android

Universal APK (WebView shell around https://gerdham.infowild.ir). Pure Java, no native code, no Google services:
one APK runs on arm64-v8a, armeabi-v7a, x86, x86_64, phones and tablets (Android 7.0+).

Features: camera/mic permission bridge, fullscreen video, `https://gerdham.infowild.ir/m/<slug>` and `gerdham://m/<slug>` links,
foreground service keeps a call alive when the app is backgrounded, keep-screen-on in meetings, downloads, offline page.
Not yet (needs native code): sharing the phone's own screen (getDisplayMedia is not available in WebView).

## Build
Needs JDK 17, Android SDK (platform 34, build-tools 34), Gradle 8.7. Set `sdk.dir` in `local.properties`.

    gradle assembleDebug        # debug-signed
    gradle assembleRelease      # needs keystore.properties (storeFile, storePassword, keyAlias, keyPassword)

`keystore.properties` and `*.jks` are git-ignored. Keep the release key: updates must be signed with the same key.
