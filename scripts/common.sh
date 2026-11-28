# Sweet Logo Studio shared helpers. Sourced by logo_tool.sh, customize.sh,
# uninstall.sh, action.sh and boot-completed.sh. POSIX sh / busybox ash.
# MODDIR must point at the module directory before this file is sourced.

MODID=sweet_logo_studio
DATA=/data/adb/$MODID
# Resolve a writable shared-storage root for import/export/backup.
# /sdcard is a symlink into /storage/self/primary, which does not exist in every
# mount namespace (the WebUI can run before storage is ready), so mkdir fails and
# the import list is permanently empty. Try the real paths in order and keep the
# first one that is actually writable.
sls_pick_sd() {
  for _b in /sdcard /storage/emulated/0 /data/media/0 /data/local/tmp/Starlight; do
    [ -d "$_b" ] || continue
    _t="$_b/SweetLogoStudio"
    mkdir -p "$_t/import" 2>/dev/null || continue
    [ -w "$_t/import" ] || continue
    echo "$_t"; return 0
  done
  echo "/data/local/tmp/Starlight"
}
SD=$(sls_pick_sd)
# Test harness only (tools/device_test.sh): redirect storage and use a regular
# file instead of the logo partition. Never set in normal use.
if [ "$SLS_TEST" = 1 ]; then
  DATA=${SLS_DATA:?}; SD=${SLS_SD:?}
fi
LOG=$DATA/logs/studio.log
LOG_MAX=1048576

. "$MODDIR/data/layout.sh"

# ---------------------------------------------------------------- logging
log() {
  mkdir -p "$DATA/logs" 2>/dev/null
  if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt "$LOG_MAX" ]; then
    mv -f "$LOG" "$LOG.1"
  fi
  echo "$(date '+%Y-%m-%d %H:%M:%S') [$$] $*" >> "$LOG"
}

# ---------------------------------------------------------------- json
json_esc() {
  printf '%s' "$1" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g'
}
# js KEY VALUE -> "key":"value"
js() { printf '"%s":"%s"' "$1" "$(json_esc "$2")"; }
# jn KEY NUMBER_OR_BOOL -> "key":value
# An empty or non-numeric value becomes null so the JSON stays valid.
jn() {
  case "${2:-}" in
    true|false) printf '"%s":%s' "$1" "$2" ;;
    ''|*[!0-9]*) printf '"%s":null' "$1" ;;
    *) printf '"%s":%s' "$1" "$2" ;;
  esac
}

# ---------------------------------------------------------------- props (key=value files)
prop_get() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | head -n 1; }
prop_set() {
  _f=$1; _k=$2; _v=$(printf '%s' "$3" | tr -d '\n')
  mkdir -p "$(dirname "$_f")"
  if [ -f "$_f" ] && grep -q "^$_k=" "$_f"; then
    _t="$_f.tmp.$$"
    awk -v k="$_k" -v v="$_v" 'BEGIN{FS=OFS="="} $1==k {print k "=" v; next} {print}' "$_f" > "$_t" && mv -f "$_t" "$_f"
  else
    echo "$_k=$_v" >> "$_f"
  fi
}

# ---------------------------------------------------------------- device
detect_device() {
  # 1. Exact hardware from the boot loader cert: M2101K6I = sweetin
  #     (Redmi Note 10 Pro Max), M2101K6G = sweet (Redmi Note 10 Pro).
  #     This is the only reliable indicator on ported ROMs where the vendor
  #     device prop is just "sweet" for both models.
  _cert=$(getprop ro.boot.cert)
  case "$_cert" in
    *M2101K6I*) echo "sweetin"; return 0 ;;
    *M2101K6G*|*M2101K6P*) echo "sweet"; return 0 ;;
  esac
  # 2. Vendor/device props that already distinguish the model.
  for _p in ro.product.vendor.device ro.product.device ro.build.product; do
    _d=$(getprop "$_p")
    case "$_d" in sweetin) echo "sweetin"; return 0 ;; esac
    case "$_d" in sweet) echo "sweet"; return 0 ;; esac
  done
  # 3. Board platform fallback (codename only, not model-specific).
  _b=$(getprop ro.board.platform)
  case "$_b" in sm6150|sm7150) echo "$_b"; return 0 ;; esac
  # 4. Vendor fingerprint fallback: only report the specific model when it is
  #     named explicitly; a "sweet"-only fingerprint stays ambiguous.
  _vf=$(getprop ro.vendor.build.fingerprint)
  case "$_vf" in *sweetin*) echo "sweetin"; return 0 ;; esac
  case "$_vf" in *sweet*) echo "sweet"; return 0 ;; esac
  getprop ro.product.device
  return 1
}

