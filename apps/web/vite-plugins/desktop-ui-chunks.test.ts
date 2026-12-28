import { describe, expect, it } from "vitest";
import { desktopUiChunk } from "./desktop-ui-chunks";

describe("desktop welcome dependencies", () => {
  it("keeps window chrome and the welcome screen independent of editor dialogs", () => {
    const chunk = (file: string) => desktopUiChunk(`/repo/packages/ui/src/components/${file}.tsx`);
    expect(chunk("button")).toBe("shell-ui");
    expect(chunk("tooltip")).toBe("shell-ui");
    expect(chunk("dialog")).toBe("ui-components");
    expect(chunk("select")).toBe("editor-controls");
    expect(chunk("collapsible")).toBe("editor-controls");
    expect(desktopUiChunk("/repo/apps/web/src/desktop/shell/WindowControls.tsx")).toBe("shell-ui");
    expect(desktopUiChunk("/repo/apps/web/src/components/ErrorBoundary.tsx")).toBe("shell-ui");
  });

  it("keeps the recovery loader separate from the on-demand dialog", () => {
    const web = "/repo/apps/web/src";
    expect(desktopUiChunk(`${web}/desktop/DesktopRecoveryDialog.tsx`)).toBeUndefined();
    expect(desktopUiChunk(`${web}/components/welcome/RecoveryDialog.tsx`)).toBe("editor-controls");
  });

  it("leaves shared Radix primitives available without pulling in the menus", () => {
    const radix = (name: string) => desktopUiChunk(`/repo/node_modules/@radix-ui/react-${name}/dist/index.mjs`);
    expect(radix("select")).toBe("radix-editor");
    expect(radix("dropdown-menu")).toBe("radix-editor");
    expect(radix("tooltip")).toBeUndefined();
    expect(radix("switch")).toBeUndefined();
    expect(desktopUiChunk("/repo/apps/web/src/components/editor/EditorInterface.tsx")).toBeUndefined();
  });
});
