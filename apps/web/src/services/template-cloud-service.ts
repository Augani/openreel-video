import type {
  Template,
  TemplateSummary,
  ScriptableTemplate,
} from "@openreel/core";

import { OPENREEL_CLOUD_URL } from "../config/api-endpoints";

const unavailable = "Cloud templates are unavailable. Save templates locally on this device.";

interface CloudTemplate extends TemplateSummary {
  author?: string;
}

export class TemplateCloudService {
  private apiUrl: string;

  constructor(apiUrl: string = OPENREEL_CLOUD_URL) {
    this.apiUrl = apiUrl;
  }

  async listTemplates(): Promise<CloudTemplate[]> {
    if (!this.apiUrl) return [];
    try {
      const response = await fetch(`${this.apiUrl}/templates`);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      return data.templates || [];
    } catch (error) {
      console.error("Failed to list templates from cloud:", error);
      return [];
    }
  }

  async getTemplate(id: string): Promise<Template | null> {
    if (!this.apiUrl) return null;
    try {
      const response = await fetch(`${this.apiUrl}/templates/${id}`);
      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      return await response.json();
    } catch (error) {
      console.error(`Failed to get template ${id} from cloud:`, error);
      return null;
    }
  }

  async uploadTemplate(
    template: Template,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ success: boolean; error?: string }> {
    if (!this.apiUrl) return { success: false, error: unavailable };
    try {
      // Cloud templates carry edits and relinkable references; original bytes stay local.
      const content = template.projectContent;
      const payload: Template = content
        ? {
            ...template,
            projectContent: {
              ...content,
              mediaLibrary: {
                items: content.mediaLibrary.items.map((item) => ({
                  ...item,
                  blob: null,
                  fileHandle: null,
                  thumbnailUrl: null,
                  filmstripThumbnails: undefined,
                  waveformData: null,
                  isPlaceholder: true,
                })),
              },
            },
          }
        : template;
      const response = await fetch(`${this.apiUrl}/templates`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: options.signal,
      });

      const data = await response.json();

      if (!response.ok) {
        return { success: false, error: data.error || "Upload failed" };
      }

      return { success: true };
    } catch (error) {
      console.error("Failed to upload template to cloud:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Upload failed",
      };
    }
  }

  async deleteTemplate(
    id: string,
  ): Promise<{ success: boolean; error?: string }> {
    if (!this.apiUrl) return { success: false, error: unavailable };
    try {
      const response = await fetch(`${this.apiUrl}/templates/${id}`, {
        method: "DELETE",
      });

      const data = await response.json();

      if (!response.ok) {
        return { success: false, error: data.error || "Delete failed" };
      }

      return { success: true };
    } catch (error) {
      console.error(`Failed to delete template ${id} from cloud:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Delete failed",
      };
    }
  }

  async checkHealth(): Promise<boolean> {
    if (!this.apiUrl) return false;
    try {
      const response = await fetch(`${this.apiUrl}/health`);
      return response.ok;
    } catch {
      return false;
    }
  }

  async listScriptableTemplates(
    options: { signal?: AbortSignal } = {},
  ): Promise<ScriptableTemplate[]> {
    if (!this.apiUrl) return [];
    try {
      const response = await fetch(`${this.apiUrl}/templates/scriptable`, {
        signal: options.signal,
      });
      if (!response.ok) {
        return [];
      }
      const data = await response.json();
      return data.templates || [];
    } catch (error) {
      if (options.signal?.aborted) return [];
      console.error("Failed to list scriptable templates from cloud:", error);
      return [];
    }
  }

  async getScriptableTemplate(id: string): Promise<ScriptableTemplate | null> {
    if (!this.apiUrl) return null;
    try {
      const response = await fetch(`${this.apiUrl}/templates/scriptable/${id}`);
      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      return await response.json();
    } catch (error) {
      console.error(
        `Failed to get scriptable template ${id} from cloud:`,
        error,
      );
      return null;
    }
  }
}

export const templateCloudService = new TemplateCloudService();
