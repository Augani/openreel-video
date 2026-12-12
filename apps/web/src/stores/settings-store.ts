import { create } from "zustand";
import { subscribeWithSelector, persist } from "zustand/middleware";
import { onSessionLock } from "../services/secure-storage";

interface ServiceConfig {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly docsUrl?: string;
  readonly keyOptional?: boolean;
}

/**
 * Registry of supported external services that require API keys.
 * Add new services here as the app integrates more third-party APIs.
 */
export const SERVICE_REGISTRY: readonly ServiceConfig[] = [
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    description: "AI voice generation and text-to-speech",
    docsUrl: "https://elevenlabs.io/docs/api-reference",
  },
  {
    id: "openai-compatible",
    label: "OpenAI-compatible endpoint",
    description: "Any OpenAI-compatible API host; API key optional",
    keyOptional: true,
  },
  {
    id: "anthropic-compatible",
    label: "Anthropic-compatible endpoint",
    description: "Any Anthropic Messages-compatible API host; API key optional",
    keyOptional: true,
  },
  {
    id: "kie-ai",
    label: "Kie.ai",
    description: "AI aggregator for video/image generation, upscaling, and editing",
    docsUrl: "https://kie.ai",
  },
  {
    id: "freepik",
    label: "Freepik",
    description: "AI aggregator for image generation, vectors, and creative assets",
    docsUrl: "https://www.freepik.com/api",
  },
] as const;

export type TtsProvider = "elevenlabs";
export type LlmProvider = "openai-compatible" | "anthropic-compatible";
export type AggregatorProvider = "kie-ai" | "freepik";
import type { ChannelPreset } from "@openreel/core";
export type SettingsTab = "general" | "ai-editor" | "api-keys" | "mcp" | "watch-folders" | "render-cache";

function isLlmProvider(value: unknown): value is LlmProvider {
  return value === "openai-compatible" || value === "anthropic-compatible";
}

interface SettingsState {
  // General preferences
  autoSave: boolean;
  autoSaveInterval: number;
  language: string;
  /** Preview monitor device (setSinkId); "" = system default. Remembered across sessions. */
  audioOutputDeviceId: string;
  /** Last known name of that device, so an unplugged device can still be named. */
  audioOutputDeviceLabel: string;
  /** Modify > Audio Channels default for newly imported files with audio. */
  defaultAudioChannels: ChannelPreset;

  // AI/Service preferences
  defaultTtsProvider: TtsProvider;
  defaultLlmProvider: LlmProvider | null;
  /** User-defined compatible endpoint and model for the agent chat. */
  llmBaseUrl: string;
  llmModel: string;
  defaultAggregator: AggregatorProvider;
  elevenLabsModel: string;
  favoriteVoices: Array<{ voiceId: string; name: string; previewUrl?: string }>;
  favoriteModels: Array<{ modelId: string; name: string }>;
  configuredServices: string[]; // IDs of services with stored API keys

  /** Desktop MCP server: auto-allow destructive/expensive tools from trusted local clients. */
  mcpAutoAllowTrustedLocal: boolean;

  /** Agent chat: auto-approve destructive/expensive tools instead of prompting. */
  agentAutoConfirm: boolean;
  /** Agent chat: plan tools without applying mutations. */
  agentDryRun: boolean;
  /** Allow the in-app assistant to send requested source and timeline images. */
  agentFrameImages: boolean;

  // Session-scoped API caches (cleared on session lock, not persisted)
  cachedElevenLabsVoices: Array<{ voice_id: string; name: string; category: string; labels: Record<string, string>; preview_url?: string }> | null;
  cachedElevenLabsModels: Array<{ model_id: string; name: string; description?: string; can_do_text_to_speech?: boolean; languages?: Array<{ language_id: string; name: string }> }> | null;

  // Settings dialog state
  settingsOpen: boolean;
  settingsTab: SettingsTab;

