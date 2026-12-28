import { useState, useEffect, useCallback } from "react";
import { autoSaveManager, type RecoverySummary } from "../services/auto-save";
import { useProjectStore } from "../stores/project-store";

export function useProjectRecovery() {
  // Undefined while checking. Null means no recovery dialog is needed.
  const [summary, setSummary] = useState<RecoverySummary | null>();
  const recoverFromAutoSave = useProjectStore((s) => s.recoverFromAutoSave);

  useEffect(() => {
    let active = true;
    autoSaveManager.getRecoverySummary().then(
      (result) => {
        if (active) setSummary(result);
      },
      (error) => {
        console.warn("[Recovery] Failed to check for saves:", error);
        if (active) setSummary(null);
      },
    );
    return () => { active = false; };
  }, []);

  const dismiss = useCallback(() => setSummary(null), []);
  const recover = useCallback(
    async (saveId: string) => {
      const success = await recoverFromAutoSave(saveId);
      if (success) dismiss();
      return success;
    },
    [recoverFromAutoSave, dismiss],
  );

  const clearAll = useCallback(async () => {
    await autoSaveManager.clearAllSaves();
    dismiss();
  }, [dismiss]);

  return {
    isChecking: summary === undefined,
    showDialog: !!summary,
    summary,
    recover,
    dismiss,
    clearAll,
  };
}
