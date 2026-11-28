# Sweet Logo Studio: OS boot animation engine (sourced by logo_tool.sh).
#
# The WebUI decodes the video, renders each frame at 1080 x 2400 and uploads them
# as JPEG files into $DATA/tmp/anim_<job>/part0/ together with a manifest of
# SHA256 hashes. anim_build verifies every frame, writes desc.txt and packs a
# STORED zip (the boot animation decoder refuses compressed zips). Nothing here
# touches a block device: the zip is bind-mounted over the ROM's animation at
# boot by post-fs-data.sh, in memory only.

ANIMS=$DATA/anims
ANIM_W=1080
ANIM_H=2400
ANIM_MAX_FRAMES=1800
ANIM_MAX_FRAME_BYTES=4194304
# The device logo is shown for a fixed window, so an animation longer than this
# is trimmed to fit instead of playing past the logo. 10 s covers the Mi logo
# plus the first part of the boot animation on this ROM.
ANIM_MAX_SECONDS=10

anim_dir() { echo "$ANIMS/$1"; }
anim_valid_id() { case "$1" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac; [ -f "$ANIMS/$1/meta.prop" ]; }
job_dir() { echo "$DATA/tmp/anim_$1"; }
valid_job() { case "$1" in ''|*[!a-z0-9]*) return 1 ;; esac; return 0; }

# Stored zip entry: CRC from busybox crc32 (zlib CRC-32), data copied as is.
zip_add_stored() {
  _zip=$1; _name=$2; _src=$3; _attr=$4
  _crc=$(crc32 "$_src" 2>/dev/null | cut -d' ' -f1)
  case "$_crc" in ''|*[!0-9a-fA-F]*) return 1 ;; esac
  _crc=$((0x$_crc)); _us=$(file_size "$_src"); _off=$(file_size "$_zip"); _nl=${#_name}
  { printf 'PK\003\004'; le16 10; le16 0; le16 0; le16 0; le16 33
    le32 "$_crc"; le32 "$_us"; le32 "$_us"; le16 "$_nl"; le16 0; printf '%s' "$_name"
  } >> "$_zip"
  cat "$_src" >> "$_zip"
  { printf 'PK\001\002'; le16 798; le16 10; le16 0; le16 0; le16 0; le16 33
    le32 "$_crc"; le32 "$_us"; le32 "$_us"; le16 "$_nl"; le16 0; le16 0; le16 0; le16 0
    le32 "$_attr"; le32 "$_off"; printf '%s' "$_name"
  } >> "$TMP/cd"
  ZN=$((ZN + 1))
}

# Check a built animation zip: stored entries only, desc.txt sane, every part
# named in desc.txt has frames, frames are JPEG/PNG/WebP.
anim_check_zip() {
  _z=$1; A_ERR=
  [ -f "$_z" ] || { A_ERR="zip missing"; return 1; }
  # Every entry must use method 0 (stored). Android's ziptool unzip lists methods.
  if [ -x /system/bin/unzip ]; then
    _defl=$(/system/bin/unzip -v "$_z" 2>/dev/null | awk '{print $2}' | grep -c '^Defl')
    [ "$_defl" = 0 ] || { A_ERR="zip has $_defl compressed entries"; return 1; }
    _list=$(/system/bin/unzip -l "$_z" 2>/dev/null | awk 'NF==4 && $2 ~ /^[0-9][0-9][0-9][0-9]-/ {print $4}')
  else
    _list=$(unzip -l "$_z" 2>/dev/null | awk 'NR>3 {print $4}')
  fi
  _desc=$(unzip -p "$_z" desc.txt 2>/dev/null)
  [ -n "$_desc" ] || { A_ERR="desc.txt missing"; return 1; }
  # Any resolution is fine: bootanim scales the frames to the screen. Supports
  # both "W H FPS" and "g W H OX OY FPS".
  anim_parse_header "$_desc"
  [ "$G_W" -ge 1 ] 2>/dev/null && [ "$G_H" -ge 1 ] 2>/dev/null \
    && [ "$G_FPS" -ge 1 ] 2>/dev/null && [ "$G_FPS" -le 120 ] 2>/dev/null \
    || { A_ERR="desc.txt header invalid: $(echo "$_desc" | head -n 1)"; return 1; }
  for _part in $(echo "$_desc" | awk 'NR>1 && ($1=="p"||$1=="c") {print $4}'); do
    # Frame names are not required to be numeric (valorant_00000.png is valid).
    _n=$(echo "$_list" | grep -icE "^$_part/[^/]+\.(jpg|jpeg|png|webp)$")
    [ "$_n" -ge 1 ] || { A_ERR="part $_part has no frames"; return 1; }
  done
  return 0
}

