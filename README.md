# OpenReel Video

**[English](README.md) | [简体中文](README.zh-CN.md) | [Tiếng Việt](README.vi.md) | [العربية](README.ar.md)**

> **Open-source video editing for desktop computers and desktop browsers.**

OpenReel Video is a fully-featured browser-based video editor that runs entirely client-side. Built with React, TypeScript, WebCodecs, and WebGPU for professional-grade video editing without the need for expensive software or cloud processing.

**[Open the editor](https://openreel-3pq.pages.dev/)** | **[Desktop downloads](https://github.com/Augani/openreel-video/releases/latest)** | **[Android APK](https://github.com/Augani/openreel-video/releases/tag/android-v1.0.19)** | **[Documentation](CONTRIBUTING.md)** | **[Discussions](https://github.com/Augani/openreel-video/discussions)** | **[Twitter](https://x.com/python_xi)**

On a Mac, check **Apple menu → About This Mac** before downloading. Choose the **arm64.dmg** installer for Apple silicon (M-series) or **x64.dmg** for an Intel processor. Running the Intel build on Apple silicon can make startup and timeline editing much slower.

While we sort out the OpenReel domain, please use the [Cloudflare editor](https://openreel-3pq.pages.dev/), the [OpenReel website on Cloudflare](https://open-reel.niiyeboah1996.workers.dev/), and [GitHub Releases for macOS, Windows, and Linux downloads](https://github.com/Augani/openreel-video/releases/latest).

Choose the editor language in **Project settings → Editor → Language**. Czech, English, French, Simplified Chinese, Turkish and Vietnamese cover the full interface message catalog across Video, Image, Studio and the desktop editor. To help translate or review editing terms, see the [translation guide](CONTRIBUTING.md#-translation).

![OpenReel Editor](https://img.shields.io/badge/Lines%20of%20Code-130k+-blue) ![License](https://img.shields.io/badge/License-MIT-green) ![Status](https://img.shields.io/badge/Status-Beta-orange) ![Open Source](https://img.shields.io/badge/Open%20Source-100%25-brightgreen) [![Sponsor Augani](https://img.shields.io/github/sponsors/Augani?logo=githubsponsors&label=Sponsor&color=EA4AAA)](https://github.com/sponsors/Augani)

---

## Watch OpenReel in action

<p>
  <a href="https://openreel-3pq.pages.dev/demos/#widescreen"><img src="apps/web/public/demos/cut-to-the-wave.webp" width="70%" alt="Watch Cut to the Wave, 38 seconds"></a>
  <a href="https://openreel-3pq.pages.dev/demos/#vertical"><img src="apps/web/public/demos/vertical.jpg" width="22.15%" alt="Watch the 16-second vertical cut"></a>
</p>

**Cut to the Wave** follows a cut from a winding road to a breaking wave. Watch an AI assistant compare the frames on either side of the cut, apply a custom look and add a drone shot.

[Watch the 38-second film](https://openreel-3pq.pages.dev/demos/#widescreen) · [Watch the 16-second vertical cut](https://openreel-3pq.pages.dev/demos/#vertical) · [Credits and production notes](apps/web/public/demos/CREDITS.md)

## OpenReel 2.0

[Review the editing workflows](docs/releases/v2.0.0.md) or [connect an agent](docs/AGENT-GUIDE.md). Ask the assistant to check cuts, compare frames, add picture-in-picture and build animated effects. Use [compact MCP](docs/MCP-SETUP.md#compact-mode) for a client with a small context window.

On mobile, get OpenReel Video for [iPhone](https://apps.apple.com/app/openreel-video/id6770714857) or [Android](https://play.google.com/store/apps/details?id=com.pythonxi.openreelvideo).

## Why OpenReel?

- **Local editing** - Standard editing runs on your device. Optional AI chat sends instructions, edit metadata and requested preview frames to your chosen endpoint. You can disable frame sharing.
- **No Installation** - Works in Chrome/Edge. Just open and start editing.
- **Professional Features** - Multi-track timeline, keyframe animations, color grading, audio effects, and more.
- **GPU Accelerated** - WebGPU and WebCodecs for smooth 4K editing and fast exports.
- **Free Forever** - MIT licensed, no subscriptions, no watermarks.

---

## Features

### Video Editing
- **Multi-track timeline** - Unlimited video, audio, image, text, and graphics tracks
- **Real-time preview** - Smooth playback with GPU acceleration
- **Precision editing** - Frame-accurate scrubbing, cut, trim, split, ripple delete
- **Transitions** - Crossfade, dip to black/white, wipe, slide effects
- **Video effects** - Brightness, contrast, saturation, blur, sharpen, glow, vignette, chroma key
- **Blend modes** - Multiply, screen, overlay, add, subtract, and more
- **Speed control** - 0.25x to 4x with audio pitch preservation
- **Crop & transform** - Position, scale, rotation with 3D perspective

### Graphics & Text
- **Professional text editor** - Rich styling, shadows, outlines, gradients
- **20+ text animations** - Typewriter, fade, slide, bounce, pop, elastic, glitch
- **Karaoke-style subtitles** - Word-by-word highlighting synced to audio
- **Shape tools** - Rectangle, circle, arrow, polygon, star with fill/stroke
- **SVG support** - Import SVGs with color tinting and animations
- **Stickers & emoji** - Built-in library
- **Background generator** - Solid colors, gradients, mesh gradients, patterns
- **Keyframe animations** - Animate any property over time with 20+ easing curves

### Audio
- **Multi-track mixing** - Unlimited audio tracks with real-time mixing
- **Waveform visualization** - Visual audio editing
- **Audio effects** - EQ, compressor, reverb, delay, chorus, flanger, distortion
- **Volume & panning** - Per-clip controls with fade in/out
- **Beat detection** - Auto-generate markers synced to music
- **Audio ducking** - Auto-reduce music when dialog plays
- **Noise reduction** - 3-pass noise removal (tonal, broadband, rumble)

### Color Grading
- **Color wheels** - Lift, gamma, gain controls
- **HSL adjustments** - Hue, saturation, lightness fine-tuning
- **Curves editor** - RGB and individual channel curves
- **LUT support** - Import and apply 3D LUTs
- **Built-in presets** - One-click color grading

### Export
- **MP4 (H.264/H.265)** - Universal compatibility
- **WebM (VP8/VP9/AV1)** - Web-optimized format
- **ProRes** - Professional intermediate format (Proxy, LT, Standard, HQ, 4444)
- **Quality presets** - 4K @ 60fps, 1080p, 720p, 480p
- **Custom settings** - Bitrate, frame rate, codec options, color depth
- **Hardware encoding** - WebCodecs for fast exports
- **AI upscaling** - Enhance resolution with WebGPU shaders
- **Audio export** - MP3, WAV, AAC, FLAC, OGG
- **Image sequences** - JPG, PNG, WebP frame export
- **Progress tracking** - Real-time progress with cancel support

### Professional Tools
- **Unlimited undo/redo** - Full history with recovery
- **Auto-save** - Never lose work (IndexedDB storage)
- **Keyboard shortcuts** - Professional workflow
- **Snap to grid** - Magnetic alignment
- **Track management** - Show/hide, lock/unlock, reorder
- **Subtitle support** - SRT import with customizable styling
- **Screen recording** - Record screen, camera, or both
- **Project sharing** - Export/import project files

### Performance
- **WebGPU rendering** - GPU-accelerated compositing
- **WebCodecs API** - Hardware video decoding/encoding
- **Frame caching** - LRU cache for smooth playback
- **Web Workers** - Background processing
- **4K support** - Edit and export in 4K resolution

---

## Quick Start

### Try Online
Open the **[browser editor](https://openreel-3pq.pages.dev/)** to start editing immediately.

To edit by chatting with OpenAI, Anthropic, or any OpenAI-compatible endpoint, follow the
**[AI Editor setup guide](docs/AGENT-GUIDE.md#bring-your-own-key-web--desktop-chat)**.

### Run Locally

```bash
# Clone the repository
git clone https://github.com/Augani/openreel-video.git
cd openreel-video

# Use Node.js 22.13+ and pnpm 11.7.0
pnpm install --frozen-lockfile
pnpm build:wasm

# Start development server
pnpm dev

# Open http://localhost:5173
```

### Build for Production

```bash
pnpm build
pnpm preview
```

---

## Browser Requirements

| Browser | Version | Status |
|---------|---------|--------|
| Chrome | 94+ | Full support |
| Edge | 94+ | Full support |
| Firefox | 130+ | Full support |
| Safari | 16.4+ | Full support |

All major browsers now support WebCodecs for hardware-accelerated video encoding/decoding.

**Recommended:**
- 8GB+ RAM (16GB+ recommended for 4K; see [docs/known-limitations.md](docs/known-limitations.md))
- Dedicated GPU for 4K editing
- Modern multi-core CPU

---

## Architecture

### Monorepo Structure

```
openreel/
├── apps/web/              # React frontend (~66k lines)
│   └── src/
│       ├── components/    # UI components
│       │   └── editor/    # Editor panels (Timeline, Preview, Inspector)
│       ├── stores/        # Zustand state management
│       ├── services/      # Auto-save, shortcuts, screen recording
│       └── bridges/       # Engine coordination
│
└── packages/core/         # Core engines (~59k lines)
    └── src/
        ├── video/         # Video processing, WebGPU rendering
        ├── audio/         # Web Audio API, effects, beat detection
        ├── graphics/      # Canvas/THREE.js, shapes, SVG
        ├── text/          # Text rendering, animations
        ├── export/        # MP4/WebM encoding
        └── storage/       # IndexedDB, serialization
```

### Key Technologies

- **React 18** + **TypeScript** - Type-safe UI
- **Zustand** - Lightweight state management
- **MediaBunny** - Video/audio processing
- **WebCodecs** - Hardware encoding/decoding
- **WebGPU** - GPU-accelerated rendering
- **Web Audio API** - Professional audio processing
- **THREE.js** - 3D transforms and effects
- **IndexedDB** - Local project storage

### Design Principles

- **Action-based editing** - Every edit is an undoable action
- **Immutable state** - Predictable updates with Zustand
- **Engine separation** - Video, audio, graphics engines are independent
- **Progressive enhancement** - Graceful fallbacks (WebGPU → Canvas2D)

---

## How OpenReel is managed

OpenAI Codex manages day-to-day development under the oversight of [Augustus Otu](https://github.com/Augani). Codex monitors new reports and follow-up comments, investigates bugs, prepares fixes and regression tests, and maintains the documentation. Augustus sets project priorities and reviews major changes and releases.

If you find a bug, include your OpenReel version, operating system, steps to reproduce it and what you expected to happen. For a browser issue, include the browser and version. Please remove private project details from screenshots and logs.

---

## Contributing

We welcome contributions! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

**Ways to contribute:**
- Report bugs with reproduction steps
- Suggest features in Discussions
- Submit PRs for bugs or features
- Improve documentation
- Write tests
- Share effect presets

**Development workflow:**
```bash
# Fork and clone
git clone https://github.com/Augani/openreel-video.git

# Create feature branch
git checkout -b feat/your-feature

# Make changes, then test
pnpm typecheck
pnpm test
pnpm lint

# Commit with conventional commits
git commit -m "feat: add your feature"

# Push and open PR
git push origin feat/your-feature
```

---

## Roadmap

### Completed
- Multi-track timeline with drag-and-drop
- Real-time video preview with GPU acceleration
- Full editing suite (cut, trim, split, transitions)
- Text editor with 20+ animations
- Graphics (shapes, SVG, stickers, backgrounds)
- Audio mixing with effects and beat detection
- Color grading with LUT support
- Keyframe animation system
- Export to MP4/WebM (4K supported)
- Screen recording
- AI upscaling
- Undo/redo with auto-save

### In Progress
- Nested sequences (timeline in timeline)
- Motion tracking
- More export formats (ProRes, GIF)
- Plugin system

### Planned
- Adjustment layers
- Advanced masking
- Audio spectral editing
- Collaborative editing
- Mobile optimization

---

## License

MIT License - Use freely for personal and commercial projects.

See [LICENSE](LICENSE) for details.

---

## Acknowledgments

**Built with:**
- [MediaBunny](https://mediabunny.dev) - Media processing
- [React](https://react.dev) - UI framework
- [Zustand](https://zustand-demo.pmnd.rs/) - State management
- [THREE.js](https://threejs.org) - 3D rendering
- [TailwindCSS](https://tailwindcss.com) - Styling

**Inspired by:**
- DaVinci Resolve - Professional tools done right
- CapCut - Accessible editing for everyone
- Figma - Browser-based professional software

---

## Support

- **[GitHub Issues](https://github.com/Augani/openreel-video/issues)** - Public bug reports, feature requests and source code requests. Leave out private project files, API keys and personal information.
- **GitHub Discussions** - Questions and community chat
- **Twitter/X** - [@python_xi](https://x.com/python_xi)

---

**Built with care by [@python_xi](https://x.com/python_xi) and AI working together.**

*Making professional video editing accessible to everyone. Forever free. Forever open source.*
