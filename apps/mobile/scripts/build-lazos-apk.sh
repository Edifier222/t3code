#!/usr/bin/env bash
# Builds a signed LazOS release APK for sideloading. See docs/user/lazos-android.md.
set -euo pipefail

KEYSTORE="${LAZOS_KEYSTORE:-$HOME/work/ai-lab/lazos-android-keystore/lazos-release.jks}"
OUT_DIR="${LAZOS_APK_DIR:-$HOME/work/ai-lab/lazos-apk}"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export APP_VARIANT=production T3CODE_MOBILE_UPDATES_ENABLED=0 EXPO_NO_GIT_STATUS=1 NODE_ENV=production

cd "$(dirname "$0")/.."
npx expo prebuild --clean --platform android --no-install
(cd android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a \
  -x lintVitalAnalyzeRelease -x lintVitalRelease)

# The keystore password lives in the macOS Keychain, never in a file.
password="$(security find-generic-password -a "$USER" -s lazos-android-keystore -w)"
build_tools="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
mkdir -p "$OUT_DIR"
apk="$OUT_DIR/lazos-$(date +%F).apk"
"$build_tools/zipalign" -f -p 4 android/app/build/outputs/apk/release/app-release.apk "$apk.tmp"
LAZOS_KS_PASS="$password" "$build_tools/apksigner" sign --ks "$KEYSTORE" --ks-key-alias lazos \
  --ks-pass env:LAZOS_KS_PASS --key-pass env:LAZOS_KS_PASS --out "$apk" "$apk.tmp"
rm -f "$apk.tmp" "$apk.idsig"
"$build_tools/apksigner" verify "$apk"
echo "$apk"
