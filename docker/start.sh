#!/bin/bash
# Starts the app in the container, on a virtual screen that a browser can show.
set -euo pipefail
umask 077

# Locks of an earlier run would keep the screen and the app from starting. They are only taken away
# when no other container uses the same data.
exec 9> /data/.in-use
flock -n 9 || { echo 'Another container is already using this data.' >&2; exit 1; }
rm -f /data/Singleton{Lock,Socket,Cookie} /tmp/.X1-lock /tmp/.X11-unix/X1

for name in GAME_SERVER_URL ACCOUNT_NAME LOGIN_RSAN LOGIN_RSAE \
  MODEL_BASE_URL MODEL_NAME MODEL_API_KEY; do
  printf '%s="%s"\n' "$name" "${!name:-}"
done > /tmp/harness.env

if [ -z "${VIEW_PASSWORD:-}" ]; then
  VIEW_PASSWORD=$(head -c 6 /dev/urandom | base64 | tr '+/' 'xy')
  echo "The password for watching is $VIEW_PASSWORD"
fi
vncpasswd -f <<< "$VIEW_PASSWORD" > /tmp/view-password
unset VIEW_PASSWORD MODEL_API_KEY

Xvnc :1 -geometry 1180x700 -depth 24 -rfbport 5900 -localhost -AlwaysShared \
  -SecurityTypes VncAuth -PasswordFile /tmp/view-password 9>&- &> /tmp/screen.log &
screen=$!
export DISPLAY=:1
for _ in {1..50}; do [ -S /tmp/.X11-unix/X1 ] && break; sleep 0.1; done
openbox --config-file /app/docker/openbox.xml 9>&- &> /tmp/openbox.log &
websockify --web /app/docker/web 6080 localhost:5900 9>&- &> /tmp/web.log &
web=$!

# Chromium's own sandbox needs rights that Docker does not give. The container takes its place.
# There is no desktop bus here, which Chromium keeps complaining about.
/app/electron/electron /app/desktop --no-sandbox --disable-gpu --password-store=basic \
  --user-data-dir=/data --config=/tmp/harness.env 2> >(grep -v --line-buffered ":dbus/" >&2) &
app=$!

# Ends when any of them ends, or when Docker asks to stop. The app then logs out before it quits.
trap : TERM INT
code=0
wait -n "$screen" "$web" "$app" || code=$?
kill -TERM "$app" 2> /dev/null || true
while kill -0 "$app" 2> /dev/null; do wait "$app" || true; done
exit "$code"
