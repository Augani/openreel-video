import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, Download, HardDrive, Loader2, Search, Star } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger, cn } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { FONT_CATEGORIES, useCustomFonts } from "./font-options";
import { downloadGoogleFont, hideSystemFonts, isSystemFontAccessSupported, loadSystemFonts, useSystemFonts } from "../../../services/system-fonts";
import { useFavorites, useFavoritesStore, useRecents } from "../../../stores/favorites-store";
import previewUrl from "./font-previews.webp";
import previews from "./font-previews.json";
import { toast } from "../../../stores/notification-store";

export interface FontPickerProps {
  value: string;
  onChange: (family: string) => void | boolean | Promise<void | boolean>;
  ariaLabel?: string;
  triggerClassName?: string;
  triggerContent?: ReactNode;
  disabled?: boolean;
  suggestedFonts?: readonly string[];
  id?: string;
}

const catalog: readonly string[] = Object.values(FONT_CATEGORIES).flat();
const previewIndex = new Map(previews.families.map((family, row) => [family, row]));
const rowHeight = 34;
const visible = 8;
const overscan = 4;
const familyStyle = (family: string) => ({ fontFamily: JSON.stringify(family) + ", system-ui, sans-serif" });
const smallButton = "flex min-h-7 items-center justify-center gap-1.5 rounded px-2 text-[11px] text-fg-2 hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50";
type View = "all" | "favorites" | "recent";

/** Label samples are local. Keep names legible if the optional sheet is offline. */
function FontLabel({ name, ready, custom }: { name: string; ready: boolean; custom: boolean }) {
  const row = custom ? undefined : previewIndex.get(name);
  if (!ready || row === undefined) {
    return <span className="min-w-0 flex-1 truncate" style={row === undefined ? familyStyle(name) : undefined}>{name}</span>;
  }
  return (
    <span className="min-w-0 flex-1 truncate">
      <span className="sr-only">{name}</span>
      <span aria-hidden className="block bg-current" style={{
        height: previews.lineHeight, maskImage: "url(" + JSON.stringify(previewUrl) + ")",
        maskSize: previews.width + "px auto", maskPosition: "0 -" + row * previews.lineHeight + "px", maskRepeat: "no-repeat",
      }} />
    </span>
  );
}

