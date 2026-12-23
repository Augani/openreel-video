import { useRef } from "react";
import type { Project } from "@openreel/core";
import { sameProjectForPlayback } from "../../../utils/playback-project";

/**
 * The project, kept at the same identity while only playback-irrelevant fields change.
 *
 * The playback effect depends on the project: every new identity tears playback down (clock paused, decoders
 * closed) and starts it again. A waveform finishing in the background used to do that mid-play, which cost a
 * 0.7 to 1 s hitch each time and, on the soak's layered 4K timeline, froze playback for the rest of the run
 * (docs/known-limitations.md, Memory: playback events show the effect restarted at 7.6 s, 11.1 s and 24.6 s, each
 * time right after a waveformData write).
 */
export function useStablePlaybackProject(project: Project): Project {
  const last = useRef({ input: project, stable: project });
  if (last.current.input !== project) {
    // Compare consecutive inputs once. A later shallow publish can carry
    // a real edit even when the last update only changed the waveform.
    const unchanged = sameProjectForPlayback(last.current.input, project);
    last.current = { input: project, stable: unchanged ? last.current.stable : project };
  }
  return last.current.stable;
}
