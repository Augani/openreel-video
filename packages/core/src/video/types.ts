import type { Effect, Transform, Transition } from "../types/timeline";

/** Inputs actually composited for one timeline transition. Excludes effect settings and media details. */
export interface RenderedTransition extends Pick<Transition, "id" | "type" | "clipAId" | "clipBId" | "edge"> {
  readonly trackId: string;
  /** Position in the transition window before easing, from zero to one. */
  readonly progress: number;
}

export interface RenderedFrame {
  image: ImageBitmap;
  timestamp: number;
  width: number;
  height: number;
  transitions?: readonly RenderedTransition[];
}

export interface CompositeLayer {
  image: ImageBitmap | OffscreenCanvas | HTMLCanvasElement;
  transform: Transform;
  effects: Effect[];
  blendMode: BlendMode;
  visible: boolean;
}

export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "add",
  "linear-dodge",
  "linear-burn",
  "darker-color",
  "lighter-color",
  "linear-light",
  "vivid-light",
  "pin-light",
  "hard-mix",
  "subtract",
  "divide",
  "dissolve",
] as const;

export type BlendMode = (typeof BLEND_MODES)[number];

export interface FrameCacheConfig {
  maxFrames: number;
  maxSizeBytes: number;
  preloadAhead: number;
  preloadBehind: number;
}

export interface FrameCacheStats {
  entries: number;
  sizeBytes: number;
  hitRate: number;
  maxSizeBytes: number;
  hits: number;
  misses: number;
}

export interface CachedFrame {
  image: ImageBitmap;
  timestamp: number;
  mediaId: string;
  width: number;
  height: number;
  sizeBytes: number;
  lastAccessed: number;
}

export interface VideoClipRenderInfo {
  clipId: string;
  mediaId: string;
  media: Blob | File;
  sourceTime: number;
  transform: Transform;
  effects: Effect[];
  opacity: number;
}

export interface VideoCodecSupport {
  decode: string[];
  encode: string[];
  hardware: boolean;
}

export interface FilterDefinition {
  type: string;
  name: string;
  category: "color" | "blur" | "stylize" | "distort" | "keying";
  gpuAccelerated: boolean;
}

export interface PreloadRequest {
  mediaId: string;
  media: Blob | File;
  startTime: number;
  endTime: number;
  frameRate: number;
  priority: number;
}
