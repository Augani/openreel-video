import { useLayoutEffect } from "react";
import { pinTimelineClip } from "./visible-clips";

/** Keep the pointer or menu owner mounted if the user scrolls during an edit. */
export function useTimelineClipPin(id: string, active: boolean): void {
  useLayoutEffect(() => active ? pinTimelineClip(id) : undefined, [id, active]);
}
