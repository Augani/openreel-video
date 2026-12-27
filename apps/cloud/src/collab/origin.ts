/** Browser origins allowed to call the API (CORS) and to open collaboration sockets. */
export function isAllowedOrigin(origin: string): boolean {
  return (
    /^http:\/\/localhost:\d+$/.test(origin) ||
    origin === 'https://openreel-3pq.pages.dev' ||
    origin === 'https://openreel-studio.pages.dev' ||
    /^https:\/\/[a-z0-9-]+\.openreel-studio\.pages\.dev$/.test(origin)
  );
}