  // Actions
  setAutoSave: (enabled: boolean) => void;
  setAutoSaveInterval: (minutes: number) => void;
  setLanguage: (lang: string) => void;
  setAudioOutputDevice: (deviceId: string, label?: string) => void;
  setDefaultAudioChannels: (preset: ChannelPreset) => void;
  setDefaultTtsProvider: (provider: TtsProvider) => void;
  setDefaultLlmProvider: (provider: LlmProvider | null) => void;
  setLlmBaseUrl: (url: string) => void;
  setLlmModel: (model: string) => void;
  setMcpAutoAllowTrustedLocal: (enabled: boolean) => void;
  setAgentAutoConfirm: (enabled: boolean) => void;
  setAgentDryRun: (enabled: boolean) => void;
  setAgentFrameImages: (enabled: boolean) => void;
  setDefaultAggregator: (provider: AggregatorProvider) => void;
  setElevenLabsModel: (model: string) => void;
  addFavoriteVoice: (voice: { voiceId: string; name: string; previewUrl?: string }) => void;
  removeFavoriteVoice: (voiceId: string) => void;
  addFavoriteModel: (model: { modelId: string; name: string }) => void;
  removeFavoriteModel: (modelId: string) => void;
  addConfiguredService: (serviceId: string) => void;
  removeConfiguredService: (serviceId: string) => void;
  setCachedElevenLabsVoices: (voices: SettingsState["cachedElevenLabsVoices"]) => void;
  setCachedElevenLabsModels: (models: SettingsState["cachedElevenLabsModels"]) => void;
  clearApiCaches: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
}

