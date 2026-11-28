# Sweet Logo Studio: keeps the disable guard installed (see scripts/guard_boot.sh)
# and starts it on the first boot after an install or update.
MODDIR=${0%/*}
G=/data/adb/service.d/sweet_logo_studio_guard.sh
mkdir -p /data/adb/service.d
if ! cmp -s "$MODDIR/scripts/guard_boot.sh" "$G"; then
  cp -f "$MODDIR/scripts/guard_boot.sh" "$G" && chmod 755 "$G"
fi
sh "$G" >/dev/null 2>&1
