"use client";

import { useCallback, useEffect, useState } from "react";

export type WaStatus = {
  state: "loading" | "offline" | "disconnected" | "starting" | "qr" | "authenticated" | "ready";
  qr?: string | null;
  me?: { name: string; number: string } | null;
  error?: string | null;
};

export type WaType = "THANKS" | "REMINDER" | "INVOICE";

export type WaPreview = {
  to: string;
  phone: string;
  message: string;
  maxLength: number;
  attachmentName?: string | null;
  warning?: string | null;
};

export function useWhatsApp(fast: boolean) {
  const [status, setStatus] = useState<WaStatus>({ state: "loading" });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/whatsapp/status", { cache: "no-store" });
      if (res.status === 401) {
        setStatus({ state: "offline", error: "Session expired. Please log in again." });
        return;
      }
      setStatus(await res.json());
    } catch {
      setStatus({ state: "offline", error: "Cannot reach the server." });
    }
  }, []);

  // Poll quickly on the WhatsApp tab (QR changes / scan detection), slowly elsewhere
  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, fast ? 2500 : 20000);
    return () => clearInterval(timer);
  }, [fast, refresh]);

  const connect = useCallback(async () => {
    setStatus((s) => ({ ...s, state: "starting", error: null }));
    await fetch("/api/whatsapp/connect", { method: "POST" }).catch(() => {});
    refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    await fetch("/api/whatsapp/logout", { method: "POST" }).catch(() => {});
    refresh();
  }, [refresh]);

  return { status, refresh, connect, logout };
}

async function postSend(payload: Record<string, unknown>) {
  const res = await fetch("/api/whatsapp/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: res.status, data: await res.json().catch(() => ({} as any)) };
}

/** Loads the default message so staff can review/edit it before sending. */
export async function fetchWaPreview(
  type: WaType,
  id: string
): Promise<{ ok: true; data: WaPreview } | { ok: false; error: string }> {
  try {
    const { status, data } = await postSend({ type, id, preview: true });
    if (status < 200 || status >= 300) {
      return { ok: false, error: data.error || "Could not load the message preview" };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Network error while loading the preview." };
  }
}

/** Sends the (possibly edited) message. */
export async function sendWaMessage(
  type: WaType,
  id: string,
  message: string
): Promise<{ ok: true; to: string } | { ok: false; error: string; code?: string }> {
  try {
    const { status, data } = await postSend({ type, id, message });
    if (status < 200 || status >= 300) {
      return { ok: false, error: data.error || "Failed to send WhatsApp message", code: data.code };
    }
    return { ok: true, to: data.to };
  } catch {
    return { ok: false, error: "Network error while sending. Please try again." };
  }
}