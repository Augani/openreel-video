import { desktopCapturer, screen, session, type DesktopCapturerSource, type Session } from "electron";
import { isTrustedAppOrigin } from "./microphone";

/** The subset of a desktopCapturer source this module reads. */
export type CaptureSource = Pick<DesktopCapturerSource, "id" | "name" | "display_id">;

export interface DisplayMediaChoice<S extends CaptureSource = CaptureSource> {
  video?: S;
  audio?: "loopback";
}

/**
 * What to hand Chromium for a `getDisplayMedia()` call when no system picker is shown: the primary screen
 * (falling back to the first screen), plus system audio through WASAPI loopback on Windows when the page
 * asked for audio. Loopback is Windows-only in Electron, so other platforms get video alone rather than a
 * failed request. Returns null when there is no screen to share.
 */
export function chooseDisplayMedia<S extends CaptureSource>(
  sources: readonly S[],
  options: { primaryDisplayId?: string; audioRequested: boolean; platform: NodeJS.Platform },
): DisplayMediaChoice<S> | null {
  if (sources.length === 0) return null;
  const video =
    (options.primaryDisplayId !== undefined && sources.find((s) => s.display_id === options.primaryDisplayId)) ||
    sources[0];
  const choice: DisplayMediaChoice<S> = { video };
  if (options.audioRequested && options.platform === "win32") choice.audio = "loopback";
  return choice;
}

/**
 * Electron rejects every `navigator.mediaDevices.getDisplayMedia()` with "NotSupportedError: Not supported"
 * until a display-media handler is installed, which broke Screen Recording in the desktop app. On macOS 15+
 * the system picker is used (the handler is skipped); elsewhere the handler shares the primary screen.
 */
export function installDisplayMediaHandler(target: Session = session.defaultSession, platform = process.platform): void {
  target.setDisplayMediaRequestHandler(
    (request, callback) => {
      const origin = request.securityOrigin || request.frame?.url || "";
      if (!isTrustedAppOrigin(origin)) {
        callback({});
        return;
      }
      desktopCapturer
        .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const choice = chooseDisplayMedia(sources, {
            primaryDisplayId: String(screen.getPrimaryDisplay().id),
            audioRequested: request.audioRequested,
            platform,
          });
          callback(choice ?? {});
        })
        .catch(() => callback({}));
    },
    { useSystemPicker: true },
  );
}
