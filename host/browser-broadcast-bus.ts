import type { AsyncLockLeaseProvider, RawBrowserBroadcastBus } from "./types.ts";

interface BrowserBroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  addEventListener(type: "message", listener: (ev: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (ev: { readonly data: unknown }) => void): void;
}

/**
 * Browser `BroadcastChannel` wrapper implementing `BroadcastMessageBus`.
 * Falls back gracefully to a no-op bus in headless/SSR environments.
 */
export function createBrowserBroadcastBus(channelName: string): RawBrowserBroadcastBus {
  const listeners = new Set<(msg: unknown) => void>();
  let closed = false;

  const channel: BrowserBroadcastChannelLike | null =
    typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName) : null;

  const onMessage = (ev: { readonly data: unknown }): void => {
    if (closed) return;
    for (const handler of listeners) {
      handler(ev.data);
    }
  };

  if (channel) {
    channel.addEventListener("message", onMessage);
  }

  return {
    postMessage(msg: unknown): void {
      if (closed || !channel) return;
      channel.postMessage(msg);
    },
    subscribe(handler: (msg: unknown) => void): () => void {
      if (closed) return () => {};
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
    close(): void {
      if (closed) return;
      closed = true;
      listeners.clear();
      if (channel) {
        channel.removeEventListener("message", onMessage);
        channel.close();
      }
    },
  };
}

interface FallbackLockEntry {
  holderRelease: () => void;
  waiters: Array<() => void>;
}

const fallbackLockRegistry = new Map<string, FallbackLockEntry>();

/**
 * Browser `navigator.locks` leader-election lease adapter implementing `LeaderLeaseProvider`.
 * Deterministically releases the lock via `AbortController` + Promise resolution on `dispose()`
 * or `window` `pagehide`. Provides a deterministic in-process fallback when `navigator.locks`
 * is unavailable (e.g., headless Node tests or older browsers).
 */
export function createBrowserLeaderLease(lockName: string): AsyncLockLeaseProvider {
  return {
    tryAcquire(onAcquired: (release: () => void) => void, onLost?: () => void): () => void {
      let disposed = false;
      let acquired = false;
      let releaseInner: (() => void) | null = null;
      const abortController = new AbortController();

      const cleanupPageHide = (): void => {
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("pagehide", handlePageHide);
        }
      };

      const release = (): void => {
        if (disposed) return;
        disposed = true;
        cleanupPageHide();
        if (!acquired) {
          abortController.abort();
        }
        const wasAcquired = acquired;
        acquired = false;
        if (wasAcquired) {
          onLost?.();
        }
        const fn = releaseInner;
        releaseInner = null;
        fn?.();
      };

      const handlePageHide = (): void => {
        release();
      };

      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("pagehide", handlePageHide);
      }

      const locksApi = typeof navigator !== "undefined" ? navigator.locks : undefined;
      if (locksApi && typeof locksApi.request === "function") {
        void locksApi
          .request(lockName, { signal: abortController.signal }, async () => {
            if (disposed) return;
            acquired = true;
            await new Promise<void>((resolve) => {
              releaseInner = resolve;
              onAcquired(release);
            });
          })
          .catch(() => {
            // AbortError on pre-acquisition disposal is expected.
            cleanupPageHide();
            if (acquired) {
              acquired = false;
              onLost?.();
            }
          });
        return release;
      }

      // Deterministic in-process fallback lease when `navigator.locks` is unavailable.
      const grantFallback = (): void => {
        if (disposed) return;
        acquired = true;
        const entry: FallbackLockEntry = {
          holderRelease: () => {
            const current = fallbackLockRegistry.get(lockName);
            if (current === entry) {
              fallbackLockRegistry.delete(lockName);
              const next = entry.waiters.shift();
              if (next) next();
            }
          },
          waiters: [],
        };
        fallbackLockRegistry.set(lockName, entry);
        releaseInner = entry.holderRelease;
        onAcquired(release);
      };

      const existing = fallbackLockRegistry.get(lockName);
      if (!existing) {
        grantFallback();
      } else {
        const waiter = (): void => {
          grantFallback();
        };
        existing.waiters.push(waiter);
        releaseInner = () => {
          const idx = existing.waiters.indexOf(waiter);
          if (idx !== -1) existing.waiters.splice(idx, 1);
        };
      }

      return release;
    },
  };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DraftStorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): boolean;
  clear(key: string): boolean;
}

/**
 * Safe `localStorage` draft autosave adapter that cleanly catches
 * QuotaExceededError / SecurityError / disabled storage environments.
 */
export function createDraftStorageAdapter(
  storageOverride?: StorageLike | null,
): DraftStorageAdapter {
  const resolveStorage = (): StorageLike | null => {
    if (storageOverride !== undefined) return storageOverride;
    try {
      if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
        return globalThis.localStorage;
      }
      return null;
    } catch {
      return null;
    }
  };

  return {
    get(key: string): string | null {
      const storage = resolveStorage();
      if (!storage) return null;
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string): boolean {
      const storage = resolveStorage();
      if (!storage) return false;
      try {
        storage.setItem(key, value);
        return true;
      } catch {
        return false;
      }
    },
    clear(key: string): boolean {
      const storage = resolveStorage();
      if (!storage) return false;
      try {
        storage.removeItem(key);
        return true;
      } catch {
        return false;
      }
    },
  };
}
