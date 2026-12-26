import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { hideSystemFonts } from "../../../services/system-fonts";
import { useFavoritesStore } from "../../../stores/favorites-store";
import { FontPicker } from "./FontPicker";

beforeEach(() => {
  useFavoritesStore.setState({ favorites: {}, recents: {} });
});
afterEach(() => {
  cleanup();
  hideSystemFonts();
  vi.unstubAllGlobals();
  localStorage.removeItem("openreel-system-fonts-enabled");
});

async function open(onChange: (family: string) => void = vi.fn()) {
  render(<FontPicker ariaLabel="Title typeface" value="Inter" onChange={onChange} />);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Title typeface" }), { key: "ArrowDown" });
  return screen.findByRole("searchbox", { name: "Search fonts" });
}

it("gates local font enumeration and keeps large lists bounded without fetching previews", async () => {
  localStorage.setItem("openreel-system-fonts-enabled", "1");
  const query = vi.fn().mockResolvedValue(Array.from({ length: 4000 }, (_, i) => ({ family: "Device " + String(i).padStart(4, "0") })));
  const fetcher = vi.fn();
  vi.stubGlobal("queryLocalFonts", query);
  vi.stubGlobal("fetch", fetcher);
  const choose = vi.fn();
  const input = await open(choose);
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show installed fonts" }));
  await screen.findByRole("button", { name: "Hide installed fonts" });
  expect(query).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { value: "Device " } });
  expect(screen.getAllByRole("option").length).toBeLessThan(30);
  fireEvent.keyDown(input, { key: "End" });
  const last = await screen.findByRole("option", { name: "Device 3999" });
  expect(last).toHaveAttribute("aria-setsize", "4000");
  expect(input).toHaveAttribute("aria-activedescendant", last.id);
  expect(fetcher).not.toHaveBeenCalled();
  expect(document.querySelector("link[data-openreel-font]")).toBeNull();
  fireEvent.keyDown(input, { key: "ArrowUp" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(choose).toHaveBeenCalledWith("Device 3998");
});

it("never duplicates a font or selects it while pinning it", async () => {
  useFavoritesStore.getState().pushRecent("font", "Poppins");
  const choose = vi.fn();
  const input = await open(choose);
  fireEvent.change(input, { target: { value: "popp" } });
  fireEvent.click(screen.getByRole("button", { name: "Pin Poppins" }));
  expect(choose).not.toHaveBeenCalled();
  expect(screen.getAllByRole("option", { name: "Poppins" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
  expect(screen.getByRole("button", { name: "Unpin Poppins" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect(choose).not.toHaveBeenCalled();
});

it("does not promote an unavailable or superseded font into recents", async () => {
  await open(() => false);
  fireEvent.click(screen.getByRole("option", { name: "Poppins" }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect(useFavoritesStore.getState().recents.font ?? []).toEqual([]);
});
