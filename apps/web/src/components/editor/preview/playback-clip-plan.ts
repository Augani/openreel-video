interface TimedEntry {
  clip: { id: string; startTime: number; duration: number };
}

const end = ({ clip }: TimedEntry) => clip.startTime + clip.duration;

/**
 * Native playback accepts only sorted, non-overlapping videos. Build the
 * lookup once per play session rather than sorting again on every tick
 * during the last second of each clip.
 */
export function indexNativeVideos<T extends TimedEntry>(clips: readonly T[]) {
  const offsets = new Map<string, number>();
  clips.forEach(({ clip }, i) => offsets.set(clip.id, i));
  return {
    at(time: number): T | null {
      // The first clip ending after the playhead may still be across a gap.
      let low = 0;
      let high = clips.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (end(clips[mid]) <= time) low = mid + 1;
        else high = mid;
      }
      const entry = clips[low];
      return entry && entry.clip.startTime <= time ? entry : null;
    },
    byId(id: string): T | null {
      const i = offsets.get(id);
      return i === undefined ? null : clips[i];
    },
    next(id: string): T | null {
      const i = offsets.get(id);
      return i === undefined ? null : clips[i + 1] ?? null;
    },
  };
}

interface StillEntry extends TimedEntry {
  trackIndex: number;
  clipIndex: number;
}

/**
 * Stills can overlap. Walk their start times once and rebuild the small
 * back-to-front list only at a cut. A backwards jump resets the cursor.
 */
export function planPlaybackStills<T extends StillEntry>(entries: readonly T[]) {
  const ordered = [...entries].sort((a, b) => a.clip.startTime - b.clip.startTime);
  let cursor = 0;
  let lastChange = -Infinity;
  let nextChange = -Infinity;
  let plan: { visible: readonly T[]; next: readonly T[] } = { visible: [], next: [] };
  return (time: number) => {
    if (time >= lastChange && time < nextChange) return plan;
    let visible: T[];
    if (time < lastChange) {
      cursor = 0;
      visible = [];
    } else {
      visible = plan.visible.filter(entry => end(entry) > time);
    }
    while (cursor < ordered.length && ordered[cursor].clip.startTime <= time) {
      const entry = ordered[cursor++];
      if (end(entry) > time) visible.push(entry);
    }
    visible.sort((a, b) => b.trackIndex - a.trackIndex || a.clipIndex - b.clipIndex);
    // A logo and a lower third can enter together. Prime the full next
    // cut, while keeping the rest of the sequence out of the decode queue.
    const next: T[] = [];
    const nextStart = ordered[cursor]?.clip.startTime ?? Infinity;
    for (let i = cursor; i < ordered.length && ordered[i].clip.startTime === nextStart; i++) {
      next.push(ordered[i]);
    }
    lastChange = time;
    nextChange = nextStart;
    for (const entry of visible) nextChange = Math.min(nextChange, end(entry));
    plan = { visible, next };
    return plan;
  };
}
