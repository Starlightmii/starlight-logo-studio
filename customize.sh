# Sweet Logo Studio installer. Sourced by the KernelSU / Magisk module installer.
# Reads the logo partition and saves the original backup; never writes the partition.

ui_print "- Sweet Logo Studio"
case "$ARCH" in arm64|arm) ;; *) abort "! Unsupported architecture: $ARCH" ;; esac

MODDIR=$MODPATH
. "$MODPATH/scripts/common.sh"

DEV=$(detect_device) || abort "! This module is only for Redmi Note 10 Pro / Pro Max (sweet, sweetin). Found: $DEV"
ui_print "- Device: $DEV"

set_perm_recursive "$MODPATH/scripts" 0 0 0755 0755
set_perm "$MODPATH/data/recovery_template/update-binary" 0 0 0755

ui_print "- Checking the logo partition (read only)"
OUT=$(sh "$MODPATH/scripts/logo_tool.sh" install 2>&1 | tail -n 1)
case "$OUT" in
  '{"ok":true'*) ;;
  *)
    MSG=$(echo "$OUT" | sed -n 's/.*"message":"\([^"]*\)".*/\1/p')
    abort "! ${MSG:-$OUT}"
    ;;
esac
J() { echo "$OUT" | sed -n "s/.*\"$1\":\"\{0,1\}\([^\",}]*\).*/\1/p"; }
ui_print "- Logo partition: $(J node), $(J node_size) bytes"
if [ "$(J new_backup)" = true ]; then
  ui_print "- Saved the original logo:"
  ui_print "    /data/adb/sweet_logo_studio/backup/logo_original.img"
  ui_print "    /sdcard/SweetLogoStudio/backup/logo_original.img"
  ui_print "  Copy the /sdcard file to a PC. It restores this phone's logo with:"
  ui_print "    fastboot flash logo logo_original.img"
else
  ui_print "- Original backup already present and verified"
fi
M=$(J partition_matches)
[ -n "$M" ] && [ "$M" != none ] && ui_print "- The partition currently holds: $M"
ui_print "- Library: $(J seed_added) built-in logos added"
# Disable guard: restores the stock logo and animation when the module is disabled
# (module scripts do not run then, general service.d scripts do).
mkdir -p /data/adb/service.d
cp -f "$MODPATH/scripts/guard_boot.sh" /data/adb/service.d/sweet_logo_studio_guard.sh
chmod 755 /data/adb/service.d/sweet_logo_studio_guard.sh
ui_print "- Disable guard installed: disabling the module restores the stock logo and animation"
ui_print "- Open the module's WebUI to apply a logo"