export const useSettingsStore = create<SettingsState>()(
  subscribeWithSelector(
    persist(
      (set, get) => ({
        autoSave: true,
        autoSaveInterval: 5,
        language: "en",
        audioOutputDeviceId: "",
        audioOutputDeviceLabel: "",
        defaultAudioChannels: "file" as ChannelPreset,

        defaultTtsProvider: "elevenlabs" as TtsProvider,
        defaultLlmProvider: null,
        llmBaseUrl: "",
        llmModel: "",
        defaultAggregator: "kie-ai" as AggregatorProvider,
        elevenLabsModel: "eleven_v3",
        favoriteVoices: [],
        favoriteModels: [],
        configuredServices: [],

        mcpAutoAllowTrustedLocal: true,
        agentAutoConfirm: false,
        agentDryRun: false,
        agentFrameImages: true,

        cachedElevenLabsVoices: null,
        cachedElevenLabsModels: null,

        settingsOpen: false,
        settingsTab: "general" as SettingsTab,

        setAutoSave: (enabled: boolean) => set({ autoSave: enabled }),

        setAutoSaveInterval: (minutes: number) =>
          set({ autoSaveInterval: Math.max(1, Math.min(30, minutes)) }),

        setLanguage: (lang: string) => set({ language: lang }),

        setAudioOutputDevice: (deviceId: string, label = "") => {
          const id = deviceId === "default" ? "" : deviceId;
          set({ audioOutputDeviceId: id, audioOutputDeviceLabel: id ? label : "" });
        },
        setDefaultAudioChannels: (preset: ChannelPreset) => set({ defaultAudioChannels: preset }),

        setDefaultTtsProvider: (provider: TtsProvider) =>
          set({ defaultTtsProvider: provider }),

        setDefaultLlmProvider: (provider: LlmProvider | null) =>
          set({ defaultLlmProvider: provider }),

        setLlmBaseUrl: (url: string) => set({ llmBaseUrl: url }),

        setLlmModel: (model: string) => set({ llmModel: model }),

        setMcpAutoAllowTrustedLocal: (enabled: boolean) =>
          set({ mcpAutoAllowTrustedLocal: enabled }),

        setAgentAutoConfirm: (enabled: boolean) => set({ agentAutoConfirm: enabled }),

        setAgentFrameImages: (enabled: boolean) => set({ agentFrameImages: enabled }),

        setAgentDryRun: (enabled: boolean) => set({ agentDryRun: enabled }),

        setDefaultAggregator: (provider: AggregatorProvider) =>
          set({ defaultAggregator: provider }),

        setElevenLabsModel: (model: string) =>
          set({ elevenLabsModel: model }),

        addFavoriteVoice: (voice) => {
          const { favoriteVoices } = get();
          if (!favoriteVoices.some((v) => v.voiceId === voice.voiceId)) {
            set({ favoriteVoices: [...favoriteVoices, voice] });
          }
        },

        removeFavoriteVoice: (voiceId: string) => {
          const { favoriteVoices } = get();
          set({ favoriteVoices: favoriteVoices.filter((v) => v.voiceId !== voiceId) });
        },

        addFavoriteModel: (model) => {
          const { favoriteModels } = get();
          if (!favoriteModels.some((m) => m.modelId === model.modelId)) {
            set({ favoriteModels: [...favoriteModels, model] });
          }
        },

        removeFavoriteModel: (modelId: string) => {
          const { favoriteModels } = get();
          set({ favoriteModels: favoriteModels.filter((m) => m.modelId !== modelId) });
        },

        addConfiguredService: (serviceId: string) => {
          const { configuredServices } = get();
          if (!configuredServices.includes(serviceId)) {
            set({ configuredServices: [...configuredServices, serviceId] });
          }
        },

        removeConfiguredService: (serviceId: string) => {
          const { configuredServices } = get();
          set({
            configuredServices: configuredServices.filter((id) => id !== serviceId),
          });
        },

        setCachedElevenLabsVoices: (voices) =>
          set({ cachedElevenLabsVoices: voices }),

        setCachedElevenLabsModels: (models) =>
          set({ cachedElevenLabsModels: models }),

        clearApiCaches: () =>
          set({ cachedElevenLabsVoices: null, cachedElevenLabsModels: null }),

        openSettings: (tab?: SettingsTab) =>
          set({
            settingsOpen: true,
            settingsTab: tab ?? get().settingsTab,
          }),

        closeSettings: () => set({ settingsOpen: false }),
      }),
      {
        name: "openreel-settings",
        version: 7,
        migrate: (persisted, version) => {
          const next = (persisted ?? {}) as Record<string, unknown>;
          if (version < 2) next.mcpAutoAllowTrustedLocal = true;
          if (version < 3 && (!next.llmModel || next.llmModel === "gpt-4o")) {
            next.llmModel = "gpt-5.6-sol";
          }
          if (version < 5 || next.defaultTtsProvider === "piper") {
            next.defaultTtsProvider = "elevenlabs";
          }
          const previousProvider = next.defaultLlmProvider;
          if (!isLlmProvider(previousProvider)) {
            next.defaultLlmProvider = null;
            next.llmBaseUrl = "";
            next.llmModel = "";
          } else {
            next.llmBaseUrl =
              typeof next.llmBaseUrl === "string"
                ? next.llmBaseUrl
                : previousProvider === "openai-compatible" &&
                    typeof next.openaiCompatibleBaseUrl === "string"
                  ? next.openaiCompatibleBaseUrl
                  : "";
            next.llmModel =
              previousProvider === "openai-compatible" &&
              typeof next.openaiCompatibleModel === "string"
                ? next.openaiCompatibleModel
                : typeof next.llmModel === "string"
                  ? next.llmModel
                  : "";
          }
          return next as unknown as SettingsState;
        },
        partialize: (state) => ({
          autoSave: state.autoSave,
          autoSaveInterval: state.autoSaveInterval,
          language: state.language,
          audioOutputDeviceId: state.audioOutputDeviceId,
          audioOutputDeviceLabel: state.audioOutputDeviceLabel,
          defaultAudioChannels: state.defaultAudioChannels,
          defaultTtsProvider: state.defaultTtsProvider,
          defaultLlmProvider: state.defaultLlmProvider,
          llmBaseUrl: state.llmBaseUrl,
          llmModel: state.llmModel,
          defaultAggregator: state.defaultAggregator,
          elevenLabsModel: state.elevenLabsModel,
          favoriteVoices: state.favoriteVoices,
          favoriteModels: state.favoriteModels,
          configuredServices: state.configuredServices,
          mcpAutoAllowTrustedLocal: state.mcpAutoAllowTrustedLocal,
          agentAutoConfirm: state.agentAutoConfirm,
          agentDryRun: state.agentDryRun,
          agentFrameImages: state.agentFrameImages,
        }),
      },
    ),
  ),
);

// Clear API caches when the secure session locks
onSessionLock(() => {
  useSettingsStore.getState().clearApiCaches();
});
