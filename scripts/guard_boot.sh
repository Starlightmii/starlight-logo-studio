#!/system/bin/sh
# Sweet Logo Studio guard. Installed in /data/adb/service.d/ because KernelSU and
# Magisk run no module script while a module is disabled. It watches the module
# folder with busybox inotifyd (event driven, no polling):
#   disable or remove marker created -> stock logo restored now, custom boot animation off
#   marker deleted again             -> the previous logo and animation come back
# It removes itself when the module folder is gone.
M=/data/adb/modules/sweet_logo_studio
D=/data/adb/sweet_logo_studio
if [ ! -d "$M" ]; then rm -f "$0"; exit 0; fi
BB=
for b in /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox /data/adb/magisk/busybox; do [ -x "$b" ] && { BB=$b; break; }; done
[ -n "$BB" ] || exit 0
mkdir -p "$D"
# Catch up on changes made while the phone was off.
sh "$M/scripts/guard_event.sh" boot "$M" sync >/dev/null 2>&1
# One watcher only.
p=$(cat "$D/guard.pid" 2>/dev/null)
if [ -n "$p" ] && [ -d "/proc/$p" ] && grep -q inotifyd "/proc/$p/cmdline" 2>/dev/null; then exit 0; fi
"$BB" nohup "$BB" inotifyd "$M/scripts/guard_event.sh" "$M:nd" >/dev/null 2>&1 &
echo $! > "$D/guard.pid"
exit 0
