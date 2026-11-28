# 🤖 AI Session Report — Sweet Logo Studio v2.2.0

**Date:** 2026-11-28
**Agent:** pi (coding agent) — assisted by subagents/web research
**Repository:** `Starlightmii/starlight-logo-studio`
**Deliverable:** Sweet Logo Studio v2.2.0 — universal device-logo & boot-animation module

---

## 1. Mission

Rebuild and harden **SweetLogoStudio** (a KernelSU/Magisk/APatch module) into a universal,
stable, fast release that works across ROM types and root managers, then ship it as a
clean, standalone GitHub repository with a proper release.

Original module: v1.4.0 → delivered **v2.2.0**.

---

## 2. What the module does

| Capability | Detail |
|---|---|
| **Device boot logo** | writes the `LOGO!!!!` logo partition (`by-name/logo`) |
| **OS boot animation** | bind-mounts a custom `bootanimation.zip` over the ROM's file (in memory, no partition write) |
| **Universal import** | LOGO!!!! zips, DDPH splash zips, MP4, GIF, images, animated text |
| **WebUI editor** | fully in-module, offline, no separate app |
| **Convert** | any source → boot animation (GPU-accelerated) |
| **Loop** | "keep looping until OS starts" native two-part loop |

---

## 3. Bugs found & fixed

| # | Bug | Root cause | Fix |
|---|---|---|---|
| 1 | **Blank WebUI / `$(...).forEach is not a function`** | `$('#... button').forEach` used single `$` (querySelector, no `.forEach`) at load time — threw and halted the whole IIFE | Changed to `$$('#... button')` (NodeList) for all multi-element bindings |
| 2 | **`cannot access 'pvRaf' before initialization`** | preview state declared *after* functions that call it (TDZ) | Hoisted `pvRaf/pvT0/pvTimeout` to top of IIFE |
| 3 | **`cannot access 'hasFx' before initialization`** | `hasFx` used before its `const` declaration in `buildAnimation` | Moved declaration above first use |
| 4 | **Wrong device shown ("sweet" instead of "sweetin")** | `detect_device` matched the first `sweet*` prop; on OnePlus ports `ro.product.vendor.device=sweet` wins for both models | Detect by `ro.boot.cert` first (`M2101K6I` = sweetin, `M2101K6G` = sweet) |
| 5 | **"current logo partition does not match the known layout (tail is not zero)"** | `v_check` required zero trailing bytes in every slot even at *install*; foreign ROMs have populated tails → install aborted | Tail/bad-slot checks now **strict-only** (enforced on write, tolerated on install); install backs up opaque + logs layout |
| 6 | **"failed to install module script, error 1"** | shell abort when the layout check failed | Same universal-install tolerance (no hard fail) |
| 7 | **MP4/GIF/text conversion stall (e.g. 44/45, 5/45, 265/270, 0%)** | `videoSource.frameAt()` chained every seek on one shared promise chain; one hung/rejected seek poisoned it forever; also the upload-pool/queue drain could deadlock | Isolated per-seek `.catch` (resumable); split encode backpressure from upload pool |
| 8 | **Cancel button did nothing / conversion hung** | upload task early-returned without unwinding the queue → `wait.drain()` never resolved | Tasks always drain queue + wake waiters, even on cancel/failure |
| 9 | **WebView memory crash on conversion** | aggressive parallel uploads (pool 6, 2 MB chunks) + long buffered queue spiked memory | pool → 3, chunk → 1 MB, queue cap → 5 |
| 10 | **Slow WebUI load** | backend `info` re-read the full 31 MB partition + sha256 on every refresh | cached partition hash in `state.prop`; re-read only when needed |
| 11 | **Boot animation played once, didn't loop** | `loopboot` wrote a single `p 0 0 part0`; this ColorOS/Oplus binary only loops the two-part form | `loopboot` now emits `c 1 0 part0` / `p 0 0 part1` (duplicates clip into part1) |
| 12 | **fps menu highlight on wrong option** | `seg` with `wrap` class broke the sliding-thumb position math | fps seg kept single-row; wrapped segs highlight the actual button |
| 13 | **Text scale/offset sliders had no effect** | `drawTextLayers` ignored `ed.scale/ed.x/ed.y` | text block now honors editor scale/offset |
| 14 | **Limited intro/outro** | only fade/slideL/R/zoom | added `slideUp/Down`, `zoomIn/Out`, `fadeUp/Down` (10 each), centered zoom |
| 15 | **Boot animation appeared under "Mi logos"** | `saveLogo` always created a logo entry | logo entry created only when `setLogo` is checked |
| 16 | **Anim imports with nested desc.txt misdetected** | `anim_import` checked root-only `desc.txt` | uses `zip_is_anim` (nested-aware), consistent with `scan` |

---

## 4. Performance work

| Area | Before | After |
|---|---|---|
| Upload parallelism | serial (1 at a time) | **3 concurrent** |
| Upload chunk | 90 KB | **1 MB** (probe 3 MB) |
| Huffman workers | 2 | **up to 6** |
| Encode-ahead queue | — | capped 5 (memory-safe) |
| GPU use | CPU canvas when fx active | **GPU always**; fx pre-rendered to canvas then GPU-encoded |
| Initial load | full 31 MB re-read | **cached partition hash** |

Evidence in logs: `anim frames: 45 in 10.5 s (4.3 fps) via gpu`, self-test PSNR 48.4 dB on every run.

---

## 5. ROM / root-manager coverage

**Boot-animation paths probed (in priority order):**
`/my_product` `/my_region` `/my_bigball` `/my_carrier` `/my_company` `/my_engineering` `/my_manifest`
`/product` `/system/product` `/oem` `/system` `/apex/com.android.bootanimation` `/vendor` `/cust`
`/data/local` → then a bounded filesystem scan.

**Busybox discovery:** KernelSU (`ksu`), APatch (`ap`), Magisk (`magisk`).

**Device logo layout:** `LOGO!!!!` on sweet/sweetin. Foreign layouts are backed up opaque and the logo write is skipped safely — install never fails.

---

## 6. Verification performed

- Shell syntax: all 14 scripts clean (`bash -n`)
- JS syntax: app.js + lib clean (`node --check`)
- Backend command battery: info / list / scan / anim_list / log_tail / settings / fwcheck / jslog → all valid JSON
- Pool/drain deadlock simulation: 45/45 completes (no hang)
- Text-preset math: 11 presets × 6 progress points, 10 fresh-state runs → 0 failures
- HTML/JS id integrity: no duplicate/missing ids
- Zip integrity: all required files present; build-folder zip == installed zip (verified hash)
- On-device: booted clean, device `sweetin`, boot animation mounted, `init:*/render:*=ok`, no JS errors post-fix

---

## 7. Repository / release

- Standalone repo: `Starlightmii/starlight-logo-studio`
- Clean single-commit history (force-rewritten to drop messy README trails)
- Only `main` branch; default = `main`
- Release `v2.2.0`: `SweetLogoStudio-v2.2.0-sweetin.zip` + `demo_web.mp4`
- README: Starlight style — banner, badges, SVG dividers, 4 screenshots, inline demo (user-attachments URL), build/how-to

---

## 8. Known limits / honest notes

- **Device logo is static** by hardware design; motion lives in the boot animation.
- **Samsung** unique boot-animation format is not parseable (module skips safely).
- GitHub inline video player requires a `user-attachments` URL (browser drag); can't be generated from the CLI.

---

<p align="center"><sub>Prepared by pi · Starlight · 2026-11-28</sub></p>
