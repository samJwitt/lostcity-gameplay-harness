#!/bin/bash
# Does the image start, build its knowledge pack, show its screen and stop properly?
# bash docker/check.sh <image>
set -euo pipefail
name=harness-check-$$
trap 'docker rm -fv "$name" > /dev/null' EXIT
docker run -d --init --name "$name" --shm-size 512m --cap-drop ALL \
  --security-opt no-new-privileges "$1" > /dev/null

fail() {
  echo "THE IMAGE DOES NOT WORK. $1"
  docker logs "$name"
  exit 1
}
has() { docker exec "$name" bash -c "$1" 2> /dev/null; }

for ((i = 0; ; i++)); do
  has '[ -e /data/knowledge.sqlite ] && exec 3<> /dev/tcp/localhost/6080' && break
  [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || fail 'It ended by itself.'
  ((i < 90)) || fail 'It has no knowledge pack or shows no screen after three minutes.'
  sleep 2
done
# Twice, because what is left of the first run must not get in the way of the second.
for _ in 1 2; do
  sleep 3
  docker stop -t 30 "$name" > /dev/null
  [ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 143 ] || fail 'It did not stop by itself.'
  docker start "$name" > /dev/null
  sleep 5
  has 'pgrep -f /app/electron/electron || ls /proc/*/exe -l | grep -q electron' > /dev/null || fail 'It did not start again.'
done
echo 'The image works.'
