import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LocalVoiceControls, useLocalVoice } from "./LocalVoiceControls";

function TestVoice({ onError }: { onError: (message: string | null) => void }) {
  const options = useLocalVoice();
  return <LocalVoiceControls disabled={false} options={options} onError={onError} onChange={() => {}} />;
}

describe("offline voice controls", () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem("openreel.speech.provider");
    vi.unstubAllGlobals();
  });
  it("connects only on request and clears the key and voices when the address changes", async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, body: new Response('["Ada"]').body });
    vi.stubGlobal("fetch", request);
    render(<TestVoice onError={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "qwentts.cpp" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "transient" } });
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Load voices" }));
    await waitFor(() => expect(screen.getByDisplayValue("Ada")).toBeTruthy());
    expect(request).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "http://127.0.0.1:9100/v1" } });
    expect(screen.queryByDisplayValue("transient")).toBeNull();
    expect(screen.queryByDisplayValue("Ada")).toBeNull();
    expect(localStorage.getItem("openreel.speech.provider")).toBe("qwentts.cpp");
  });

  it("allows a manual ID without a voice list", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const error = vi.fn();
    render(<TestVoice onError={error} />);
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "AudioCpp-Desktop" } });
    fireEvent.click(screen.getByRole("button", { name: "Load voices" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("manually")));
    fireEvent.change(screen.getByLabelText("Voice ID"), { target: { value: "my-voice" } });
    expect(screen.getByDisplayValue("my-voice")).toBeTruthy();
  });
});
