// These Radix primitives are used in the editor and its dialogs. Keep shared
// dependencies (including the welcome screen's tooltip and switch) in radix.
const editorRadix = new Set([
  "checkbox", "collapsible", "collection", "context-menu", "dialog", "dropdown-menu",
  "menu", "menubar", "popover", "radio-group", "roving-focus", "scroll-area",
  "select", "slider", "tabs", "toggle", "toggle-group",
]);

const shellComponent = /\/(?:components\/ErrorBoundary|icons\/(?:Icon|lucide-compat)|desktop\/shell\/WindowControls)\.tsx$/;
const welcomeControl = /^(?:alert|button|label|progress|switch|tooltip)$/;
const animatedControl = /^(?:collapsible|context-menu|select)$/;

/**
 * Rollup can merge a small lazy dialog with the entry. Keep the desktop
 * window controls and their translations independent of editor controls.
 * In particular, RecoveryDialog uses Collapsible, which depends on Motion.
 */
export function desktopUiChunk(id: string): string | undefined {
  const radix = id.match(/node_modules\/@radix-ui\/react-([^/]+)\//);
  if (radix && editorRadix.has(radix[1])) return "radix-editor";

  const control = id.match(/\/packages\/ui\/src\/components\/([^/]+)\.tsx$/)?.[1];
  if (control && animatedControl.test(control)) return "editor-controls";
  if (control) return welcomeControl.test(control) ? "shell-ui" : "ui-components";
  if (id.endsWith("/packages/ui/src/lib/pointer-lock.ts")) return "ui-components";
  if (
    id.endsWith("/components/welcome/RecoveryDialog.tsx") ||
    id.endsWith("/stores/editor-workspace-store.ts") ||
    id.endsWith("/components/onboarding/pro/preset-caption.ts")
  ) return "editor-controls";

  // Locale dictionaries and the shared class-name helpers are assigned
  // separately by manualChunks before falling through to this rule.
  if (id.includes("/packages/i18n/src/") || id.includes("/packages/ui/src/") || shellComponent.test(id)) {
    return "shell-ui";
  }
}
