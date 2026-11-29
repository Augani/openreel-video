import { useProjectStore } from '../../../stores/project-store';
import { useSelectionStore } from '../../../stores/selection-store';
import type { Layer } from '../../../types/project';
import type { LayerMask } from '../../../types/mask';
import {
  Circle,
  Eye,
  EyeOff,
  Link,
  Unlink,
  Trash2,
  RotateCcw,
  Plus,
  Download,
} from 'lucide-react';
import { useT } from "@openreel/i18n/react";

interface Props {
  layer: Layer;
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

function Slider({ label, value, min, max, step = 1, onChange }: SliderProps) {
  const percentage = ((value - min) / (max - min)) * 100;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-muted-foreground">{label}</span>
        <span className="text-[10px] font-mono text-muted-foreground">
          {value.toFixed(step < 1 ? 0 : 0)}
          {label === 'Density' || label === 'Feather' ? '%' : 'px'}
        </span>
      </div>
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 appearance-none bg-secondary rounded-full cursor-pointer
          [&::-webkit-slider-thumb]:appearance-none
          [&::-webkit-slider-thumb]:w-2.5
          [&::-webkit-slider-thumb]:h-2.5
          [&::-webkit-slider-thumb]:rounded-full
          [&::-webkit-slider-thumb]:bg-primary
          [&::-webkit-slider-thumb]:shadow-sm
          [&::-webkit-slider-thumb]:cursor-pointer"
        style={{
          background: `linear-gradient(to right, hsl(var(--primary)) 0%, hsl(var(--primary)) ${percentage}%, hsl(var(--secondary)) ${percentage}%, hsl(var(--secondary)) 100%)`,
        }}
      />
    </div>
  );
}

