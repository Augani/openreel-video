// Pass the version with the existing window arguments. No extra launch IPC or
// shell probe is needed, and a renderer argument cannot supply an arbitrary URL.
const PREFIX = "--openreel-rosetta-version=";

export function macDownloadArgs(platform: string, translated: boolean, version: string): string[] {
  return platform === "darwin" && translated ? [PREFIX + version] : [];
}

export function appleSiliconDownload(argv: readonly string[]): string | undefined {
  const version = argv.find(arg => arg.startsWith(PREFIX))?.slice(PREFIX.length);
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return undefined;
  return `https://github.com/Augani/openreel-video/releases/download/v${version}/OpenReel-${version}-arm64.dmg`;
}
