import { z } from "zod";
import { requestLocalSpeech } from "../../../../../packages/core/src/audio/local-speech";
import { CHANNELS } from "../../shared/channels";
import { handle } from "./index";
import { getEditorWindow } from "../mcp/editor-window";

const settings = {
  baseUrl: z.string().max(256),
  apiKey: z.string().max(2048).optional(),
  model: z.string().max(256).optional(),
};
const request = z.discriminatedUnion("action", [
  z.object({ ...settings, action: z.literal("voices") }),
  z.object({
    ...settings,
    action: z.literal("speech"),
    input: z.string().trim().min(1).max(5000),
    voice: z.string().trim().min(1).max(256),
  }),
]);

export function registerLocalSpeechIpc(): void {
  handle(CHANNELS.localSpeech, request, (args, event) => {
    const frame = event.senderFrame;
    if (!frame || event.sender !== getEditorWindow()?.webContents ||
        frame !== event.sender.mainFrame || !frame.url.startsWith("app://openreel/")) {
      throw new Error("Local speech is available only in the editor.");
    }
    return requestLocalSpeech(args);
  });
}
