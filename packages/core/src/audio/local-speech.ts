// Shared by the browser and Electron main process. The desktop transport avoids
// CORS for local TTS programs. It cannot forward arbitrary paths or redirects.
export type LocalSpeechRequest = {
  baseUrl: string;
  apiKey?: string;
  model?: string;
} & ({ action: "voices" } | { action: "speech"; input: string; voice: string });

export interface LocalVoice {
  id: string;
  name: string;
}

export type LocalSpeechResult = { voices: LocalVoice[] } | { wav: ArrayBuffer };

export function localSpeechUrl(base: string): string {
  const url = new URL(base);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username || url.password || url.search || url.hash ||
    !/^\/(v1\/?)?$/.test(url.pathname)
  ) {
    throw new Error("Use a local speech server such as http://127.0.0.1:8080/v1");
  }
  return url.origin + "/v1";
}

function parseVoices(body: unknown): LocalVoice[] {
  const record = body as { voices?: unknown; data?: unknown } | null;
  const list = Array.isArray(body) ? body : record?.voices ?? record?.data;
  if (!Array.isArray(list)) throw new Error("Cannot list voices. Enter a voice ID manually.");
  const voices = new Map<string, LocalVoice>();
  for (const item of list) {
    const id = typeof item === "string" ? item : item?.id ?? item?.voice_id ?? item?.name;
    if (typeof id !== "string" || !id.trim() || id.length > 256) continue;
    const name = typeof item?.name === "string" ? item.name.slice(0, 256) : id;
    voices.set(id, { id, name });
  }
  return [...voices.values()];
}

async function readLimited(response: Response, maximum: number): Promise<ArrayBuffer> {
  if (!response.body) throw new Error("The local voice app returned no data.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw new Error("The response is too large. Try a shorter passage.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data.buffer;
}

export async function requestLocalSpeech(
  request: LocalSpeechRequest,
  signal?: AbortSignal,
): Promise<LocalSpeechResult> {
  const url = localSpeechUrl(request.baseUrl);
  const headers: Record<string, string> = {};
  const key = request.apiKey?.trim();
  if (key) headers.Authorization = "Bearer " + key;
  const voices = request.action === "voices";
  const controller = new AbortController();
  const init: RequestInit = {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: controller.signal,
    headers,
  };
  if (!voices) {
    init.method = "POST";
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify({
      input: request.input,
      voice: request.voice,
      model: request.model?.trim() || undefined,
      response_format: "wav",
    });
  }
  // Also works in browsers without AbortSignal.any().
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, voices ? 10000 : 240000);
  try {
    const response = await fetch(url + (voices ? "/audio/voices" : "/audio/speech"), init);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Local voice server returned HTTP " + response.status);
    }
    if (voices) {
      const bytes = await readLimited(response, 1024 * 1024);
      return { voices: parseVoices(JSON.parse(new TextDecoder().decode(bytes))) };
    }
    const wav = await readLimited(response, 64 * 1024 * 1024);
    const data = new DataView(wav);
    if (wav.byteLength <= 44 || data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57415645) {
      throw new Error("The local voice server did not return WAV audio.");
    }
    return { wav };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
