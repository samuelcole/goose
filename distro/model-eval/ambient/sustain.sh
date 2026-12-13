#!/bin/sh
# sustain.sh <label> <url> <json body> <pattern>: 60 s of back-to-back generation, sampled.
label=$1 url=$2 body=$3 pat=$4; E=~/.skink-dev/evidence/SKK-233/sustain; mkdir -p $E
S=/Users/sam/Code/goose-wt/skk-233-moe-eval/distro/model-eval/ambient/sample.sh
curl -s "$url" -H 'content-type: application/json' -d "$body" > /dev/null   # warm
$S $E/$label.tsv "$pat" & sp=$!
end=$(( $(date +%s) + 60 )); n=0
while [ $(date +%s) -lt $end ]; do curl -s "$url" -H 'content-type: application/json' -d "$body" > $E/$label.last.json; n=$((n+1)); done
sleep 4; kill $sp
echo "$label requests=$n" >> $E/summary.txt
