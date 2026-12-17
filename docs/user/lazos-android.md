# LazOS on Android

LazOS ships as an Android app you build and install yourself. It is not in Google Play. It installs next to the stock T3 Code app and does not replace it.

## Build the APK

You need Homebrew, Node and pnpm. Install the Android tools once (no `sudo`):

```sh
brew install openjdk@17
brew install --cask android-commandlinetools
yes | sdkmanager --licenses
sdkmanager platform-tools
```

Create a signing key once. Keep it outside the repo and back it up: an update must be signed with the same key, or Android refuses it.

```sh
mkdir -p ~/work/ai-lab/lazos-android-keystore
PW=$(openssl rand -base64 24)
security add-generic-password -a "$USER" -s lazos-android-keystore -w "$PW"
keytool -genkeypair -keystore ~/work/ai-lab/lazos-android-keystore/lazos-release.jks \
  -alias lazos -keyalg RSA -keysize 4096 -validity 10000 -storepass "$PW" -keypass "$PW" -dname "CN=LazOS"
```

Then build. The APK lands in `~/work/ai-lab/lazos-apk/lazos-<date>.apk`.

```sh
apps/mobile/scripts/build-lazos-apk.sh
```

## Install it on your phone

1. Copy the APK to the phone (USB, Google Drive, or email to yourself).
2. Open it. When Android asks, allow **Install unknown apps** for the app that opened it (Files, Drive, Chrome).
3. Or, with USB debugging on: `adb install -r ~/work/ai-lab/lazos-apk/lazos-<date>.apk`.

To update, install a newer APK over the old one.

## Connect to your LazOS computer

- **Same network or Tailscale:** on the computer run `t3 pair`, then scan the QR code in the app.
- **Away from home:** this build has no T3 Connect sign-in. Use Tailscale, or keep the stock T3 Code app for T3 Connect and its push notifications. Both apps can be installed at once.

## Alerts

The **LazOS** tab shows what needs you. While the app runs, new **Needs you** items raise a phone alert, at most 10 a day by default. Change the number under **Phone alerts**, or set 0 to turn them off. These alerts come from the app, not from a server, so they stop when Android closes the app.
