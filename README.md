<div align="center">

<img src="src/assets/folium_logo_readme.svg" alt="Folium Logo" width="160" />

<br />

<img src="src/assets/folium_wordmark.svg" alt="Folium" width="210" />

[![Platform](https://custom-icon-badges.demolab.com/badge/Platform-Windows%2010%20%7C%2011-0078D6?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Jit-Roy/Folium)
[![Release](https://img.shields.io/badge/Release-v1-B48EAD?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Jit-Roy/Folium/releases/tag/v1)
[![Rust](https://img.shields.io/badge/Rust-2021-DEA584?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Tauri](https://img.shields.io/badge/Desktop-Tauri%20v2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/UI-React%2018-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/Language-TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Bundler-Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)
[![WebView2](https://img.shields.io/badge/Renderer-WebView2-0078D7?style=for-the-badge&logo=googlechrome&logoColor=white)](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)
[![License](https://img.shields.io/badge/License-MIT-222222?style=for-the-badge&logo=opensourceinitiative&logoColor=white)](LICENSE)
[![GitHub](https://img.shields.io/badge/GitHub-Jit--Roy%2FFolium-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Jit-Roy/Folium)

</div>

**Folium** is an offline-first technical study notebook and knowledge workspace built with a Rust + SQLite backend, self-contained `.folium` archive storage, and a dark monochrome + mauve Tauri v2 + React interface. It combines a VS Code-style nested module explorer, a rich TipTap editor with native KaTeX math, multi-column image/text layouts, GFM tables, active-recall Q&A cards with ChatGPT/Gemini auto-split, independent **Master** and **Study Copy** modes for progressive study elimination, synchronized two-way Raw Markdown split view, a live Outline, and an embedded multi-tab WebView2 Reference Browser.

<div align="center">
  <img src="src/assets/folium_demo.png" alt="Folium Workspace Demo" width="100%" />
</div>

---

## Prebuilt Release (Windows x64)

Download the prebuilt standalone executable directly and run `Folium.exe`:

- **Direct Exe Download:** [Folium.exe (v1)](https://github.com/Jit-Roy/Folium/releases/download/v1/Folium.exe)
- **All Releases:** [GitHub Releases](https://github.com/Jit-Roy/Folium/releases)

## Running from Source

```bash
git clone https://github.com/Jit-Roy/Folium.git
cd Folium
npm install
npm run tauri dev
```

## Building the Executable

With Node.js (v18+) and Rust (1.77+) installed, build the optimized Windows executable using Tauri:

```bash
npm run tauri -- build --no-bundle
```

The standalone executable will be output to `src-tauri\target\release\folium.exe` (or run `npm run tauri build` to generate installer bundles under `src-tauri\target\release\bundle\`).

## Data, Vault & Settings Location

Folium stores all notebooks, embedded assets, browser sessions, and window/workspace preferences under Windows Local AppData (`%LOCALAPPDATA%\com.jitroy.folium`, i.e., `C:\Users\<Username>\AppData\Local\com.jitroy.folium`):

- `learning_notebook.db` — SQLite index tracking module hierarchy, tags, open/pinned/locked tabs, full-text search cache, local Study Copies (`NOTES_STUDY`, `QUESTIONS_STUDY`), and persistent UI/window bounds (`app_state`)
- `vault\<uuid>.folium` — Self-contained `.folium` ZIP packages storing `manifest.json`, `content.json` (`NOTES`, `QUESTIONS`, `RESOURCES`, `SUB TOPICS`), and bundled local images (`assets/`)
- `uploads\<uuid>\` — Local per-topic asset cache hydrated for fast offline rendering and direct Markdown export
- `ref_browser_profile\` — Isolated WebView2 session profile for the multi-tab Reference Browser panel
