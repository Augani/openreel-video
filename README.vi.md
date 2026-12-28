# OpenReel Video

**[English](README.md) | [简体中文](README.zh-CN.md) | [Tiếng Việt](README.vi.md) | [العربية](README.ar.md)**

> **Biên tập video mã nguồn mở cho máy tính và trình duyệt trên máy tính.**

OpenReel Video là trình biên tập video đầy đủ tính năng chạy trên trình duyệt, hoạt động hoàn toàn ở phía người dùng. Được xây dựng bằng React, TypeScript, WebCodecs và WebGPU để mang lại trải nghiệm biên tập video đẳng cấp chuyên nghiệp mà không cần phần mềm đắt tiền hay xử lý trên đám mây.

**[Mở trình chỉnh sửa](https://openreel-3pq.pages.dev/)** | **[Tải bản desktop](https://github.com/Augani/openreel-video/releases/latest)** | **[APK Android](https://github.com/Augani/openreel-video/releases/tag/android-v1.0.19)** | **[Tài liệu](CONTRIBUTING.md)** | **[Thảo luận](https://github.com/Augani/openreel-video/discussions)** | **[Twitter](https://x.com/python_xi)**

Trên máy Mac, hãy kiểm tra **menu Apple → Giới thiệu về máy Mac này** trước khi tải xuống. Chọn bản cài đặt **arm64.dmg** cho chip Apple (dòng M) hoặc **x64.dmg** cho bộ xử lý Intel. Chạy bản Intel trên chip Apple có thể khiến khởi động và biên tập dòng thời gian chậm hơn nhiều.

Trong lúc chúng tôi xử lý vấn đề tên miền OpenReel, vui lòng sử dụng [trình chỉnh sửa trên Cloudflare](https://openreel-3pq.pages.dev/), [trang web OpenReel trên Cloudflare](https://open-reel.niiyeboah1996.workers.dev/) và [GitHub Releases để tải bản macOS, Windows và Linux](https://github.com/Augani/openreel-video/releases/latest).

Chọn ngôn ngữ của trình chỉnh sửa trong **Cài đặt dự án → Trình chỉnh sửa → Ngôn ngữ**. Tiếng Séc, tiếng Anh, tiếng Pháp, tiếng Trung giản thể, tiếng Thổ Nhĩ Kỳ và tiếng Việt bao phủ toàn bộ danh mục thông điệp giao diện trên Video, Image, Studio và trình chỉnh sửa desktop. Để giúp dịch hoặc rà soát thuật ngữ biên tập, xem [hướng dẫn dịch](CONTRIBUTING.md#-translation).

![OpenReel Editor](https://img.shields.io/badge/Lines%20of%20Code-130k+-blue) ![Giấy phép](https://img.shields.io/badge/License-MIT-green) ![Trạng thái](https://img.shields.io/badge/Status-Beta-orange) ![Mã nguồn mở](https://img.shields.io/badge/Open%20Source-100%25-brightgreen) [![Tài trợ Augani](https://img.shields.io/github/sponsors/Augani?logo=githubsponsors&label=Sponsor&color=EA4AAA)](https://github.com/sponsors/Augani)

---

## Xem OpenReel hoạt động

<p>
  <a href="https://openreel-3pq.pages.dev/demos/#widescreen"><img src="apps/web/public/demos/cut-to-the-wave.webp" width="70%" alt="Xem Cut to the Wave, 38 giây"></a>
  <a href="https://openreel-3pq.pages.dev/demos/#vertical"><img src="apps/web/public/demos/vertical.jpg" width="22.15%" alt="Xem bản dựng dọc, 16 giây"></a>
</p>

Trong **Cut to the Wave**, cảnh con đường quanh co chuyển sang cảnh sóng vỡ. Hãy xem trợ lý AI so sánh hai khung hình ngay trước và sau điểm cắt, chỉnh màu theo ý người dựng rồi thêm một cảnh quay từ trên cao.

[Xem phim 38 giây](https://openreel-3pq.pages.dev/demos/#widescreen) · [Xem bản dựng dọc 16 giây](https://openreel-3pq.pages.dev/demos/#vertical) · [Ê-kíp và ghi chú sản xuất](apps/web/public/demos/CREDITS.md)

## OpenReel 2.0

[Xem các quy trình biên tập](docs/releases/v2.0.0.md) hoặc [kết nối một agent](docs/AGENT-GUIDE.md). Hãy yêu cầu trợ lý kiểm tra các đoạn cắt, so sánh khung hình, thêm hình trong hình và tạo hiệu ứng hoạt hình. Dùng [compact MCP](docs/MCP-SETUP.md#compact-mode) cho client có cửa sổ ngữ cảnh nhỏ.

Trên điện thoại, tải OpenReel Video cho [iPhone](https://apps.apple.com/app/openreel-video/id6770714857) hoặc [Android](https://play.google.com/store/apps/details?id=com.pythonxi.openreelvideo).

## Vì sao chọn OpenReel?

- **Biên tập trên thiết bị** - Việc biên tập thông thường chạy trên thiết bị của bạn. Trò chuyện AI tùy chọn sẽ gửi chỉ dẫn, siêu dữ liệu biên tập và các khung hình xem trước được yêu cầu tới điểm cuối bạn chọn. Bạn có thể tắt chia sẻ khung hình.
- **Không cần cài đặt** - Hoạt động trong Chrome/Edge. Chỉ cần mở lên và bắt đầu biên tập.
- **Tính năng chuyên nghiệp** - Dòng thời gian đa track, hoạt hình khung hình chính, chỉnh màu, hiệu ứng âm thanh và nhiều hơn nữa.
- **Tăng tốc bằng GPU** - WebGPU và WebCodecs cho biên tập 4K mượt mà và xuất nhanh.
- **Miễn phí mãi mãi** - Giấy phép MIT, không đăng ký thuê bao, không watermark.

---

## Tính năng

### Biên tập video
- **Dòng thời gian đa track** - Không giới hạn số track video, âm thanh, hình ảnh, chữ và đồ họa
- **Xem trước theo thời gian thực** - Phát lại mượt mà với tăng tốc GPU
- **Biên tập chính xác** - Tua chính xác đến từng khung hình, cắt, cắt gọn, tách, ripple delete
- **Chuyển cảnh** - Crossfade, dip to black/white, wipe, hiệu ứng trượt
- **Hiệu ứng video** - Độ sáng, độ tương phản, độ bão hòa, làm mờ, làm nét, phát sáng, vignette, chroma key
- **Chế độ hòa trộn** - Multiply, screen, overlay, add, subtract và nhiều hơn nữa
- **Điều khiển tốc độ** - Từ 0.25x đến 4x, giữ nguyên cao độ âm thanh
- **Cắt xén & biến đổi** - Vị trí, tỷ lệ, xoay với phối cảnh 3D

### Đồ họa & chữ
- **Trình chỉnh sửa chữ chuyên nghiệp** - Kiểu dáng phong phú, đổ bóng, viền, gradient
- **Hơn 20 hiệu ứng chữ động** - Typewriter, fade, slide, bounce, pop, elastic, glitch
- **Phụ đề kiểu karaoke** - Tô sáng từng từ, đồng bộ với âm thanh
- **Công cụ hình khối** - Hình chữ nhật, hình tròn, mũi tên, đa giác, ngôi sao với tô màu/viền
- **Hỗ trợ SVG** - Nhập SVG với nhuộm màu và hiệu ứng động
- **Sticker & emoji** - Thư viện tích hợp sẵn
- **Trình tạo nền** - Màu trơn, gradient, gradient dạng lưới, họa tiết
- **Hoạt hình khung hình chính** - Tạo hiệu ứng động cho mọi thuộc tính theo thời gian với hơn 20 đường cong easing

### Âm thanh
- **Trộn đa track** - Không giới hạn số track âm thanh với trộn theo thời gian thực
- **Hiển thị dạng sóng** - Biên tập âm thanh trực quan
- **Hiệu ứng âm thanh** - EQ, compressor, reverb, delay, chorus, flanger, distortion
- **Âm lượng & pan** - Điều khiển cho từng clip với âm lượng tăng dần/giảm dần
- **Phát hiện nhịp** - Tự động tạo điểm đánh dấu đồng bộ với nhạc
- **Audio ducking** - Tự động giảm nhạc khi có lời thoại
- **Giảm nhiễu** - Khử nhiễu 3 lượt (nhiễu âm sắc, nhiễu băng rộng, tiếng ầm trầm)

### Chỉnh màu
- **Bánh xe màu** - Điều khiển lift, gamma và độ khuếch đại
- **Điều chỉnh HSL** - Tinh chỉnh sắc độ, độ bão hòa, độ sáng
- **Trình chỉnh sửa đường cong** - Đường cong RGB và từng kênh riêng lẻ
- **Hỗ trợ LUT** - Nhập và áp dụng LUT 3D
- **Cài đặt sẵn tích hợp** - Chỉnh màu chỉ với một cú nhấp

### Xuất
- **MP4 (H.264/H.265)** - Tương thích phổ biến
- **WebM (VP8/VP9/AV1)** - Định dạng tối ưu cho web
- **ProRes** - Định dạng trung gian chuyên nghiệp (Proxy, LT, Standard, HQ, 4444)
- **Cài đặt sẵn chất lượng** - 4K @ 60fps, 1080p, 720p, 480p
- **Cài đặt tùy chỉnh** - Bitrate, tốc độ khung hình, tùy chọn codec, độ sâu màu
- **Mã hóa bằng phần cứng** - WebCodecs cho xuất nhanh
- **Nâng cấp độ phân giải bằng AI** - Tăng độ phân giải bằng shader WebGPU
- **Xuất âm thanh** - MP3, WAV, AAC, FLAC, OGG
- **Chuỗi hình ảnh** - Xuất khung hình JPG, PNG, WebP
- **Theo dõi tiến trình** - Tiến trình theo thời gian thực, hỗ trợ hủy

### Công cụ chuyên nghiệp
- **Hoàn tác/làm lại không giới hạn** - Lịch sử đầy đủ kèm khả năng khôi phục
- **Tự động lưu** - Không bao giờ mất công việc (lưu trữ IndexedDB)
- **Phím tắt** - Quy trình làm việc chuyên nghiệp
- **Hít theo lưới** - Căn chỉnh kiểu nam châm
- **Quản lý track** - Hiện/ẩn, khóa/mở khóa, sắp xếp lại
- **Hỗ trợ phụ đề** - Nhập SRT với kiểu dáng tùy chỉnh
- **Ghi màn hình** - Ghi màn hình, camera hoặc cả hai
- **Chia sẻ dự án** - Xuất/nhập tệp dự án

### Hiệu năng
- **Kết xuất WebGPU** - Tổng hợp tăng tốc bằng GPU
- **WebCodecs API** - Giải mã/mã hóa video bằng phần cứng
- **Bộ nhớ đệm khung hình** - Bộ nhớ đệm LRU cho phát lại mượt mà
- **Web Workers** - Xử lý nền
- **Hỗ trợ 4K** - Biên tập và xuất ở độ phân giải 4K

---

## Bắt đầu nhanh

### Dùng thử trực tuyến
Mở **[trình chỉnh sửa trên trình duyệt](https://openreel-3pq.pages.dev/)** để bắt đầu biên tập ngay.

Để biên tập bằng cách trò chuyện với OpenAI, Anthropic hoặc bất kỳ endpoint tương thích OpenAI nào, hãy làm theo
**[hướng dẫn thiết lập AI Editor](docs/AGENT-GUIDE.md#bring-your-own-key-web--desktop-chat)**.

### Chạy trên máy

```bash
# Sao chép kho mã nguồn
git clone https://github.com/Augani/openreel-video.git
cd openreel-video

# Sử dụng Node.js 22.13+ và pnpm 11.7.0
pnpm install --frozen-lockfile
pnpm build:wasm

# Khởi chạy máy chủ phát triển
pnpm dev

# Mở http://localhost:5173
```

### Build cho môi trường production

```bash
pnpm build
pnpm preview
```

---

## Yêu cầu trình duyệt

| Trình duyệt | Phiên bản | Trạng thái |
|---------|---------|--------|
| Chrome | 94+ | Hỗ trợ đầy đủ |
| Edge | 94+ | Hỗ trợ đầy đủ |
| Firefox | 130+ | Hỗ trợ đầy đủ |
| Safari | 16.4+ | Hỗ trợ đầy đủ |

Tất cả các trình duyệt phổ biến hiện nay đều hỗ trợ WebCodecs để mã hóa/giải mã video tăng tốc bằng phần cứng.

**Khuyên dùng:**
- RAM 8GB+ (khuyên dùng 16GB+ cho 4K; xem [docs/known-limitations.md](docs/known-limitations.md))
- GPU rời để biên tập 4K
- CPU đa nhân hiện đại

---

## Kiến trúc

### Cấu trúc monorepo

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

### Công nghệ chính

- **React 18** + **TypeScript** - Giao diện an toàn kiểu
- **Zustand** - Quản lý trạng thái nhẹ
- **MediaBunny** - Xử lý video/âm thanh
- **WebCodecs** - Mã hóa/giải mã bằng phần cứng
- **WebGPU** - Kết xuất tăng tốc bằng GPU
- **Web Audio API** - Xử lý âm thanh chuyên nghiệp
- **THREE.js** - Biến đổi và hiệu ứng 3D
- **IndexedDB** - Lưu trữ dự án trên máy

### Nguyên tắc thiết kế

- **Biên tập dựa trên hành động** - Mọi thao tác chỉnh sửa đều là một hành động có thể hoàn tác
- **Trạng thái bất biến** - Cập nhật dễ dự đoán với Zustand
- **Tách biệt engine** - Các engine video, âm thanh và đồ họa độc lập với nhau
- **Cải tiến lũy tiến** - Cơ chế dự phòng mượt mà (WebGPU → Canvas2D)

---

## Ai quản lý OpenReel?

OpenAI Codex quản lý công việc phát triển hằng ngày dưới sự giám sát của [Augustus Otu](https://github.com/Augani). Codex theo dõi các báo cáo mới và bình luận tiếp theo, tìm nguyên nhân lỗi, viết bản sửa lỗi và kiểm thử hồi quy, đồng thời cập nhật tài liệu. Augustus xác định thứ tự ưu tiên của dự án và xem xét các thay đổi lớn cũng như các bản phát hành.

Khi báo lỗi, hãy cho biết phiên bản OpenReel, hệ điều hành, các bước tái hiện lỗi và kết quả bạn mong đợi. Nếu lỗi xảy ra trên trình duyệt, hãy ghi rõ tên và phiên bản trình duyệt. Hãy xóa thông tin riêng tư của dự án khỏi ảnh chụp màn hình và nhật ký trước khi chia sẻ.

---

## Đóng góp

Chúng tôi hoan nghênh mọi đóng góp! Xem [CONTRIBUTING.md](CONTRIBUTING.md) để biết hướng dẫn.

**Các cách đóng góp:**
- Báo lỗi kèm các bước tái hiện
- Đề xuất tính năng trong Discussions
- Gửi PR cho lỗi hoặc tính năng
- Cải thiện tài liệu
- Viết kiểm thử
- Chia sẻ cài đặt sẵn hiệu ứng

**Quy trình phát triển:**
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

## Lộ trình

### Đã hoàn thành
- Dòng thời gian đa track với kéo và thả
- Xem trước video theo thời gian thực với tăng tốc GPU
- Bộ biên tập đầy đủ (cắt, cắt gọn, tách, chuyển cảnh)
- Trình chỉnh sửa chữ với hơn 20 hiệu ứng động
- Đồ họa (hình khối, SVG, sticker, nền)
- Trộn âm thanh với hiệu ứng và phát hiện nhịp
- Chỉnh màu với hỗ trợ LUT
- Hệ thống hoạt hình khung hình chính
- Xuất sang MP4/WebM (hỗ trợ 4K)
- Ghi màn hình
- Nâng cấp độ phân giải bằng AI
- Hoàn tác/làm lại với tự động lưu

### Đang thực hiện
- Sequence lồng nhau (dòng thời gian trong dòng thời gian)
- Theo dõi chuyển động
- Thêm định dạng xuất (ProRes, GIF)
- Hệ thống plugin

### Dự kiến
- Lớp điều chỉnh
- Tạo mặt nạ nâng cao
- Biên tập phổ âm thanh
- Biên tập cộng tác
- Tối ưu cho thiết bị di động

---

## Giấy phép

Giấy phép MIT - Tự do sử dụng cho các dự án cá nhân và thương mại.

Xem [LICENSE](LICENSE) để biết chi tiết.

---

## Lời cảm ơn

**Được xây dựng bằng:**
- [MediaBunny](https://mediabunny.dev) - Xử lý media
- [React](https://react.dev) - Framework giao diện người dùng
- [Zustand](https://zustand-demo.pmnd.rs/) - Quản lý trạng thái
- [THREE.js](https://threejs.org) - Kết xuất 3D
- [TailwindCSS](https://tailwindcss.com) - Tạo kiểu

**Lấy cảm hứng từ:**
- DaVinci Resolve - Công cụ chuyên nghiệp làm đúng chuẩn
- CapCut - Biên tập dễ tiếp cận cho mọi người
- Figma - Phần mềm chuyên nghiệp chạy trên trình duyệt

---

## Hỗ trợ

- **GitHub Issues** - Báo lỗi và yêu cầu tính năng
- **GitHub Discussions** - Câu hỏi và trò chuyện cộng đồng
- **Twitter/X** - [@python_xi](https://x.com/python_xi)

---

**Được [@python_xi](https://x.com/python_xi) và AI cùng nhau xây dựng với tâm huyết.**

*Giúp biên tập video chuyên nghiệp trở nên dễ tiếp cận với mọi người. Miễn phí mãi mãi. Mã nguồn mở mãi mãi.*
