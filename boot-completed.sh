# Sweet Logo Studio: after boot completes. Marks the boot as good for the boot
# animation safety counter, then checks (read only) whether the logo partition was
# changed outside the module, for example by a firmware update or a recovery zip.
MODDIR=${0%/*}
echo 0 > /data/adb/sweet_logo_studio/anims/boot_count 2>/dev/null
sh "$MODDIR/scripts/logo_tool.sh" fwcheck >/dev/null 2>&1
