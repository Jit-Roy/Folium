import React from "react";
import { ExternalLink, ShieldCheck, Sparkles, Terminal, X } from "lucide-react";
import { api } from "../api";

interface ConsentAiDialogProps {
  open: boolean;
  pathAvailable: string | null;
  busy?: boolean;
  onClose: () => void;
  onConfirmDownload: () => void;
  onUsePathBinary: () => void;
}

export const ConsentAiDialog: React.FC<ConsentAiDialogProps> = ({
  open,
  pathAvailable,
  busy = false,
  onClose,
  onConfirmDownload,
  onUsePathBinary,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="folium-ai-consent-title"
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.72)",
        zIndex: 160,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 460,
          maxWidth: "92vw",
          backgroundColor: "#161616",
          border: "1px solid #2F2F2F",
          borderRadius: 8,
          boxShadow: "0 20px 50px rgba(0, 0, 0, 0.8)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            height: 42,
            backgroundColor: "#1A1A1A",
            borderBottom: "1px solid #2A2A2A",
            padding: "0 14px 0 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={15} color="#B48EAD" />
            <span
              id="folium-ai-consent-title"
              style={{ fontSize: 13, fontWeight: 700, color: "#FFFFFF" }}
            >
              Enable Folium AI (Google Antigravity)
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close consent dialog"
            className="icon-hover-btn folium-focus-ring"
            style={{
              width: 26,
              height: 26,
              borderRadius: 5,
              border: "none",
              background: "transparent",
              color: "#9A9A9A",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={15} />
          </button>
        </div>

        <div style={{ padding: "18px 20px", fontSize: 12.5, lineHeight: 1.6, color: "#D4D4D8" }}>
          <p style={{ margin: "0 0 12px 0" }}>
            To power the Antigravity assistant inside Folium:
          </p>
          <ul style={{ margin: "0 0 14px 0", paddingLeft: 18, display: "flex", flexDirection: "column", gap: 7 }}>
            <li>
              Folium will download Google&apos;s official Antigravity CLI (<code style={{ color: "#E2BFFF" }}>agy</code>) into your local Folium AppData directory (verified with SHA-512 checksum).
            </li>
            <li>
              You sign in directly with your own Google account via <code style={{ color: "#E2BFFF" }}>agy</code>&apos;s sign-in flow. Folium never sees or stores your credentials.
            </li>
            <li>
              Usage counts against your personal or organization Antigravity quota, and only Folium note tools are permitted.
            </li>
          </ul>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "9px 11px",
              backgroundColor: "#1D1A21",
              border: "1px solid #352743",
              borderRadius: 6,
              marginBottom: 16,
              fontSize: 12,
            }}
          >
            <ShieldCheck size={15} color="#B48EAD" style={{ flexShrink: 0 }} />
            <span style={{ color: "#C8C2CE" }}>
              Google&apos;s Antigravity Terms apply:{" "}
              <button
                type="button"
                onClick={() => api.aiOpenTermsUrl().catch(() => {})}
                className="folium-text-hover folium-focus-ring"
                style={{
                  border: "none",
                  background: "transparent",
                  padding: 0,
                  color: "#B48EAD",
                  textDecoration: "underline",
                  cursor: "pointer",
                  fontSize: 12,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                https://antigravity.google/terms
                <ExternalLink size={11} />
              </button>
            </span>
          </div>

          {pathAvailable && (
            <div
              style={{
                padding: "9px 11px",
                backgroundColor: "#1A1A1A",
                border: "1px solid #2D2D2D",
                borderRadius: 6,
                marginBottom: 14,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#FFFFFF", fontWeight: 600, fontSize: 12 }}>
                  <Terminal size={13} color="#B48EAD" />
                  Existing agy found on PATH
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: "#888888",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={pathAvailable}
                >
                  {pathAvailable}
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={onUsePathBinary}
                className="icon-hover-box icon-hover-box--active folium-focus-ring"
                style={{
                  height: 28,
                  padding: "0 10px",
                  borderRadius: 5,
                  border: "1px solid #3D3048",
                  backgroundColor: "#241C2B",
                  color: "#E2BFFF",
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: busy ? "not-allowed" : "pointer",
                  flexShrink: 0,
                }}
              >
                Use Existing
              </button>
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              className="icon-hover-box folium-focus-ring"
              style={{
                height: 32,
                padding: "0 14px",
                borderRadius: 6,
                border: "1px solid #333333",
                backgroundColor: "#202020",
                color: "#CCCCCC",
                fontSize: 12,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirmDownload}
              className="icon-hover-box icon-hover-box--active folium-focus-ring"
              style={{
                height: 32,
                padding: "0 16px",
                borderRadius: 6,
                border: "1px solid #B48EAD",
                backgroundColor: "#2D2036",
                color: "#FFFFFF",
                fontSize: 12,
                fontWeight: 600,
                cursor: busy ? "not-allowed" : "pointer",
              }}
            >
              Accept &amp; Download
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
