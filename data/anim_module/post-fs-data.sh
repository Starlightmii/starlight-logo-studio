# Minimal boot-animation module: bind-mounts the bundled bootanimation.zip over
# the ROM's animation file. Runs as post-fs-data.sh, before /system/bin/bootanimation
# starts, so the custom zip is what the binary actually reads.
#
# No partition is written, so dm-verity / AVB never see a change.
MODDIR=${0%/*}
ANIM=/data/adb/sweet_bootanim/bootanimation.zip
LOG=/data/adb/sweet_bootanim/anim.log

# Where the ROM keeps its animation. The first existing path wins.
target=""
for t in \
  /my_product/media/bootanimation/bootanimation.zip \
  /my_region/media/bootanimation/bootanimation.zip \
  /my_bigball/media/bootanimation/bootanimation.zip \
  /my_carrier/media/bootanimation/bootanimation.zip \
  /my_company/media/bootanimation/bootanimation.zip \
  /my_engineering/media/bootanimation/bootanimation.zip \
  /product/media/bootanimation.zip \
  /system/product/media/bootanimation.zip \
  /oem/media/bootanimation.zip \
  /system/media/bootanimation.zip \
  /vendor/media/bootanimation.zip \
  /cust/media/bootanimation.zip ; do
  [ -f "$t" ] && { target=$t; break; }
done

[ -n "$target" ] || { echo "$(date) no boot animation file on this ROM" >> "$LOG"; exit 0; }
[ -f "$ANIM" ] || { echo "$(date) $ANIM missing" >> "$LOG"; exit 0; }

chcon u:object_r:system_file:s0 "$ANIM" 2>/dev/null
if mount -o bind "$ANIM" "$target" 2>>"$LOG"; then
  dark=${target%/*}/bootanimation-dark.zip
  [ -f "$dark" ] && [ ! -L "$dark" ] && mount -o bind "$ANIM" "$dark" 2>/dev/null
  echo "$(date) mounted $ANIM on $target" >> "$LOG"
else
  echo "$(date) bind mount of $ANIM on $target failed" >> "$LOG"
fi
exit 0