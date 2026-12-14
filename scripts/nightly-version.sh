#!/usr/bin/env bash
set -euo pipefail

# Prints a Skink nightly's version as its UTC build date: YYYY.MMDD.HHMM, with
# the last two parts stripped of leading zeros so the result parses as semver
# (SKK-193). Accepts a YYYYMMDDHHMM stamp to override "now", for tests.
stamp=${1:-$(date -u +%Y%m%d%H%M)}

year=${stamp:0:4}
monthday=${stamp:4:4}
hhmm=${stamp:8:4}

# `$((...))` treats a leading 0 as octal, which "08" and "09" aren't valid
# digits in; the 10# prefix forces base 10.
printf '%s.%s.%s\n' "$year" "$((10#$monthday))" "$((10#$hhmm))"
