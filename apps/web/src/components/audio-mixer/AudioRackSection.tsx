import { Suspense, lazy, memo, useCallback, useState } from "react";
import {
  AUDIO_RACK_EFFECT_DEFINITIONS,
  AUDIO_RACK_EFFECT_TYPES,
  MASTER_OWNER,
  busOwnerId,
  getMaxRackEffects,
  listSidechainCandidates,
  trackOwnerId,
  compressorKeySource,
  createRackEffect,
  effectLatencySamples,
  getRealtimeAudioGraph,
  isRepairEffectType,
  MASTER_RACK_TARGET,
  rackPluginEffects,
  sanitizeRackEffectParams,
  type AudioRack,
  type AudioRackEffect,
  type AudioRackEffectType,
} from "@openreel/core";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Slider,
  cn,
} from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { ChevronDown, ChevronUp, Plus, Power, X } from "@/icons/lucide-compat";
import { useProjectStore } from "../../stores/project-store";
import { GainReductionMeter, RepairEffectEditor } from "../audio-repair/RepairEffectEditor";
import { EqCurve } from "../audio-repair/EqCurve";

// The plugin panel (and the plugin host service it talks to) loads only when its popover opens.
const RackPluginsPanel = lazy(() => import("./RackPluginsPanel"));

/** Hosted audio plugins (Audio Unit / VST3) on a track, a bus or the master: a button with the count, the panel opens on demand. */
const RackPluginsButton = memo(function RackPluginsButton({ target, label }: { target: string; label: string }) {
  const t = useT();
  const count = useProjectStore((state) =>
    rackPluginEffects(target === MASTER_RACK_TARGET ? state.project.timeline.masterPluginRack : (state.project.timeline.tracks.find((t) => t.id === target)?.pluginRack ?? state.project.timeline.audioBuses?.find((b) => b.id === target)?.pluginRack)).length,
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-6 w-full gap-1 px-1 text-[11px]" aria-label={t("Audio plugins on {label}", { label })} data-testid={`rack-plugins-${target === MASTER_RACK_TARGET ? "master" : target}`}>
          {t("Plugins")}{count > 0 ? ` ${count}` : ""}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="max-h-[70vh] w-80 overflow-y-auto">
        <Suspense fallback={<p className="text-[11px] text-fg-muted">{t("Loading plugins…")}</p>}>
          <RackPluginsPanel target={target} label={label} />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
});

interface AudioRackSectionProps {
  /** Track id, bus id, or "master" for the master bus. */
  target: string;
  label: string;
  rack: AudioRack | undefined;
}

/** Push a draft rack to the live graph without touching project history. */
function previewRack(target: string, rack: AudioRack): void {
  try {
    const graph = getRealtimeAudioGraph();
    if (target === "master") graph.setMasterRack(rack);
    else if (useProjectStore.getState().project.timeline.audioBuses?.some((b) => b.id === target)) graph.setBusRack(target, rack);
    else graph.setTrackRack(target, rack);
  } catch {
    /* audio unavailable */
  }
}

const formatValue = (value: number, step: number, unit: string) => {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  return `${value.toFixed(decimals)}${unit ? ` ${unit}` : ""}`;
};

const LATENCY_RATE = 48000;
const formatLatency = (ms: number): string => `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;

const RackEffectParams = memo(function RackEffectParams({
  target,
  rack,
  effect,
  onCommit,
}: {
  target: string;
  rack: AudioRack;
  effect: AudioRackEffect;
  onCommit: (effect: AudioRackEffect) => void;
}) {
  const t = useT();
  const definition = AUDIO_RACK_EFFECT_DEFINITIONS[effect.type];
  const [draft, setDraft] = useState<Record<string, number | string | boolean>>(
    effect.params,
  );
  const timeline = useProjectStore((state) => state.project.timeline);
  if (definition.repair && isRepairEffectType(effect.type)) {
    const apply = (params: Record<string, number>, commit: boolean) => {
      const next = { ...effect, params };
      if (commit) onCommit(next);
      else previewRack(target, { ...rack, effects: rack.effects.map((e) => (e.id === effect.id ? next : e)) });
    };
    return (
      <div data-testid={`rack-params-${effect.id}`}>
        <RepairEffectEditor
          type={effect.type}
          effectId={effect.id}
          params={effect.params}
          active={!effect.bypassed}
          onPreview={(params) => apply(params, false)}
          onCommit={(params) => apply(params, true)}
        />
      </div>
    );
  }
  const ownerId = target === "master" ? MASTER_OWNER : timeline.audioBuses?.some((b) => b.id === target) ? busOwnerId(target) : trackOwnerId(target);
  const keyCandidates = effect.type === "compressor" ? listSidechainCandidates(timeline, ownerId) : [];
  const update = (key: string, value: number | string, commit: boolean) => {
    const params = sanitizeRackEffectParams(effect.type, { ...draft, [key]: value });
    setDraft(params);
    const next = { ...effect, params };
    if (commit) {
      onCommit(next);
    } else {
      previewRack(target, {
        ...rack,
        effects: rack.effects.map((e) => (e.id === effect.id ? next : e)),
      });
    }
  };
  return (
    <div className="flex flex-col gap-3" data-testid={`rack-params-${effect.id}`}>
      <span className="text-xs font-semibold text-fg">{t(definition.label)}</span>
      {t(definition.description ?? "") && <p className="text-[11px] text-fg-muted">{t(definition.description ?? "")}</p>}
      {effect.type === "compressor" && (
        <label className="flex flex-col gap-1 text-xs text-fg-muted">
          <span>{t("Sidechain key")}</span>
          <select
            className="h-7 rounded border border-border bg-bg-1 px-1 text-xs text-fg"
            aria-label={t("Compressor sidechain key")}
            data-testid={`rack-key-${effect.id}`}
            value={compressorKeySource(draft) ?? ""}
            onChange={(event) => update("keySource", event.target.value, true)}
          >
            <option value="">{t("None (own signal)")}</option>
            {keyCandidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.kind === "bus" ? t("Bus: ") : t("Track: ")}
                {t(candidate.label)}
              </option>
            ))}
          </select>
        </label>
      )}
      {effect.type === "eq" && <EqCurve params={draft} />}
      {(effect.type === "compressor" || effect.type === "limiter") && (
        <GainReductionMeter effectId={effect.id} active={!effect.bypassed} />
      )}
      {definition.params.map((spec) => {
        const value = Number(draft[spec.key] ?? spec.default);
        if (spec.options) {
          return (
            <label key={spec.key} className="flex flex-col gap-1 text-xs text-fg-muted">
              <span>{t(spec.label)}</span>
              <select
                className="h-7 rounded border border-border bg-bg-1 px-1 text-xs text-fg"
                aria-label={`${definition.label} ${spec.label}`}
                value={Math.round(value)}
                onChange={(event) => update(spec.key, Number(event.target.value), true)}
              >
                {spec.options.map((option, index) => (
                  <option key={option} value={index}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
          );
        }
        if (spec.toggle) {
          return (
            <label key={spec.key} className="flex items-center justify-between text-xs text-fg-muted">
              <span>{t(spec.label)}</span>
              <input
                type="checkbox"
                aria-label={`${definition.label} ${spec.label}`}
                checked={value >= 0.5}
                onChange={(event) => update(spec.key, event.target.checked ? 1 : 0, true)}
              />
            </label>
          );
        }
        return (
          <div key={spec.key} className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs text-fg-muted">
              <span>{t(spec.label)}</span>
              <span className="font-mono">{formatValue(value, spec.step, spec.unit)}</span>
            </div>
            <Slider
              aria-label={`${definition.label} ${spec.label}`}
              aria-valuetext={formatValue(value, spec.step, spec.unit)}
              min={spec.min}
              max={spec.max}
              step={spec.step}
              value={[value]}
              onValueChange={([next]) => update(spec.key, next, false)}
              onValueCommit={([next]) => update(spec.key, next, true)}
              className="cursor-pointer"
            />
          </div>
        );
      })}
    </div>
  );
});

/**
 * Premiere-style effect rack: ordered slots (twelve by default) with per-slot bypass,
 * a parameter popover, reorder and remove. Every edit dispatches one
 * `audioRack/set` action (one undo step); slider drags preview live in the
 * audio graph and commit on release.
 */
export const AudioRackSection = memo(function AudioRackSection({
  target,
  label,
  rack,
}: AudioRackSectionProps) {
  const t = useT();
  const setAudioRack = useProjectStore((state) => state.setAudioRack);
  const effects = rack?.effects ?? [];
  const maxEffects = getMaxRackEffects();
  const full = effects.length >= maxEffects;

  const commit = useCallback(
    (nextEffects: AudioRackEffect[]) => {
      void setAudioRack(target, { ...(rack ?? {}), effects: nextEffects });
    },
    [rack, setAudioRack, target],
  );

  const add = (type: AudioRackEffectType) => {
    if (full) return;
    commit([...effects, createRackEffect(type)]);
  };
  const toggle = (id: string) =>
    commit(effects.map((e) => (e.id === id ? { ...e, bypassed: !e.bypassed } : e)));
  const remove = (id: string) => commit(effects.filter((e) => e.id !== id));
  const move = (index: number, delta: number) => {
    const to = index + delta;
    if (to < 0 || to >= effects.length) return;
    const next = [...effects];
    [next[index], next[to]] = [next[to], next[index]];
    commit(next);
  };

  const rackLatencyMs =
    (effects.reduce((sum, e) => (e.bypassed ? sum : sum + effectLatencySamples(e.type, e.params, LATENCY_RATE)), 0) / LATENCY_RATE) * 1000;
  return (
    <div
      className="flex w-full flex-col gap-1"
      role="group"
      aria-label={t("{label} effect rack", { label })}
      data-testid={`audio-rack-${target}`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
          {t("Effects")} {effects.length}/{maxEffects}
        </span>
        {rackLatencyMs > 0 && (
          <span
            className="shrink-0 text-[9px] tabular-nums text-fg-muted"
            title={t("This rack adds {value} ms of latency. It is compensated automatically so the audio stays in sync with the picture and with the other tracks.", { value: rackLatencyMs.toFixed(1) })}
            data-testid={`rack-latency-${target}`}
          >
            {formatLatency(rackLatencyMs)}
          </span>
        )}
      </div>
      {effects.map((effect, index) => {
        const definition = AUDIO_RACK_EFFECT_DEFINITIONS[effect.type];
        const latencyMs = (effectLatencySamples(effect.type, effect.params, LATENCY_RATE) / LATENCY_RATE) * 1000;
        return (
          <div
            key={effect.id}
            className={cn(
              "flex items-center gap-0.5 rounded border border-border bg-bg-1 px-0.5",
              effect.bypassed && "opacity-60",
            )}
            data-testid={`rack-slot-${target}-${index}`}
            data-effect-type={effect.type}
            data-bypassed={effect.bypassed}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn(
                "size-5 shrink-0",
                effect.bypassed ? "text-fg-muted" : "text-accent",
              )}
              aria-label={effect.bypassed ? t("Enable {label} on {label2}", { label: definition.label, label2: label }) : t("Bypass {label} on {label2}", { label: definition.label, label2: label })}
              aria-pressed={!effect.bypassed}
              onClick={() => toggle(effect.id)}
            >
              <Power size={11} aria-hidden />
            </Button>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-5 min-w-0 flex-1 justify-start truncate px-1 text-[11px] font-normal"
                  aria-label={t("Edit {label} parameters on {label2}", { label: definition.label, label2: label })}
                  title={latencyMs > 0 ? t("{label} adds {value} ms of latency (compensated)", { label: String(definition.label), value: String(latencyMs.toFixed(1)) }) : undefined}
                >
                  <span className="truncate">{t(definition.label)}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent side="right" align="start" className="w-64">
                {latencyMs > 0 && (
                  <p className="mb-2 text-[11px] text-fg-muted" data-testid={`rack-latency-${target}-${index}`}>
                    {t("Latency")} {latencyMs.toFixed(1)} {t("ms, compensated automatically")}
                  </p>
                )}
                <RackEffectParams
                  target={target}
                  rack={rack ?? { effects }}
                  effect={effect}
                  onCommit={(next) =>
                    commit(effects.map((e) => (e.id === next.id ? next : e)))
                  }
                />
              </PopoverContent>
            </Popover>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-4 shrink-0"
              aria-label={t("Move {label} up on {label2}", { label: definition.label, label2: label })}
              disabled={index === 0}
              onClick={() => move(index, -1)}
            >
              <ChevronUp size={10} aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-4 shrink-0"
              aria-label={t("Move {label} down on {label2}", { label: definition.label, label2: label })}
              disabled={index === effects.length - 1}
              onClick={() => move(index, 1)}
            >
              <ChevronDown size={10} aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-4 shrink-0 text-fg-muted hover:text-status-error"
              aria-label={t("Remove {label} from {label2}", { label: definition.label, label2: label })}
              onClick={() => remove(effect.id)}
            >
              <X size={10} aria-hidden />
            </Button>
          </div>
        );
      })}
      {!full && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 w-full gap-1 px-1 text-[11px]"
              aria-label={t("Add effect to {label}", { label })}
            >
              <Plus size={11} aria-hidden />
              {t("Add effect")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {AUDIO_RACK_EFFECT_TYPES.map((type) => (
              <DropdownMenuItem key={type} onSelect={() => add(type)}>
                {t(AUDIO_RACK_EFFECT_DEFINITIONS[type].label)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <RackPluginsButton target={target === "master" ? MASTER_RACK_TARGET : target} label={label} />
    </div>
  );
});
