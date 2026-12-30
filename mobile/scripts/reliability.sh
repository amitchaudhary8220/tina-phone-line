#!/bin/bash
# The reliability run on the phone: every pretend caller ROUNDS times, the app restarted before each call (one
# stall can't spoil the rest), Android's crash log checked after each. Prints one line per call and the score.
#   METRO_LOG=… scripts/reliability.sh [rounds]
cd "$(dirname "$0")/.."
ADB=${ADB:-/opt/homebrew/share/android-commandlinetools/platform-tools/adb}
LOG=${METRO_LOG:?set METRO_LOG to the Metro log file}
ROUNDS=${1:-3}
PERSONAS="formal pairs pairs_fast hinglish number_first off_topic status_q urgent no_name number_never abuse"
pass=0; total=0
for round in $(seq 1 "$ROUNDS"); do
  for p in $PERSONAS; do
    total=$((total + 1))
    "$ADB" wait-for-device
    "$ADB" reverse tcp:8081 tcp:8081 >/dev/null; "$ADB" reverse tcp:8099 tcp:8099 >/dev/null
    "$ADB" logcat -b crash -c
    "$ADB" shell am force-stop com.amit.tinaphone
    "$ADB" shell monkey -p com.amit.tinaphone -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
    sleep 15
    mark=$(wc -l < "$LOG" | tr -d " ")
    id=$(REPLAY=1 scripts/phone-test.sh call "$p" indic | sed -E 's/.*"id":"([0-9]+)".*/\1/')
    for i in $(seq 1 100); do tail -n +"$mark" "$LOG" | grep -q "command $id finished" && break; sleep 3; done
    verdict=$(tail -n +"$mark" "$LOG" | grep -E "\[autotest\] call $p \(" | sed -E 's/.*\[autotest\] call //' | cut -c1-200)
    crash=$("$ADB" logcat -b crash -d | grep -m1 -E "FATAL|Exception" | cut -c1-120)
    [ -z "$verdict" ] && verdict="$p: no result (stalled)${crash:+ · crash: $crash}"
    case "$verdict" in *"✓"*) pass=$((pass + 1));; esac
    echo "round $round · $verdict"
  done
done
echo "SCORE: $pass/$total"
