#!/usr/bin/env bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
sdk="${ANDROID_HOME:?Set ANDROID_HOME to an SDK with platforms;android-34 and build-tools;34.0.0}"
platform="$sdk/platforms/android-34/android.jar"
tools="$sdk/build-tools/34.0.0"
output="${1:?Usage: bash build.sh <output-directory>}"
if [[ ! -f "$platform" || ! -x "$tools/aapt2" || ! -x "$tools/d8" ]]; then
  printf 'Install Android SDK Platform 34 and Build-Tools 34.0.0.\n' >&2
  exit 1
fi
mkdir -p -- "$output"
output=$(cd -- "$output" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

keytool -genkeypair -keystore "$work/fixture.jks" -storepass android -keypass android \
  -alias fixture -dname "CN=Rakazo Android test fixture" -keyalg RSA -validity 1 >/dev/null 2>&1

for app in fixture bridge; do
  mkdir "$work/$app-classes" "$work/$app-dex"
  javac --release 8 -classpath "$platform" -d "$work/$app-classes" "$source_dir/$app/"*.java
  jar cf "$work/$app.jar" -C "$work/$app-classes" .
  "$tools/d8" --lib "$platform" --min-api 30 --output "$work/$app-dex" "$work/$app.jar"
  "$tools/aapt2" link -I "$platform" --manifest "$source_dir/$app/AndroidManifest.xml" \
    --min-sdk-version 30 --target-sdk-version 34 -o "$work/$app-unsigned.apk"
  (cd "$work/$app-dex" && zip -q "$work/$app-unsigned.apk" classes.dex)
  "$tools/zipalign" -f 4 "$work/$app-unsigned.apk" "$work/$app-aligned.apk"
  "$tools/apksigner" sign --ks "$work/fixture.jks" --ks-pass pass:android \
    --out "$output/$app.apk" "$work/$app-aligned.apk"
done