export function MaskSection({ layer }: Props) {
  const t = useT();
  const { updateLayer } = useProjectStore();
  const { active: selection, clearSelection } = useSelectionStore();

  const mask = layer.mask;
  const hasMask = mask !== null;
  const hasSelection = selection !== null;

  const handleAddMask = (reveal: boolean) => {
    const baseMask: LayerMask = {
      id: `mask-${Date.now()}`,
      type: 'pixel',
      enabled: true,
      linked: true,
      density: 100,
      feather: 0,
      invert: !reveal,
      data: null,
      vectorPath: selection ? [...selection.path] : null,
    };

    updateLayer(layer.id, { mask: baseMask });

    if (selection) {
      clearSelection();
    }
  };

  const handleDeleteMask = () => {
    updateLayer(layer.id, { mask: null });
  };

  const handleToggleMaskEnabled = () => {
    if (!mask) return;
    updateLayer(layer.id, {
      mask: { ...mask, enabled: !mask.enabled },
    });
  };

  const handleToggleMaskLinked = () => {
    if (!mask) return;
    updateLayer(layer.id, {
      mask: { ...mask, linked: !mask.linked },
    });
  };

  const handleToggleMaskInvert = () => {
    if (!mask) return;
    updateLayer(layer.id, {
      mask: { ...mask, invert: !mask.invert },
    });
  };

  const handleDensityChange = (density: number) => {
    if (!mask) return;
    updateLayer(layer.id, {
      mask: { ...mask, density },
    });
  };

  const handleFeatherChange = (feather: number) => {
    if (!mask) return;
    updateLayer(layer.id, {
      mask: { ...mask, feather },
    });
  };

  const handleToggleClippingMask = () => {
    updateLayer(layer.id, { clippingMask: !layer.clippingMask });
  };

  return (
    <div className="border-b border-border">
      <div className="px-3 py-2">
        <span className="text-xs font-medium">{t("Masks")}</span>
      </div>

      <div className="px-3 pb-3 space-y-3">
        {!hasMask ? (
          <div className="space-y-2">
            <p className="text-[10px] text-muted-foreground">
              {hasSelection
                ? t("Create mask from current selection")
                : t("Add a mask to control layer visibility")}
            </p>

            <div className="flex gap-1.5">
              <button
                onClick={() => handleAddMask(true)}
                className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 text-[10px] rounded bg-secondary hover:bg-secondary/80 transition-colors"
              >
                <Plus size={10} />
                {t("Reveal All")}
              </button>
              <button
                onClick={() => handleAddMask(false)}
                className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 text-[10px] rounded bg-secondary hover:bg-secondary/80 transition-colors"
              >
                <Plus size={10} />
                {t("Hide All")}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 p-2 rounded bg-secondary/50">
              <div className="w-8 h-8 rounded bg-gradient-to-br from-white to-black border border-border" />
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-medium truncate">
                  {mask.type === 'pixel' ? t("Pixel Mask") : t("Vector Mask")}
                </p>
                <p className="text-[9px] text-muted-foreground">
                  {mask.enabled ? t("Enabled") : t("Disabled")}
                  {mask.invert ? t(" • Inverted") : ''}
                </p>
              </div>
            </div>

            <div className="flex gap-1">
              <button
                onClick={handleToggleMaskEnabled}
                className={`flex-1 p-1.5 rounded transition-colors ${
                  mask.enabled
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
                }`}
                title={mask.enabled ? t("Disable Mask") : t("Enable Mask")}
              >
                {mask.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
              </button>
              <button
                onClick={handleToggleMaskLinked}
                className={`flex-1 p-1.5 rounded transition-colors ${
                  mask.linked
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
                }`}
                title={mask.linked ? t("Unlink Mask") : t("Link Mask")}
              >
                {mask.linked ? <Link size={12} /> : <Unlink size={12} />}
              </button>
              <button
                onClick={handleToggleMaskInvert}
                className={`flex-1 p-1.5 rounded transition-colors ${
                  mask.invert
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
                }`}
                title={mask.invert ? t("Remove Invert") : t("Invert Mask")}
              >
                <RotateCcw size={12} />
              </button>
              <button
                onClick={handleDeleteMask}
                className="flex-1 p-1.5 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                title={t("Delete Mask")}
              >
                <Trash2 size={12} />
              </button>
            </div>

            <Slider
              label={t("Density")}
              value={mask.density}
              min={0}
              max={100}
              onChange={handleDensityChange}
            />

            <Slider
              label={t("Feather")}
              value={mask.feather}
              min={0}
              max={250}
              onChange={handleFeatherChange}
            />

            {hasSelection && (
              <div className="pt-2 border-t border-border space-y-1.5">
                <span className="text-[10px] text-muted-foreground font-medium">
                  {t("Apply Selection")}
                </span>
                <div className="flex gap-1.5">
                  <button
                    onClick={() => {}}
                    className="flex-1 px-2 py-1.5 text-[10px] rounded bg-secondary hover:bg-secondary/80 transition-colors"
                  >
                    {t("Add to Mask")}
                  </button>
                  <button
                    onClick={() => {}}
                    className="flex-1 px-2 py-1.5 text-[10px] rounded bg-secondary hover:bg-secondary/80 transition-colors"
                  >
                    {t("Subtract")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="pt-2 border-t border-border">
          <button
            onClick={handleToggleClippingMask}
            className={`w-full flex items-center gap-2 px-2 py-1.5 text-[10px] rounded transition-colors ${
              layer.clippingMask
                ? 'bg-primary/10 text-primary'
                : 'bg-secondary hover:bg-secondary/80'
            }`}
          >
            <Circle size={10} className={layer.clippingMask ? 'fill-primary' : ''} />
            <span>{layer.clippingMask ? t("Release Clipping Mask") : t("Create Clipping Mask")}</span>
          </button>
        </div>

        <div className="flex gap-1.5">
          <button
            onClick={() => {}}
            className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 text-[10px] rounded bg-secondary hover:bg-secondary/80 transition-colors"
            title={t("Load mask from selection")}
          >
            <Download size={10} />
            {t("Load Selection")}
          </button>
        </div>
      </div>
    </div>
  );
}
