#!/usr/bin/env bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
serial="${1:-}"
avd="${2:-}"
if [[ $# -ne 2 || ! "$serial" =~ ^emulator-[0-9]{4,5}$ || ! "$avd" =~ ^[A-Za-z0-9_.-]{1,128}$ ]]; then
  printf 'Usage: pnpm phone:text-probe <emulator-serial> <test-avd-name>\n' >&2
  exit 1
fi
if [[ "$(adb -H 127.0.0.1 -P 5037 -s "$serial" emu avd name | tr -d '\r')" != "$(printf '%s\nOK' "$avd")" ]]; then
  printf 'The serial does not belong to the test AVD.\n' >&2
  exit 1
fi
transport=$(adb -H 127.0.0.1 -P 5037 devices -l | awk -v serial="$serial" '
  $1 == serial && $2 == "device" {
    for (i = 3; i <= NF; i++) if ($i ~ /^transport_id:[1-9][0-9]*$/) print substr($i, 14)
  }
')
if [[ ! "$transport" =~ ^[1-9][0-9]*$ ]]; then
  printf 'The test AVD is offline.\n' >&2
  exit 1
fi
device=(adb -H 127.0.0.1 -P 5037 -t "$transport")
if [[ "$("${device[@]}" shell getprop sys.boot_completed | tr -d '\r')" != 1 ]]; then
  printf 'Wait for the test AVD to finish booting.\n' >&2
  exit 1
fi

work=$(mktemp -d)
fixture=app.rakazo.test.phonefixture
bridge=app.rakazo.test.phonebridge
installed_fixture=
installed_bridge=
cleanup() {
  if [[ "$installed_bridge" ]]; then "${device[@]}" uninstall "$bridge" >/dev/null || true; fi
  if [[ "$installed_fixture" ]]; then "${device[@]}" uninstall "$fixture" >/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
bash "$source_dir/build.sh" "$work"
"${device[@]}" install -R "$work/fixture.apk" >/dev/null
installed_fixture=1
"${device[@]}" install -R "$work/bridge.apk" >/dev/null
installed_bridge=1

focus() {
  "${device[@]}" shell am start -W -S -n "$fixture/.TextFixture" --es focus "$1" >/dev/null
}

replace() {
  local label="$1" expected="$2" stage="$3" request pipe response writer
  request=$(cat /proc/sys/kernel/random/uuid)
  pipe="files/input-$request"
  "${device[@]}" shell -T "run-as $bridge sh -c 'umask 077; mkdir -p files; mkfifo $pipe'"
  timeout 10s "${device[@]}" shell -T "run-as $bridge sh -c 'cat > $pipe'" < "$work/input" &
  writer=$!
  if ! response=$(timeout 10s "${device[@]}" shell -T am instrument -w -r \
    -e request "$request" "$bridge/.ReplaceFocusedText"); then
    kill "$writer" 2>/dev/null || true
    wait "$writer" 2>/dev/null || true
    printf '%s: the fixture stopped responding.\n' "$label" >&2
    return 1
  fi
  wait "$writer"
  if ! rg -Fxq "INSTRUMENTATION_RESULT: rakazo.result=$expected" <<< "$response" ||
      ! rg -Fxq "INSTRUMENTATION_RESULT: rakazo.stage=$stage" <<< "$response"; then
    printf '%s: expected %s at %s.\n' "$label" "$expected" "$stage" >&2
    rg '^INSTRUMENTATION_(RESULT: rakazo\.(result|stage)=|CODE)' <<< "$response" >&2 || true
    return 1
  fi
  printf '%s: %s\n' "$label" "$expected"
}

cat > "$work/input" <<'TEXT'
北京天坛，第一行。
第二行："引号"、'单引号'、$() & ; 🙂。
TEXT
focus notes
replace "Unicode, punctuation and multiple lines" verified editable_focus
: > "$work/input"
replace "Clear the focused editor" verified editable_focus

printf '更多内容' > "$work/input"
focus password
replace "Password field" not_applied protected_field
focus button
replace "Noneditable focus" not_applied editable_field
focus limited
printf '北京天坛公园' > "$work/input"
replace "Text shortened by the app" uncertain editable_focus

"${device[@]}" shell am start -W -a android.settings.SETTINGS >/dev/null
replace "Foreground outside the fixture" not_applied active_window
