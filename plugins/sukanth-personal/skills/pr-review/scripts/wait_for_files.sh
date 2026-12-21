#!/usr/bin/env bash
# Block until COUNT files matching GLOB exist in DIR (each at least MIN_BYTES and, when NEWER_THAN is given, modified
# after that file), or TIMEOUT seconds pass. Background sub-agent completion notifications do not always wake an idle
# coordinator, and agent handles can vanish when a session resumes, so panelists write result files and the
# coordinator waits on the files. Pass the round's brief as NEWER_THAN so results from an earlier review never count.
#
# usage: wait_for_files.sh DIR GLOB COUNT [TIMEOUT_SECONDS=1500] [MIN_BYTES=400] [NEWER_THAN=<file>]
# exit:  0 when COUNT files are ready; 3 on timeout (prints which files are present)
set -u
dir=${1:?dir}; glob=${2:?glob}; count=${3:?count}; timeout=${4:-1500}; min=${5:-400}; ref=${6:-}
if [ -n "$ref" ] && [ ! -f "$ref" ]; then echo "NEWER_THAN file not found: $ref"; exit 2; fi
start=$(date +%s); last=-1
while :; do
  ready=0; names=""
  for f in "$dir"/$glob; do
    [ -f "$f" ] || continue
    if [ -n "$ref" ] && [ ! "$f" -nt "$ref" ]; then continue; fi
    size=$(wc -c < "$f" | tr -d ' ')
    if [ "$size" -ge "$min" ]; then ready=$((ready + 1)); names="$names $(basename "$f")"; fi
  done
  if [ "$ready" -ge "$count" ]; then echo "ready $ready/$count:$names"; exit 0; fi
  now=$(date +%s); elapsed=$((now - start))
  if [ "$ready" -ne "$last" ]; then echo "[$elapsed s] $ready/$count ready:$names"; last=$ready; fi
  if [ "$elapsed" -ge "$timeout" ]; then echo "timeout after ${elapsed}s: $ready/$count ready:$names"; exit 3; fi
  sleep 20
done
