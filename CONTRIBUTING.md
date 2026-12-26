# Contributing to OpenReel

Thank you for your interest in contributing to OpenReel! This document provides guidelines and instructions for contributing.

## Table of Contents
- [Code of Conduct](#code-of-conduct)
- [Getting Started](#getting-started)
- [Development Setup](#development-setup)
- [Project Structure](#project-structure)
- [Coding Standards](#coding-standards)
- [Making Changes](#making-changes)
- [Testing](#testing)
- [Submitting Changes](#submitting-changes)

## Code of Conduct

Be respectful, constructive, and professional. We're building something great together!

## Getting Started

### Prerequisites
- Node.js 22.13 or newer for the pinned pnpm release. CI uses Node 22.
- pnpm 11.7.0, as specified in the root `package.json`
- Git
- Modern browser with WebCodecs support (Chrome 94+, Edge 94+)

### Development Setup

```bash
# 1. Clone the repository
git clone https://github.com/Augani/openreel-video.git
cd openreel-video

# 2. Install the locked dependencies and build the audio modules
pnpm install --frozen-lockfile
pnpm build:wasm

# 3. Start development server
pnpm dev

# 4. Open the local URL printed by Vite, usually http://localhost:5173
```

## Project Structure

The pnpm workspace contains applications in `apps/` and shared packages in `packages/`.

```
openreel-video/
├── apps/
│   ├── cloud/
│   ├── desktop/
│   ├── image/
│   ├── studio/
│   └── web/
└── packages/
    ├── agent/
    ├── agent-runner/
    ├── collab/
    ├── core/
    ├── creation-bindings/
    ├── creation-core/
    ├── creation-schema/
    ├── fxpkg/
    ├── i18n/
    ├── image-core/
    └── ui/
```

Each workspace has its own `package.json`. Use the package name from that file when running a package-specific pnpm command.

## Coding Standards

### TypeScript

- **Strict mode**: Always use TypeScript strict mode
- **Types**: Prefer interfaces over types for object shapes
- **No `any`**: Avoid `any` - use `unknown` or proper types
- **Naming**:
  - Components: `PascalCase` (e.g., `Timeline`, `Preview`)
  - Functions: `camelCase` (e.g., `handleClick`, `processVideo`)
  - Constants: `UPPER_SNAKE_CASE` (e.g., `MAX_DURATION`)
  - Files: `kebab-case.tsx` or `PascalCase.tsx` for components

### Code Style

```typescript
// ✅ Good
interface VideoClip {
  id: string;
  duration: number;
  startTime: number;
}

function processClip(clip: VideoClip): ProcessedClip {
  if (!clip.id) {
    throw new Error('Clip ID is required');
  }

  return {
    ...clip,
    processed: true,
  };
}

// ❌ Avoid
function processClip(clip: any) {
  console.log('Processing...'); // Remove debug logs
  const result = clip; // Unclear what's happening
  return result;
}
```

### React Components

```typescript
// ✅ Good
interface TimelineProps {
  tracks: Track[];
  onClipSelect: (clipId: string) => void;
}

export const Timeline: React.FC<TimelineProps> = ({ tracks, onClipSelect }) => {
  const handleClick = useCallback((id: string) => {
    onClipSelect(id);
  }, [onClipSelect]);

  return (
    <div className="timeline">
      {tracks.map(track => (
        <Track key={track.id} track={track} onClick={handleClick} />
      ))}
    </div>
  );
};
```

### Comments

- **Do**: Comment complex algorithms and business logic
- **Don't**: Comment obvious code
- **Do**: Add JSDoc for public APIs
- **Don't**: Leave TODO comments without issues

```typescript
// ✅ Good - Explains WHY
// Use binary search for O(log n) performance on large timelines
const clipIndex = binarySearch(clips, targetTime);

// ❌ Bad - States the obvious
// Loop through clips
for (const clip of clips) { }

// ✅ Good - Public API documentation
/**
 * Applies a filter to a video clip
 * @param clipId - The clip identifier
 * @param filter - Filter configuration
 * @returns Updated clip with filter applied
 */
export function applyFilter(clipId: string, filter: Filter): Clip {
  // ...
}
```

## Making Changes

### 1. Create a Branch

```bash
# Feature branch
git checkout -b feat/add-transition-effects

# Bug fix branch
git checkout -b fix/timeline-scroll-bug

# Documentation
git checkout -b docs/update-contributing-guide
```

### 2. Make Your Changes

- Write clean, self-documenting code
- Follow the existing code style
- Keep commits focused and atomic
- Write meaningful commit messages

### 3. Commit Messages

Follow conventional commits:

```
feat: add crossfade transition effect
fix: resolve timeline scrubbing lag
docs: update API documentation
refactor: simplify video processing pipeline
test: add tests for audio mixer
perf: optimize waveform rendering
```

### 4. Keep Your Branch Updated

```bash
git fetch origin
git rebase origin/main
```

## Testing

### Running Tests

The full suite needs `ffmpeg`, `ffprobe` and `xmllint` on your PATH for media and interchange tests. CI installs the `ffmpeg` and `libxml2-utils` packages on Ubuntu. Run the commands below from the repository root.

```bash
# Run all package tests once
pnpm test

# Watch packages with a test script
pnpm test:watch

# Type checking across the workspace
pnpm typecheck

# Linting across the workspace
pnpm lint
```

At the root, `pnpm test` runs the `test:run` script in each package that defines one. To focus on one package, use its name as a filter. For example, `pnpm --filter @openreel/agent test:run` tests the shared agent tools once, and `pnpm --filter @openreel/agent test` watches for changes.

### Writing Tests

```typescript
import { describe, it, expect } from 'vitest';
import { processClip } from './clip-processor';

describe('processClip', () => {
  it('should process a valid clip', () => {
    const clip = { id: '123', duration: 10, startTime: 0 };
    const result = processClip(clip);

    expect(result.processed).toBe(true);
    expect(result.id).toBe('123');
  });

  it('should throw error for invalid clip', () => {
    const clip = { id: '', duration: 10, startTime: 0 };

    expect(() => processClip(clip)).toThrow('Clip ID is required');
  });
});
```

## Submitting Changes

### 1. Push Your Branch

```bash
git push origin feat/your-feature-name
```

### 2. Create a Pull Request

1. Go to GitHub and create a pull request
2. Fill out the PR template:
   - **Description**: What does this PR do?
   - **Motivation**: Why is this change needed?
   - **Testing**: How was this tested?
   - **Screenshots**: For UI changes
   - **Breaking Changes**: Any breaking changes?

### 3. PR Template

When you open a pull request, GitHub uses the repository's [pull request template](.github/pull_request_template.md). Follow that template and remove any sections that do not apply to your change.

### 4. Code Review Process

- Respond to feedback promptly
- Make requested changes
- Push updates to the same branch
- Re-request review when ready

## Areas to Contribute

### 🐛 Bug Fixes
- Check [Issues](https://github.com/Augani/openreel-video/issues?q=is%3Aissue+is%3Aopen+label%3Abug)
- Reproduce the bug
- Write a failing test
- Fix the bug
- Verify the test passes

### ✨ New Features
- Discuss in [Discussions](https://github.com/Augani/openreel-video/discussions) first
- Get approval before large changes
- Break into smaller PRs if possible
- Update documentation

### 📖 Documentation
- Fix typos and errors
- Add examples
- Improve clarity
- Add tutorials

### 🎨 Effects & Presets
- Create new video effects
- Add transition effects
- Build color grading presets
- Contribute templates

### 🧪 Testing
- Add missing tests
- Improve test coverage
- Add integration tests
- Performance testing

### 🌍 Translation
The video editor, Electron desktop app, Image and Studio use the same [English source catalog](packages/i18n/src/en.json). Each key is the exact English text displayed in the interface. To translate a string, copy the key to the appropriate dictionary and translate its value. The available dictionaries include [Czech](packages/i18n/src/cs.json), [French](packages/i18n/src/fr.json), [Simplified Chinese](packages/i18n/src/zh-CN.json), [Turkish](packages/i18n/src/tr.json) and [Vietnamese](packages/i18n/src/vi.json).

Keep placeholders such as `{name}`, shortcut keys, file extensions and codec names intact. Read the component that uses the string when a short label has several meanings. For example, “track” in the timeline means a video or audio track. Add a translation to each supported dictionary when introducing a message. The catalog check fails on missing entries or mismatched placeholders. Czech, French, Turkish and Vietnamese include machine-assisted translations and are open for native-speaker review.

Run `pnpm --filter @openreel/i18n check:locales` to check coverage and placeholder consistency. From `packages/i18n`, run `node scripts/check-locales.mjs --missing vi` for a JSON list of untranslated Vietnamese keys. Substitute the language code you want to work on. Test your changes with **Project settings → Editor → Language** and include the screen or menu path in your pull request.

For new English UI copy, add the English text to the source catalog and pass it to the translation function. For a new language, register its code and native name in [index.ts](packages/i18n/src/index.ts), add a dictionary loader in [translate.ts](packages/i18n/src/translate.ts), and add it to the coverage check. The apps share the same picker options. One pull request per language makes it easier for speakers to review changes.

## Development Tips

### Hot Reload
Changes to React components hot reload automatically. For core engine changes, you may need to refresh.

### Debugging
```typescript
// Use browser DevTools
// Set breakpoints in TypeScript source
// Check Network tab for media loading
// Use Performance profiler for optimization
```

### Performance
- Profile before optimizing
- Use Web Workers for heavy processing
- Leverage WebCodecs API for video
- Cache expensive computations
- Use useMemo/useCallback appropriately

### Common Issues

**Issue**: Video won't play
- Check browser support for WebCodecs
- Verify codec support
- Check browser console for errors

**Issue**: Build fails
- Check `node --version` and `pnpm --version` against the prerequisites.
- Run `pnpm install --frozen-lockfile` and `pnpm build:wasm` from the repository root.

**Issue**: Tests fail
- Run `pnpm test` for a single run, or `pnpm test:watch` to watch for changes
- Check for console errors
- Verify test environment setup
- Run `pnpm typecheck` to check for type errors

## Questions?

- **Discord**: [Join our Discord](https://discord.gg/openreeel)
- **Discussions**: [GitHub Discussions](https://github.com/Augani/openreel-video/discussions)
- **Email**: contribute@openreeel.video

## Recognition

Contributors are recognized in:
- README.md contributors section
- GitHub contributors page
- Release notes for significant contributions

Thank you for contributing to OpenReel! 🎬
