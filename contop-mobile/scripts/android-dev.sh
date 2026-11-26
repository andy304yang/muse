#!/usr/bin/env bash
set -euo pipefail

mobile_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(cd "$mobile_root/.." && pwd)"
# Process-only settings: no shell startup files or global SDK installation.
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}"
export ANDROID_HOME="$repo_root/.toolchains/android-sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_USER_HOME="$ANDROID_HOME/user"
export GRADLE_USER_HOME="$repo_root/.toolchains/gradle"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"

if [[ ! -x "$JAVA_HOME/bin/java" || ! -d "$ANDROID_HOME/platforms" ]]; then
  echo 'Missing Java 21 or repository Android SDK. See ANDROID_DEVELOPMENT.md.' >&2
  exit 1
fi

cd "$mobile_root"
case "${1:-build}" in
  build)
    npm run typecheck:app
    CI=1 npx --no-install expo prebuild --platform android --no-install
    cd android
    # Expo's generated release variant explicitly uses the local debug key.
    # Refuse custom signing instead of inadvertently producing a store artifact.
    node -e 'const fs=require("fs"); const s=fs.readFileSync("app/build.gradle","utf8"); if (!/release\s*\{[^}]*signingConfig signingConfigs\.debug/.test(s) || /signingConfigs\.release/.test(s)) throw Error("Expected local debug signing for test APK");'
    ./gradlew --no-daemon --max-workers=2 -I "$mobile_root/scripts/android-local-java.gradle" \
      -Porg.gradle.java.installations.auto-download=false \
      :app:assembleRelease -PreactNativeArchitectures=arm64-v8a
    echo "TEST APK (local debug signature, embedded JS): $mobile_root/android/app/build/outputs/apk/release/app-release.apk"
    ;;
  run)
    # Explicit opt-in: this command installs to the user-selected connected device.
    shift
    npx --no-install expo run:android --device "$@"
    ;;
  metro)
    npx --no-install expo start --dev-client --lan
    ;;
  *) echo 'Usage: bash scripts/android-dev.sh build|run [device-id]|metro' >&2; exit 2 ;;
esac
