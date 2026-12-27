/// <reference types="vite/client" />

import { watchInitialAssets } from "./cache-initial-assets";

interface ServiceWorkerStatus {
  supported: boolean;
  registered: boolean;
  active: boolean;
  waiting: boolean;
  updateAvailable: boolean;
}

interface CacheStatus {
  cacheNames: string[];
  totalEntries: number;
  version: string;
}

type ServiceWorkerEventType =
  | "registered"
  | "updated"
  | "offline"
  | "online"
  | "error";

type ServiceWorkerEventCallback = (data?: unknown) => void;

/**
 * Service Worker Manager
 * Handles registration, updates, and communication with the service worker
 */
class ServiceWorkerManager {
  private registration: ServiceWorkerRegistration | null = null;
  private listeners: Map<
    ServiceWorkerEventType,
    Set<ServiceWorkerEventCallback>
  > = new Map();
  private isOnline: boolean =
    typeof navigator !== "undefined" ? navigator.onLine : true;

  constructor() {
    // Set up online/offline listeners
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);
    }
  }

  /**
   * Check if service workers are supported
   */
  isSupported(): boolean {
    return typeof navigator !== "undefined" && "serviceWorker" in navigator;
  }

  /**
   * Register the service worker
   */
  async register(): Promise<ServiceWorkerRegistration | null> {
    if (!this.isSupported()) {
      console.warn("[SW Manager] Service workers not supported");
      return null;
    }

    let stopWatching: (() => void) | undefined;
    try {
      // A browser can defer rechecking an unchanged script URL until after
      // the user goes offline. Keep the scope and change the URL only when
      // the worker itself changes, so the new worker can cache this visit.
      const revision = import.meta.env.OPENREEL_SW_REVISION;
      const script = revision ? `/sw.js?v=${revision}` : "/sw.js";
      const legacy = location.origin + "/sw.js";
      const previous = navigator.serviceWorker.controller?.scriptURL;
      const upgradingLegacy = revision && previous === legacy;
      const changingRevision = revision && previous?.startsWith(legacy + "?v=") &&
        previous !== location.origin + script;
      const initial = watchInitialAssets(script);
      stopWatching = initial.stop;
      if (upgradingLegacy || changingRevision) {
        await initial.waitForQuiet?.();
        const active = navigator.serviceWorker.controller?.scriptURL;
        if (active && active !== previous && active !== location.origin + script) {
          stopWatching();
          return null;
        }
      }
      const registration = await navigator.serviceWorker.register(script, {
        scope: "/",
      });

      this.registration = registration;

      this.watchUpdates(registration, script);
      initial.prepareHandoff?.(registration);

      if (upgradingLegacy) {
        // An old tab or navigation update can register /sw.js again during
        // startup. Recheck once after that race. Leave a different release,
        // an in-flight installation and an explicit unregister alone.
        setTimeout(() => {
          if (this.registration !== registration || navigator.onLine === false ||
              navigator.serviceWorker.controller?.scriptURL !== legacy ||
              registration.active?.scriptURL !== legacy ||
              registration.installing || registration.waiting) return;
          void navigator.serviceWorker.register(script, { scope: "/" }).catch(() => {
            // Keep the functioning controller if the connection went away.
          });
        }, 1500);
      }

      // Check for updates periodically (every hour)
      setInterval(
        () => {
          this.checkForUpdates();
        },
        60 * 60 * 1000,
      );

      // Emit registered event
      this.emit("registered", { registration });

      return registration;
    } catch (error) {
      stopWatching?.();
      console.error("[SW Manager] Registration failed:", error);
      this.emit("error", { error });
      return null;
    }
  }

  /**
   * Unregister the service worker
   */
  async unregister(): Promise<boolean> {
    if (!this.registration) {
      return false;
    }

    try {
      const success = await this.registration.unregister();
      if (success) {
        this.registration = null;
      }
      return success;
    } catch (error) {
      console.error("[SW Manager] Unregistration failed:", error);
      return false;
    }
  }

  /**
   * Check for service worker updates
   */
  async checkForUpdates(): Promise<void> {
    if (!this.registration) {
      return;
    }

    try {
      await this.registration.update();
    } catch (error) {
      console.error("[SW Manager] Update check failed:", error);
    }
  }

  /**
   * Get current service worker status
   */
  getStatus(): ServiceWorkerStatus {
    return {
      supported: this.isSupported(),
      registered: !!this.registration,
      active: !!this.registration?.active,
      waiting: !!this.registration?.waiting,
      updateAvailable: !!this.registration?.waiting,
    };
  }

  /**
   * Get cache status from service worker
   */
  async getCacheStatus(): Promise<CacheStatus | null> {
    return this.sendMessageWithResponse<CacheStatus>({
      type: "GET_CACHE_STATUS",
    });
  }

  /**
   * Clear all caches
   */
  async clearCache(): Promise<void> {
    await this.sendMessageWithResponse({ type: "CLEAR_CACHE" });
  }

  /**
   * Check if currently online
   */
  getOnlineStatus(): boolean {
    return this.isOnline;
  }

  /**
   * Add event listener
   */
  on(
    event: ServiceWorkerEventType,
    callback: ServiceWorkerEventCallback,
  ): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback);
  }

  /**
   * Remove event listener
   */
  off(
    event: ServiceWorkerEventType,
    callback: ServiceWorkerEventCallback,
  ): void {
    this.listeners.get(event)?.delete(callback);
  }

  /**
   * Send message and wait for response
   */
  private sendMessageWithResponse<T>(message: {
    type: string;
    payload?: unknown;
  }): Promise<T | null> {
    return new Promise((resolve) => {
      if (!this.registration?.active) {
        resolve(null);
        return;
      }

      const messageChannel = new MessageChannel();
      messageChannel.port1.onmessage = (event) => {
        resolve(event.data?.payload || null);
      };

      this.registration.active.postMessage(message, [messageChannel.port2]);

      // Timeout after 5 seconds
      setTimeout(() => resolve(null), 5000);
    });
  }

  // Registration can resolve after updatefound or even after installation.
  // Watch a worker already in flight as well as later checks. Ask only the
  // waiting revision requested by this page to claim the existing scope.
  private watchUpdates(registration: ServiceWorkerRegistration, script: string): void {
    const expected = new URL(script, location.origin).href;
    let observed: ServiceWorker | null = null;
    const watch = () => {
      const worker = registration.installing ?? registration.waiting;
      if (!worker || worker === observed) return;
      observed = worker;

      const installed = () => {
        if (worker.state !== "installed" || !navigator.serviceWorker.controller) return;
        if (registration.waiting === worker && worker.scriptURL === expected) {
          worker.postMessage({ type: "SKIP_WAITING" });
        }
        this.emit("updated", { registration });
      };
      worker.addEventListener("statechange", installed);
      installed();
    };
    registration.addEventListener("updatefound", watch);
    watch();
  }

  /**
   * Handle online event
   */
  private handleOnline = (): void => {
    this.isOnline = true;
    this.emit("online");
  };

  /**
   * Handle offline event
   */
  private handleOffline = (): void => {
    this.isOnline = false;
    this.emit("offline");
  };

  /**
   * Emit event to listeners
   */
  private emit(event: ServiceWorkerEventType, data?: unknown): void {
    this.listeners.get(event)?.forEach((callback) => {
      try {
        callback(data);
      } catch (error) {
        console.error("[SW Manager] Event callback error:", error);
      }
    });
  }

  /**
   * Cleanup
   */
  destroy(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
    }
    this.listeners.clear();
  }
}

// Defer browser listeners until registration. The build flag lets Rollup
// remove the manager and initial cache replay from the desktop entry.
let serviceWorkerManager: ServiceWorkerManager | undefined;

/**
 * Register service worker on app startup
 */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (import.meta.env.OPENREEL_DESKTOP_BUILD || (typeof window !== "undefined" && window.openreel?.platform === "desktop")) {
    return null;
  }
  // Only register in production or if explicitly enabled
  if (import.meta.env.DEV && !import.meta.env.VITE_ENABLE_SW) {
    return null;
  }

  serviceWorkerManager ??= new ServiceWorkerManager();
  return serviceWorkerManager.register();
}
