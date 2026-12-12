import { isMobileBrowser } from "../components/MobileBlocker";
import { useSyncExternalStore } from "react";

const PHONE_QUERY = "(max-width: 600px) and (hover: none) and (pointer: coarse)";
const subscribe = (change: () => void) => {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};

export function usePhoneEditor(): boolean {
  const compact = useSyncExternalStore(subscribe,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false);
  // A resized desktop browser (including touch laptops) must stay in the
  // desktop workspace. Mobile browsers are redirected at the entry point.
  return compact && window.openreel?.platform !== "desktop" && isMobileBrowser(navigator);
}
