#!/system/bin/sh
# Sweet Logo Studio root tool. Every root operation of the module happens here.
# Each call prints exactly one JSON line on stdout; details go to studio.log.
#
# The only block device this script ever writes is the logo partition, and only
# with an image that passed v_check strict (or the verified original backup).

if [ -z "$SLS_BB" ]; then
  for _b in /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox /data/adb/magisk/busybox; do
    if [ -x "$_b" ]; then
      export SLS_BB="$_b" ASH_STANDALONE=1
      exec "$_b" sh "$0" "$@"
    fi
  done
  echo '{"ok":false,"error":"no_busybox","message":"No root manager busybox found"}'
  exit 1
fi

[ -n "$MODDIR" ] || MODDIR=$(cd "${0%/*}/.." && pwd)
. "$MODDIR/scripts/common.sh"
umask 022

for _d in backup slots entries previews builds logs tmp; do mkdir -p "$DATA/$_d"; done
STATE=$DATA/state.prop
ORIG=$DATA/backup/logo_original.img
TMP=$DATA/tmp/w$$
mkdir -p "$TMP"
trap 'rm -rf "$TMP"' EXIT
MAX_BUILDS=5

ok() { printf '{"ok":true%s}\n' "${1:+,$1}"; exit 0; }
fail() {
  log "FAIL $1: $2"
  printf '{"ok":false,%s,%s}\n' "$(js error "$1")" "$(js message "$2")"
  exit 1
}

take_lock() {
  exec 9> "$DATA/lock"
  flock -n 9 || fail busy "Another Sweet Logo Studio operation is running"
}

# Background callers (the disable guard) wait instead of failing.
wait_lock() {
  exec 9> "$DATA/lock"
  flock -w 180 9 || fail busy "Another Sweet Logo Studio operation is running"
}
# Remember the logo and animation before the guard or restore_disable replaces them.
guard_save() {
  [ "$(prop_get "$STATE" guard_saved)" = 1 ] && return 0
  prop_set "$STATE" guard_prev_entry "$(prop_get "$STATE" current_entry)"
  prop_set "$STATE" guard_prev_anim "$(prop_get "$STATE" bootanim_active)"
  prop_set "$STATE" guard_saved 1
}

st_get() { prop_get "$STATE" "$1"; }
st_set() { prop_set "$STATE" "$1" "$2"; }

# ---------------------------------------------------------------- entries
efile() { echo "$DATA/entries/$1.prop"; }
valid_id() { case "$1" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac; return 0; }
need_entry() {
  valid_id "$1" || fail bad_id "Invalid entry id"
  [ -f "$(efile "$1")" ] || fail no_entry "Entry $1 not found"
}
eget() { prop_get "$(efile "$1")" "$2"; }
eset() { prop_set "$(efile "$1")" "$2" "$3"; }

