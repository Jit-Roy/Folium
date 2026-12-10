import React, { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Maximize2,
  Minimize2,
  Monitor,
  X,
} from "lucide-react";
import { api } from "../api";

export interface OutlineEntry {
  badge: string;
  text: string;
  pos: number;
}

interface KnowledgePanelProps {
  visible: boolean;
  maximized: boolean;
  activeTab: "REFERENCE" | "OUTLINE";
  onChangeTab: (tab: "REFERENCE" | "OUTLINE") => void;
  onToggleMaximize: () => void;
  onClose: () => void;
  outlineItems: OutlineEntry[];
  onJumpToPos: (pos: number) => void;
  initialRefUrl?: string;
  onPersistState?: (patch: Record<string, string>) => void;
}

function normalizeUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith("http://") || s.startsWith("https://") || s.startsWith("file://")) return s;
  if (/^[a-zA-Z]:[\\/]/.test(s)) return `file:///${s.replace(/\\/g, "/")}`;
  if (s.includes(".") && !s.includes(" ")) return `https://${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

export const KnowledgePanel: React.FC<KnowledgePanelProps> = ({
  visible,
  maximized,
  activeTab,
  onChangeTab,
  onToggleMaximize,
  onClose,
  outlineItems,
  onJumpToPos,
  initialRefUrl = "",
  onPersistState,
}) => {
  const [urlInput, setUrlInput] = useState(initialRefUrl);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(initialRefUrl || null);
  const browserSlotRef = useRef<HTMLDivElement>(null);
  const restoredUrlOnceRef = useRef(false);

  // Sync native WebView2 child window bounds whenever panel visibility/tab/size changes
  useEffect(() => {
    const syncBounds = () => {
      const shouldShow = visible && activeTab === "REFERENCE" && loadedUrl !== null;
      const rect = browserSlotRef.current?.getBoundingClientRect();
      if (rect && rect.width > 50 && rect.height > 50) {
        api
          .refBrowserBounds(rect.left, rect.top, rect.width, rect.height, shouldShow)
          .catch(() => {});
      } else {
        api.refBrowserBounds(0, 0, 0, 0, false).catch(() => {});
      }
    };

    syncBounds();
    const obs = new ResizeObserver(syncBounds);
    if (browserSlotRef.current) obs.observe(browserSlotRef.current);
    window.addEventListener("resize", syncBounds);
    return () => {
      obs.disconnect();
      window.removeEventListener("resize", syncBounds);
    };
  }, [visible, maximized, activeTab, loadedUrl]);

  useEffect(() => {
    if (restoredUrlOnceRef.current) return;
    if (initialRefUrl && visible && activeTab === "REFERENCE") {
      restoredUrlOnceRef.current = true;
      const rect = browserSlotRef.current?.getBoundingClientRect();
      const x = rect?.left ?? 800;
      const y = rect?.top ?? 80;
      const w = rect?.width ?? 450;
      const h = rect?.height ?? 700;
      api.refBrowserNavigate(initialRefUrl, x, y, w, h).catch(() => {});
    }
  }, [initialRefUrl, visible, activeTab]);

  const navigateBrowser = async (raw: string) => {
    const target = normalizeUrl(raw);
    if (!target) return;
    setUrlInput(target);
    setLoadedUrl(target);
    onPersistState?.({ ref_browser_url: target });
    const rect = browserSlotRef.current?.getBoundingClientRect();
    const x = rect?.left ?? 800;
    const y = rect?.top ?? 80;
    const w = rect?.width ?? 500;
    const h = rect?.height ?? 700;
    await api.refBrowserNavigate(target, x, y, w, h).catch(() => {});
  };

  const openLocalFile = async () => {
    const selected = await api.pickReferenceFile();
    if (typeof selected === "string" && selected) {
      navigateBrowser(selected);
    }
  };

  const goHome = async () => {
    setLoadedUrl(null);
    setUrlInput("");
    onPersistState?.({ ref_browser_url: "" });
    await api.refBrowserBounds(0, 0, 0, 0, false).catch(() => {});
  };

  if (!visible) return null;

  return (
    <div
      style={{
        width: "100%",
        flex: 1,
        minWidth: 0,
        height: "100%",
        background: "#121212",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      {/* Tab Header */}
      <div
        style={{
          width: "100%",
          height: 38,
          background: "#181818",
          borderBottom: "1px solid #2a2a2a",
          display: "flex",
          alignItems: "center",
          padding: "0 8px",
          flexShrink: 0,
        }}
      >
        {(["REFERENCE", "OUTLINE"] as const).map((tab) => {
          const active = activeTab === tab;
          return (
            <button
              key={tab}
              onClick={() => onChangeTab(tab)}
              style={{
                height: 38,
                padding: "0 14px",
                border: "none",
                borderBottom: active ? "2px solid #B48EAD" : "2px solid transparent",
                background: "transparent",
                color: active ? "#B48EAD" : "#666666",
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: 1,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {tab}
            </button>
          );
        })}
        <div style={{ flex: 1, minWidth: 8 }} />
        <button
          className="icon-hover-btn"
          title={maximized ? "Restore panel" : "Maximize panel"}
          onClick={onToggleMaximize}
          style={hdrBtn}
        >
          {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        <button className="icon-hover-btn" title="Hide panel" onClick={onClose} style={hdrBtn}>
          <X size={15} />
        </button>
      </div>

      {/* Page 0: Reference Browser */}
      <div
        style={{
          flex: 1,
          width: "100%",
          display: activeTab === "REFERENCE" ? "flex" : "none",
          flexDirection: "column",
          minHeight: 0,
          minWidth: 0,
        }}
      >
        <div
          style={{
            width: "100%",
            height: 40,
            background: "#1e1e1e",
            borderBottom: "1px solid #2a2a2a",
            display: "flex",
            alignItems: "center",
            gap: 4,
            padding: "0 8px",
            flexShrink: 0,
          }}
        >
          <button
            className="icon-hover-btn"
            title="Back"
            onClick={() => api.refBrowserBack().catch(() => {})}
            style={hdrBtn}
          >
            <ChevronLeft size={15} />
          </button>
          <input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && navigateBrowser(urlInput)}
            placeholder="Paste URL, YouTube link, or search term…"
            style={{
              flex: 1,
              minWidth: 0,
              height: 26,
              background: "#282828",
              border: "1px solid #333333",
              borderRadius: 5,
              padding: "0 8px",
              color: "#fff",
              fontSize: 12,
            }}
          />
          <button
            className="icon-hover-btn"
            title="Open Local File (PDF, HTML, etc)"
            onClick={openLocalFile}
            style={hdrBtn}
          >
            <FolderOpen size={14} />
          </button>
          <button
            className="icon-hover-btn"
            title="Go"
            onClick={() => navigateBrowser(urlInput)}
            style={hdrBtn}
          >
            <ChevronRight size={15} />
          </button>
        </div>

        <div
          style={{
            width: "100%",
            height: 36,
            background: "#1a1a1a",
            borderBottom: "1px solid #2a2a2a",
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0 8px",
            flexShrink: 0,
          }}
        >
          <button onClick={goHome} style={shortcutStyle(loadedUrl === null)}>
            Home
          </button>
          {[
            ["YouTube", "https://www.youtube.com"],
            ["Wikipedia", "https://en.wikipedia.org"],
            ["Google", "https://www.google.com"],
          ].map(([label, url]) => (
            <button
              key={label}
              onClick={() => navigateBrowser(url)}
              style={shortcutStyle(Boolean(loadedUrl?.includes(label.toLowerCase())))}
            >
              {label}
            </button>
          ))}
        </div>

        <div ref={browserSlotRef} style={{ flex: 1, position: "relative", background: "#121212" }}>
          {loadedUrl === null && (
            <div
              style={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                padding: 24,
                color: "#666",
              }}
            >
              <Monitor size={46} color="#fff" strokeWidth={1.5} />
              <h2 style={{ color: "#fff", fontWeight: 400, margin: "14px 0 8px 0" }}>
                Reference Viewer
              </h2>
              <p style={{ fontSize: 13, maxWidth: 280, lineHeight: 1.6, margin: 0 }}>
                Paste a URL above to load YouTube videos, PDFs, Wikipedia articles, or Google via native WebView2.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Page 1: Outline */}
      {activeTab === "OUTLINE" && (
        <div style={{ flex: 1, overflowY: "auto", padding: 15 }}>
          {outlineItems.length === 0 ? (
            <div style={{ color: "#666", fontSize: 12, fontStyle: "italic", textAlign: "center", marginTop: 40 }}>
              No headings found.
            </div>
          ) : (
            <>
              <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>Table of Contents</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {outlineItems.map((it, idx) => (
                  <div
                    key={idx}
                    onClick={() => onJumpToPos(it.pos)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "6px 10px",
                      borderRadius: 4,
                      cursor: "pointer",
                      background: "transparent",
                    }}
                  >
                    <span
                      style={{
                        width: 52,
                        textAlign: "right",
                        color: "#B48EAD",
                        fontWeight: 700,
                        fontSize: 12,
                      }}
                    >
                      [{it.badge}]
                    </span>
                    <span style={{ color: "#fff", fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {it.text}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};

const hdrBtn: React.CSSProperties = {
  width: 26,
  height: 26,
  border: "none",
  borderRadius: 4,
  background: "transparent",
  color: "#cccccc",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "pointer",
};

const shortcutStyle = (active: boolean): React.CSSProperties => ({
  height: 24,
  padding: "0 8px",
  borderRadius: 4,
  border: active ? "1px solid #B48EAD" : "1px solid #333333",
  background: active ? "rgba(180,142,173,0.15)" : "#242424",
  color: active ? "#B48EAD" : "#ffffff",
  fontSize: 10,
  fontWeight: active ? 700 : 400,
  cursor: "pointer",
});
