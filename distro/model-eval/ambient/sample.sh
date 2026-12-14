#!/bin/sh
# Samples resident memory, CPU and macOS energy impact of processes whose
# command matches a pattern, about every 3 s until killed (SKK-233).
#   sample.sh <out.tsv> <pgrep -f pattern>
# Columns: utc  pid  rss_kb  cpu%  power(energy impact)  swap_used
out=$1; pat=$2
echo "utc	pid	rss_kb	cpu	power	swap_used" > "$out"
while :; do
  pids=$(pgrep -f "$pat" | grep -vx "$$" | tr '\n' ' ')
  swap=$(sysctl -n vm.swapusage | sed -E 's/.*used = ([0-9.]+M).*/\1/')
  if [ -n "$pids" ]; then
    args=""; for p in $pids; do args="$args -pid $p"; done
    # Second sample of two: top's first sample has no CPU or power yet.
    top -l 2 -s 1 -stats pid,cpu,power $args | awk -v pids="$pids" 'BEGIN{n=split(pids,a," ");for(i=1;i<=n;i++)want[a[i]]=1} /^PID/{blk++} blk==2 && ($1 in want){print $1"\t"$2"\t"$3}' |
    while IFS="	" read pid cpu power; do
      rss=$(ps -o rss= -p "$pid" | tr -d ' ')
      echo "$(date -u +%FT%TZ)	$pid	$rss	$cpu	$power	$swap"
    done >> "$out"
  fi
  sleep 1
done
