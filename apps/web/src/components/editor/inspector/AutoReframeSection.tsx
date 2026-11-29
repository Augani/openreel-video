import React, { useState, useCallback, useEffect } from "react";
import { Button } from "@openreel/ui";
import { Card } from "@openreel/ui";
import { cn } from "@openreel/ui";

import { PropertySlider } from "./shell/PropertySlider";
import { InspectorToggle } from "./shell/InspectorControls";
import {
  Smartphone,
  Monitor,
  Square,
  Loader2,
  Play,
  CheckCircle,
} from "@/icons/lucide-compat";
import {
  getAutoReframeEngine,
  initializeAutoReframeEngine,
  type ReframeSettings,
  type AspectRatioPreset,
  type PlatformPreset,
  type ReframeResult,
  ASPECT_RATIO_PRESETS,
  PLATFORM_PRESETS,
  DEFAULT_REFRAME_SETTINGS,
} from "@openreel/core";
import { toast } from "../../../stores/notification-store";
import { useProjectStore } from "../../../stores/project-store";
import { useEngineStore } from "../../../stores/engine-store";
import { commitAutoReframe, computeSubjectReframe } from "../../../services/auto-reframe-subject";
import type { ReframeMotionPreset, ReframeSubjectMode } from "@openreel/core";
import { useT } from "@openreel/i18n/react";
import { translateNow } from "@openreel/i18n/translate";

interface AutoReframeSectionProps {
  clipId: string;
  onReframeComplete?: (result: ReframeResult) => void;
}

const PLATFORM_ICONS: Record<PlatformPreset, React.ElementType> = {
  youtube: Monitor,
  tiktok: Smartphone,
  "instagram-reels": Smartphone,
  "instagram-feed": Square,
  "instagram-stories": Smartphone,
  "youtube-shorts": Smartphone,
  facebook: Monitor,
  twitter: Monitor,
  linkedin: Monitor,
};

const MOTION_OPTIONS: Array<{ id: ReframeMotionPreset; label: string }> = [
  { id: "slower", label: "Slower" },
  { id: "default", label: "Default" },
  { id: "faster", label: "Faster" },
];

const SUBJECT_OPTIONS: Array<{ id: ReframeSubjectMode; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "person", label: "Person" },
];

