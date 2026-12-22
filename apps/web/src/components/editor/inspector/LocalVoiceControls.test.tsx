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
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Voice ID").value).toBe("Ada"));
    expect(request).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "http://127.0.0.1:9100/v1" } });
    expect(screen.queryByDisplayValue("transient")).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Voice ID").value).toBe("");
    expect(localStorage.getItem("openreel.speech.provider")).toBe("qwentts.cpp");
  });

  it("keeps all nine Qwen speakers selectable and allows manual overrides", async () => {
    const voices = ["serena", "vivian", "uncle_fu", "ryan", "aiden", "ono_anna", "sohee", "eric", "dylan"]
      .map(name => ({ name, kind: "speaker" }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ voices })));
    render(<TestVoice onError={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "qwentts.cpp" } });
    fireEvent.click(screen.getByRole("button", { name: "Load voices" }));
    const picker = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Voice (9)" });
    const id = screen.getByLabelText<HTMLInputElement>("Voice ID");
    expect(Array.from(picker.options, option => option.value)).toEqual([...voices.map(v => v.name), ""]);
    expect(id.value).toBe("serena");
    fireEvent.change(picker, { target: { value: "dylan" } });
    expect(id.value).toBe("dylan");
    fireEvent.change(picker, { target: { value: "" } });
    expect(id.value).toBe("");
    fireEvent.change(id, { target: { value: "custom-name" } });
    expect(picker.value).toBe("");
    expect(id.value).toBe("custom-name");
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "http://localhost:8081/v1" } });
    expect(screen.queryByRole("combobox", { name: "Voice (9)" })).toBeNull();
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
