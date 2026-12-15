<p align="center">
  <img src="./assets/logo.svg" alt="AGY Wallpaper logo" width="88" height="88" />
</p>

# AGY Wallpaper

[English](./README.md) | 简体中文

**Antigravity 2.0** 桌面版动态/静态壁纸插件. 不修改 `app.asar` 安装包, 通过本地 Node.js 后台服务 (`sidecar`) 和 Chromium 调试端口 (CDP) 注入轻量壁纸层, 支持本地媒体和 Steam Wallpaper Engine 创意工坊壁纸.

## 功能特性 (`v0.1.0`)

- **支持四种壁纸类型**:
  - **静态图片 (`image`)**: 支持本地导入与平滑淡入淡出切换.
  - **动态视频 (`video`)**: 支持本地与 Steam 创意工坊视频, 后端提供 HTTP `206 Range` 流式分片传输与音量/静音控制.
  - **网页壁纸 (`web`)**: 在沙盒 `<iframe>` 中运行交互式 HTML/JS 壁纸, 支持 `wallpaperPropertyListener` 自定义属性实时同步.
  - **场景壁纸 (`scene`, `.pkg` / `.tex`)**: 内置 WebGL2 渲染器, 支持多图层合成, 父子变换继承, 鼠标视差, 内嵌 MP4 视频流纹理, 背景音乐播放列表, 实时自定义属性, 以及多 Pass 后处理特效 Shader (模糊, 水波, 涟漪, 树叶飘动, 圣光, 透明度遮罩, 动态模糊等).
- **Steam 创意工坊自动扫描**: 自动识别 Steam 安装目录及副库中的 Wallpaper Engine (`431960`) 壁纸.
- **本地壁纸库管理**: 支持导入单个/多个媒体文件, 导入项目文件夹 (`project.json`), 重命名, 删除, 以及每张壁纸独立的模糊度, 暗度, 面板透明度, 音量和自定义属性调节 (拖动实时预览).
- **中英双语界面**: 控制面板内置简体中文与英文切换.
- **免安装依赖**: Release 压缩包已将后端打包为单文件, 目标机器只需 `Node.js >= 22`, 解压即用, 无需 `node_modules`.

### 当前版本限制 (`v0.1.0`)

- `scene` 场景壁纸暂未实现粒子系统 (`particle`), 动态文字/时钟层 (`text`), 2D 骨骼网格变形 (`puppet` `.mdl`) 和帧动画图集 (`TEXS`).
- Antigravity 内置 Chromium 不支持的视频编码 (如 HEVC/H.265) 无法播放.

## 环境要求

1. **Antigravity 2.0** 桌面客户端.
2. 系统已安装 **Node.js 22 或更高版本** (`node -v` 可用).
3. Antigravity 启动时需附带 `--remote-debugging-port=9222` (端口号也可在壁纸控制面板里修改).

## 第一步: 给 Antigravity 开启调试端口

插件通过本机 Chromium 调试端口注入壁纸层, 无需修改任何安装包文件.

- **Windows (快捷方式)**:
  1. 右键桌面或开始菜单里的 Antigravity 快捷方式, 打开 **属性**.
  2. 在 **目标** 末尾加一个空格和 `--remote-debugging-port=9222`:
     ```text
     "C:\你的路径\Antigravity.exe" --remote-debugging-port=9222
     ```
  3. 点 **确定**, 彻底关闭 Antigravity 后用这个快捷方式重新打开.
- **macOS**:
  ```bash
  open -a "Antigravity" --args --remote-debugging-port=9222
  ```
- **Linux**:
  ```bash
  antigravity --remote-debugging-port=9222
  ```

## 第二步: 安装

### 方式一: 从 Release 压缩包安装 (推荐)

前往 [GitHub Releases](https://github.com/chengyuZou/agy-wallpaper/releases) 下载 `agy-wallpaper-v0.1.0.zip`, 解压到 Antigravity 的全局插件目录:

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

重启 Antigravity (确认带有 `--remote-debugging-port=9222`). Antigravity 会自动拉起壁纸后台服务并分配本地端口, 直接点击左侧栏的 **Wallpapers** 按钮即可打开控制面板. (手动执行 `pnpm start` 调试时, 面板地址为 `http://127.0.0.1:32190`.)

### 方式二: 从源码构建

```bash
git clone https://github.com/chengyuZou/agy-wallpaper.git
cd agy-wallpaper
pnpm install --frozen-lockfile
pnpm build
```

本地调试可直接启动后台服务:

```bash
pnpm start
```

或打出干净的发布压缩包, 再按方式一解压到插件目录:

```bash
pnpm pack:release
```

## 自动启动与取消自动启动

AGY Wallpaper 作为 **Antigravity 原生后台插件** (`sidecars/wallpaper/sidecar.json`) 运行, **不会** 写入 Windows 注册表, 系统启动项, macOS LaunchAgent 或 Linux systemd:

- **自动启动**: 将压缩包解压到 `~/.gemini/config/plugins/agy-wallpaper/` 并保持启用后, 每次打开 Antigravity 时宿主会自动拉起壁纸服务, 关闭 Antigravity 时自动退出, 平时不占后台内存.
- **关闭自动启动**: 在 Antigravity 的 **Plugins** 页面直接关闭 **AGY Wallpaper** 插件开关即可, 立即生效, 无任何系统残留.
- **彻底卸载**:
  1. 删除插件目录:
     - Windows: `%USERPROFILE%\.gemini\config\plugins\agy-wallpaper`
     - macOS / Linux: `~/.gemini/config/plugins/agy-wallpaper`
  2. (可选) 删除已保存的设置和导入的本地壁纸:
     - Windows: `%LOCALAPPDATA%\agy-wallpaper`
     - macOS: `~/Library/Application Support/agy-wallpaper`
     - Linux: `~/.local/share/agy-wallpaper` (或 `$XDG_DATA_HOME/agy-wallpaper`)
  3. (可选) 去掉 Antigravity 快捷方式里的 `--remote-debugging-port=9222`.

## 开发与打包命令

```bash
pnpm typecheck     # 检查服务端, 注入脚本与 Vue UI 类型
pnpm test          # 运行 Vitest 单元测试
pnpm build         # 构建 dist/sidecar.js, dist/injector.js 和 dist/ui/
pnpm pack:release  # 重新构建并打包 release/agy-wallpaper-v<版本号>.zip
```

## 常见问题

- **状态条一直提示等待 Antigravity 连接 (`9222`)**:
  请先在任务管理器或系统托盘彻底退出 Antigravity, 再用带 `--remote-debugging-port=9222` 参数的快捷方式重新启动. 可在浏览器打开 `http://127.0.0.1:9222/json/list` 检查端口是否已开启.
- **扫不到 Steam 壁纸**:
  请确认 Wallpaper Engine (`431960`) 的创意工坊文件已下载到本地 `<Steam库>/steamapps/workshop/content/431960/`, 然后点击壁纸面板的 **刷新** 按钮.
- **端口 `32190` 被占用**:
  如果被其他程序占用, 后台服务会自动改用空闲本机端口; 如果已经有一个 `agy-wallpaper` 服务在 `32190` 运行, 新进程会直接正常退出, 不会死循环重启.

## 开源协议

[MIT](./LICENSE)