# Rewrite the first (global) line of a desc.txt so the animation is centered on
# the real panel. Source zips often declare a banner canvas (e.g. 1080x840) or
# legacy 3-field geometry; on a 1080x2400 panel bootanim then draws it at the
# top-left, so a banner ends up in a corner. We keep the source canvas size (so
# the art is not stretched) but add explicit centered offsets:
#   g <W> <H> <OX> <OY> <FPS>   with OX=(PANEL_W-W)/2, OY=(PANEL_H-H)/2
# Preserves every other line (parts, pauses, colors).
# Parse the global desc.txt header. Accepts legacy "W H FPS" and centered
# "g W H OX OY FPS". Sets G_W, G_H, G_OX, G_OY, G_FPS.
anim_parse_header() {
  _l=$(printf '%s\n' "$1" | sed -e 's/#.*//' -e '/^[[:space:]]*$/d' | head -n 1)
  set -- $_l
  if [ "$1" = g ]; then shift; fi
  G_W=${1:-0}; G_H=${2:-0}; G_FPS=${3:-30}
  G_OX=0; G_OY=0
  if [ "$#" -ge 5 ]; then G_OX=${3:-0}; G_OY=${4:-0}; G_FPS=$5; fi
  case "$G_FPS" in ''|*[!0-9]*) G_FPS=30 ;; esac
}

anim_center_desc() {
  _src=$1; _out=$2
  _desc=$(unzip -p "$_src" desc.txt 2>/dev/null)
  [ -n "$_desc" ] || return 1
  anim_parse_header "$_desc"
  [ "$G_W" -gt 0 ] 2>/dev/null && [ "$G_H" -gt 0 ] 2>/dev/null || return 1
  _ox=0; _oy=0
  if [ "$ANIM_W" -gt "$G_W" ]; then _ox=$(( (ANIM_W - G_W) / 2 )); fi
  if [ "$ANIM_H" -gt "$G_H" ]; then _oy=$(( (ANIM_H - G_H) / 2 )); fi
  {
    printf 'g %s %s %s %s %s\n' "$G_W" "$G_H" "$_ox" "$_oy" "$G_FPS"
    printf '%s\n' "$_desc" | sed -n '2,$p'
  } > "$_out"
  return 0
}

anim_json() {
  _m="$ANIMS/$1/meta.prop"
  _act=false; [ "$(st_get bootanim_active)" = "$1" ] && _act=true
  printf '{%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s}' "$(js id "$1")" "$(js name "$(prop_get "$_m" name)")" \
    "$(jn frames "$(prop_get "$_m" frames)")" "$(jn fps "$(prop_get "$_m" fps)")" "$(js mode "$(prop_get "$_m" mode)")" \
    "$(jn size "$(prop_get "$_m" size)")" "$(jn created "$(prop_get "$_m" created)")" "$(js source_file "$(prop_get "$_m" source_file)")" \
    "$(js logo_entry "$(prop_get "$_m" logo_entry)")" "$(js sha256 "$(prop_get "$_m" sha256)")" "$(jn active "$_act")" "$(jn imported "$(prop_get "$_m" imported)")"
}

