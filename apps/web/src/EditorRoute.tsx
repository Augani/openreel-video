import { Suspense, useEffect, useState, type ReactNode } from "react";
import { getLoadedEditor, loadEditorModule } from "./editor-loader";

/**
 * A quick click can beat the welcome screen's preload by a few milliseconds.
 * React.lazy may then hold the fallback for another 300 ms. Show the editor
 * when the shared import resolves and keep Suspense for its descendants.
 */
export function EditorRoute({ fallback }: { fallback: ReactNode }) {
  const [Editor, setEditor] = useState(getLoadedEditor);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);

  useEffect(() => {
    if (Editor) return;
    let active = true;
    void loadEditorModule().then(
      ({ EditorInterface }) => {
        if (active) setEditor(() => EditorInterface);
      },
      (error: unknown) => {
        if (active) setFailure({ error });
      },
    );
    return () => {
      active = false;
    };
  }, [Editor]);

  if (failure) throw failure.error;
  if (!Editor) return fallback;
  return (
    <Suspense fallback={fallback}>
      <Editor />
    </Suspense>
  );
}
