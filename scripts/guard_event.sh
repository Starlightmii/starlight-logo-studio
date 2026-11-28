#!/system/bin/sh
# inotifyd handler: guard_event.sh EVENT DIR NAME. Only the disable / remove
# markers matter. All partition work goes through logo_tool.sh (validated flash).
case "$3" in disable|remove|sync) ;; *) exit 0 ;; esac
M=${2%/}
[ -f "$M/scripts/logo_tool.sh" ] || exit 0
if [ -f "$M/disable" ] || [ -f "$M/remove" ]; then
  sh "$M/scripts/logo_tool.sh" guard_off >/dev/null 2>&1
else
  sh "$M/scripts/logo_tool.sh" guard_on >/dev/null 2>&1
fi
exit 0
