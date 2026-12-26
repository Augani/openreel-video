/**
 * Centralized API endpoint configuration.
 *
 * All external service URLs should be defined here so they can be
 * swapped for different environments or self-hosted instances.
 */

export const PUBLIC_EDITOR_ORIGIN = "https://openreel-3pq.pages.dev";
const isDev = import.meta.env.DEV;
const localCloud = "http://localhost:8787";

// The former cloud domain is unavailable. Public builds keep projects local
// unless the distributor supplies a server. Playwright intercepts its own
// test origin for the room and template fixtures.
function cloudOrigin(configured: string | undefined): string {
  if (configured == null) {
    if (isDev) return localCloud;
    return import.meta.env.VITE_OPENREEL_E2E === "1" ? "https://cloud.openreel.test" : "";
  }
  try {
    const url = new URL(configured.trim());
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return "";
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : "";
  } catch {
    return "";
  }
}

export const OPENREEL_CLOUD_URL = cloudOrigin(import.meta.env.VITE_OPENREEL_CLOUD_URL);

/** Media shares use a public Pages route while the API domain is being restored. */
export const SHARE_API_URL = isDev ? localCloud : `${PUBLIC_EDITOR_ORIGIN}/api`;
