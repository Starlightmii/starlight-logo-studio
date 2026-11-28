# Sweet Logo Studio: custom OS boot animation, applied in memory only.
#
# Runs as post-fs-data.sh (the KernelSU/Magisk-recognized boot hook). It fires
# when /data is mounted but BEFORE the bootanim service starts, so a bind mount
# made here is in place by the time /system/bin/bootanimation opens the zip.
#
# No partition is written, so dm-verity / AVB never see a change. If anything is
# missing or wrong the ROM's own animation plays. Two boots in a row that do not
# complete turn the custom animation off automatically.
MODDIR=${0%/*}
. "$MODDIR/scripts/common.sh" 2>/dev/null || exit 0
ANIMS=$DATA/anims
LB=$ANIMS/last_boot.txt
# reuse early boot log (clock may not be set yet; label with the hook name)
LOG=$DATA/logs/studio.log
mkdir -p "$ANIMS" 2>/dev/null

# Module enabled again after the disable guard turned the animation off: bring it
# back for this boot already (the logo is re-applied by the guard in late start).
if [ "$(prop_get "$DATA/state.prop" guard_saved)" = 1 ]; then
  pa=$(prop_get "$DATA/state.prop" guard_prev_anim)
  [ -n "$pa" ] && [ -f "$ANIMS/$pa/bootanimation.zip" ] && prop_set "$DATA/state.prop" bootanim_active "$pa"
fi
id=$(prop_get "$DATA/state.prop" bootanim_active)
if [ -z "$id" ]; then
  echo "off" > "$LB"
  log "post-fs-data: no boot animation selected (bootanim_active empty)"
  exit 0
fi
log "post-fs-data: boot animation selected: $id"

cnt=$(cat "$ANIMS/boot_count" 2>/dev/null); case "$cnt" in ''|*[!0-9]*) cnt=0 ;; esac
cnt=$((cnt + 1)); echo "$cnt" > "$ANIMS/boot_count"
if [ "$cnt" -gt 2 ]; then
  prop_set "$DATA/state.prop" bootanim_active ""
  echo "disabled: the last two boots did not complete, custom animation turned off" > "$LB"
  log "post-fs-data: two incomplete boots, boot animation $id turned off"
  exit 0
fi

z=$ANIMS/$id/bootanimation.zip
want=$(prop_get "$ANIMS/$id/meta.prop" size)
if [ ! -f "$z" ]; then
  echo "skipped: animation file missing" > "$LB"; log "post-fs-data: $id zip missing ($z), ROM animation kept"; exit 0
fi
if [ "$(hex_at "$z" 0 4)" != 504b0304 ]; then
  echo "skipped: animation file not a zip" > "$LB"; log "post-fs-data: $id is not a zip (magic $(hex_at "$z" 0 4)), ROM animation kept"; exit 0
fi
# A boot animation must be STORED (method 0). Count deflated entries; if any
# exist the decoder plays nothing, so report it loudly instead of booting silent.
_defl=0
if [ -x /system/bin/unzip ]; then
  _defl=$(/system/bin/unzip -v "$z" 2>/dev/null | awk '{print $2}' | grep -c '^Defl')
fi
if [ "$_defl" -gt 0 ]; then
  echo "skipped: animation zip is compressed (Defl=$_defl)" > "$LB"
  log "post-fs-data: $id zip has $_defl deflated entries; bootanim will not play it. Re-import to rebuild stored."
  exit 0
fi

# The recorded size can be stale. Re-sync it from the file instead of refusing to
# boot the animation, but only when the zip is real and its hash still matches.
got=$(file_size "$z")
if [ "$got" != "$want" ]; then
  _sha=$(file_sha "$z")
  _rec=$(prop_get "$ANIMS/$id/meta.prop" sha256)
  if [ -n "$_rec" ] && [ "$_sha" != "$_rec" ]; then
    prop_set "$ANIMS/$id/meta.prop" size "$got"
    prop_set "$ANIMS/$id/meta.prop" sha256 "$_sha"
    log "post-fs-data: $id metadata was stale ($want -> $got), refreshed"
  elif [ -z "$_rec" ]; then
    prop_set "$ANIMS/$id/meta.prop" size "$got"
    log "post-fs-data: $id size recorded as $got"
  else
    echo "skipped: animation file failed its hash check" > "$LB"; log "post-fs-data: $id hash mismatch, ROM animation kept"; exit 0
  fi
fi

t=$(anim_target) || { echo "skipped: no boot animation file on this ROM" > "$LB"; log "post-fs-data: anim_target() found no bootanimation.zip"; exit 0; }
log "post-fs-data: target = $t"

chcon u:object_r:system_file:s0 "$z" 2>/dev/null
if ! mount -o bind "$z" "$t" 2>>"$LOG"; then
  echo "skipped: bind mount failed" > "$LB"; log "post-fs-data: bind mount of $id on $t failed (rc=$?)"; exit 0
fi
dark=${t%/*}/bootanimation-dark.zip
[ -f "$dark" ] && [ ! -L "$dark" ] && mount -o bind "$z" "$dark" 2>/dev/null

# bootanim has not started yet at post-fs-data, so nothing normally needs
# restarting. If a ROM variant did start it early, nudge it to re-read.
r=not_started
if [ "$SLS_TEST" != 1 ] && [ "$(getprop init.svc.bootanim)" = running ]; then
  setprop ctl.restart bootanim; r=restarted
fi
echo "mounted $id on $t ($r)" > "$LB"
log "post-fs-data: boot animation $id mounted on $t ($r) [size=$(file_size "$z"), stored]"
exit 0