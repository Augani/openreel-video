import {
  BrowserWindow,
  desktopCapturer,
  screen,
  session,
  webContents,
  type DesktopCapturerSource,
  type Session,
} from "electron";
import { isTrustedAppOrigin } from "./microphone";
import { pickDisplaySource, type PickerLabels, type PickerSource } from "../display-picker";
import { nativeT } from "../language-state";

/** The subset of a desktopCapturer source this module reads. */
export type CaptureSource = Pick<DesktopCapturerSource, "id" | "name" | "display_id">;

export interface DisplayMediaChoice<S extends CaptureSource = CaptureSource> {
  video?: S;
  audio?: "loopback";
}

/** Screens first (the primary one leading), then windows, as the picker lists them. */
export function orderSources<S extends CaptureSource>(sources: readonly S[], primaryDisplayId?: string): S[] {
  const isScreen = (s: S): boolean => s.id.startsWith("screen:");
  const screens = sources.filter(isScreen);
  const primary = screens.findIndex((s) => primaryDisplayId !== undefined && s.display_id === primaryDisplayId);
  if (primary > 0) screens.unshift(...screens.splice(primary, 1));
  return [...screens, ...sources.filter((s) => !isScreen(s))];
}

/**
 * What to hand Chromium once a source has been chosen: that source, plus system audio through WASAPI
 * loopback on Windows when the page asked for audio. Loopback is Windows-only in Electron, so other
 * platforms get video alone rather than a failed request. Returns null when the id matches no source.
 */
export function chooseDisplayMedia<S extends CaptureSource>(
  sources: readonly S[],
  chosenId: string | null,
  options: { audioRequested: boolean; platform: NodeJS.Platform },
): DisplayMediaChoice<S> | null {
  const video = chosenId === null ? undefined : sources.find((s) => s.id === chosenId);
  if (!video) return null;
  const choice: DisplayMediaChoice<S> = { video };
  if (options.audioRequested && options.platform === "win32") choice.audio = "loopback";
  return choice;
}

function pickerLabels(): PickerLabels {
  return {
    title: nativeT("Choose what to share"),
    screens: nativeT("Screens"),
    windows: nativeT("Windows"),
    share: nativeT("Share"),
    cancel: nativeT("Cancel"),
  };
}

function toPickerSource(source: DesktopCapturerSource): PickerSource {
  const thumb = source.thumbnail;
  return {
    id: source.id,
    name: source.name,
    kind: source.id.startsWith("screen:") ? "screen" : "window",
    thumbnail: thumb && !thumb.isEmpty() ? `data:image/jpeg;base64,${thumb.toJPEG(75).toString("base64")}` : "",
  };
}

/**
 * Electron rejects every `navigator.mediaDevices.getDisplayMedia()` with "NotSupportedError: Not supported"
 * until a display-media handler is installed, which broke Screen Recording in the desktop app. On macOS 15+
 * the system picker is used (the handler is skipped); elsewhere the app shows its own screen/window picker.
 * Cancelling it rejects getDisplayMedia() with NotAllowedError, as a browser does.
 */
export function installDisplayMediaHandler(
  target: Session = session.defaultSession,
  platform = process.platform,
  pick: typeof pickDisplaySource = pickDisplaySource,
): void {
  target.setDisplayMediaRequestHandler(
    (request, callback) => {
      const origin = request.securityOrigin || request.frame?.url || "";
      if (!isTrustedAppOrigin(origin)) {
        callback({});
        return;
      }
      const owner = request.frame ? webContents.fromFrame(request.frame) : undefined;
      const parent = (owner && BrowserWindow.fromWebContents(owner)) || BrowserWindow.getFocusedWindow();
      desktopCapturer
        .getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 200 } })
        .then(async (sources) => {
          const ordered = orderSources(sources, String(screen.getPrimaryDisplay().id));
          const chosenId = await pick(ordered.map(toPickerSource), pickerLabels(), parent);
          callback(chooseDisplayMedia(ordered, chosenId, { audioRequested: request.audioRequested, platform }) ?? {});
        })
        .catch(() => callback({}));
    },
    { useSystemPicker: true },
  );
}
