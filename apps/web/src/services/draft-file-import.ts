import {
  importAutomationManifestFiles,
  isAutomationManifestData,
  type AutomationImportReport,
} from "./automation-draft-manifest";
import {
  importJianyingDraftFiles,
  type JianyingImportReport,
} from "./jianying-draft-import";

export type UnifiedDraftImportResult =
  | { kind: "automation"; report: AutomationImportReport }
  | { kind: "jianying"; report: JianyingImportReport };

export async function detectAndImportDraftFiles(
  files: File[],
  onProgress?: (message: string) => void,
): Promise<UnifiedDraftImportResult> {
  for (const file of files) {
    if (!/\.json$/i.test(file.name)) continue;
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      if (isAutomationManifestData(parsed)) {
        const result = await importAutomationManifestFiles(files, onProgress);
        return { kind: "automation", report: result.report };
      }
    } catch {
      // Fall through to check other JSON files or Jianying draft parsing.
    }
  }

  const result = await importJianyingDraftFiles(files, onProgress);
  return { kind: "jianying", report: result.report };
}