sanitize_name() {
  _n=$(printf '%s' "$1" | tr -d '\000-\037' | tr -cd 'A-Za-z0-9 ._()+#&,:!-' | cut -c1-40 | sed 's/^ *//; s/ *$//')
  [ -n "$_n" ] || _n=Untitled
  printf '%s' "$_n"
}
safe_file() { printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_' | cut -c1-40; }

new_id() {
  printf '%s_%s_%s' "$1" "$(date +%Y%m%d%H%M%S)" "$(head -c 3 /dev/urandom | od -An -tx1 | tr -d ' \n')"
}

# entry_write ID NAME SOURCE "H0 H1 H2 H3" LOCKED SOURCE_FILE FRAME_TIME IMAGE_SHA
entry_write() {
  _f=$(efile "$1")
  {
    echo "id=$1"
    echo "name=$(sanitize_name "$2")"
    echo "source=$3"
    echo "slots=$4"
    echo "locked=$5"
    echo "hidden=0"
    echo "source_file=$(printf '%s' "$6" | tr -d '\n=' | cut -c1-120)"
    echo "frame_time=$7"
    echo "image_sha=$8"
    echo "created=$(date +%s)"
    echo "applied="
  } > "$_f.tmp" && mv -f "$_f.tmp" "$_f"
}

find_entry_by_slots() {
  for _e in "$DATA"/entries/*.prop; do
    [ -f "$_e" ] || continue
    if [ "$(prop_get "$_e" slots)" = "$1" ]; then basename "$_e" .prop; return 0; fi
  done
  return 1
}
find_entry_by_image() {
  [ -n "$1" ] || return 1
  for _e in "$DATA"/entries/*.prop; do
    [ -f "$_e" ] || continue
    if [ "$(prop_get "$_e" image_sha)" = "$1" ]; then basename "$_e" .prop; return 0; fi
  done
  return 1
}

# ---------------------------------------------------------------- slots
# store_slot IMAGE INDEX KIND -> prints the slot hash. KIND "other" re-wraps the
# pixels in the reference header; accepted headers are stored byte for byte.
store_slot() {
  _o=$(slot_offset "$2")
  if [ "$3" = other ]; then
    { cat "$MODDIR/data/ref_header.bin"
      dd if="$1" bs=4096 iflag=skip_bytes,count_bytes skip=$((_o * BLOCK + 54)) count="$PIXEL_BYTES" 2>/dev/null
    } > "$TMP/slot.bmp"
  else
    dd if="$1" bs=4096 skip="$_o" count="$BMP_SIZE" iflag=count_bytes 2>/dev/null > "$TMP/slot.bmp"
  fi
  [ "$(file_size "$TMP/slot.bmp")" = "$BMP_SIZE" ] || return 1
  _h=$(file_sha "$TMP/slot.bmp")
  if [ ! -f "$DATA/slots/$_h.bmp.gz" ]; then
    gzip -c -6 "$TMP/slot.bmp" > "$DATA/slots/$_h.bmp.gz.tmp" && mv -f "$DATA/slots/$_h.bmp.gz.tmp" "$DATA/slots/$_h.bmp.gz" || return 1
  fi
  rm -f "$TMP/slot.bmp"
  echo "$_h"
}

# split_image IMAGE (already v_check'ed, V_KINDS set) -> prints "H0 H1 H2 H3"
split_image() {
  _out=; _i=0
  for _k in $V_KINDS; do
    _h=$(store_slot "$1" "$_i" "$_k") || return 1
    _out="$_out $_h"
    _i=$((_i + 1))
  done
  echo "${_out# }"
}

# ---------------------------------------------------------------- build
# build_image "H0 H1 H2 H3" OUT -> sets B_SHA. Assembles zeros, the header block
# and the four slot BMPs at their offsets, then validates strictly and checks
# every slot hash.
build_image() {
  _slots=$1; _out=$2; B_SHA=
  for _h in $_slots; do
    [ -f "$DATA/slots/$_h.bmp.gz" ] || { B_ERR="slot $_h missing from library"; return 1; }
  done
  dd if=/dev/zero of="$_out" bs="$BLOCK" count="$IMAGE_BLOCKS" 2>/dev/null || { B_ERR="cannot create image"; return 1; }
  dd if="$MODDIR/data/header_block.bin" of="$_out" bs="$BLOCK" seek="$HEADER_BLOCK" conv=notrunc 2>/dev/null
  set -- $SLOT_OFFSETS
  for _h in $_slots; do
    zcat "$DATA/slots/$_h.bmp.gz" | dd of="$_out" bs="$BLOCK" seek="$1" conv=notrunc iflag=fullblock 2>/dev/null
    shift
  done
  if ! v_check "$_out" strict; then B_ERR="built image failed validation: $V_ERR"; return 1; fi
  _i=0
  for _h in $_slots; do
    [ "$(slot_sha "$_out" "$_i")" = "$_h" ] || { B_ERR="slot $_i content mismatch after build"; return 1; }
    _i=$((_i + 1))
  done
  B_SHA=$(file_sha "$_out")
  return 0
}

# entry_slots ID [entry|original] -> the four hashes to build
entry_slots() {
  _s=$(eget "$1" slots)
  if [ "$2" = original ] && [ -f "$(efile original)" ]; then
    set -- $_s; _a=$1; _c=$3
    set -- $(eget original slots)
    _s="$_a $2 $_c $4"
  fi
  echo "$_s"
}

prune_builds() {
  ls -t "$DATA"/builds/*.img 2>/dev/null | tail -n +$((MAX_BUILDS + 1)) | while read -r _f; do rm -f "$_f"; done
}

# build_cached SLOTS -> prints path of the built image in builds/ (named <sha>.img).
# Runs in a command substitution, so the error text goes to $TMP/berr.
bc_err() { cat "$TMP/berr" 2>/dev/null; }
build_cached() {
  build_image "$1" "$TMP/build.img" || { echo "$B_ERR" > "$TMP/berr"; return 1; }
  _dst="$DATA/builds/$B_SHA.img"
  if [ -f "$_dst" ] && [ "$(file_sha "$_dst")" = "$B_SHA" ]; then rm -f "$TMP/build.img"; touch "$_dst"
  else mv -f "$TMP/build.img" "$_dst"; fi
  prune_builds
  echo "$_dst"
}

# ---------------------------------------------------------------- backup
backup_sha() { cut -c1-64 "$ORIG.sha256" 2>/dev/null; }
backup_ok() { [ -f "$ORIG" ] && [ -n "$(backup_sha)" ] && [ "$(file_sha "$ORIG")" = "$(backup_sha)" ]; }

# ---------------------------------------------------------------- flash
# do_flash IMAGE KIND(strict|backup) DRY(0|1)
# Sets F_WRITTEN (0/1), F_ALREADY (0/1), F_SHA, F_BEFORE, F_READBACK. Fails with JSON on error.
do_flash() {
  _img=$1; _kind=$2; _dry=$3
  F_WRITTEN=0; F_ALREADY=0
  _node=$(find_node) || fail no_node "Logo partition not found"
  _ns=$(node_size "$_node")
  [ -n "$_ns" ] && [ "$_ns" -ge "$IMAGE_SIZE" ] || fail bad_node "Logo partition is smaller than the image"
  if [ "$_kind" = strict ]; then
    v_check "$_img" strict || fail invalid_image "Image rejected: $V_ERR"
    backup_ok || fail no_backup "Original backup missing or damaged; refusing to write"
  else
    backup_ok || fail no_backup "Original backup missing or damaged"
    [ "$(file_sha "$_img")" = "$(backup_sha)" ] || fail invalid_image "Not the original backup"
    v_check "$_img" struct || fail invalid_image "Backup rejected: $V_ERR"
  fi
  F_SHA=$(file_sha "$_img")
  F_BEFORE=$(node_sha "$_node")
  if [ "$F_BEFORE" = "$F_SHA" ]; then
    F_ALREADY=1; F_READBACK=$F_BEFORE
    log "flash: partition already holds $F_SHA"
    return 0
  fi
  if [ "$_dry" = 1 ]; then
    F_READBACK=$F_BEFORE
    log "flash: dry run, would write $F_SHA over $F_BEFORE"
    return 0
  fi
  log "flash: writing $F_SHA to $_node (was $F_BEFORE)"
  dd if="$_img" of="$_node" bs="$BLOCK" count="$IMAGE_BLOCKS" conv=fsync 2>>"$LOG"
  sync
  blockdev --flushbufs "$_node" 2>/dev/null
  if [ "$SLS_TEST" = 1 ] && [ "$SLS_FAULT" = 1 ]; then
    # Test harness only: corrupt one byte of the fake node to exercise auto restore.
    printf 'X' | dd of="$_node" bs=1 seek=$((HEADER_OFFSET + 100)) conv=notrunc 2>/dev/null
  fi
  F_READBACK=$(node_sha "$_node")
  if [ "$F_READBACK" = "$F_SHA" ]; then
    F_WRITTEN=1
    st_set partition_sha "$F_SHA"
    st_set last_written_sha "$F_SHA"
    log "flash: verified $F_SHA"
    return 0
  fi
  log "flash: VERIFY FAILED, read back $F_READBACK, restoring original"
  dd if="$ORIG" of="$_node" bs="$BLOCK" count="$IMAGE_BLOCKS" conv=fsync 2>>"$LOG"
  sync
  blockdev --flushbufs "$_node" 2>/dev/null
  _rb=$(node_sha "$_node")
  if [ "$_rb" = "$(backup_sha)" ]; then
    st_set partition_sha "$_rb"; st_set last_written_sha "$_rb"; st_set current_entry original
    fail verify_failed_restored "The written logo did not verify, so the original logo was put back and verified"
  fi
  fail verify_failed "Readback did not match and the automatic restore did not verify either. Android still boots; restore with fastboot flash logo using $SD/backup/logo_original.img"
}

# ---------------------------------------------------------------- import core
# import_image FILE NAME SOURCE SOURCE_FILE -> sets I_ID, I_DUP
import_image() {
  v_check "$1" struct || { I_ERR=$V_ERR; return 1; }
  _slots=$(split_image "$1") || { I_ERR="cannot store slots"; return 1; }
  I_DUP=0
  if I_ID=$(find_entry_by_slots "$_slots"); then I_DUP=1; return 0; fi
  case " $V_KINDS " in
    *" other "*) build_image "$_slots" "$TMP/probe.img" || { I_ERR=$B_ERR; return 1; }
                 _isha=$B_SHA; rm -f "$TMP/probe.img" ;;
    *) _isha=$(file_sha "$1") ;;
  esac
  I_ID=$(new_id "$3")
  entry_write "$I_ID" "$2" "$3" "$_slots" 0 "$4" "" "$_isha"
  log "import: $I_ID from $4 kinds=[$V_KINDS]"
  return 0
}

# Bring a file to exactly IMAGE_SIZE bytes: exact files are copied, longer files
# (whole partition dumps) are accepted only if everything past the image is zero.
normalize_image() {
  _sz=$(file_size "$1")
  if [ "$_sz" = "$IMAGE_SIZE" ]; then cp -f "$1" "$2"; return 0; fi
  if [ "$_sz" -gt "$IMAGE_SIZE" ] && is_zero "$1" "$IMAGE_SIZE" $((_sz - IMAGE_SIZE)); then
    head -c "$IMAGE_SIZE" "$1" > "$2"; return 0
  fi
  I_ERR="size $_sz bytes; a logo image is $IMAGE_SIZE bytes"
  return 1
}

in_import_dir() {
  case "$1" in "$SD/import/"*) ;; *) return 1 ;; esac
  case "$1" in *..*) return 1 ;; esac
  [ -f "$1" ]
}

zip_logo_member() {
  for _m in logo.img splash.img; do
    unzip -l "$1" 2>/dev/null | awk '{print $4}' | grep -qx "$_m" && { echo "$_m"; return 0; }
  done
  return 1
}

# A zip is a boot animation when it carries a desc.txt. Some packers put it in
# the root, others in a single subfolder, so look for it anywhere.
zip_is_anim() {
  unzip -l "$1" 2>/dev/null | awk '{print $4}' | grep -qiE '(^|/)desc\.txt$' && return 0
  return 1
}

# ---------------------------------------------------------------- universal import
# Identify a logo/splash image by its own header instead of by file name.
# Prints one of: logo | ddph | unknown
#   logo : Xiaomi "LOGO!!!!" layout, 4 slots of 1080x2400 BMP, header at 16384
#   ddph : Xiaomi "DDPH" splash layout, 4 BMPs of varying size, header at 0
img_kind() {
  _f=$1
  _sz=$(file_size "$_f")
  [ -n "$_sz" ] && [ "$_sz" -ge 16384 ] || { echo unknown; return 0; }
  if [ "$(hex_at "$_f" 16384 8)" = "4c4f474f21212121" ]; then echo logo; return 0; fi
  if [ "$(hex_at "$_f" 0 4)" = "44445048" ]; then echo ddph; return 0; fi
  echo unknown
}

# List the image members of a zip, one per line, best candidate first.
# Accepts the names the module always used plus the names real splash zips use.
zip_image_members() {
  unzip -l "$1" 2>/dev/null | awk 'NF>=4 {print $4}' | grep -iE \
    '(^|/)(logo|splash|boot_logo|bootlogo|logo\.img|splash\.img|bootanimation)\.?(img|bin|zip)?$' \
    | head -n 8
}

# Extract the first usable image member of a zip into $2.
# Returns 0 and sets Z_SRC to the member name, or 1 with Z_ERR set.
# Nothing is executed from the zip; only member bytes are read.
zip_extract_image() {
  _z=$1; _out=$2
  Z_SRC=; Z_ERR=
  _m=$(zip_logo_member "$_z")
  if [ -z "$_m" ]; then
    # fall back to any member that sniffs as a known image after extraction
    for _c in $(zip_image_members "$_z"); do
      unzip -p "$_z" "$_c" 2>/dev/null | head -c $((67108864 + 1)) > "$_out.part"
      case "$(img_kind "$_out.part")" in
        logo|ddph) _m=$_c; break ;;
      esac
    done
    rm -f "$_out.part"
  fi
  [ -n "$_m" ] || { Z_ERR="no logo image in this zip (expected logo.img, splash.img or a DDPH splash)"; return 1; }
  unzip -p "$_z" "$_m" 2>/dev/null | head -c $((67108864 + 1)) > "$_out" || {
    Z_ERR="cannot read $_m from the zip"; return 1
  }
  Z_SRC=$_m
  return 0
}

# ---------------------------------------------------------------- DDPH splash
# Convert one DDPH BMP (at OFF, byte size SZ) into a 1080x2400 slot written at
# OUT_OFF of image OUT. The source is letterboxed, never stretched, so a 1080x2340
# or 1053x2340 splash keeps its proportions.
# Sets D_ERR on failure.
ddph_slot() {
  _in=$1; _off=$2; _sz=$3; _out=$4; _out_off=$5
  D_ERR=
  [ $((_off + 54)) -le $(file_size "$_in") ] || { D_ERR="slot header out of range"; return 1; }
  [ "$(hex_at "$_in" "$_off" 2)" = "424d" ] || { D_ERR="slot is not a BMP"; return 1; }
  _w=$(_le32 "$_in" $((_off + 18)))
  _h=$(_le32 "$_in" $((_off + 22)))
  _bpp=$(_le16 "$_in" $((_off + 28)))
  _data=$(_le32 "$_in" $((_off + 10)))
  case "$_h" in -*|'') _h=$((-_h)) ;; esac
  [ -n "$_w" ] && [ -n "$_h" ] || { D_ERR="slot has no dimensions"; return 1; }
  [ "$_bpp" = 24 ] || { D_ERR="slot is not 24-bit (got ${_bpp}bpp)"; return 1; }
  [ "$_w" -gt 0 ] && [ "$_w" -le 4096 ] || { D_ERR="slot width $_w is out of range"; return 1; }
  [ "$_h" -gt 0 ] && [ "$_h" -le 4096 ] || { D_ERR="slot height $_h is out of range"; return 1; }

  _src=$((_off + _data))
  _row=$((_w * 3))
  _prow=$((1080 * 3))
  _top=$(( (2400 - _h) / 2 ))
  [ "$_top" -lt 0 ] && _top=0
  _bot=$((2400 - _h - _top))
  [ "$_bot" -lt 0 ] && _bot=0
  _left=$(( (1080 - _w) / 2 ))
  [ "$_left" -lt 0 ] && _left=0
  _right=$((1080 - _w - _left))
  [ "$_right" -lt 0 ] && _right=0

  # Fast path: a 1080-wide source already has the right stride, so the whole
  # pixel block moves in a single dd. The per-row loop below would spawn ~2400
  # processes per slot (about 20k per import) and take minutes on a phone.
  if [ "$_w" = 1080 ]; then
    _copy=$_h
    [ "$_copy" -gt 2400 ] && _copy=2400
    {
      cat "$MODDIR/data/ref_header.bin"
      [ "$_top" -gt 0 ] && dd if=/dev/zero bs="$_prow" count="$_top" 2>/dev/null
      dd if="$_in" bs="$_prow" skip="$_src" count="$_copy" iflag=skip_bytes 2>/dev/null
      [ "$_bot" -gt 0 ] && dd if=/dev/zero bs="$_prow" count="$_bot" 2>/dev/null
    } > "$TMP/slot.bmp"
  else
    # Narrow or wide sources need per-row padding. Rare, so keep it simple.
    {
      cat "$MODDIR/data/ref_header.bin"
      _y=0
      while [ "$_y" -lt 2400 ]; do
        _sy=$((_y - _top))
        if [ "$_sy" -ge 0 ] && [ "$_sy" -lt "$_h" ]; then
          [ "$_left" -gt 0 ] && dd if=/dev/zero bs=1 count=$((_left * 3)) 2>/dev/null
          dd if="$_in" bs=1 skip=$((_src + _sy * _row)) count="$_row" 2>/dev/null
          [ "$_right" -gt 0 ] && dd if=/dev/zero bs=1 count=$((_right * 3)) 2>/dev/null
        else
          dd if=/dev/zero bs="$_prow" count=1 2>/dev/null
        fi
        _y=$((_y + 1))
      done
    } > "$TMP/slot.bmp"
  fi

  [ "$(file_size "$TMP/slot.bmp")" = "$BMP_SIZE" ] || { D_ERR="converted slot is $(file_size "$TMP/slot.bmp") bytes, expected $BMP_SIZE"; return 1; }
  # _out_off is a block index (SLOT_OFFSETS is in 4096-byte blocks), so seek
  # takes it directly -- dividing by BLOCK wrote every slot at offset 0.
  dd if="$TMP/slot.bmp" of="$_out" bs="$BLOCK" seek="$_out_off" conv=notrunc 2>/dev/null
  rm -f "$TMP/slot.bmp"
  return 0
}

# ddph_to_logo IN OUT -> builds a LOGO!!!! image from a DDPH splash.
# The DDPH header is 16384 bytes; four BMPs follow back to back, each carrying
# its own byte size at offset 2. Sets D_ERR on failure.
ddph_to_logo() {
  _in=$1; _out=$2
  D_ERR=
  [ "$(hex_at "$_in" 0 4)" = "44445048" ] || { D_ERR="not a DDPH splash"; return 1; }
  _isz=$(file_size "$_in")
  dd if=/dev/zero of="$_out" bs="$BLOCK" count="$IMAGE_BLOCKS" 2>/dev/null || { D_ERR="cannot create image"; return 1; }
  dd if="$MODDIR/data/header_block.bin" of="$_out" bs="$BLOCK" seek="$HEADER_BLOCK" conv=notrunc 2>/dev/null

  _off=$HEADER_OFFSET
  set -- $SLOT_OFFSETS
  _i=0
  while [ "$_i" -lt 4 ]; do
    [ $((_off + 54)) -le "$_isz" ] || { D_ERR="DDPH has fewer than 4 slots"; return 1; }
    _sz=$(_le32 "$_in" $((_off + 2)))
    [ -n "$_sz" ] && [ "$_sz" -gt 54 ] || { D_ERR="slot $_i has a bad size"; return 1; }
    ddph_slot "$_in" "$_off" "$_sz" "$_out" "$1" || return 1
    _off=$((_off + _sz))
    shift
    _i=$((_i + 1))
  done
  v_check "$_out" struct || { D_ERR="converted image failed validation: $V_ERR"; return 1; }
  return 0
}

# ---------------------------------------------------------------- seed
seed_sync() {
  _seed=$MODDIR/data/seed
  for _s in "$_seed"/slots/*.bmp.gz; do
    [ -f "$_s" ] || continue
    _b=$(basename "$_s")
    [ -f "$DATA/slots/$_b" ] || cp -f "$_s" "$DATA/slots/$_b"
  done
  _n=0
  while IFS='|' read -r _id _name _src _h0 _h1 _h2 _h3 _isha; do
    [ -n "$_id" ] || continue
    if [ ! -f "$(efile "$_id")" ]; then
      entry_write "$_id" "$_name" pack "$_h0 $_h1 $_h2 $_h3" 1 "$_src" "" "$_isha"
      _n=$((_n + 1))
    fi
    [ -f "$DATA/previews/$_id.png" ] || cp -f "$_seed/previews/$_id.png" "$DATA/previews/$_id.png" 2>/dev/null
  done < "$_seed/packs.txt"
  SEED_ADDED=$_n
}

gc_slots() {
  _refs=$(cat "$DATA"/entries/*.prop 2>/dev/null | sed -n 's/^slots=//p' | tr ' ' '\n' | sort -u)
  for _s in "$DATA"/slots/*.bmp.gz; do
    [ -f "$_s" ] || continue
    _h=$(basename "$_s" .bmp.gz)
    echo "$_refs" | grep -qx "$_h" || { rm -f "$_s"; log "gc: removed slot $_h"; }
  done
}

# ---------------------------------------------------------------- zip writer
# Zip entries are deflate streams taken from gzip output (header 10 bytes,
# trailer CRC32 + size), so no zip binary is needed.
le16() { printf "\\$(printf %03o $(($1 & 255)))\\$(printf %03o $((($1 >> 8) & 255)))"; }
le32() { le16 $(($1 & 65535)); le16 $((($1 >> 16) & 65535)); }
ZN=0
zip_add() {
  _zip=$1; _name=$2; _src=$3; _attr=$4
  gzip -c -9 < "$_src" > "$TMP/z.gz" || return 1
  [ "$(hex_at "$TMP/z.gz" 0 4)" = 1f8b0800 ] || { log "zip: unexpected gzip header"; return 1; }
  _gs=$(file_size "$TMP/z.gz"); _cs=$((_gs - 18)); _us=$(file_size "$_src")
  _crc=$(tail -c 8 "$TMP/z.gz" | head -c 4 | od -An -tu4 | tr -d ' ')
  _off=$(file_size "$_zip"); _nl=${#_name}
  { printf 'PK\003\004'; le16 20; le16 0; le16 8; le16 0; le16 33
    le32 "$_crc"; le32 "$_cs"; le32 "$_us"; le16 "$_nl"; le16 0; printf '%s' "$_name"
  } >> "$_zip"
  tail -c +11 "$TMP/z.gz" | head -c "$_cs" >> "$_zip"
  { printf 'PK\001\002'; le16 798; le16 20; le16 0; le16 8; le16 0; le16 33
    le32 "$_crc"; le32 "$_cs"; le32 "$_us"; le16 "$_nl"; le16 0; le16 0; le16 0; le16 0
    le32 "$_attr"; le32 "$_off"; printf '%s' "$_name"
  } >> "$TMP/cd"
  ZN=$((ZN + 1))
  rm -f "$TMP/z.gz"
}
zip_end() {
  _cdo=$(file_size "$1"); _cds=$(file_size "$TMP/cd")
  cat "$TMP/cd" >> "$1"
  { printf 'PK\005\006'; le16 0; le16 0; le16 "$ZN"; le16 "$ZN"; le32 "$_cds"; le32 "$_cdo"; le16 0; } >> "$1"
}

# ---------------------------------------------------------------- json views
entry_json() {
  _f=$(efile "$1")
  _cur=false; [ -n "$2" ] && [ "$(prop_get "$_f" image_sha)" = "$2" ] && _cur=true
  _prev=false; { [ -f "$DATA/previews/$1.png" ] || [ -f "$DATA/previews/$1.jpg" ]; } && _prev=true
  _ap=$(prop_get "$_f" applied); _cnt=0; _last=0
  for _t in $_ap; do _cnt=$((_cnt + 1)); _last=$_t; done
  _sl=$(prop_get "$_f" slots | sed 's/ /","/g')
  printf '{%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,"slots":["%s"]}' \
    "$(js id "$1")" "$(js name "$(prop_get "$_f" name)")" "$(js source "$(prop_get "$_f" source)")" \
    "$(js source_file "$(prop_get "$_f" source_file)")" "$(js frame_time "$(prop_get "$_f" frame_time)")" \
    "$(jn created "$(prop_get "$_f" created)")" "$(jn applied_count "$_cnt")" "$(jn applied_last "$_last")" \
    "$(jn locked "$([ "$(prop_get "$_f" locked)" = 1 ] && echo true || echo false)")" \
    "$(jn hidden "$([ "$(prop_get "$_f" hidden)" = 1 ] && echo true || echo false)")" \
    "$(js image_sha "$(prop_get "$_f" image_sha)")" "$(jn current "$_cur")" "$(jn preview "$_prev")" "$_sl"
}

# Recovery-flashable zip (TWRP / OrangeFox) that writes the original backup back.
# It works with the module disabled, removed, or on another ROM.
make_restore_zip() {
  backup_ok || return 1
  mkdir -p "$SD/backup" 2>/dev/null || return 1
  rm -f "$TMP/cd"; : > "$TMP/cd"; : > "$TMP/r.zip"; ZN=0
  echo "$(backup_sha)  logo.img" > "$TMP/r.sha256"
  echo '# Not used: update-binary is a POSIX shell installer.' > "$TMP/r.us"
  zip_add "$TMP/r.zip" META-INF/com/google/android/update-binary "$MODDIR/data/recovery_template/update-binary" 2179792896 &&
  zip_add "$TMP/r.zip" META-INF/com/google/android/updater-script "$TMP/r.us" 2175008768 &&
  zip_add "$TMP/r.zip" logo.img.sha256 "$TMP/r.sha256" 2175008768 &&
  zip_add "$TMP/r.zip" logo.img "$ORIG" 2175008768 || return 1
  zip_end "$TMP/r.zip"
  [ "$(unzip -p "$TMP/r.zip" logo.img | sha256sum | cut -c1-64)" = "$(backup_sha)" ] || return 1
  cp -f "$TMP/r.zip" "$SD/backup/restore_original_logo.zip"
}

# ================================================================= commands
cmd=$1; [ $# -gt 0 ] && shift

case "$cmd" in

info)
  _node=$(find_node); _det=$(detect_device); _sel=$(st_get device_selected)
  _psha=; _ns=
  if [ -n "$_node" ]; then
    _ns=$(node_size "$_node")
    # Cache the partition hash: reading all 31 MB on every WebUI refresh is the
    # main cause of the slow initial load. Re-read only on the first call or when
    # there is no cached value; the hash only changes when the logo is written.
    _cached=$(st_get partition_sha)
    if [ -n "$_cached" ] && [ "$_cached" != 0 ]; then _psha=$_cached; else _psha=$(node_sha "$_node"); st_set partition_sha "$_psha"; fi
  fi
  _cur=$(find_entry_by_image "$_psha" || echo external)
  _bok=false; backup_ok && _bok=true
  _ver=$(sed -n 's/^version=//p' "$MODDIR/module.prop")
  _ksu=$(/data/adb/ksud -V 2>/dev/null | head -n 1)
  ok "$(js device_detected "$_det"),$(js device_selected "${_sel:-auto}"),$(js node "$_node"),$(jn node_size "${_ns:-0}"),$(js partition_sha "$_psha"),$(js current_entry "$_cur"),$(jn backup_ok "$_bok"),$(js backup_sha "$(backup_sha)"),$(js backup_sd "$SD/backup/logo_original.img"),$(js last_written_sha "$(st_get last_written_sha)"),$(js pending_reapply "$(st_get pending_reapply)"),$(js pending_detected "$(st_get pending_detected)"),$(js slot13_default "$(st_get slot13_default)"),$(jn dry_run "$([ "$(st_get dry_run)" = 1 ] && echo true || echo false)"),$(jn purge_on_uninstall "$([ "$(st_get purge_on_uninstall)" = 1 ] && echo true || echo false)"),$(js version "$_ver"),$(js root "${_ksu:-unknown}"),$(js busybox "$SLS_BB")"
  ;;

list)
  _psha=$(st_get partition_sha); _out=; _sep=
  for _e in "$DATA"/entries/*.prop; do
    [ -f "$_e" ] || continue
    _id=$(basename "$_e" .prop)
    _out="$_out$_sep$(entry_json "$_id" "$_psha")"; _sep=,
  done
  ok "\"entries\":[$_out]"
  ;;

validate)
  _f=$1
  [ -f "$_f" ] || fail no_file "File not found"
  normalize_image "$_f" "$TMP/v.img" || fail invalid_image "$I_ERR"
  if v_check "$TMP/v.img" strict; then ok "$(jn valid true),$(js mode strict),$(js kinds "$V_KINDS"),$(js sha256 "$(file_sha "$TMP/v.img")")"; fi
  if v_check "$TMP/v.img" struct; then ok "$(jn valid true),$(js mode import),$(js kinds "$V_KINDS"),$(js sha256 "$(file_sha "$TMP/v.img")")"; fi
  ok "$(jn valid false),$(js reason "$V_ERR")"
  ;;

build)
  need_entry "$1"
  _s13=$(st_get slot13_default); [ "$2" = --slot13 ] && _s13=$3
  _p=$(build_cached "$(entry_slots "$1" "$_s13")") || fail build_failed "$(bc_err)"
  ok "$(js image "$_p"),$(js sha256 "$(basename "$_p" .img)")"
  ;;

apply)
  take_lock
  need_entry "$1"; _id=$1; shift
  _s13=$(st_get slot13_default); _dry=$(st_get dry_run)
  while [ $# -gt 0 ]; do
    case "$1" in
      --slot13) _s13=$2; shift ;;
      --dry-run) _dry=1 ;;
    esac
    shift
  done
  case "$_s13" in entry|original) ;; *) _s13=entry ;; esac
  log "apply: $_id slot13=$_s13 dry=$_dry"
  _p=$(build_cached "$(entry_slots "$_id" "$_s13")") || fail build_failed "$(bc_err)"
  do_flash "$_p" strict "${_dry:-0}"
  if [ "$F_WRITTEN" = 1 ] || [ "$F_ALREADY" = 1 ]; then
    if [ "$F_WRITTEN" = 1 ]; then eset "$_id" applied "$(eget "$_id" applied) $(date +%s)"; fi
    [ "$_s13" = entry ] && [ -z "$(eget "$_id" image_sha)" ] && eset "$_id" image_sha "$F_SHA"
    st_set current_entry "$(find_entry_by_image "$F_SHA" || echo "$_id")"
    st_set partition_sha "$F_SHA"; st_set last_written_sha "$F_SHA"
    st_set pending_reapply ""; st_set pending_detected ""
  fi
  ok "$(js entry "$_id"),$(js slot13 "$_s13"),$(js sha256 "$F_SHA"),$(js before "$F_BEFORE"),$(js readback "$F_READBACK"),$(jn written "$([ "$F_WRITTEN" = 1 ] && echo true || echo false)"),$(jn already "$([ "$F_ALREADY" = 1 ] && echo true || echo false)"),$(jn dry_run "$([ "${_dry:-0}" = 1 ] && echo true || echo false)")"
  ;;

restore)
  take_lock
  _dry=$(st_get dry_run); [ "$1" = --dry-run ] && _dry=1
  log "restore: dry=$_dry"
  do_flash "$ORIG" backup "${_dry:-0}"
  if [ "$F_WRITTEN" = 1 ] || [ "$F_ALREADY" = 1 ]; then
    st_set current_entry original; st_set partition_sha "$F_SHA"; st_set last_written_sha "$F_SHA"
    st_set pending_reapply ""; st_set pending_detected ""
  fi
  ok "$(js sha256 "$F_SHA"),$(js readback "$F_READBACK"),$(jn written "$([ "$F_WRITTEN" = 1 ] && echo true || echo false)"),$(jn already "$([ "$F_ALREADY" = 1 ] && echo true || echo false)"),$(jn dry_run "$([ "${_dry:-0}" = 1 ] && echo true || echo false)")"
  ;;

scan)
  mkdir -p "$SD/import" "$SD/export" "$SD/backup"
  _out=; _sep=
  for _f in "$SD"/import/*; do
    [ -f "$_f" ] || continue
    _n=$(basename "$_f"); _t=other
    case "$(echo "$_n" | tr 'A-Z' 'a-z')" in
      *.zip)
        # A zip with desc.txt is an animated boot logo, not a still. Classify it
        # separately so the WebUI offers it as an animation instead of hiding it.
        if zip_is_anim "$_f"; then
          _t=zip_anim
        else
          _t=zip; zip_logo_member "$_f" >/dev/null || _t=zip_nologo
        fi ;;
      *.img|*.bin) _t=img ;;
      *.png) _t=png ;;
      *.jpg|*.jpeg) _t=jpg ;;
      *.webp) _t=webp ;;
      *.gif) _t=gif ;;
      *.mp4|*.m4v|*.webm|*.mkv|*.mov) _t=video ;;
    esac
    _out="$_out$_sep{$(js name "$_n"),$(js path "$_f"),$(js type "$_t"),$(jn size "$(file_size "$_f")"),$(jn mtime "$(stat -c %Y "$_f")")}"; _sep=,
  done
  ok "$(js dir "$SD/import"),\"files\":[$_out]"
  ;;

import)
  take_lock
  _f=$1
  in_import_dir "$_f" || fail bad_path "Only files in $SD/import can be imported"
  _base=$(basename "$_f")
  _name=${_base%.*}
  _src=img
  case "$(echo "$_base" | tr 'A-Z' 'a-z')" in
    *.zip)
      # A bootanimation.zip (desc.txt + part dirs) is an animated logo, not a
      # still image: hand it to the animation engine unchanged.
      if zip_is_anim "$_f"; then
        # anim_import is a case branch of anim_main, and anim.sh is only sourced
        # in the anim_* branch, so load it here before dispatching.
        . "$MODDIR/scripts/anim.sh"
        anim_main anim_import "$_f" "$_name"
        exit 0
      fi
      # Universal zip import: any member that sniffs as a LOGO!!!! image or a
      # DDPH splash is accepted. Nothing in the zip is executed, only bytes read.
      zip_extract_image "$_f" "$TMP/in.img" || fail no_logo "$Z_ERR"
      _src="zip:$Z_SRC" ;;
    *)
      head -c $((67108864 + 1)) "$_f" > "$TMP/in.img" ;;
  esac

  # Universal image import: accept the Xiaomi LOGO!!!! layout and the Xiaomi
  # DDPH splash layout. A DDPH splash is converted to the logo layout by
  # re-wrapping its first BMP as a 1080x2400 slot, so it applies to the logo
  # partition like any other entry.
  _kind=$(img_kind "$TMP/in.img")
  case "$_kind" in
    logo)
      normalize_image "$TMP/in.img" "$TMP/n.img" || fail invalid_image "$I_ERR"
      import_image "$TMP/n.img" "$_name" "$_src" "$_base" || fail invalid_image "$I_ERR" ;;
    ddph)
      ddph_to_logo "$TMP/in.img" "$TMP/n.img" || fail invalid_image "${D_ERR:-cannot convert this DDPH splash}"
      import_image "$TMP/n.img" "$_name" "$_src" "$_base" || fail invalid_image "$I_ERR" ;;
    *)
      fail invalid_image "Unrecognised image: expected a LOGO!!!! logo.img or a DDPH splash.img (got $(file_size "$TMP/in.img") bytes)" ;;
  esac
  ok "$(js id "$I_ID"),$(jn duplicate "$([ "$I_DUP" = 1 ] && echo true || echo false)"),$(js kinds "$V_KINDS"),$(js format "$_kind")"
  ;;

create)
  # create SOURCE NAME H0 H2 [SOURCE_FILE] [FRAME_TIME]
  take_lock
  _src=$1; _name=$2; _h0=$3; _h2=$4; _sf=$5; _ft=$6
  case "$_src" in image|video|text) ;; *) fail bad_source "Unknown source" ;; esac
  for _h in "$_h0" "$_h2"; do
    case "$_h" in *[!0-9a-f]*|'') fail bad_slot "Invalid slot hash" ;; esac
    [ "${#_h}" = 64 ] && [ -f "$DATA/slots/$_h.bmp.gz" ] || fail bad_slot "Slot not uploaded"
  done
  [ -f "$(efile original)" ] || fail no_original "Original entry missing"
  set -- $(eget original slots)
  _slots="$_h0 $2 $_h2 $4"
  if _id=$(find_entry_by_slots "$_slots"); then ok "$(js id "$_id"),$(jn duplicate true)"; fi
  build_image "$_slots" "$TMP/probe.img" || fail build_failed "$B_ERR"
  _id=$(new_id "$_src")
  entry_write "$_id" "$_name" "$_src" "$_slots" 0 "$_sf" "$_ft" "$B_SHA"
  log "create: $_id from $_src $_sf"
  ok "$(js id "$_id"),$(jn duplicate false)"
  ;;

up_begin)
  case "$1" in ''|*[!a-z0-9]*) fail bad_token "Invalid token" ;; esac
  : > "$DATA/tmp/up_$1.b64"
  ok
  ;;

up_append)
  case "$1" in ''|*[!a-z0-9]*) fail bad_token "Invalid token" ;; esac
  [ -f "$DATA/tmp/up_$1.b64" ] || fail bad_token "Upload not started"
  case "$2" in *[!A-Za-z0-9+/=]*) fail bad_data "Invalid base64" ;; esac
  printf '%s' "$2" >> "$DATA/tmp/up_$1.b64"
  ok "$(jn size "$(file_size "$DATA/tmp/up_$1.b64")")"
  ;;

up_finish)
  # up_finish TOKEN slotgz SHA          (SHA of the decompressed BMP)
  # up_finish TOKEN preview SHA ENTRY   (SHA of the JPEG bytes)
  case "$1" in ''|*[!a-z0-9]*) fail bad_token "Invalid token" ;; esac
  _up="$DATA/tmp/up_$1.b64"; [ -f "$_up" ] || fail bad_token "Upload not started"
  base64 -d "$_up" > "$TMP/blob" 2>/dev/null || { rm -f "$_up"; fail bad_data "base64 decode failed"; }
  rm -f "$_up"
  case "$2" in
    slotgz)
      zcat "$TMP/blob" > "$TMP/slot.bmp" 2>/dev/null || fail bad_data "gzip decode failed"
      [ "$(file_size "$TMP/slot.bmp")" = "$BMP_SIZE" ] || fail bad_data "BMP has the wrong size"
      [ "$(hex_at "$TMP/slot.bmp" 0 54)" = "$HDR_REFERENCE" ] || fail bad_data "BMP header is not the reference header"
      _h=$(file_sha "$TMP/slot.bmp")
      [ "$_h" = "$3" ] || fail hash_mismatch "Device hash $_h differs from WebUI hash $3"
      [ -f "$DATA/slots/$_h.bmp.gz" ] || { gzip -c -6 "$TMP/slot.bmp" > "$DATA/slots/$_h.bmp.gz.tmp" && mv -f "$DATA/slots/$_h.bmp.gz.tmp" "$DATA/slots/$_h.bmp.gz"; }
      ok "$(js sha256 "$_h")"
      ;;
    preview)
      need_entry "$4"
      _h=$(file_sha "$TMP/blob")
      [ "$_h" = "$3" ] || fail hash_mismatch "Preview hash mismatch"
      [ "$(file_size "$TMP/blob")" -lt 2097152 ] || fail bad_data "Preview too large"
      [ "$(hex_at "$TMP/blob" 0 3)" = ffd8ff ] || fail bad_data "Preview is not a JPEG"
      mv -f "$TMP/blob" "$DATA/previews/$4.jpg"; rm -f "$DATA/previews/$4.png"
      ok
      ;;
    *) fail bad_kind "Unknown upload kind" ;;
  esac
  ;;

preview)
  need_entry "$1"
  if [ -f "$DATA/previews/$1.jpg" ]; then _p="$DATA/previews/$1.jpg"; _mt=image/jpeg
  elif [ -f "$DATA/previews/$1.png" ]; then _p="$DATA/previews/$1.png"; _mt=image/png
  else fail no_preview "No preview yet"; fi
  ok "\"data\":\"data:$_mt;base64,$(base64 -w 0 "$_p")\""
  ;;

slotsize)
  case "$1" in *[!0-9a-f]*|'') fail bad_slot "Invalid slot hash" ;; esac
  [ -f "$DATA/slots/$1.bmp.gz" ] || fail bad_slot "Slot not found"
  ok "$(jn size "$(file_size "$DATA/slots/$1.bmp.gz")"),$(jn chunk 786432)"
  ;;

slotchunk)
  case "$1" in *[!0-9a-f]*|'') fail bad_slot "Invalid slot hash" ;; esac
  case "$2" in *[!0-9]*|'') fail bad_index "Invalid chunk" ;; esac
  [ -f "$DATA/slots/$1.bmp.gz" ] || fail bad_slot "Slot not found"
  ok "\"data\":\"$(dd if="$DATA/slots/$1.bmp.gz" bs=786432 skip="$2" count=1 2>/dev/null | base64 -w 0)\""
  ;;

filechunk)
  in_import_dir "$1" || fail bad_path "Only files in $SD/import can be read"
  case "$2" in *[!0-9]*|'') fail bad_index "Invalid chunk" ;; esac
  ok "\"data\":\"$(dd if="$1" bs=786432 skip="$2" count=1 2>/dev/null | base64 -w 0)\""
  ;;

stage)
  # Copy an import file into webroot/stage/ so the WebView can stream it by URL.
  in_import_dir "$1" || fail bad_path "Only files in $SD/import can be staged"
  rm -rf "$MODDIR/webroot/stage"; mkdir -p "$MODDIR/webroot/stage"
  _ext=$(echo "${1##*.}" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9')
  _n="media_$(date +%s).$_ext"
  cp -f "$1" "$MODDIR/webroot/stage/$_n" || fail stage_failed "Copy failed"
  chmod 644 "$MODDIR/webroot/stage/$_n"
  ok "$(js url "stage/$_n"),$(jn size "$(file_size "$1")")"
  ;;

unstage)
  rm -rf "$MODDIR/webroot/stage"
  ok
  ;;

export)
  need_entry "$1"; _id=$1; _fmt=$2
  _s13=$(st_get slot13_default); [ "$3" = --slot13 ] && _s13=$4
  mkdir -p "$SD/export"
  _p=$(build_cached "$(entry_slots "$_id" "$_s13")") || fail build_failed "$(bc_err)"
  B_SHA=$(basename "$_p" .img)
  _nm=$(safe_file "$(eget "$_id" name)")
  case "$_fmt" in
    img)
      _dst="$SD/export/${_nm}_logo.img"
      cp -f "$_p" "$_dst" && echo "$B_SHA  ${_nm}_logo.img" > "$_dst.sha256" || fail export_failed "Copy failed"
      ;;
    zip)
      _dst="$SD/export/${_nm}_splash.zip"
      rm -f "$_dst" "$TMP/cd"; : > "$TMP/cd"; : > "$TMP/out.zip"
      echo "$B_SHA  logo.img" > "$TMP/logo.img.sha256"
      printf '# Not used: update-binary is a POSIX shell installer.\n' > "$TMP/updater-script"
      zip_add "$TMP/out.zip" META-INF/com/google/android/update-binary "$MODDIR/data/recovery_template/update-binary" 2179792896 &&
      zip_add "$TMP/out.zip" META-INF/com/google/android/updater-script "$TMP/updater-script" 2175008768 &&
      zip_add "$TMP/out.zip" logo.img.sha256 "$TMP/logo.img.sha256" 2175008768 &&
      zip_add "$TMP/out.zip" logo.img "$_p" 2175008768 || fail export_failed "Zip build failed"
      zip_end "$TMP/out.zip"
      # Self check: the zip must give back the exact image.
      [ "$(unzip -p "$TMP/out.zip" logo.img | sha256sum | cut -c1-64)" = "$B_SHA" ] || fail export_failed "Zip self check failed"
      cp -f "$TMP/out.zip" "$_dst" || fail export_failed "Copy failed"
      ;;
    *) fail bad_format "Format must be img or zip" ;;
  esac
  log "export: $_id $_fmt -> $_dst"
  ok "$(js path "$_dst"),$(js sha256 "$B_SHA")"
  ;;

rename)
  need_entry "$1"
  eset "$1" name "$(sanitize_name "$2")"
  ok "$(js name "$(eget "$1" name)")"
  ;;

hide)
  need_entry "$1"
  case "$2" in 0|1) ;; *) fail bad_value "Use 0 or 1" ;; esac
  eset "$1" hidden "$2"
  ok
  ;;

delete)
  take_lock
  need_entry "$1"
  [ "$(eget "$1" locked)" = 1 ] && fail locked "Built-in entries cannot be deleted; hide them instead"
  [ "$(eget "$1" image_sha)" = "$(st_get partition_sha)" ] && fail in_use "This logo is on the partition now"
  rm -f "$(efile "$1")" "$DATA/previews/$1.jpg" "$DATA/previews/$1.png"
  gc_slots
  log "delete: $1"
  ok
  ;;

settings)
  case "$1" in
    device_selected) case "$2" in auto|sweet|sweetin) ;; *) fail bad_value "auto, sweet or sweetin" ;; esac ;;
    slot13_default) case "$2" in entry|original) ;; *) fail bad_value "entry or original" ;; esac ;;
    dry_run|purge_on_uninstall|logging) case "$2" in 0|1) ;; *) fail bad_value "0 or 1" ;; esac ;;
    anim_target_path) case "$2" in ""|/*) ;; *) fail bad_value "absolute path or empty" ;; esac ;;
    *) fail bad_key "Unknown setting" ;;
  esac
  st_set "$1" "$2"
  log "settings: $1=$2"
  ok
  ;;

dismiss)
  st_set pending_reapply ""; st_set pending_detected ""
  ok
  ;;

log)
  _d=$(tail -n 200 "$LOG" 2>/dev/null | tr -d '\000-\011\013-\037' | sed 's/\\/\\\\/g; s/"/\\"/g' | awk '{printf "%s\\n", $0}')
  ok "\"data\":\"$_d\""
  ;;

fwinfo)
  # Firmware build strings from the bootloader-side partitions (read only).
  _out=; _sep=
  for _p in xbl abl tz aop hyp modem keymaster; do
    _n=/dev/block/bootdevice/by-name/$_p; [ -e "$_n" ] || continue
    _v=$(dd if="$_n" bs=1048576 count=16 2>/dev/null | strings -n 10 | grep -oE '(QC|OEM)_IMAGE_VERSION_STRING=[^ ]+' | sed 's/_IMAGE_VERSION_STRING=/:/' | sort -u | xargs)
    _s=$(dd if="$_n" bs=1048576 2>/dev/null | sha256sum | cut -c1-64)
    _out="$_out$_sep{$(js part "$_p"),$(js version "$_v"),$(js sha256 "$_s")}"; _sep=,
  done
  ok "$(js vendor_fingerprint "$(getprop ro.vendor.build.fingerprint)"),\"parts\":[$_out]"
  ;;

jslog)
  log "webui: $(printf '%s' "$*" | cut -c1-500)"
  ok
  ;;

log_tail)
  # log_tail [N] -> last N lines of studio.log (default 120, max 500).
  _n=${1:-120}
  case "$_n" in ''|*[!0-9]*) _n=120 ;; esac
  [ "$_n" -ge 10 ] && [ "$_n" -le 500 ] || _n=120
  # Each element must be a JSON string, not a key/value pair, or the whole
  # response fails to parse and the WebUI shows nothing.
  _out=; _sep=
  while IFS= read -r _l; do
    [ -n "$_l" ] || continue
    _out="$_out$_sep\"$(json_esc "$_l")\""; _sep=,
  done <<EOF
$(tail -n "$_n" "$LOG" 2>/dev/null)
EOF
  ok "\"lines\":[$_out]"
  ;;

fwcheck)
  # Boot check. Reads the partition only; never writes it.
  take_lock
  _node=$(find_node) || ok "$(js result no_node)"
  _cur=$(node_sha "$_node"); _last=$(st_get last_written_sha)
  st_set partition_sha "$_cur"
  if [ -z "$_last" ] || [ "$_cur" = "$_last" ]; then
    [ -z "$_last" ] && st_set last_written_sha "$_cur"
    ok "$(js result unchanged)"
  fi
  _prev=$(st_get current_entry)
  log "fwcheck: partition changed outside the module ($_last -> $_cur)"
  if _id=$(find_entry_by_image "$_cur"); then
    :
  else
    dd if="$_node" of="$TMP/fw.img" bs="$BLOCK" count="$IMAGE_BLOCKS" 2>/dev/null
    if import_image "$TMP/fw.img" "Detected logo $(date +%Y-%m-%d)" detected "logo partition"; then
      _id=$I_ID
    else
      log "fwcheck: new partition content does not match the layout: $I_ERR"
      st_set last_written_sha "$_cur"
      st_set pending_detected invalid
      ok "$(js result invalid)"
    fi
  fi
  st_set current_entry "$_id"
  st_set last_written_sha "$_cur"
  st_set pending_detected "$_id"
  [ -n "$_prev" ] && [ "$_prev" != "$_id" ] && st_set pending_reapply "$_prev"
  ok "$(js result detected),$(js entry "$_id")"
  ;;

install)
  # Called by customize.sh with MODDIR pointing at the staged module.
  _dev=$(detect_device) || fail unsupported_device "This module supports only sweet and sweetin (found: $_dev)"
  _node=$(find_node) || fail no_node "Logo partition not found"
  _ns=$(node_size "$_node")
  [ -n "$_ns" ] && [ "$_ns" -ge "$IMAGE_SIZE" ] || fail bad_node "Logo partition is $_ns bytes, smaller than $IMAGE_SIZE"
  dd if="$_node" of="$TMP/dump.img" bs="$BLOCK" count="$IMAGE_BLOCKS" 2>/dev/null
  # Universal layout tolerance: recognize the LOGO!!!! layout when present, but on
  # a ROM whose logo partition is a different / unrecognized layout we do NOT try
  # to reinterpret it. We back the partition up as an opaque image and proceed so
  # install never fails on a foreign layout.
  if v_check "$TMP/dump.img" struct; then
    _LAYOUT=logo
  else
    _LAYOUT=unknown
    log "install: logo partition layout not recognized ($V_ERR); backing up opaque. The module can only write the LOGO!!!! layout."
  fi
  _new_backup=false
  if [ -f "$ORIG" ]; then
    backup_ok || fail backup_damaged "The existing original backup fails its hash check; not touching anything"
  else
    cp -f "$TMP/dump.img" "$ORIG.tmp" && mv -f "$ORIG.tmp" "$ORIG"
    file_sha "$ORIG" > "$ORIG.sha256"
    _new_backup=true
    if [ "$_LAYOUT" = logo ]; then
      _slots=$(split_image "$ORIG") || fail store_failed "Could not store the original slots"
      case " $V_KINDS " in
        *" other "*) build_image "$_slots" "$TMP/probe.img" || fail build_failed "$B_ERR"; _isha=$B_SHA ;;
        *) _isha=$(backup_sha) ;;
      esac
      entry_write original "Original on device" original "$_slots" 1 "logo partition at install" "" "$_isha"
    else
      # Opaque backup: store the whole image hash as the original entry.
      entry_write original "Original on device" original "$(file_sha "$ORIG")" 1 "logo partition at install (opaque)" "" "$(backup_sha)"
    fi
    log "install: original backup $(backup_sha) layout=$_LAYOUT kinds=[$V_KINDS]"
  fi
  mkdir -p "$SD/import" "$SD/export" "$SD/backup" 2>/dev/null
  if [ ! -f "$SD/backup/logo_original.img" ] || [ "$(file_sha "$SD/backup/logo_original.img")" != "$(backup_sha)" ]; then
    cp -f "$ORIG" "$SD/backup/logo_original.img" 2>/dev/null && cp -f "$ORIG.sha256" "$SD/backup/logo_original.img.sha256" 2>/dev/null
  fi
  make_restore_zip && log "install: restore zip at $SD/backup/restore_original_logo.zip"
  seed_sync
  _psha=$(file_sha "$TMP/dump.img")
  st_set partition_sha "$_psha"
  [ -n "$(st_get last_written_sha)" ] || st_set last_written_sha "$_psha"
  [ -n "$(st_get slot13_default)" ] || st_set slot13_default entry
  [ -n "$(st_get device_selected)" ] || st_set device_selected auto
  [ -n "$(st_get dry_run)" ] || st_set dry_run 0
  [ -n "$(st_get purge_on_uninstall)" ] || st_set purge_on_uninstall 0
  st_set device_detected "$_dev"
  st_set current_entry "$(find_entry_by_image "$_psha" || echo external)"
  _match=$(find_entry_by_image "$_psha" || echo none)
  ok "$(js device "$_dev"),$(js node "$_node"),$(jn node_size "$_ns"),$(jn new_backup "$_new_backup"),$(js backup_sha "$(backup_sha)"),$(js partition_matches "$_match"),$(jn seed_added "$SEED_ADDED"),$(js kinds "$V_KINDS")"
  ;;

restore_disable)
  # Put the original logo back, then disable the module. The guard (guard_boot.sh)
  # does the same when the module is disabled from the manager.
  take_lock
  guard_save
  do_flash "$ORIG" backup 0
  st_set current_entry original; st_set last_written_sha "$F_SHA"; st_set bootanim_active ""
  touch "$MODDIR/disable"
  log "restore_disable: original restored, module disabled"
  ok "$(js result "$([ "$F_ALREADY" = 1 ] && echo already_original || echo restored)")"
  ;;

guard_off)
  # Module disabled or marked for removal: stock logo and ROM boot animation.
  wait_lock
  backup_ok || { log "guard: no valid backup, logo left as is"; st_set bootanim_active ""; ok "$(js result no_backup)"; }
  guard_save
  do_flash "$ORIG" backup 0
  st_set current_entry original; st_set partition_sha "$F_SHA"; st_set last_written_sha "$F_SHA"
  st_set bootanim_active ""
  st_set pending_reapply ""; st_set pending_detected ""
  log "guard: module off, stock logo $([ "$F_ALREADY" = 1 ] && echo 'already there' || echo restored), ROM boot animation"
  ok "$(js result "$([ "$F_ALREADY" = 1 ] && echo already_original || echo restored)"),$(js saved_entry "$(st_get guard_prev_entry)"),$(js saved_anim "$(st_get guard_prev_anim)")"
  ;;

guard_on)
  # Module enabled again: put back what guard_off replaced (only if it saved something).
  [ "$(st_get guard_saved)" = 1 ] || ok "$(js result nothing_saved)"
  _pe=$(st_get guard_prev_entry); _pa=$(st_get guard_prev_anim)
  st_set guard_saved ""; st_set guard_prev_entry ""; st_set guard_prev_anim ""
  if [ -n "$_pa" ] && [ -f "$DATA/anims/$_pa/bootanimation.zip" ]; then
    st_set bootanim_active "$_pa"; echo 0 > "$DATA/anims/boot_count"
  fi
  _r=anim_only
  if [ -n "$_pe" ] && [ "$_pe" != original ] && [ -f "$(efile "$_pe")" ]; then
    if sh "$0" apply "$_pe" | grep -q '"ok":true'; then _r=restored; else _r=apply_failed; st_set pending_reapply "$_pe"; fi
  fi
  log "guard: module on again, logo ${_pe:-none} ($_r), animation ${_pa:-none}"
  ok "$(js result "$_r"),$(js entry "$_pe"),$(js anim "$_pa")"
  ;;

uninstall_restore)
  # Called by uninstall.sh. Puts the original logo back unless it is already there.
  if ! backup_ok; then log "uninstall: no valid backup, partition left as is"; ok "$(js result no_backup)"; fi
  do_flash "$ORIG" backup 0
  _r=restored; [ "$F_ALREADY" = 1 ] && _r=already_original
  log "uninstall: $_r"
  if [ "$(st_get purge_on_uninstall)" = 1 ]; then
    rm -rf "$DATA"
  fi
  ok "$(js result "$_r")"
  ;;

status_text)
  _node=$(find_node)
  echo "Sweet Logo Studio $(sed -n 's/^version=//p' "$MODDIR/module.prop")"
  echo "Device: $(detect_device)  node: ${_node:-not found}"
  if backup_ok; then echo "Original backup: OK ($(backup_sha | cut -c1-12))"; else echo "Original backup: MISSING or damaged"; fi
  if [ -n "$_node" ]; then
    _p=$(node_sha "$_node"); _c=$(find_entry_by_image "$_p" || echo external)
    if [ "$_c" = external ]; then echo "On the partition: unknown logo ($(echo "$_p" | cut -c1-12))"
    else echo "On the partition: $(eget "$_c" name)"; fi
  fi
  echo "Library: $(ls "$DATA"/entries/*.prop 2>/dev/null | wc -l) logos, $(ls "$DATA"/slots/*.bmp.gz 2>/dev/null | wc -l) slot images"
  echo "Open the WebUI to apply or restore a logo."
  exit 0
  ;;

anim_*)
  . "$MODDIR/scripts/anim.sh"
  anim_main "$cmd" "$@"
  ;;

*)
  fail bad_command "Unknown command: $cmd"
  ;;
esac
