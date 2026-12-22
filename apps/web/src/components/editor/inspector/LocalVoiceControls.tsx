import { useEffect, useRef, useState } from "react";
import { useT } from "@openreel/i18n/react";
import {
  requestLocalSpeech,
  type LocalSpeechRequest,
  type LocalVoice,
} from "@openreel/core/audio/local-speech";

const defaultUrl = "http://127.0.0.1:8080/v1";
const providers = ["ElevenLabs", "AudioCpp-Desktop", "qwentts.cpp", "local"] as const;
type Provider = typeof providers[number];
const key = "openreel.speech.provider";
const inputClass = "h-8 w-full min-w-0 rounded-[7px] border border-border bg-bg-1 px-2 text-[11px] text-fg";
const labelClass = "block min-w-0 space-y-1 text-[10px] text-fg-2";

function initialProvider(): Provider {
  try {
    const saved = localStorage.getItem(key);
    return providers.find(p => p === saved) ?? "ElevenLabs";
  } catch {
    return "ElevenLabs";
  }
}

async function localRequest(request: LocalSpeechRequest, signal?: AbortSignal) {
  const result = window.openreel?.localSpeech
    ? await window.openreel.localSpeech(request)
    : await requestLocalSpeech(request, signal);
  signal?.throwIfAborted();
  return result;
}

export function useLocalVoice() {
  const [provider, setProvider] = useState<Provider>(initialProvider);
  const [baseUrl, setBaseUrl] = useState(defaultUrl);
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [voice, setVoice] = useState("");
  const [voices, setVoices] = useState<LocalVoice[]>([]);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  function resetServer(url: string) {
    pending.current?.abort();
    setLoading(false);
    setBaseUrl(url);
    setApiKey("");
    setVoice("");
    setVoices([]);
  }

  function chooseProvider(next: Provider) {
    resetServer(defaultUrl);
    setModel("");
    setProvider(next);
    // Never persist a key, a voice ID, or the text to be spoken.
    try { localStorage.setItem(key, next); } catch { /* Storage can be unavailable. */ }
  }

  async function loadVoices(onError: (error: string | null) => void) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    onError(null);
    try {
      const result = await localRequest({ action: "voices", baseUrl, apiKey }, controller.signal);
      if (!("voices" in result) || !result.voices.length) throw new Error();
      setVoices(result.voices);
      setVoice(current => current || result.voices[0].id);
    } catch {
      if (!controller.signal.aborted) {
        setVoices([]);
        onError("Cannot list voices. Enter a voice ID manually.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  async function generate(input: string, selectedVoice: string, signal?: AbortSignal) {
    const result = await localRequest({
      action: "speech", baseUrl, apiKey, model, input, voice: selectedVoice.trim(),
    }, signal);
    if (!("wav" in result)) throw new Error("The local voice server did not return WAV audio.");
    return new Blob([result.wav], { type: "audio/wav" });
  }

  return {
    enabled: provider !== "ElevenLabs", provider, chooseProvider, baseUrl, resetServer,
    model, setModel, apiKey, setApiKey, voice, setVoice, voices, loading, loadVoices, generate,
  };
}

interface Props {
  options: ReturnType<typeof useLocalVoice>;
  disabled: boolean;
  onError: (message: string | null) => void;
  onChange: () => void;
}

export function LocalVoiceControls({ options: v, disabled, onError, onChange }: Props) {
  const t = useT();
  const selected = v.voices.find(item => item.id === v.voice);
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled}>
      <label className={labelClass}>
        <span>{t("Provider")}</span>
        <select className={inputClass} value={v.provider} onChange={event => {
          v.chooseProvider(event.target.value as Provider);
          onChange();
        }}>
          <option value="ElevenLabs">{t("ElevenLabs")}</option>
          <optgroup label={t("Offline voice app on this computer")}>
            {providers.slice(1).map(p => <option key={p} value={p}>{p === "local" ? t("Custom") : p}</option>)}
          </optgroup>
        </select>
      </label>
      {v.enabled && <>
        <label className={labelClass}>
          <span>{t("Base URL")}</span>
          <input type="url" className={inputClass} value={v.baseUrl} onChange={e => v.resetServer(e.target.value)} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className={labelClass}>
            <span>{t("Model ID")}</span>
            <input className={inputClass} value={v.model} maxLength={256} onChange={e => v.setModel(e.target.value)} />
          </label>
          <label className={labelClass}>
            <span>{t("API key")}</span>
            <input type="password" autoComplete="off" className={inputClass} value={v.apiKey} maxLength={2048} onChange={e => v.setApiKey(e.target.value)} />
          </label>
        </div>
        <span className="block text-[10px] text-fg-2">{t("Model and key are optional. The key stays in memory.")}</span>
        <div className="flex min-w-0 items-end gap-1.5">
          {v.voices.length > 0 && (
            <label className={labelClass + " flex-1"}>
              <span>{t("Voice")} ({v.voices.length})</span>
              <select className={inputClass} value={selected?.id ?? ""}
                onChange={event => v.setVoice(event.target.value)}>
                {v.voices.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name === item.id ? item.id : item.name + " (" + item.id + ")"}
                  </option>
                ))}
                <option value="">{t("Custom")}</option>
              </select>
            </label>
          )}
          <button type="button" className="h-8 shrink-0 rounded-[7px] border border-border bg-bg-2 px-2 text-[11px] text-fg hover:bg-bg-3" disabled={v.loading || !v.baseUrl.trim()}
            onClick={() => void v.loadVoices(message => onError(message ? t("Cannot list voices. Enter a voice ID manually.") : null))}>
            {v.loading ? t("Loading...") : t("Load voices")}
          </button>
        </div>
        <label className={labelClass}>
          <span>{t("Voice ID")}</span>
          <input className={inputClass} value={v.voice} maxLength={256} onChange={e => v.setVoice(e.target.value)} />
        </label>
      </>}
    </fieldset>
  );
}
