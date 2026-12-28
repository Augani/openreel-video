import { useEffect, useState, type ComponentProps } from "react";

type Dialog = typeof import("../components/welcome/RecoveryDialog").RecoveryDialog;

// Keep the editor controls out of a fresh launch. When saves exist, render
// as soon as the local module is ready. As in EditorRoute, suspending on
// React.lazy here holds the dialog back for about 300 ms on a warm launch.
export function DesktopRecoveryDialog(props: ComponentProps<Dialog>) {
  const [result, setResult] = useState<{ Dialog: Dialog } | { error: unknown } | null>(null);

  useEffect(() => {
    let active = true;
    void import("../components/welcome/RecoveryDialog").then(
      ({ RecoveryDialog }) => {
        if (active) setResult({ Dialog: RecoveryDialog });
      },
      (error: unknown) => {
        if (active) setResult({ error });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (!result) return null;
  if ("error" in result) throw result.error;
  return <result.Dialog {...props} />;
}