# Resolve the real logo block device; prints the node or nothing.
find_node() {
  if [ "$SLS_TEST" = 1 ]; then [ -f "$SLS_NODE" ] && { echo "$SLS_NODE"; return 0; }; return 1; fi
  for _n in /dev/block/bootdevice/by-name/logo /dev/block/by-name/logo; do
    [ -e "$_n" ] || continue
    _r=$(readlink -f "$_n")
    [ -b "$_r" ] && { echo "$_r"; return 0; }
  done
  return 1
}

node_size() {
  if [ "$SLS_TEST" = 1 ]; then stat -c %s "$1"; else blockdev --getsize64 "$1" 2>/dev/null; fi
}

# sha256 of the first IMAGE_SIZE bytes of the partition, bypassing the page cache.
# O_DIRECT is used when the kernel accepts it on this node (probed with one block),
# otherwise the buffers are flushed and a normal read is used.
node_sha() {
  _got=$(dd if="$1" bs="$BLOCK" count=1 iflag=direct 2>/dev/null | wc -c)
  if [ "$_got" -eq "$BLOCK" ]; then
    dd if="$1" bs="$BLOCK" count="$IMAGE_BLOCKS" iflag=direct 2>/dev/null | sha256sum | cut -c1-64
  else
    blockdev --flushbufs "$1" 2>/dev/null
    echo 1 > /proc/sys/vm/drop_caches 2>/dev/null
    dd if="$1" bs="$BLOCK" count="$IMAGE_BLOCKS" 2>/dev/null | sha256sum | cut -c1-64
  fi
}

file_sha() { sha256sum "$1" | cut -c1-64; }
file_size() { stat -c %s "$1" 2>/dev/null || echo 0; }

# ---------------------------------------------------------------- byte helpers
# hex_at FILE OFFSET LENGTH -> lowercase hex string
hex_at() {
  dd if="$1" bs=4096 iflag=skip_bytes,count_bytes skip="$2" count="$3" 2>/dev/null | od -An -v -tx1 | tr -d ' \n'
}

# Little-endian field readers for binary headers.
# Every BMP and DDPH header field is stored little-endian, so the bytes are read
# straight into an integer. Decoding the hex by hand is what produced nonsense
# like "6144bpp": the two bytes 18 00 are 24, not 0x1800.
# _le32 FILE OFFSET -> unsigned 32-bit value
_le32() {
  dd if="$1" bs=4096 iflag=skip_bytes,count_bytes skip="$2" count=4 2>/dev/null | od -An -tu4 | tr -d ' '
}
# _le16 FILE OFFSET -> unsigned 16-bit value
_le16() {
  dd if="$1" bs=4096 iflag=skip_bytes,count_bytes skip="$2" count=2 2>/dev/null | od -An -tu2 | tr -d ' '
}
# is_zero FILE OFFSET LENGTH -> status 0 when every byte is zero
is_zero() {
  _nz=$(dd if="$1" bs=4096 iflag=skip_bytes,count_bytes skip="$2" count="$3" 2>/dev/null | tr -d '\000' | wc -c)
  [ "$_nz" -eq 0 ]
}

# hdr_kind HEX54 -> reference | device_96dpi | device_72dpi | other | bad
# "other" means the fields that define the pixel layout match (BM, pixel offset 54,
# 40 byte info header, 1080 x 2400, 1 plane, 24 bpp, no compression) but metadata
# differs; such slots are re-wrapped in the reference header on import and are
# never written as they are.
hdr_kind() {
  case "$1" in
    "$HDR_REFERENCE") echo reference; return ;;
    "$HDR_DEVICE_96DPI") echo device_96dpi; return ;;
    "$HDR_DEVICE_72DPI") echo device_72dpi; return ;;
  esac
  _h=$1
  if [ "${#_h}" = 108 ] && [ "${_h:0:4}" = 424d ] && [ "${_h:20:8}" = 36000000 ] \
     && [ "${_h:28:8}" = 28000000 ] && [ "${_h:36:8}" = 38040000 ] && [ "${_h:44:8}" = 60090000 ] \
     && [ "${_h:52:4}" = 0100 ] && [ "${_h:56:4}" = 1800 ] && [ "${_h:60:8}" = 00000000 ]; then
    echo other
  else
    echo bad
  fi
}

