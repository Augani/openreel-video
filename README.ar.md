<div dir="rtl">

# OpenReel Video

‏**[English](README.md) | [简体中文](README.zh-CN.md) | [Tiếng Việt](README.vi.md) | [العربية](README.ar.md)**

> **تحرير فيديو مفتوح المصدر لأجهزة سطح المكتب ومتصفحاتها.**

‏OpenReel Video محرر فيديو متكامل يعمل في المتصفح ويُنفَّذ بالكامل على جهاز المستخدم. بُني باستخدام React و TypeScript و WebCodecs و WebGPU ليوفّر تحرير فيديو بمستوى احترافي دون الحاجة إلى برامج باهظة الثمن أو معالجة سحابية.

**[افتح المحرر](https://openreel-3pq.pages.dev/)** | **[تنزيلات سطح المكتب](https://github.com/Augani/openreel-video/releases/latest)** | **[Android APK](https://github.com/Augani/openreel-video/releases/tag/android-v1.0.19)** | **[الوثائق](CONTRIBUTING.md)** | **[النقاشات](https://github.com/Augani/openreel-video/discussions)** | **[Twitter](https://x.com/python_xi)**

على جهاز Mac، افتح **Apple menu → About This Mac** (قائمة Apple ← حول هذا Mac) قبل التنزيل. اختر مثبّت **arm64.dmg** لمعالجات Apple silicon (سلسلة M) أو **x64.dmg** لمعالج Intel. قد يؤدي تشغيل إصدار Intel على Apple silicon إلى بطء كبير في بدء التشغيل وفي تحرير الخط الزمني.

إلى أن نحلّ مسألة نطاق OpenReel (domain)، يرجى استخدام [محرر Cloudflare](https://openreel-3pq.pages.dev/) و[موقع OpenReel على Cloudflare](https://open-reel.niiyeboah1996.workers.dev/) و[إصدارات GitHub لتنزيل التطبيق على macOS و Windows و Linux](https://github.com/Augani/openreel-video/releases/latest).

اختر لغة المحرر من **Project settings → Editor → Language** (إعدادات المشروع ← المحرر ← اللغة). تغطي التشيكية والإنجليزية والفرنسية والصينية المبسطة والتركية والفيتنامية كامل فهرس رسائل الواجهة في Video و Image و Studio ومحرر سطح المكتب. للمساعدة في ترجمة مصطلحات التحرير أو مراجعتها، راجع [دليل الترجمة](CONTRIBUTING.md#-translation).

![OpenReel Editor](https://img.shields.io/badge/Lines%20of%20Code-130k+-blue) ![License](https://img.shields.io/badge/License-MIT-green) ![Status](https://img.shields.io/badge/Status-Beta-orange) ![Open Source](https://img.shields.io/badge/Open%20Source-100%25-brightgreen) [![Sponsor Augani](https://img.shields.io/github/sponsors/Augani?logo=githubsponsors&label=Sponsor&color=EA4AAA)](https://github.com/sponsors/Augani)

---

## شاهد OpenReel أثناء العمل

<p>
  <a href="https://openreel-3pq.pages.dev/demos/#widescreen"><img src="apps/web/public/demos/cut-to-the-wave.webp" width="70%" alt="شاهد فيلم Cut to the Wave، مدته 38 ثانية"></a>
  <a href="https://openreel-3pq.pages.dev/demos/#vertical"><img src="apps/web/public/demos/vertical.jpg" width="22.15%" alt="شاهد المقطع الرأسي، مدته 16 ثانية"></a>
</p>

يتابع فيلم **Cut to the Wave** قطعًا ينتقل من طريق متعرج إلى موجة متكسرة. شاهد مساعدًا يعمل بالذكاء الاصطناعي وهو يقارن الإطارات على جانبي القطع، ويطبّق مظهرًا مخصصًا، ويضيف لقطة بطائرة مسيّرة.

[شاهد الفيلم (38 ثانية)](https://openreel-3pq.pages.dev/demos/#widescreen) · [شاهد المقطع الرأسي (16 ثانية)](https://openreel-3pq.pages.dev/demos/#vertical) · [الاعتمادات وملاحظات الإنتاج](apps/web/public/demos/CREDITS.md)

## OpenReel 2.0

[اطّلع على سير عمل التحرير](docs/releases/v2.0.0.md) أو [اربط وكيلًا](docs/AGENT-GUIDE.md). اطلب من المساعد فحص القطوع، ومقارنة الإطارات، وإضافة صورة داخل صورة، وبناء مؤثرات متحركة. استخدم [MCP المضغوط](docs/MCP-SETUP.md#compact-mode) مع أي عميل نافذة سياقه صغيرة.

على الجوال، احصل على OpenReel Video لـ [iPhone](https://apps.apple.com/app/openreel-video/id6770714857) أو [Android](https://play.google.com/store/apps/details?id=com.pythonxi.openreelvideo).

## لماذا OpenReel؟

- **تحرير محلي** - يعمل التحرير العادي على جهازك. أما محادثة الذكاء الاصطناعي الاختيارية فترسل التعليمات وبيانات التعديل الوصفية وإطارات المعاينة المطلوبة إلى نقطة النهاية التي تختارها. يمكنك تعطيل مشاركة الإطارات.
- **بلا تثبيت** - يعمل في Chrome/Edge. افتحه وابدأ التحرير مباشرة.
- **ميزات احترافية** - خط زمني متعدد المسارات، وتحريك بالإطارات المفتاحية، وتصحيح الألوان، ومؤثرات صوتية، وغير ذلك.
- **تسريع بوحدة معالجة الرسومات** - WebGPU و WebCodecs لتحرير سلس بدقة 4K وتصدير سريع.
- **مجاني دائمًا** - مرخّص بموجب MIT، بلا اشتراكات وبلا علامات مائية.

---

## الميزات

### تحرير الفيديو
- **خط زمني متعدد المسارات** - عدد غير محدود من مسارات الفيديو والصوت والصور والنصوص والرسومات
- **معاينة فورية** - تشغيل سلس بتسريع وحدة معالجة الرسومات
- **تحرير دقيق** - تمرير دقيق على مستوى الإطار، وقص، واقتطاع، وتقسيم، وحذف متتابع (ripple delete)
- **الانتقالات** - تلاشٍ متقاطع، وانتقال عبر الأسود أو الأبيض، ومسح، وانزلاق
- **مؤثرات الفيديو** - السطوع، والتباين، والتشبع، والتمويه، وزيادة الحدّة، والتوهج، وتظليل الحواف (vignette)، والمفتاح اللوني (chroma key)
- **أوضاع المزج** - الضرب (multiply)، والشاشة (screen)، والتراكب (overlay)، والجمع، والطرح، وغيرها
- **التحكم في السرعة** - من 0.25x إلى 4x مع الحفاظ على طبقة الصوت
- **الاقتصاص والتحويل** - الموضع والحجم والتدوير مع منظور ثلاثي الأبعاد

### الرسومات والنصوص
- **محرر نصوص احترافي** - تنسيق غني، وظلال، وخطوط خارجية، وتدرجات لونية
- **أكثر من 20 حركة للنص** - الآلة الكاتبة، والتلاشي، والانزلاق، والارتداد، والظهور المفاجئ، والمرونة، والتشويش
- **ترجمات بأسلوب الكاريوكي** - تمييز النص كلمةً كلمةً بالتزامن مع الصوت
- **أدوات الأشكال** - مستطيل، ودائرة، وسهم، ومضلع، ونجمة مع تعبئة وحدود
- **دعم SVG** - استيراد ملفات SVG مع تلوين ورسوم متحركة
- **الملصقات والرموز التعبيرية** - مكتبة مدمجة
- **مولّد الخلفيات** - ألوان مصمتة، وتدرجات، وتدرجات شبكية، وأنماط
- **التحريك بالإطارات المفتاحية** - حرّك أي خاصية عبر الزمن مع أكثر من 20 منحنى تسارع

### الصوت
- **مزج متعدد المسارات** - عدد غير محدود من المسارات الصوتية مع مزج فوري
- **عرض الموجة الصوتية** - تحرير صوتي مرئي
- **المؤثرات الصوتية** - المعادل (EQ)، والضاغط، وصدى الصوت (reverb)، والتأخير (delay)، والكورَس (chorus)، والفلانجر (flanger)، والتشويه (distortion)
- **مستوى الصوت والتوزيع بين القناتين** - عناصر تحكم لكل مقطع مع تلاشٍ تدريجي للبداية والنهاية
- **اكتشاف الإيقاع** - إنشاء علامات متزامنة مع الموسيقى تلقائيًا
- **خفض الموسيقى تلقائيًا (audio ducking)** - خفض صوت الموسيقى تلقائيًا عند تشغيل الحوار
- **تقليل الضوضاء** - إزالة ضوضاء على ثلاث مراحل (نغمية، وعريضة النطاق، ودمدمة منخفضة)

### تصحيح الألوان
- **عجلات الألوان** - عناصر تحكم Lift و Gamma و Gain
- **تعديلات HSL** - ضبط دقيق للصبغة والتشبع والإضاءة
- **محرر المنحنيات** - منحنيات RGB ومنحنيات كل قناة على حدة
- **دعم LUT** - استيراد جداول LUT ثلاثية الأبعاد وتطبيقها
- **إعدادات مسبقة مدمجة** - تصحيح الألوان بنقرة واحدة

### التصدير
- ‏**MP4 (H.264/H.265)** - توافق شامل
- ‏**WebM (VP8/VP9/AV1)** - تنسيق محسّن للويب
- ‏**ProRes** - تنسيق وسيط احترافي (Proxy و LT و Standard و HQ و 4444)
- **إعدادات جودة مسبقة** - 4K @ 60fps و 1080p و 720p و 480p
- **إعدادات مخصصة** - معدل البت، ومعدل الإطارات، وخيارات الترميز، وعمق اللون
- **ترميز بالعتاد** - WebCodecs لتصدير سريع
- **رفع الدقة بالذكاء الاصطناعي** - تحسين الدقة باستخدام مظللات WebGPU
- **تصدير الصوت** - MP3 و WAV و AAC و FLAC و OGG
- **تسلسلات الصور** - تصدير الإطارات بتنسيقات JPG و PNG و WebP
- **تتبع التقدم** - تقدم فوري مع إمكانية الإلغاء

### الأدوات الاحترافية
- **تراجع وإعادة غير محدودان** - سجل كامل مع إمكانية الاستعادة
- **حفظ تلقائي** - لا يضيع عملك أبدًا (تخزين IndexedDB)
- **اختصارات لوحة المفاتيح** - سير عمل احترافي
- **المحاذاة إلى الشبكة** - محاذاة مغناطيسية
- **إدارة المسارات** - إظهار وإخفاء، وقفل وفتح، وإعادة ترتيب
- **دعم الترجمات** - استيراد SRT مع تنسيق قابل للتخصيص
- **تسجيل الشاشة** - سجّل الشاشة أو الكاميرا أو كليهما
- **مشاركة المشاريع** - تصدير ملفات المشاريع واستيرادها

### الأداء
- **العرض عبر WebGPU** - تركيب مسرّع بوحدة معالجة الرسومات
- **واجهة WebCodecs API** - فك ترميز الفيديو وترميزه بالعتاد
- **تخزين الإطارات مؤقتًا** - ذاكرة مؤقتة LRU لتشغيل سلس
- ‏**Web Workers** - معالجة في الخلفية
- **دعم 4K** - تحرير وتصدير بدقة 4K

---

## البدء السريع

### جرّبه عبر الإنترنت
افتح **[المحرر في المتصفح](https://openreel-3pq.pages.dev/)** لتبدأ التحرير فورًا.

للتحرير عبر المحادثة مع OpenAI أو Anthropic أو أي نقطة نهاية متوافقة مع OpenAI، اتبع
**[دليل إعداد محرر الذكاء الاصطناعي](docs/AGENT-GUIDE.md#bring-your-own-key-web--desktop-chat)**.

### التشغيل محليًا

<div dir="ltr">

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

</div>

### البناء للإنتاج

<div dir="ltr">

```bash
pnpm build
pnpm preview
```

</div>

---

## متطلبات المتصفح

| المتصفح | الإصدار | الحالة |
|---------|---------|--------|
| Chrome | 94+ | دعم كامل |
| Edge | 94+ | دعم كامل |
| Firefox | 130+ | دعم كامل |
| Safari | 16.4+ | دعم كامل |

تدعم جميع المتصفحات الرئيسية الآن WebCodecs لترميز الفيديو وفك ترميزه بتسريع العتاد.

**الموصى به:**
- ذاكرة وصول عشوائي (RAM) بسعة 8GB أو أكثر (يوصى بسعة 16GB أو أكثر لتحرير 4K؛ راجع [docs/known-limitations.md](docs/known-limitations.md))
- وحدة معالجة رسومات منفصلة (dedicated GPU) لتحرير 4K
- معالج حديث متعدد الأنوية

---

## البنية

### بنية المستودع الموحّد (monorepo)

<div dir="ltr">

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

</div>

### التقنيات الأساسية

- ‏**React 18** + **TypeScript** - واجهة مستخدم آمنة الأنواع
- ‏**Zustand** - إدارة حالة خفيفة
- ‏**MediaBunny** - معالجة الفيديو والصوت
- ‏**WebCodecs** - ترميز وفك ترميز بالعتاد
- ‏**WebGPU** - عرض مسرّع بوحدة معالجة الرسومات
- ‏**Web Audio API** - معالجة صوتية احترافية
- ‏**THREE.js** - التحويلات والمؤثرات ثلاثية الأبعاد
- ‏**IndexedDB** - تخزين المشاريع محليًا

### مبادئ التصميم

- **تحرير قائم على الإجراءات** - كل تعديل إجراء قابل للتراجع
- **حالة غير قابلة للتغيير** - تحديثات يمكن التنبؤ بها مع Zustand
- **فصل المحركات** - محركات الفيديو والصوت والرسومات مستقلة
- **التحسين التدريجي** - بدائل سلسة عند غياب الدعم (WebGPU → Canvas2D)

---

## كيف يُدار OpenReel

يتولى OpenAI Codex إدارة التطوير اليومي تحت إشراف [Augustus Otu](https://github.com/Augani). يراقب Codex البلاغات الجديدة وتعليقات المتابعة، ويحقق في الأخطاء، ويُعدّ الإصلاحات واختبارات الانحدار، ويتولى صيانة الوثائق. ويحدد Augustus أولويات المشروع ويراجع التغييرات والإصدارات الرئيسية.

إذا عثرت على خطأ، فاذكر إصدار OpenReel ونظام التشغيل وخطوات إعادة إنتاج الخطأ وما كنت تتوقع حدوثه. وإذا كانت المشكلة في المتصفح، فاذكر اسمه وإصداره. يرجى حذف تفاصيل المشاريع الخاصة من لقطات الشاشة والسجلات.

---

## المساهمة

نرحب بالمساهمات! راجع [CONTRIBUTING.md](CONTRIBUTING.md) للاطلاع على الإرشادات.

**طرق المساهمة:**
- الإبلاغ عن الأخطاء مع خطوات إعادة إنتاجها
- اقتراح ميزات في النقاشات (Discussions)
- تقديم طلبات سحب (PR) لإصلاح الأخطاء أو إضافة الميزات
- تحسين الوثائق
- كتابة الاختبارات
- مشاركة الإعدادات المسبقة للمؤثرات

**سير عمل التطوير:**

<div dir="ltr">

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

</div>

---

## خارطة الطريق

### المكتمل
- خط زمني متعدد المسارات مع السحب والإفلات
- معاينة فيديو فورية بتسريع وحدة معالجة الرسومات
- حزمة تحرير كاملة (قص، واقتطاع، وتقسيم، وانتقالات)
- محرر نصوص بأكثر من 20 حركة
- الرسومات (أشكال، و SVG، وملصقات، وخلفيات)
- مزج صوتي مع مؤثرات واكتشاف للإيقاع
- تصحيح الألوان مع دعم LUT
- نظام التحريك بالإطارات المفتاحية
- التصدير إلى MP4/WebM (مع دعم 4K)
- تسجيل الشاشة
- رفع الدقة بالذكاء الاصطناعي
- التراجع والإعادة مع الحفظ التلقائي

### قيد التنفيذ
- التسلسلات المتداخلة (خط زمني داخل خط زمني)
- تتبع الحركة
- المزيد من تنسيقات التصدير (ProRes و GIF)
- نظام الإضافات

### مخطط له
- طبقات الضبط
- أقنعة متقدمة
- تحرير الطيف الصوتي
- التحرير التعاوني
- التحسين للأجهزة الجوالة

---

## الترخيص

ترخيص MIT - استخدمه بحرية في المشاريع الشخصية والتجارية.

راجع [LICENSE](LICENSE) للتفاصيل.

---

## شكر وتقدير

**بُني باستخدام:**
- ‏[MediaBunny](https://mediabunny.dev) - معالجة الوسائط
- ‏[React](https://react.dev) - إطار عمل واجهة المستخدم
- ‏[Zustand](https://zustand-demo.pmnd.rs/) - إدارة الحالة
- ‏[THREE.js](https://threejs.org) - العرض ثلاثي الأبعاد
- ‏[TailwindCSS](https://tailwindcss.com) - التنسيق

**مستوحى من:**
- ‏DaVinci Resolve - أدوات احترافية مصمَّمة بإتقان
- ‏CapCut - تحرير متاح للجميع
- ‏Figma - برنامج احترافي يعمل في المتصفح

---

## الدعم

- ‏**[GitHub Issues](https://github.com/Augani/openreel-video/issues)** - بلاغات علنية عن الأخطاء وطلبات الميزات وطلبات الكود المصدري. لا تُرفق ملفات المشاريع الخاصة أو مفاتيح API أو معلومات شخصية.
- ‏**GitHub Discussions** - الأسئلة والمحادثات المجتمعية
- **Twitter/X** - [@python_xi](https://x.com/python_xi)

---

**بُني بعناية على يد [@python_xi](https://x.com/python_xi) والذكاء الاصطناعي معًا.**

*جعل تحرير الفيديو الاحترافي متاحًا للجميع. مجاني دائمًا. مفتوح المصدر دائمًا.*

</div>