function FontMenu({ value, suggestedFonts, ariaLabel, choose }: {
  value: string;
  suggestedFonts?: readonly string[];
  ariaLabel: string;
  choose: (family: string) => void;
}) {
  const t = useT();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const download = useRef<AbortController | null>(null);
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(value);
  const [first, setFirst] = useState(0);
  const [ready, setReady] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [loadingSystem, setLoadingSystem] = useState(false);
  const custom = useCustomFonts();
  const installed = useSystemFonts();
  const favorites = useFavorites("font");
  const recent = useRecents("font");
  const toggle = useFavoritesStore(s => s.toggleFavorite);
  const pinned = useMemo(() => new Set(favorites), [favorites]);

  // Rank once per library change. Searching and scrolling do not enumerate
  // device fonts, load a stylesheet, or create one observer per row.
  const available = useMemo(() => new Set([...(suggestedFonts ?? []), ...custom, ...catalog, ...installed]),
    [suggestedFonts, custom, installed]);
  const items = useMemo(() => {
    const source = view === "all" ? [...new Set([...favorites, ...recent, ...available])]
      : view === "favorites" ? favorites : recent;
    const needle = query.trim().toLowerCase();
    return source.filter(name => available.has(name) && (!needle || name.toLowerCase().includes(needle)));
  }, [available, favorites, recent, query, view]);
  const index = Math.max(0, items.indexOf(highlighted));
  const active = items[index];
  const start = Math.max(0, first - overscan);
  const rows = items.slice(start, first + visible + overscan);
  const options = rows.map((name, i) => ({ name, position: start + i }));
  const optionId = (position: number) => listId + "-" + position;

  useEffect(() => () => download.current?.abort(), []);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box) return;
    const top = index * rowHeight;
    const height = box.clientHeight || visible * rowHeight;
    if (box.scrollTop > top) box.scrollTop = top;
    else if (top + rowHeight > box.scrollTop + height) box.scrollTop = top + rowHeight - height;
    setFirst(Math.floor(box.scrollTop / rowHeight));
  }, [index, items]);

  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !active) return;
    const positions: Record<string, number> = {
      ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1,
      PageDown: index + visible, PageUp: index - visible,
    };
    if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    } else if (Object.hasOwn(positions, event.key)) {
      event.preventDefault();
      setHighlighted(items[Math.max(0, Math.min(items.length - 1, positions[event.key]))]);
    } else return;
    event.stopPropagation();
  };

  async function showInstalled() {
    if (installed.length) { hideSystemFonts(); return; }
    setLoadingSystem(true);
    try {
      const fonts = await loadSystemFonts();
      if (!fonts.length) toast.error(t("No installed fonts found"));
    } catch {
      toast.error(t("Could not list installed fonts. Check font access in your browser settings."));
    } finally {
      setLoadingSystem(false);
    }
  }

  async function saveFont() {
    if (!query.trim() || download.current) return;
    const controller = new AbortController();
    download.current = controller;
    setDownloading(true);
    try {
      const family = await downloadGoogleFont(query, controller.signal);
      if (controller.signal.aborted) return;
      setQuery(family);
      setHighlighted(family);
      setView("all");
      toast.success(t("Font ready"), t("{fontFamily} is ready to use.", { fontFamily: family }));
    } catch {
      if (!controller.signal.aborted) toast.error(t("Font unavailable"), t("Check the family name and your connection, or import a font file."));
    } finally {
      download.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  }
  const activeInView = active && index >= start && index < start + rows.length;
  const canDownload = view === "all" && query.trim().length > 0 && !items.length;
  const tabs = [["all", t("All")], ["favorites", t("Favorites")], ["recent", t("Recent")]] as const;

  return (
    <PopoverContent align="end" aria-label={ariaLabel} collisionPadding={8}
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}
      className="flex w-[312px] max-w-[calc(100vw-16px)] flex-col gap-2 overflow-hidden border-border bg-bg-1 p-2 shadow-xl"
      style={{ maxHeight: "min(490px, var(--radix-popover-content-available-height))" }}>
      <img alt="" className="hidden" src={previewUrl}
        onLoad={() => setReady(CSS.supports("mask-image", "url(x)") && !matchMedia("(forced-colors: active)").matches)} />
      <div className="flex h-8 shrink-0 items-center gap-2 rounded-md border border-border bg-bg-2 px-2 focus-within:border-accent">
        <Search size={13} className="shrink-0 text-fg-muted" aria-hidden />
        <input ref={input} type="search" autoComplete="off" spellCheck={false}
          aria-label={t("Search fonts")} placeholder={t("Search fonts")}
          aria-controls={listId} aria-activedescendant={activeInView ? optionId(index) : undefined}
          value={query} disabled={downloading} maxLength={80}
          onChange={event => { setHighlighted(""); setQuery(event.target.value); }} onKeyDown={navigate}
          className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none placeholder:text-fg-muted" />
        <span className="text-[10px] tabular-nums text-fg-muted" aria-live="polite">{items.length}</span>
      </div>
      <div className="flex shrink-0 gap-1 rounded-md bg-bg-2 p-0.5">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={view === id} className={cn(smallButton, "flex-1 aria-pressed:bg-hover aria-pressed:text-fg")}
            onClick={() => { setView(id); setHighlighted(""); input.current?.focus(); }}>
            {id === "favorites" && <Star size={11} aria-hidden />}{label}
          </button>
        ))}
      </div>

      <div ref={viewport} className="min-h-0 overflow-y-auto overscroll-contain"
        style={{ height: Math.min(visible, Math.max(2, items.length)) * rowHeight }} onScroll={event => setFirst(Math.floor(event.currentTarget.scrollTop / rowHeight))}>
        {items.length === 0 && <p className="px-2 py-5 text-center text-[12px] text-fg-muted">{t("No fonts found")}</p>}
        <div className="relative" style={{ height: items.length * rowHeight }}>
          <div role="listbox" id={listId} aria-label={ariaLabel}>
            {options.map(({ name, position }) => (
              <div key={name} role="option" id={optionId(position)} aria-label={name} aria-selected={value === name}
                aria-setsize={items.length} aria-posinset={position + 1}
                className={cn("absolute inset-x-0 flex cursor-pointer items-center gap-2 rounded-md pl-2 pr-9 text-[14px] text-fg hover:bg-hover",
                  position === index && "bg-accent-soft", value === name && "text-accent")}
                style={{ top: position * rowHeight, height: rowHeight }}
                onClick={() => choose(name)}>
                <FontLabel name={name} ready={ready} custom={custom.includes(name)} />
                {value === name && <Check size={13} aria-hidden />}
              </div>
            ))}
          </div>
          {/* The star is a separate control, outside both the option and the listbox. */}
          {options.map(({ name, position }) => (
            <button key={name} type="button" aria-pressed={pinned.has(name)} tabIndex={position === index ? 0 : -1}
              aria-label={pinned.has(name) ? t("Unpin {name}", { name }) : t("Pin {name}", { name })}
              className="absolute right-0.5 grid size-7 place-items-center rounded text-fg-muted hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent aria-pressed:text-accent"
              style={{ top: position * rowHeight + 3 }}
              onClick={() => { setHighlighted(name); toggle("font", name); input.current?.focus(); }}>
              <Star size={13} fill={pinned.has(name) ? "currentColor" : "none"} aria-hidden />
            </button>
          ))}
        </div>
      </div>

      {canDownload && (
        <div className="shrink-0 rounded-md bg-bg-2 p-2">
          <p className="mb-1 text-[11px] leading-4 text-fg-2">{t("Download the regular Latin font? This sends the family name to Google Fonts.")}</p>
          <button type="button" className={cn(smallButton, "w-full text-accent")} onClick={() => void saveFont()} disabled={downloading}>
            {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            <span className="truncate">{t("Download {name}", { name: query.trim() })}</span>
          </button>
        </div>
      )}
      {isSystemFontAccessSupported() && (
        <div className="flex shrink-0 border-t border-border pt-1">
          <button type="button" className={cn(smallButton, "w-full")} onClick={() => void showInstalled()} disabled={loadingSystem}>
            {loadingSystem ? <Loader2 className="animate-spin" size={13} /> : <HardDrive size={13} />}
            {installed.length ? t("Hide installed fonts") : t("Show installed fonts")}
          </button>
        </div>
      )}
    </PopoverContent>
  );
}

export function FontPicker({ value, onChange, ariaLabel, triggerClassName, triggerContent, disabled, suggestedFonts, id }: FontPickerProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = ariaLabel ?? t("Font");
  const choose = async (name: string) => {
    setOpen(false);
    try {
      if (await onChange(name) !== false) useFavoritesStore.getState().pushRecent("font", name);
    } catch {
      toast.error(t("Font unavailable"), t("Choose another font or import it in advanced text settings."));
    }
  };
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <button type="button" id={id} role="combobox" aria-label={label} aria-expanded={open && !disabled} aria-haspopup="dialog"
          onKeyDown={event => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
            }
          }}
          className={cn("flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-bg-1 px-2.5 text-[12px] text-fg-2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50", triggerClassName)}>
          <span className="min-w-0 truncate" style={triggerContent ? undefined : familyStyle(value)}>{triggerContent ?? value}</span>
          <ChevronDown size={12} className="shrink-0 text-fg-muted" aria-hidden />
        </button>
      </PopoverTrigger>
      {open && !disabled && <FontMenu value={value} suggestedFonts={suggestedFonts} ariaLabel={label} choose={name => void choose(name)} />}
    </Popover>
  );
}