# v_check FILE MODE
#   MODE strict: every slot header must be one of the three accepted headers.
#   MODE struct: slot headers may be "other" (import only).
# Sets V_ERR (empty on success) and V_KINDS (four header kinds). Returns 0 on success.
v_check() {
  _f=$1; _mode=$2; V_ERR=; V_KINDS=
  if [ ! -f "$_f" ]; then V_ERR="file not found"; return 1; fi
  _sz=$(file_size "$_f")
  if [ "$_sz" != "$IMAGE_SIZE" ]; then V_ERR="size $_sz, expected $IMAGE_SIZE"; return 1; fi
  if ! is_zero "$_f" 0 "$HEADER_OFFSET"; then V_ERR="bytes before 0x4000 are not zero"; return 1; fi
  if [ "$(hex_at "$_f" "$HEADER_OFFSET" 40)" != "$TABLE_HEX" ]; then V_ERR="magic or offset table differs"; return 1; fi
  if ! is_zero "$_f" $((HEADER_OFFSET + 40)) $((TABLE_END - HEADER_OFFSET - 40)); then V_ERR="bytes after the offset table are not zero"; return 1; fi
  _i=0
  for _off in $SLOT_OFFSETS; do
    _st=$((_off * BLOCK))
    _k=$(hdr_kind "$(hex_at "$_f" "$_st" 54)")
    case "$_k" in
      bad) if [ "$_mode" = strict ]; then V_ERR="slot $_i is not a 1080x2400 24-bit BMP"; return 1; fi; _k=other ;;
      other) if [ "$_mode" = strict ]; then V_ERR="slot $_i header is not an accepted header"; return 1; fi ;;
    esac
    if [ "$_mode" = strict ]; then
      # pi-lens-ignore: shellcheck:SC2034
      if ! is_zero "$_f" $((_st + BMP_SIZE)) $((SLOT_BYTES - BMP_SIZE)); then V_ERR="slot $_i tail is not zero"; return 1; fi
    fi
    V_KINDS="$V_KINDS $_k"
    _i=$((_i + 1))
  done
  V_KINDS=${V_KINDS# }
  return 0
}

# slot_sha FILE INDEX -> sha256 of the 7,776,054 byte BMP in that slot
slot_offset() { _idx=$1; set -- $SLOT_OFFSETS; shift "$_idx"; echo "$1"; }
slot_sha() {
  _o=$(slot_offset "$2")
  dd if="$1" bs=4096 skip="$_o" count="$BMP_SIZE" iflag=count_bytes 2>/dev/null | sha256sum | cut -c1-64
}

# anim_target -> the boot animation file this ROM reads.
#
# The original module only knew the AOSP/ColorOS-legacy locations. ColorOS 17 on
# sweetin keeps its animation in /my_product/media/bootanimation/, and oplus builds
# add per-resolution and back-screen variants, so the search is now:
#   1. an explicit override in state.prop (anim_target_path)
#   2. every known ROM location, including the my_* partitions
#   3. a bounded filesystem search as a last resort
# Prints the first existing file, or nothing.
anim_target() {
  if [ "$SLS_TEST" = 1 ]; then [ -f "$SLS_ANIM_TARGET" ] && { echo "$SLS_ANIM_TARGET"; return 0; }; return 1; fi

  # 1. explicit override chosen by the user in the WebUI
  _ov=$(prop_get "$DATA/state.prop" anim_target_path)
  case "$_ov" in
    /*) [ -f "$_ov" ] && { echo "$_ov"; return 0; } ;;
  esac

  # 2. known locations, most specific first
  for _t in \
    /my_product/media/bootanimation/bootanimation.zip \
    /my_region/media/bootanimation/bootanimation.zip \
    /my_bigball/media/bootanimation/bootanimation.zip \
    /my_carrier/media/bootanimation/bootanimation.zip \
    /my_company/media/bootanimation/bootanimation.zip \
    /my_engineering/media/bootanimation/bootanimation.zip \
    /my_manifest/media/bootanimation/bootanimation.zip \
    /product/media/bootanimation.zip \
    /system/product/media/bootanimation.zip \
    /oem/media/bootanimation.zip \
    /system/media/bootanimation.zip \
    /apex/com.android.bootanimation/etc/bootanimation.zip \
    /vendor/media/bootanimation.zip \
    /cust/media/bootanimation.zip \
    /data/local/bootanimation.zip ; do
    [ -f "$_t" ] && { echo "$_t"; return 0; }
  done

  # 3. last resort: bounded search of the read-only partitions
  for _r in /my_product /my_region /product /system_ext /system /oem /cust; do
    [ -d "$_r" ] || continue
    _f=$(find "$_r" -maxdepth 6 -name 'bootanimation.zip' -type f 2>/dev/null | head -n 1)
    [ -n "$_f" ] && { echo "$_f"; return 0; }
  done
  return 1
}

# find_busybox -> path of the root manager's busybox
find_busybox() {
  for _b in /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox /data/adb/magisk/busybox; do
    [ -x "$_b" ] && { echo "$_b"; return 0; }
  done
  return 1
}
