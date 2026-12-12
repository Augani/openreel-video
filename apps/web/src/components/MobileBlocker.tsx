import { useT } from "@openreel/i18n/react";

export function isMobileBrowser(device: Pick<Navigator, "userAgent" | "maxTouchPoints"> & {
  userAgentData?: { mobile?: boolean };
}): boolean {
  // iPadOS can request a desktop UA even in portrait. A small browser window
  // alone is never evidence that an editor should lose access to a project.
  return device.userAgentData?.mobile === true ||
    /Android|iPhone|iPad|iPod|Mobile|IEMobile|Opera Mini|Silk\//i.test(device.userAgent) ||
    (/Macintosh/i.test(device.userAgent) && device.maxTouchPoints > 1);
}

export function supportsBrowserEditing(): boolean {
  try {
    return typeof Blob !== "undefined" && typeof File !== "undefined" &&
      typeof URL.createObjectURL === "function" &&
      Boolean(document.createElement("canvas").getContext("2d"));
  } catch {
    return false;
  }
}

export function MobileBlocker({ mobile }: { mobile: boolean }) {
  const t = useT();
  return (
    <main className="fixed inset-0 overflow-y-auto bg-[#101114] text-white">
      <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center px-7 py-10">
        <img src="/favicon.svg" width={62} height={62} alt="OpenReel" />
        <h1 className="mt-7 text-3xl font-semibold leading-tight tracking-tight">
          {mobile ? t("Edit on a computer or in the OpenReel app") : t("Your browser needs an update")}
        </h1>
        <p className="mt-4 text-base leading-6 text-[#bbbfc9]">
          {t("Open this page in a desktop browser, or download OpenReel Video for your device.")}
        </p>
        <div className="mt-8 grid gap-3 text-center text-base font-semibold">
          <a className="rounded-xl bg-[#34d399] px-4 py-4 text-[#07251c]" href="https://apps.apple.com/app/openreel-video/id6770714857">{t("App Store")}</a>
          <a className="rounded-xl border border-[#53565d] px-4 py-4" href="https://play.google.com/store/apps/details?id=com.pythonxi.openreelvideo">{t("Google Play")}</a>
        </div>
      </div>
    </main>
  );
}