anim_main() {
  _c=$1; shift
  mkdir -p "$ANIMS"
  case "$_c" in

  anim_begin)
    # anim_begin JOB -> creates the upload directory for frames
    valid_job "$1" || fail bad_job "Invalid job id"
    _avail=$(df -k "$DATA" 2>/dev/null | awk 'NR==2 {print $4}')
    [ -n "$_avail" ] && [ "$_avail" -lt 524288 ] && fail no_space "Less than 512 MB free on /data"
    rm -rf "$(job_dir "$1")"; mkdir -p "$(job_dir "$1")/part0" || fail io "Cannot create job directory"
    log "anim: job $1 started"
    ok "$(js dir "$(job_dir "$1")")"
    ;;

  anim_build)
    # anim_build JOB FPS MODE NAME FRAMES SOURCE_FILE START LOGO_ENTRY
    take_lock
    _job=$1; _fps=$2; _mode=$3; _name=$4; _frames=$5; _src=$6; _start=$7; _logo=$8
    valid_job "$_job" || fail bad_job "Invalid job id"
    _jd=$(job_dir "$_job"); [ -d "$_jd/part0" ] || fail bad_job "Upload directory missing"
    case "$_fps" in ""|*[!0-9]*) fail bad_fps "fps must be a number" ;; esac
    [ "$_fps" -ge 1 ] && [ "$_fps" -le 120 ] || fail bad_fps "fps must be 1..120"
    case "$_mode" in loop|loopboot|hold) ;; *) fail bad_mode "mode must be loop, loopboot or hold" ;; esac
    case "$_frames" in ''|*[!0-9]*) fail bad_frames "Invalid frame count" ;; esac
    [ "$_frames" -ge 1 ] && [ "$_frames" -le "$ANIM_MAX_FRAMES" ] || fail bad_frames "1 to $ANIM_MAX_FRAMES frames"
    [ -f "$_jd/manifest.sha256" ] || fail bad_job "Manifest missing"
    # Every uploaded frame must match the hash the WebUI computed before upload.
    _have=$(ls "$_jd/part0" | grep -c '^[0-9]\{5\}\.jpg$')
    [ "$_have" = "$_frames" ] || fail frames_missing "Expected $_frames frames, found $_have"
    [ "$(wc -l < "$_jd/manifest.sha256" | tr -d ' ')" = "$_frames" ] || fail bad_manifest "Manifest has the wrong number of lines"
    if ! (cd "$_jd/part0" && sha256sum -c -s "../manifest.sha256" 2>/dev/null); then
      _bad=$(cd "$_jd/part0" && sha256sum -c "../manifest.sha256" 2>/dev/null | grep -v ': OK$' | head -n 3 | tr '\n' ' ')
      fail hash_mismatch "Frames failed the hash check: $_bad"
    fi
    for _f in "$_jd"/part0/*.jpg; do
      [ "$(hex_at "$_f" 0 3)" = ffd8ff ] || fail bad_frame "$(basename "$_f") is not a JPEG"
      [ "$(file_size "$_f")" -le "$ANIM_MAX_FRAME_BYTES" ] || fail bad_frame "$(basename "$_f") is too large"
    done
    # Trim to the fixed logo window: the logo is only on screen for so long, so
    # packing every frame of a long clip wastes space and never plays past the
    # cut. _frames is reduced and the caller is told.
    # For loopboot the animation repeats for as long as the boot animation is on
    # screen, so trimming to a fixed 10 s window would needlessly cut frames and
    # make the loop visibly repeat. Keep all frames (still capped by the hard max).
    _maxf=$ANIM_MAX_FRAMES
    if [ "$_mode" != loopboot ]; then
      _maxf=$((ANIM_MAX_SECONDS * _fps))
      [ "$_maxf" -gt "$ANIM_MAX_FRAMES" ] && _maxf=$ANIM_MAX_FRAMES
    fi
    _trimmed=0
    if [ "$_frames" -gt "$_maxf" ]; then
      _trimmed=$((_frames - _maxf))
      _frames=$_maxf
      log "anim: job $_job trimmed to $_frames frames (${ANIM_MAX_SECONDS}s at ${_fps}fps), dropped $_trimmed"
    fi
    # desc.txt: part0 plays the clip; "hold" keeps the last frame on screen until boot completes.
    _last=$(ls "$_jd/part0" | sort | tail -n 1)
    if [ "$_mode" = hold ]; then
      mkdir -p "$_jd/part1" && cp -f "$_jd/part0/$_last" "$_jd/part1/00000.jpg"
      printf 'g %s %s 0 0 %s\nc 1 0 part0\np 0 0 part1\n' "$ANIM_W" "$ANIM_H" "$_fps" > "$_jd/desc.txt"
    elif [ "$_mode" = loopboot ]; then
      # Part1 repeats the same clip so it loops until the OS finishes starting.
      cp -rf "$_jd/part0" "$_jd/part1"
      printf 'g %s %s 0 0 %s\nc 1 0 part0\np 0 0 part1\n' "$ANIM_W" "$ANIM_H" "$_fps" > "$_jd/desc.txt"
    else
      printf 'g %s %s 0 0 %s\np 0 0 part0\n' "$ANIM_W" "$ANIM_H" "$_fps" > "$_jd/desc.txt"
    fi
    _id=$(new_id anim); _ad="$ANIMS/$_id"
    # Start from an empty directory: reusing one would leave a stale
    # bootanimation.zip behind and the boot check would then read the wrong file.
    rm -rf "$_ad"; mkdir -p "$_ad"
    rm -f "$TMP/cd"; : > "$TMP/cd"; : > "$TMP/anim.zip"; ZN=0
    zip_add_stored "$TMP/anim.zip" desc.txt "$_jd/desc.txt" 2175008768 || fail zip_failed "desc.txt"
    for _p in part0 part1; do
      [ -d "$_jd/$_p" ] || continue
      for _f in $(ls "$_jd/$_p" | sort); do
        zip_add_stored "$TMP/anim.zip" "$_p/$_f" "$_jd/$_p/$_f" 2175008768 || fail zip_failed "$_p/$_f"
      done
    done
    zip_end "$TMP/anim.zip"
    anim_check_zip "$TMP/anim.zip" || { rm -rf "$_ad"; fail invalid_anim "$A_ERR"; }
    mv -f "$TMP/anim.zip" "$_ad/bootanimation.zip"
    cp -f "$_jd/part0/00000.jpg" "$_ad/preview.jpg"
    _sha=$(file_sha "$_ad/bootanimation.zip"); _size=$(file_size "$_ad/bootanimation.zip")
    {
      echo "id=$_id"
      echo "name=$(sanitize_name "$_name")"
      echo "frames=$_frames"
      echo "fps=$_fps"
      echo "mode=$_mode"
      echo "size=$_size"
      echo "sha256=$_sha"
      echo "source_file=$(printf '%s' "$_src" | tr -d '\n=' | cut -c1-120)"
      echo "start=$_start"
      echo "logo_entry=$_logo"
      echo "created=$(date +%s)"
    } > "$_ad/meta.prop"
    rm -rf "$_jd"
    log "anim: built $_id ($_frames frames at $_fps fps, $_mode, $_size bytes, sha $_sha)"
    ok "$(js id "$_id"),$(jn size "$_size"),$(js sha256 "$_sha")"
    ;;

  anim_abort)
    valid_job "$1" && rm -rf "$(job_dir "$1")"
    ok
    ;;

  anim_list)
    _out=; _sep=
    for _d in "$ANIMS"/*/; do
      _i=$(basename "$_d"); anim_valid_id "$_i" || continue
      _out="$_out$_sep$(anim_json "$_i")"; _sep=,
    done
    ok "$(js active "$(st_get bootanim_active)"),$(js last_boot "$(cat "$ANIMS/last_boot.txt" 2>/dev/null | head -n 1)"),$(js target "$(anim_target)"),\"anims\":[$_out]"
    ;;

  anim_preview)
    anim_valid_id "$1" || fail no_anim "Animation not found"
    _e=$(prop_get "$ANIMS/$1/meta.prop" preview_ext)
    [ -n "$_e" ] || _e=jpg
    _f="$ANIMS/$1/preview.$_e"
    [ -f "$_f" ] || _f="$ANIMS/$1/preview.jpg"
    [ -f "$_f" ] || fail no_anim "Animation has no preview"
    case "$_f" in
      *.png) _m=image/png ;;
      *.webp) _m=image/webp ;;
      *) _m=image/jpeg ;;
    esac
    ok "\"data\":\"data:$_m;base64,$(base64 -w 0 "$_f")\""
    ;;

  anim_strip)
    # anim_strip ID [COUNT] -> JSON array of data URLs sampled evenly across the
    # animation. The WebUI cycles these so an animated entry previews as an
    # animation instead of one frozen frame. Frames keep their own format.
    anim_valid_id "$1" || fail no_anim "Animation not found"
    _n=${2:-5}
    case "$_n" in ''|*[!0-9]*) _n=5 ;; esac
    [ "$_n" -ge 2 ] && [ "$_n" -le 10 ] || _n=5
    _z="$ANIMS/$1/bootanimation.zip"
    _list=$(unzip -l "$_z" 2>/dev/null | awk '{print $4}' | grep -Ei '\.(jpg|jpeg|png|webp)$' | sort)
    _tot=$(printf '%s\n' "$_list" | grep -c .)
    if [ "$_tot" -lt 1 ]; then ok '\"frames\":[]'; exit 0; fi
    _out=; _sep=; _i=0
    while [ "$_i" -lt "$_n" ] && [ "$_i" -lt "$_tot" ]; do
      _idx=$((_i * _tot / _n))
      _f=$(printf '%s\n' "$_list" | sed -n "$((_idx + 1))p")
      case "$_f" in
        *.png) _m=image/png ;;
        *.webp) _m=image/webp ;;
        *) _m=image/jpeg ;;
      esac
      _b=$(unzip -p "$_z" "$_f" 2>/dev/null | base64 -w 0)
      [ -n "$_b" ] || { _i=$((_i + 1)); continue; }
      _out="$_out$_sep\"data:$_m;base64,$_b\""
      _sep=,
      _i=$((_i + 1))
    done
    ok "\"frames\":[$_out]"
    ;;

  anim_import)
    # anim_import ZIP [NAME] -> adopt an existing bootanimation.zip as-is.
    # This is what makes third-party animated logos work: a zip carrying desc.txt
    # and part directories is copied in unchanged and plays exactly as shipped.
    take_lock
    _z=$1; _nm=$2
    [ -n "$_nm" ] || _nm=$(basename "$_z" .zip)
    [ -f "$_z" ] || fail no_file "File not found"
    [ "$(file_size "$_z")" -gt 1024 ] || fail invalid_anim "Zip is too small to be a boot animation"
    zip_is_anim "$_z" || fail invalid_anim "Not a boot animation zip: no desc.txt at the zip root"

    _desc=$(unzip -p "$_z" desc.txt 2>/dev/null)
    [ -n "$_desc" ] || fail invalid_anim "desc.txt is empty"
    # First non-comment line is "WIDTH HEIGHT FPS" or the centered
    # "g WIDTH HEIGHT OX OY FPS".
    anim_parse_header "$_desc"
    _w=$G_W; _h=$G_H; _fps=$G_FPS
    [ "$_w" -gt 0 ] 2>/dev/null && [ "$_h" -gt 0 ] 2>/dev/null \
      || fail invalid_anim "desc.txt header is not WIDTH HEIGHT FPS"
    _parts=$(printf '%s\n' "$_desc" | sed -e 's/#.*//' | awk 'NR>1 && ($1=="p"||$1=="c") {print $4}')
    [ -n "$_parts" ] || fail invalid_anim "desc.txt names no animation parts"
    _nf=0
    for _p in $_parts; do
      _c=$(unzip -l "$_z" 2>/dev/null | awk '{print $4}' | grep "^$_p/" | grep -vc '/$')
      _nf=$((_nf + _c))
    done
    [ "$_nf" -ge 1 ] || fail invalid_anim "The parts named in desc.txt have no frames"
    [ "$_nf" -le "$ANIM_MAX_FRAMES" ] || fail too_many_frames "$_nf frames is over the limit of $ANIM_MAX_FRAMES"
    # Always rebuild: extract, center the desc on the real panel, and rezip with
    # STORED entries (the decoder refuses deflated zips) and an explicit centered
    # g-line so the animation plays centered no matter what canvas the source used.
    _xd="$TMP/animfix.$$"; rm -rf "$_xd"; mkdir -p "$_xd"
    unzip -o -q "$_z" -d "$_xd" 2>/dev/null || { rm -rf "$_xd"; fail invalid_anim "Cannot extract the zip"; }
    if ! anim_center_desc "$_z" "$_xd/desc.txt"; then
      rm -rf "$_xd"; fail invalid_anim "Cannot normalize desc.txt"
    fi
    _id=$(new_id anim); I_ID=$_id; _ad="$ANIMS/$_id"
    rm -rf "$_ad"; mkdir -p "$_ad"
    rm -f "$TMP/cd"; : > "$TMP/cd"; : > "$TMP/anim.zip"; ZN=0
    zip_add_stored "$TMP/anim.zip" desc.txt "$_xd/desc.txt" 2175008768 || { rm -rf "$_xd" "$_ad"; fail zip_failed "desc.txt"; }
    for _p in $_parts; do
      [ -d "$_xd/$_p" ] || continue
      for _f in $(ls "$_xd/$_p" | sort); do
        zip_add_stored "$TMP/anim.zip" "$_p/$_f" "$_xd/$_p/$_f" 2175008768 || { rm -rf "$_xd" "$_ad"; fail zip_failed "$_p/$_f"; }
      done
    done
    zip_end "$TMP/anim.zip"
    mv -f "$TMP/anim.zip" "$_ad/bootanimation.zip" || { rm -rf "$_xd" "$_ad"; fail io "Cannot write the rebuilt zip"; }
    rm -rf "$_xd"
    _sha=$(file_sha "$_ad/bootanimation.zip"); _size=$(file_size "$_ad/bootanimation.zip")
    _p0=$(printf '%s\n' "$_parts" | head -n 1)
    # Skip directory entries (they end in /) or the preview ends up empty.
    _first=$(unzip -l "$_z" 2>/dev/null | awk '{print $4}' | grep -E "^$_p0/" | grep -v '/$' | sort | head -n 1)
    _ext=jpg
    case "$_first" in *.png) _ext=png ;; *.webp) _ext=webp ;; esac
    [ -n "$_first" ] && unzip -p "$_z" "$_first" > "$_ad/preview.$_ext" 2>/dev/null
    {
      echo "id=$_id"
      echo "name=$(sanitize_name "$_nm")"
      echo "frames=$_nf"
      echo "fps=$_fps"
      echo "mode=loop"
      echo "size=$_size"
      echo "sha256=$_sha"
      echo "source_file=$(printf '%s' "$_z" | tr -d '\n=' | cut -c1-120)"
      echo "start=0"
      echo "logo_entry="
      echo "preview_ext=$_ext"
      echo "imported=1"
      echo "created=$(date +%s)"
    } > "$_ad/meta.prop"
    log "anim: imported $_id ($_nf frames at ${_fps}fps, $_size bytes, sha $_sha) from $_z"
    ok "$(js id "$_id"),$(jn size "$_size"),$(js sha256 "$_sha"),$(jn frames "$_nf")"
    ;;

  anim_apply)
    take_lock
    anim_valid_id "$1" || fail no_anim "Animation not found"
    _z="$ANIMS/$1/bootanimation.zip"
    [ "$(file_sha "$_z")" = "$(prop_get "$ANIMS/$1/meta.prop" sha256)" ] || fail damaged "Animation file fails its hash check"
    # Every animation must be a decodable boot animation: STORED entries, a sane
    # desc.txt, and frames in each named part. Imported zips are checked too --
    # an old import may still be deflated (the decoder will not play it), and a
    # future import with unsupported frames should be rejected here, not silently
    # fall back to the ROM animation at boot.
    anim_check_zip "$_z" || fail invalid_anim "$A_ERR"
    [ -n "$(anim_target)" ] || fail no_target "This ROM has no boot animation file to replace"
    chcon u:object_r:system_file:s0 "$_z" 2>/dev/null
    chmod 644 "$_z"
    st_set bootanim_active "$1"
    echo 0 > "$ANIMS/boot_count"
    log "anim: $1 set as boot animation (takes effect at next boot)"
    ok "$(js active "$1"),$(js target "$(anim_target)")"
    ;;

  anim_off)
    take_lock
    st_set bootanim_active ""
    log "anim: boot animation reset to the ROM default (next boot)"
    ok
    ;;

  anim_rename)
    anim_valid_id "$1" || fail no_anim "Animation not found"
    prop_set "$ANIMS/$1/meta.prop" name "$(sanitize_name "$2")"
    ok "$(js name "$(prop_get "$ANIMS/$1/meta.prop" name)")"
    ;;

  anim_export)
    # anim_export ID raw|module
    anim_valid_id "$1" || fail no_anim "Animation not found"
    _ad="$ANIMS/$1"; _m="$_ad/meta.prop"
    [ "$(file_sha "$_ad/bootanimation.zip")" = "$(prop_get "$_m" sha256)" ] || fail damaged "Animation file fails its hash check"
    _nm=$(safe_file "$(prop_get "$_m" name)"); mkdir -p "$SD/export"
    case "$2" in
      raw)
        _dst="$SD/export/${_nm}_bootanimation.zip"
        cp -f "$_ad/bootanimation.zip" "$_dst" || fail export_failed "Copy failed"
        ;;
      module)
        # A small KernelSU / Magisk module that applies this animation by itself
        # (bind mount at boot). A recovery zip that writes /product is not offered:
        # /product is under dm-verity and writing it breaks verified boot.
        _dst="$SD/export/${_nm}_bootanimation_module.zip"
        _mid="sweet_bootanim_$(echo "$1" | tr -cd 'a-z0-9' | tail -c 10)"
        mkdir -p "$TMP/am"
        {
          echo "id=$_mid"
          echo "name=Boot animation: $(prop_get "$_m" name)"
          echo "version=v1"
          echo "versionCode=1"
          echo "author=Sweet Logo Studio"
          echo "description=Plays this boot animation after the Mi logo. Applied in memory at boot; no partition is written. Made with Sweet Logo Studio."
        } > "$TMP/am/module.prop"
        echo '#MAGISK' > "$TMP/am/updater-script"
        rm -f "$TMP/cd"; : > "$TMP/cd"; : > "$TMP/am.zip"; ZN=0
        zip_add "$TMP/am.zip" META-INF/com/google/android/update-binary "$MODDIR/META-INF/com/google/android/update-binary" 2179792896 &&
        zip_add "$TMP/am.zip" META-INF/com/google/android/updater-script "$TMP/am/updater-script" 2175008768 &&
        zip_add "$TMP/am.zip" module.prop "$TMP/am/module.prop" 2175008768 &&
        zip_add "$TMP/am.zip" post-fs-data.sh "$MODDIR/data/anim_module/post-fs-data.sh" 2179792896 &&
        zip_add "$TMP/am.zip" boot-completed.sh "$MODDIR/data/anim_module/boot-completed.sh" 2179792896 &&
        zip_add "$TMP/am.zip" bootanimation.zip "$_ad/bootanimation.zip" 2175008768 || fail export_failed "Zip build failed"
        zip_end "$TMP/am.zip"
        [ "$(unzip -p "$TMP/am.zip" bootanimation.zip | sha256sum | cut -c1-64)" = "$(prop_get "$_m" sha256)" ] || fail export_failed "Module zip self check failed"
        cp -f "$TMP/am.zip" "$_dst" || fail export_failed "Copy failed"
        ;;
      *) fail bad_format "Format must be raw or module" ;;
    esac
    log "anim: export $1 $2 -> $_dst"
    ok "$(js path "$_dst")"
    ;;

  anim_delete)
    take_lock
    anim_valid_id "$1" || fail no_anim "Animation not found"
    [ "$(st_get bootanim_active)" = "$1" ] && fail in_use "Turn this animation off before deleting it"
    rm -rf "${ANIMS:?}/$1"
    log "anim: deleted $1"
    ok
    ;;

  *) fail bad_command "Unknown command: $_c" ;;
  esac
}
