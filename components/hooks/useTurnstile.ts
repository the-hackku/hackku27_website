"use client";

import { useCallback, useEffect, useRef } from "react";
import type { TurnstileAction } from "@/types/turnstile";

const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TURNSTILE_EXECUTE_TIMEOUT_MS = 15_000;

interface TurnstileRenderOptions {
  sitekey: string;
  action: string;
  execution: "execute" | "render";
  appearance?: "always" | "execute" | "interaction-only";
  size?: "normal" | "flexible" | "compact" | "invisible";
  callback?(token: string): void;
  "error-callback"?(): void;
  "expired-callback"?(): void;
  "timeout-callback"?(): void;
}

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: TurnstileRenderOptions,
  ): string | undefined;
  execute(widgetId: string): void;
  reset(widgetId?: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Turnstile requires a browser context."));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
    );

    const onLoad = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        turnstileScriptPromise = null;
        reject(new Error("Turnstile API failed to initialize."));
      }
    };

    const onError = () => {
      turnstileScriptPromise = null;
      reject(new Error("Failed to load Cloudflare Turnstile script."));
    };

    if (existing) {
      existing.addEventListener("load", onLoad, { once: true });
      existing.addEventListener("error", onError, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", onLoad, { once: true });
    script.addEventListener("error", onError, { once: true });
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

interface PendingChallenge {
  resolve(token: string): void;
  reject(error: Error): void;
  timeoutId: ReturnType<typeof setTimeout>;
}

/**
 * Manages an invisible Cloudflare Turnstile widget using explicit rendering
 * and on-demand execution (`execution: "execute"`). Retains its own widget ID
 * and resets it cleanly between single-use submissions.
 */
export function useTurnstile(action?: TurnstileAction) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const pendingRef = useRef<PendingChallenge | null>(null);

  const settlePendingError = useCallback((message: string) => {
    const pending = pendingRef.current;
    if (!pending) {
      return;
    }
    clearTimeout(pending.timeoutId);
    pendingRef.current = null;
    pending.reject(new Error(message));
  }, []);

  const ensureRendered = useCallback(async (): Promise<string> => {
    if (!action) {
      throw new Error("Turnstile action is not configured.");
    }
    const sitekey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
    if (!sitekey) {
      throw new Error("Turnstile site key is not configured.");
    }

    const api = await loadTurnstileScript();
    if (widgetIdRef.current) {
      return widgetIdRef.current;
    }
    if (!containerRef.current) {
      throw new Error("Turnstile widget container is not mounted.");
    }

    const renderedId = api.render(containerRef.current, {
      sitekey,
      action,
      execution: "execute",
      appearance: "execute",
      size: "invisible",
      callback: (token: string) => {
        const pending = pendingRef.current;
        if (!pending) {
          return;
        }
        clearTimeout(pending.timeoutId);
        pendingRef.current = null;
        pending.resolve(token);
      },
      "error-callback": () => {
        settlePendingError("Bot verification failed. Please try again.");
      },
      "expired-callback": () => {
        if (widgetIdRef.current) {
          window.turnstile?.reset(widgetIdRef.current);
        }
        settlePendingError("Verification expired. Please try again.");
      },
      "timeout-callback": () => {
        settlePendingError("Bot verification timed out. Please try again.");
      },
    });

    if (!renderedId) {
      throw new Error("Failed to render Turnstile widget.");
    }
    widgetIdRef.current = renderedId;
    return renderedId;
  }, [action, settlePendingError]);

  useEffect(() => {
    if (!action) {
      return;
    }
    let cancelled = false;
    ensureRendered().catch(() => {
      // Deferred to execute() where the error is surfaced to the user on submit
    });

    return () => {
      cancelled = true;
      settlePendingError("Verification cancelled.");
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors if DOM already detached
        }
        widgetIdRef.current = null;
      }
      if (cancelled) {
      }
    };
  }, [action, ensureRendered, settlePendingError]);

  const reset = useCallback(() => {
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // Ignore reset errors
      }
    }
  }, []);

  const execute = useCallback(async (): Promise<string> => {
    const widgetId = await ensureRendered();
    settlePendingError("Previous verification superseded.");

    return new Promise<string>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        pendingRef.current = null;
        reset();
        reject(new Error("Bot verification timed out. Please try again."));
      }, TURNSTILE_EXECUTE_TIMEOUT_MS);

      pendingRef.current = { resolve, reject, timeoutId };
      try {
        window.turnstile?.execute(widgetId);
      } catch {
        clearTimeout(timeoutId);
        pendingRef.current = null;
        reject(new Error("Failed to execute bot verification."));
      }
    });
  }, [ensureRendered, reset, settlePendingError]);

  return { containerRef, execute, reset };
}