export const AutoReframeSection: React.FC<AutoReframeSectionProps> = ({
  clipId,
  onReframeComplete,
}) => {
  const t = useT();
  const [reframeSettings, setReframeSettings] = useState<ReframeSettings>(
    DEFAULT_REFRAME_SETTINGS,
  );
  const [isInitializing, setIsInitializing] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isApplied, setIsApplied] = useState(false);
  const [trackingSource, setTrackingSource] = useState<
    "person" | "heuristic" | "none" | null
  >(null);
  const [progress, setProgress] = useState(0);
  const [progressMessage, setProgressMessage] = useState("");
  const [selectedPlatform, setSelectedPlatform] =
    useState<PlatformPreset | null>("tiktok");

  useEffect(() => {
    const engine = getAutoReframeEngine();
    if (engine) {
      setIsInitialized(engine.isInitialized());
    }
  }, [clipId]);

  const handleInitialize = useCallback(async () => {
    setIsInitializing(true);
    try {
      const engine = initializeAutoReframeEngine();
      await engine.initialize((prog, msg) => {
        setProgress(prog);
        setProgressMessage(msg);
      });
      setIsInitialized(true);
    } catch (error) {
      console.error("Failed to initialize auto-reframe:", error);
    } finally {
      setIsInitializing(false);
    }
  }, []);

  const updateLocalSettings = useCallback(
    (updates: Partial<ReframeSettings>) => {
      setReframeSettings((prev) => ({ ...prev, ...updates }));
    },
    [],
  );

  const handleSelectPlatform = useCallback(
    (platform: PlatformPreset) => {
      setSelectedPlatform(platform);
      const config = PLATFORM_PRESETS[platform];
      const aspectRatio = Object.entries(ASPECT_RATIO_PRESETS).find(
        ([, v]) => Math.abs(v.ratio - config.ratio) < 0.01,
      );
      if (aspectRatio) {
        updateLocalSettings({
          targetAspectRatio: aspectRatio[0] as AspectRatioPreset,
        });
      }
    },
    [updateLocalSettings],
  );

  const handleSelectAspectRatio = useCallback(
    (ratio: AspectRatioPreset) => {
      setSelectedPlatform(null);
      updateLocalSettings({ targetAspectRatio: ratio });
    },
    [updateLocalSettings],
  );

  const handleAnalyze = useCallback(async () => {
    setIsProcessing(true);
    setProgress(0);
    setProgressMessage("Initializing...");

    try {
      if (!isInitialized) {
        setProgressMessage("Loading AI engine...");
        setProgress(10);
        await handleInitialize();
      }

      const engine = getAutoReframeEngine();
      if (!engine) {
        throw new Error("Engine not available");
      }

      const targetConfig =
        ASPECT_RATIO_PRESETS[reframeSettings.targetAspectRatio];

      const projectState = useProjectStore.getState();
      const clip = projectState.project.timeline.tracks
        .flatMap((track) => track.clips)
        .find((candidate) => candidate.id === clipId);
      const media = clip
        ? projectState.project.mediaLibrary.items.find(
            (item) => item.id === clip.mediaId,
          )
        : undefined;
      const videoEngine = useEngineStore.getState().getVideoEngine();
      if (!clip || !media || !videoEngine) {
        throw new Error("Clip or video engine not available");
      }

      const output = await computeSubjectReframe({
        clip,
        media,
        videoEngine,
        projectWidth: targetConfig.width,
        projectHeight: targetConfig.height,
        subject: reframeSettings.subjectMode,
        motion: reframeSettings.motion,
        follow: reframeSettings.followSubject,
        centerBias: reframeSettings.centerBias,
        onProgress: (percent, message) => {
          setProgress(percent);
          setProgressMessage(message);
        },
      });

      // Resize + keyframes commit as ONE undo step; preview and export both read clip keyframes.
      setProgressMessage("Applying project size and keyframes...");
      await commitAutoReframe({
        clipId,
        width: targetConfig.width,
        height: targetConfig.height,
        keyframes: output.keyframes,
      });
      setTrackingSource(
        output.personFrames > 0
          ? "person"
          : output.heuristicFrames > 0
            ? "heuristic"
            : "none",
      );

      setProgress(100);
      setProgressMessage("Complete!");
      setIsApplied(true);

      const result: ReframeResult = {
        keyframes: [],
        outputWidth: targetConfig.width,
        outputHeight: targetConfig.height,
        success: true,
        message: `Configured for ${targetConfig.name} (${targetConfig.width}x${targetConfig.height})`,
      };

      onReframeComplete?.(result);

      const platformName = selectedPlatform
        ? PLATFORM_PRESETS[selectedPlatform].name
        : reframeSettings.targetAspectRatio;
      toast.success(
        translateNow("Auto Reframe Applied"),
        translateNow("Project resized to {platformName} ({width}x{height})", { platformName: String(platformName), width: String(targetConfig.width), height: String(targetConfig.height) }),
      );
    } catch (error) {
      console.error("Auto-reframe failed:", error);
      toast.error(
        translateNow("Auto Reframe Failed"),
        error instanceof Error ? error.message : translateNow("Unknown error"),
      );
      setIsApplied(false);
    } finally {
      setIsProcessing(false);
    }
  }, [
    isInitialized,
    handleInitialize,
    reframeSettings,
    selectedPlatform,
    onReframeComplete,
    clipId,
  ]);

  return (
    <div className="space-y-3">
      <div className="space-y-3">
        <div>
          <span className="text-fg-2 font-normal mb-2 block text-[10px]">
            {t("Platform Presets")}
          </span>
            <div className="grid grid-cols-3 gap-1">
              {(Object.keys(PLATFORM_PRESETS) as PlatformPreset[]).map(
                (platform) => {
                  const PlatformIcon = PLATFORM_ICONS[platform];
                  return (
                    <Button variant="ghost" key={platform} onClick={() => handleSelectPlatform(platform)} type="button" aria-label={t("{name} platform preset", { name: PLATFORM_PRESETS[platform].name })} className={cn("group/card block h-auto min-w-0 whitespace-normal rounded-[7px] border text-left transition-[background-color,border-color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50", "border-border bg-bg-1 hover:bg-bg-2", "p-3", `flex items-center gap-1 p-2 rounded text-[9px] transition-colors ${
                        selectedPlatform === platform
                          ? "bg-primary/20 border border-primary text-fg"
                          : "bg-bg-1 hover:bg-background-primary border border-transparent text-fg-2"
                      }`)}>
                      <PlatformIcon size={14} />
                      <span className="text-fg-2 font-normal truncate text-[9px]">
                        {PLATFORM_PRESETS[platform].name}
                      </span>
                    </Button>
                  );
                },
            )}
          </div>
        </div>

        <div>
          <span className="text-fg-2 font-normal mb-2 block text-[10px]">
            {t("Aspect Ratio")}
          </span>
          <div className="grid grid-cols-3 gap-1">
            {(Object.keys(ASPECT_RATIO_PRESETS) as AspectRatioPreset[])
              .filter((r) => r !== "custom")
              .map((ratio) => (
                <Button variant="ghost" key={ratio} onClick={() => handleSelectAspectRatio(ratio)} type="button" aria-label={t("{ratio} aspect ratio", { ratio })} className={cn("group/card block h-auto min-w-0 whitespace-normal rounded-[7px] border text-left transition-[background-color,border-color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50", "border-border bg-bg-1 hover:bg-bg-2", "p-3", `p-2 rounded text-[9px] transition-colors ${
                    reframeSettings.targetAspectRatio === ratio &&
                    !selectedPlatform
                      ? "bg-primary/20 border border-primary text-fg"
                      : "bg-bg-1 hover:bg-background-primary border border-transparent text-fg-2"
                  }`)}>
                  {ratio}
                </Button>
              ))}
          </div>
        </div>

        <div>
          <span className="text-fg-2 font-normal mb-2 block text-[10px]">
            {t("Motion")}
          </span>
          <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label={t("Motion preset")}>
            {MOTION_OPTIONS.map((option) => (
              <Button
                variant="ghost"
                key={option.id}
                type="button"
                role="radio"
                aria-checked={reframeSettings.motion === option.id}
                aria-label={t("{label} motion", { label: option.label })}
                onClick={() => updateLocalSettings({ motion: option.id })}
                className={cn(
                  "h-auto rounded-[7px] border p-2 text-[9px] transition-colors",
                  reframeSettings.motion === option.id
                    ? "bg-primary/20 border-primary text-fg"
                    : "bg-bg-1 hover:bg-bg-2 border-transparent text-fg-2",
                )}
              >
                {t(option.label)}
              </Button>
            ))}
          </div>
        </div>

        <div>
          <span className="text-fg-2 font-normal mb-2 block text-[10px]">
            {t("Subject")}
          </span>
          <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label={t("Subject")}>
            {SUBJECT_OPTIONS.map((option) => (
              <Button
                variant="ghost"
                key={option.id}
                type="button"
                role="radio"
                aria-checked={reframeSettings.subjectMode === option.id}
                aria-label={t("Subject {label}", { label: option.label })}
                onClick={() => updateLocalSettings({ subjectMode: option.id })}
                className={cn(
                  "h-auto rounded-[7px] border p-2 text-[9px] transition-colors",
                  reframeSettings.subjectMode === option.id
                    ? "bg-primary/20 border-primary text-fg"
                    : "bg-bg-1 hover:bg-bg-2 border-transparent text-fg-2",
                )}
              >
                {t(option.label)}
              </Button>
            ))}
          </div>
          <span className="text-fg-2 font-normal mt-1 block text-[9px]">
            {reframeSettings.subjectMode === "person"
              ? t("Follows the person matte only.")
              : t("Follows people, falling back to skin-tone detection when none is found.")}
          </span>
        </div>

        <PropertySlider
          label={t("Center Bias")}
          min={0}
          max={100}
          step={1}
          value={reframeSettings.centerBias * 100}
          onChange={(value: number) =>
            updateLocalSettings({
              centerBias: value / 100,
            })
          }
          formatValue={(value) => `${Math.round(value)}%`}
        />

        <div className="flex items-center justify-between">
          <span className="text-fg-2 font-normal text-[10px]">
            {t("Follow Subject")}
          </span>
          <InspectorToggle
            ariaLabel={t("Follow Subject")}
            checked={reframeSettings.followSubject}
            onChange={() =>
              updateLocalSettings({
                followSubject: !reframeSettings.followSubject,
              })
            }
          />
        </div>

        {isProcessing && (
          <Card className="min-w-0 rounded-[7px] border shadow-none border-transparent bg-bg-2 text-fg p-2 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-fg-2 font-normal text-[9px]">
                {progressMessage}
              </span>
              <span className="text-fg-2 font-normal text-[9px]">
                {progress}%
              </span>
            </div>
            <div className="h-1 bg-bg-1 rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
          </Card>
        )}

        <Button onClick={handleAnalyze} type="button" aria-label={(isInitializing || isProcessing
              ? isInitializing
                ? "Initializing..."
                : "Analyzing..."
              : isApplied
                ? "Applied - Click to Reanalyze"
                : "Analyze & Reframe").trim() || undefined} disabled={(isInitializing || isProcessing)} className="inline-flex min-w-0 items-center gap-1.5 rounded-[7px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 h-7 px-2.5 text-[12px] bg-accent text-accent-fg hover:bg-accent/90 w-full justify-center">
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">{isInitializing || isProcessing ? (
              <Loader2 size={14} className="animate-spin" />
            ) : isApplied ? (
              <CheckCircle size={14} />
            ) : (
              <Play size={14} />
            )}</span>
          <span className="truncate">{isInitializing || isProcessing
              ? isInitializing
                ? t("Initializing...")
                : t("Analyzing...")
              : isApplied
                ? t("Applied - Click to Reanalyze")
                : t("Analyze & Reframe")}</span>
        </Button>

        {trackingSource && (
          <span className="text-fg-2 font-normal text-center text-[9px]" data-testid="reframe-tracking-source">
            {trackingSource === "person"
              ? t("Tracked with person detection")
              : trackingSource === "heuristic"
                ? t("Person detection unavailable, used skin-tone fallback")
                : t("No subject found, centred")}
          </span>
        )}

        <span className="text-fg-2 font-normal text-center text-[9px]">
          {t("Output:")}{" "}
          {ASPECT_RATIO_PRESETS[reframeSettings.targetAspectRatio].width} x{" "}
          {ASPECT_RATIO_PRESETS[reframeSettings.targetAspectRatio].height}
        </span>
      </div>
    </div>
  );
};

