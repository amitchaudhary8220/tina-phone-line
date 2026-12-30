#!/bin/bash
# Starts a test on the phone (dev build + Metro, USB cable): pretend callers speak through the phone's speaker,
# the phone hears them with Google's recognizer and Tina answers (src/offline/autoCaller.ts). Results in Metro's
# log as "[autotest]" lines.
#   scripts/phone-test.sh numbers [en|hi|indic] [style] [nohints]   the number hearing test: which ear, which styles
#   scripts/phone-test.sh call pairs_fast [indic|google]   one test call (persona ids: src/offline/autoCaller.ts)
#   scripts/phone-test.sh brain [group|moment]            the brain's test set (src/offline/brainCases.ts)
#   scripts/phone-test.sh suite [indic|google] [slow]      every pretend caller, one after another
#                                                          (slow: the speed features off, to compare)
#   REPLAY=1 scripts/phone-test.sh …    the caller's recorded lines go straight into the Hindi ear (fair A/B;
#                                       record them first: scripts/make-caller-audio.sh)
set -e
ADB=${ADB:-/opt/homebrew/share/android-commandlinetools/platform-tools/adb}
DIR=${TMPDIR:-/tmp}/tina-devcmd
mkdir -p "$DIR"
"$ADB" reverse tcp:8099 tcp:8099 >/dev/null
if ! curl -s -o /dev/null "http://localhost:8099/"; then
  (cd "$DIR" && nohup python3 -m http.server 8099 --bind 127.0.0.1 >/dev/null 2>&1 &)
  sleep 1
fi
kind=${1:-suite}
arg=""
[ "$kind" = call ] && arg=",\"persona\":\"$2\""
[ "$kind" = call ] && [ -n "$3" ] && arg="$arg,\"hindiEar\":\"$3\""
[ "$kind" = suite ] && [ -n "$2" ] && arg=",\"hindiEar\":\"$2\""
[ "$kind" = suite ] && [ "$3" = slow ] && arg="$arg,\"fast\":false"
[ "$kind" = call ] && [ "$4" = slow ] && arg="$arg,\"fast\":false"
[ "$kind" = numbers ] && [ -n "$2" ] && arg=",\"ear\":\"$2\""
[ "$kind" = brain ] && [ -n "$2" ] && arg=",\"only\":\"$2\""
[ "$kind" = numbers ] && [ -n "$3" ] && arg="$arg,\"only\":\"$3\""
[ "$kind" = numbers ] && [ "$4" = nohints ] && arg="$arg,\"hints\":false"
[ -n "$REPLAY" ] && arg="$arg,\"replay\":true"
echo "{\"id\":\"$(date +%s)\",\"at\":$(($(date +%s) * 1000)),\"kind\":\"$kind\"$arg}" > "$DIR/cmd.json"
echo "sent: $(cat "$DIR/cmd.json")"
