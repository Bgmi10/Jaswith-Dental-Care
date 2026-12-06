"use client";

import { useEffect, useState } from "react";
import { fetchWaPreview, sendWaMessage, type WaPreview, type WaType } from "./useWhatsApp";

const TITLES: Record<WaType, string> = {
  THANKS: "Thank-you message",
  REMINDER: "Appointment reminder",
  INVOICE: "Bill (PDF attached)",
};

type Props = {
  type: WaType;
  id: string;
  onClose: () => void;
  onSent: (to: string) => void;
  onNotConnected: () => void;
};

export default function WhatsAppPreviewModal({ type, id, onClose, onSent, onNotConnected }: Props) {
  const [preview, setPreview] = useState<WaPreview | null>(null);
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const result = await fetchWaPreview(type, id);
      if (cancelled) return;

      if (result.ok) {
        setPreview(result.data);
        setMessage(result.data.message);
      } else {
        setLoadError(result.error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [type, id]);

  const edited = preview ? message !== preview.message : false;
  const tooLong = preview ? message.length > preview.maxLength : false;
  const empty = message.trim() === "";

  const send = async () => {
    if (!preview || sending || empty || tooLong) return;

    setSending(true);
    setSendError(null);

    const result = await sendWaMessage(type, id, message);

    setSending(false);

    if (result.ok) {
      onSent(result.to);
      return;
    }

    if (result.code === "NOT_CONNECTED") {
      alert(result.error);
      onNotConnected();
      return;
    }

    setSendError(result.error);
  };

  return (
    <div className="modal">
      <div className="modalbox" style={{ maxWidth: 900 }}>
        <div className="actions" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>Send via WhatsApp: {TITLES[type]}</h2>

          <button type="button" className="secondary" onClick={onClose} disabled={sending}>
            Close
          </button>
        </div>

        {!preview && !loadError && <p className="muted">Loading message…</p>}

        {loadError && (
          <div className="info-box" style={{ background: "#fdecea", borderColor: "#f5c2c0", color: "#8a1c14", marginTop: 12 }}>
            <span>{loadError}</span>
          </div>
        )}

        {preview && (
          <>
            <div className="info-box" style={{ marginTop: 12 }}>
              <span>
                To: <b>{preview.to}</b> &nbsp;•&nbsp; {preview.phone}
              </span>
            </div>

            {preview.warning && (
              <div
                className="info-box"
                style={{ marginTop: 10, background: "#fff9e8", borderColor: "#f1e1a7", color: "#795c00" }}
              >
                <span>⚠️ {preview.warning} You can still send it again.</span>
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
                gap: 16,
                marginTop: 14,
              }}
            >
              {/* Editable text */}
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label style={{ margin: 0 }}>
                    Message (editable) {edited && <span className="badge warn">Edited</span>}
                  </label>

                  {edited && (
                    <button
                      type="button"
                      className="secondary"
                      style={{ padding: "4px 10px", margin: 0 }}
                      onClick={() => setMessage(preview.message)}
                      disabled={sending}
                    >
                      Reset to default
                    </button>
                  )}
                </div>

                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  disabled={sending}
                  style={{ minHeight: 300, marginTop: 6, lineHeight: 1.5 }}
                />

                <div
                  className="muted"
                  style={{ fontSize: 12, marginTop: 4, color: tooLong ? "var(--danger)" : undefined }}
                >
                  {message.length} / {preview.maxLength} characters
                  {type === "INVOICE" && " (WhatsApp limit when a PDF is attached)"}
                </div>
              </div>

              {/* Live preview */}
              <div>
                <label>Preview</label>

                <div
                  style={{
                    background: "#efeae2",
                    borderRadius: 10,
                    padding: 14,
                    minHeight: 300,
                    marginTop: 6,
                  }}
                >
                  <div
                    style={{
                      background: "#d9fdd3",
                      borderRadius: 8,
                      padding: "8px 10px",
                      maxWidth: "92%",
                      marginLeft: "auto",
                      boxShadow: "0 1px 1px #0002",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      fontSize: 14,
                      lineHeight: 1.45,
                      color: "#111b21",
                    }}
                  >
                    {preview.attachmentName && (
                      <div
                        style={{
                          background: "#c5ecc0",
                          borderRadius: 6,
                          padding: "8px 10px",
                          marginBottom: 6,
                          fontSize: 13,
                          fontWeight: "bold",
                        }}
                      >
                        📄 {preview.attachmentName}
                      </div>
                    )}

                    {message || <span className="muted">(empty message)</span>}
                  </div>
                </div>
              </div>
            </div>

            {sendError && (
              <div
                className="info-box"
                style={{ marginTop: 12, background: "#fdecea", borderColor: "#f5c2c0", color: "#8a1c14" }}
              >
                <span>{sendError}</span>
              </div>
            )}

            <div className="actions" style={{ marginTop: 14 }}>
              <button type="button" className="ok" onClick={send} disabled={sending || empty || tooLong}>
                {sending ? "Sending…" : "Send message"}
              </button>

              <button type="button" className="secondary" onClick={onClose} disabled={sending}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}