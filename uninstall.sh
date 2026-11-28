# Sweet Logo Studio: runs when the module is removed. Puts the original logo back
# (after checking the backup hash), stops the disable guard and keeps the library
# unless purge is enabled.
MODDIR=${0%/*}
p=$(cat /data/adb/sweet_logo_studio/guard.pid 2>/dev/null)
[ -n "$p" ] && grep -q inotifyd "/proc/$p/cmdline" 2>/dev/null && kill "$p" 2>/dev/null
rm -f /data/adb/service.d/sweet_logo_studio_guard.sh /data/adb/sweet_logo_studio/guard.pid
sh "$MODDIR/scripts/logo_tool.sh" uninstall_restore >/dev/null 2>&1
