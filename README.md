<p align="center">
  <img src="./assets/logo.svg" alt="AGY Wallpaper logo" width="88" height="88" />
</p>

# AGY Wallpaper

English | [简体中文](./README-zh.md)

Dynamic and static wallpaper plugin for **Antigravity 2.0** desktop. Works without patching `app.asar` by injecting a lightweight wallpaper layer over Chromium DevTools Protocol (CDP) and serving local or Steam Wallpaper Engine assets from a local Node.js sidecar.

## Features (`v0.1.0`)

- **Multiple wallpaper types**:
  - **Image**: Local static images with instant switching and smooth cross-fade.
  - **Video**: Local and Steam Wallpaper Engine videos with HTTP `206 Range` streaming and audio controls.
  - **Web**: Interactive HTML/JS wallpapers running inside a sandboxed `<iframe>` with live `wallpaperPropertyListener` property sync.
  - **Scene (`.pkg` / `.tex`)**: Built-in WebGL2 renderer supporting multi-layer compositing, parent-child transforms, mouse parallax, embedded MP4 video textures, background audio playlists, live custom properties, and multi-pass post-processing effect shaders (blur, water waves, water ripple, foliage sway, god rays, opacity masks, motion blur, etc.).
- **Steam Workshop auto-discovery**: Automatically scans Steam Wallpaper Engine (`431960`) across all configured Steam library folders.
- **Local library management**: Import single or multiple media files, import project folders (`project.json`), rename, delete, and adjust per-wallpaper settings (blur, darkness, panel translucency, volume, mute, custom properties) with live preview.
- **Bilingual UI**: Built-in Chinese (`zh-CN`) and English (`en`) control panel.
- **Zero-patch & zero-dependency runtime**: Pre-bundled sidecar requires only `Node.js >= 22`, with no `node_modules` installation needed for release packages.

### Current Limitations (`v0.1.0`)

- In `scene` wallpapers, particle systems (`particle`), dynamic text/clock layers (`text`), 2D skeletal puppet meshes (`puppet` `.mdl`), and sprite-sheet animations (`TEXS`) are not yet implemented.
- Video codecs not supported by the host Chromium runtime (such as HEVC/H.265) cannot be played.

## Requirements

1. **Antigravity 2.0** desktop app.
2. **Node.js 22 or newer** available in `PATH` (`node -v`).
3. Antigravity launched with `--remote-debugging-port=9222` (the CDP port can also be changed later in the wallpaper panel).

## Step 1: Enable the Debugging Port on Antigravity

Antigravity must expose a local Chromium DevTools port so the sidecar can attach the wallpaper layer without modifying application files.

- **Windows (Shortcut)**:
  1. Right-click your Antigravity desktop or Start Menu shortcut and open **Properties**.
  2. In the **Target** field, append ` --remote-debugging-port=9222` to the end (keep a space before `--`):
     ```text
     "C:\Path\To\Antigravity.exe" --remote-debugging-port=9222
     ```
  3. Click **OK** and restart Antigravity using that shortcut.
- **macOS**:
  ```bash
  open -a "Antigravity" --args --remote-debugging-port=9222
  ```
- **Linux**:
  ```bash
  antigravity --remote-debugging-port=9222
  ```

## Step 2: Install

### Option 1: Install from Release Archive (Recommended)

Download `agy-wallpaper-v0.1.0.zip` from [GitHub Releases](https://github.com/chengyuZou/agy-wallpaper/releases) and extract it into Antigravity's global plugins folder:

- **Windows (PowerShell)**:
  ```powershell
  $pluginDir = Join-Path $HOME ".gemini\config\plugins\agy-wallpaper"
  Expand-Archive -Path ".\agy-wallpaper-v0.1.0.zip" -DestinationPath $pluginDir -Force
  ```
- **macOS / Linux**:
  ```bash
  mkdir -p ~/.gemini/config/plugins/agy-wallpaper
  unzip -o ./agy-wallpaper-v0.1.0.zip -d ~/.gemini/config/plugins/agy-wallpaper
  ```

Restart Antigravity (with `--remote-debugging-port=9222`). Antigravity will automatically start the wallpaper sidecar on a dynamically assigned local port; click **Wallpapers** in the sidebar to open the control panel. (When running manually via `pnpm start`, the panel is served at `http://127.0.0.1:32190`.)

### Option 2: Build from Source

```bash
git clone https://github.com/chengyuZou/agy-wallpaper.git
cd agy-wallpaper
pnpm install --frozen-lockfile
pnpm build
```

You can then either run the sidecar directly for testing:

```bash
pnpm start
```

Or build a clean release zip and extract it into `~/.gemini/config/plugins/agy-wallpaper/`:

```bash
pnpm pack:release
```

## Auto-Start and Disabling Auto-Start

AGY Wallpaper runs as an **Antigravity sidecar plugin** (`sidecars/wallpaper/sidecar.json`) and does **not** touch Windows Registry keys, Startup folders, LaunchAgents, or systemd services:

- **Auto-start**: Once installed in `~/.gemini/config/plugins/agy-wallpaper/` and enabled, Antigravity automatically starts the wallpaper sidecar whenever you launch Antigravity, and stops it when Antigravity exits.
- **Disable auto-start**: Open **Plugins** in Antigravity and toggle **AGY Wallpaper** off (takes effect immediately without touching OS settings).
- **Complete uninstall**:
  1. Remove the plugin directory:
     - Windows: `%USERPROFILE%\.gemini\config\plugins\agy-wallpaper`
     - macOS / Linux: `~/.gemini/config/plugins/agy-wallpaper`
  2. (Optional) Remove saved settings and locally imported wallpapers:
     - Windows: `%LOCALAPPDATA%\agy-wallpaper`
     - macOS: `~/Library/Application Support/agy-wallpaper`
     - Linux: `~/.local/share/agy-wallpaper` (or `$XDG_DATA_HOME/agy-wallpaper`)
  3. (Optional) Remove `--remote-debugging-port=9222` from your Antigravity shortcut.

## Development Commands

```bash
pnpm typecheck     # Type-check server, injector, and Vue UI
pnpm test          # Run Vitest unit tests
pnpm build         # Build dist/sidecar.js, dist/injector.js, and dist/ui/
pnpm pack:release  # Build and create release/agy-wallpaper-v<version>.zip
```

## FAQ

- **Status bar says waiting for Antigravity (`9222`)**:
  Make sure Antigravity was completely closed (check system tray / Task Manager) and relaunched with `--remote-debugging-port=9222`. You can verify by opening `http://127.0.0.1:9222/json/list` in a browser.
- **Steam wallpapers do not appear**:
  Verify Wallpaper Engine (`431960`) Workshop items are downloaded locally under `<SteamLibrary>/steamapps/workshop/content/431960/`, then click **Refresh** in the wallpaper panel.
- **Port `32190` is already in use**:
  If another process occupies `32190`, the sidecar automatically falls back to an available local port. If another `agy-wallpaper` sidecar is already running on `32190`, the new process exits cleanly.

## License

[MIT](./LICENSE)
