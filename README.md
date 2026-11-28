




<p align="center">
  <img src="banner.png" width="640" alt="Sweet Logo Studio">
</p>

<h1 align="center">✦ Sweet Logo Studio ✦</h1>

<p align="center">
  <b>Device boot-logo &amp; boot-animation manager</b> for Redmi Note 10 Pro / Pro Max
  <br><code>sweet</code> / <code>sweetin</code> — KernelSU · Magisk · APatch
</p>

<p align="center">
  <img alt="KernelSU" src="https://img.shields.io/badge/KernelSU-supported-3ddc84?style=flat">
  <img alt="Magisk" src="https://img.shields.io/badge/Magisk-supported-white?style=flat">
  <img alt="APatch" src="https://img.shields.io/badge/APatch-supported-ff9a3d?style=flat">
  <img alt="ROMs" src="https://img.shields.io/badge/ROMs-AOSP%20·%20ColorOS%20·%20HyperOS%20·%20Ports-7c5cff?style=flat">
  <img alt="Version" src="https://img.shields.io/badge/version-v2.2.0-e4ff3c?style=flat">
</p>

---

<p align="center">
  <img src="https://raw.githubusercontent.com/Starlightmii/starlight-logo-studio/main/assets/svg-divider.svg" width="420">
</p>

## 🌌 What is it

**Sweet Logo Studio** is a self-contained root module that lets you change the **device
boot logo** (the image shown by the bootloader) and the **OS boot animation** on Xiaomi
Redmi Note 10 Pro / Pro Max. It ships a full in-module **WebUI editor** — no separate app,
no network, works entirely offline.

- 🔧 **Universal install** — works on AOSP, ColorOS, HyperOS and ports (tolerates foreign logo layouts)
- ⚡ **Fast** — cached partition hash, no 31 MB re-read on every UI refresh
- 🎬 **Convert anything** — MP4, GIF, images, and animated text → boot animation
- 🖼️ **Static logos** — LOGO!!!! and DDPH splash zips → device logo
- 🔁 **Keep looping until the OS starts** — full-clip loop
- 🚀 **GPU-accelerated** — WebGL2 encoding + multi-threaded Huffman

---

## 📦 Install

1. Download the latest `.zip` from **Releases**.
2. Flash it in **KernelSU Manager**, **Magisk**, or **APatch**.
3. Reboot.
4. Open the module's **WebUI** from your root manager.

> No fastboot required. Only the logo partition is ever written (verified), and the boot
> animation is bind-mounted in memory — nothing else is touched.

---

## 🧭 How it works

| Target | Mechanism | ROM support |
|---|---|---|
| **Device logo** | writes the `LOGO!!!!` logo partition (`by-name/logo`) | AOSP · ColorOS · HyperOS · ports |
| **Boot animation** | bind-mounts your zip over the ROM's `bootanimation.zip` | auto-detects path across all ROM types |
| **Shutdown/reboot** | same bind-mount for `rbootanimation.zip` | auto-detected |

The module probes every known boot-animation location, in priority order:
`/my_product` · `/my_region` · `/my_bigball` · `/my_carrier` · `/my_company` · `/my_engineering` ·
`/my_manifest` · `/product` · `/system/product` · `/oem` · `/system` · `/apex/com.android.bootanimation` ·
`/vendor` · `/cust` · `/data/local`, then a bounded filesystem scan.

---

## ✨ Editor (WebUI)

- **Text logos** — 11 animation presets (fade, slide, zoom, typewriter, wave, glow, letter, bounce…)
- **Intro / Outro** — 10 effects each (slide, zoom-in/out, fade-up/down…)
- **Adjust** — brightness · contrast · saturation · exposure (with reset)
- **Live preview** — auto-plays the animation while you edit
- **Image → animation** — Ken-Burns zoom/pan
- **FPS up to 120**, length slider, loop/hold, and "loop until OS starts"

---

## 📺 Demo

<p align="center">
  <img src="https://raw.githubusercontent.com/Starlightmii/starlight-logo-studio/main/assets/svg-video-frame.svg" width="560">
</p>

https://github.com/user-attachments/assets/c484ff82-58a2-4529-aead-e869766683ff

<p align="center">
  <img src="https://raw.githubusercontent.com/Starlightmii/starlight-logo-studio/main/assets/svg-divider.svg" width="420">
</p>

### Screenshots

<p align="center">
  <img src="assets/screenshot-library.jpg" width="220" alt="Library"> &nbsp;
  <img src="assets/screenshot-import.jpg" width="220" alt="Import"> &nbsp;
  <img src="assets/screenshot-editor.jpg" width="220" alt="Editor"> &nbsp;
  <img src="assets/screenshot-accent.jpg" width="220" alt="Text logo + accents">
</p>

---

## 🧪 Verified on

- **ColorOS 17** (sweetin) — full editor, conversion, loop
- **AOSP** builds — universal install, logo apply, flash verified
- **HyperOS / MIUI** — boot-animation path covered

---

## 🛠️ Build

The module lives in this repo. To produce the flashable zip:

```sh
zip -r -9 SweetLogoStudio-v2.2.0-sweetin.zip \
  module.prop banner.png customize.sh post-fs-data.sh service.sh \
  boot-completed.sh action.sh uninstall.sh META-INF scripts data webroot
```

---

## ⚠️ Notes

- The **device logo** is hardware-limited to a static image. Motion lives in the boot animation.
- On ROMs whose logo partition is a **different format**, install still succeeds (opaque backup) but the logo write is skipped safely.
- Keep the original backup from the **Device** tab — it restores the stock logo/partition.

---

<p align="center">
  <img src="https://raw.githubusercontent.com/Starlightmii/starlight-logo-studio/main/assets/svg-signoff.svg" width="320">
</p>

<p align="center">
  <sub>starlight &amp; Behruz · ✦ Starlight ✦</sub>
</p>
