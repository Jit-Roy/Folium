import React, { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FileOutput, Minus, Package, X } from "lucide-react";

interface TitleBarProps {
  showControls?: boolean;
  sidePanelVisible?: boolean;
  onToggleSidePanel?: () => void;
  knowledgeVisible?: boolean;
  onToggleKnowledge?: () => void;
  canExport?: boolean;
  onExportMarkdown?: () => void;
  onExportFolium?: () => void;
  onExportMenuOpenChange?: (open: boolean) => void;
}

export const TitleBar: React.FC<TitleBarProps> = React.memo(({
  showControls = false,
  sidePanelVisible = false,
  onToggleSidePanel,
  knowledgeVisible = false,
  onToggleKnowledge,
  canExport = false,
  onExportMarkdown,
  onExportFolium,
  onExportMenuOpenChange,
}) => {
  const [maximized, setMaximized] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;
    let trailingTimer: number | null = null;

    const syncMaxState = () => {
      win
        .isMaximized()
        .then((next) => setMaximized((prev) => (prev === next ? prev : next)))
        .catch(() => {});
    };

    syncMaxState();
    win
      .onResized(() => {
        if (trailingTimer !== null) window.clearTimeout(trailingTimer);
        trailingTimer = window.setTimeout(syncMaxState, 160);
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (trailingTimer !== null) window.clearTimeout(trailingTimer);
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    onExportMenuOpenChange?.(exportMenuOpen);
  }, [exportMenuOpen, onExportMenuOpenChange]);

  useEffect(() => {
    if (!canExport && exportMenuOpen) {
      setExportMenuOpen(false);
    }
  }, [canExport, exportMenuOpen]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExportMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [exportMenuOpen]);

  const win = getCurrentWindow();
  const isWindows =
    typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

  return (
    <div
      data-tauri-drag-region
      style={{
        position: "relative",
        height: 38,
        flexShrink: 0,
        backgroundColor: "#141414",
        borderBottom: "1px solid #242424",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        userSelect: "none",
        WebkitUserSelect: "none",
        contain: "layout style paint",
        transform: "translateZ(0)",
        zIndex: 140,
      }}
    >
      {/* Left App Icon (drag region) */}
      <div
        data-tauri-drag-region
        style={{
          display: "flex",
          alignItems: "center",
          paddingLeft: 14,
          height: "100%",
        }}
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 512 512"
          style={{ pointerEvents: "none", flexShrink: 0 }}
        >
          <path
            fill="#FFFFFF"
            d="M492.47 21.938c-82.74-.256-167.442 12.5-242.814 45.093 5.205 13.166 9.578 28.48 13.188 45.532C242.55 97.27 217.167 92.385 194.72 95.5c-46.22 28.432-87.13 66.305-119.44 115.594 25.193 7.756 51.57 22.81 72.845 43.844-31.87-7.045-68.907-5.895-99.188 3-13.743 28.688-25.008 60.48-33.343 95.687 128.71-30.668 130.522 3.514 50.75 140.438 16.877 12.614 42.182 13.77 61.906-1.563C134 267.936 231.43 326.246 254.188 354.562c14.288-40.59 34.77-82.54 62.906-126.468-17.29-14.667-39.21-24.838-63.813-32.375 25.364-5.256 50.91-10.928 74.126-11.22 6.482-.082 12.78.272 18.844 1.156 17.57-24.007 37.408-48.612 59.75-73.97-12.538-6.31-25.476-11.454-38.125-14.967 17.132-5.76 35.274-8.34 52.844-8.157 2.01.02 4.004.095 6 .187 20.07-21.708 41.927-43.976 65.75-66.813zM426.72 47.28C295.79 112.674 200.094 210.206 144.936 333.53 172.34 184.41 287.048 84.57 426.72 47.28z"
          />
        </svg>
      </div>

      {/* Geometrically Centered App Title */}
      <span
        style={{
          position: "absolute",
          left: "50%",
          transform: "translateX(-50%)",
          fontSize: 13,
          fontWeight: 500,
          color: "#d4d4d4",
          letterSpacing: "0.015em",
          pointerEvents: "none",
          whiteSpace: "nowrap",
        }}
      >
        Folium
      </span>

      {/* Expandable Drag Spacer */}
      <div data-tauri-drag-region style={{ flex: 1, height: "100%" }} />

      {/* Right Side: Layout Toggles + Export + Window Controls */}
      <div style={{ display: "flex", alignItems: "center", height: "100%", flexShrink: 0 }}>
        {showControls && (
          <div style={{ display: "flex", alignItems: "center", gap: 3, marginRight: 6 }}>
            <TitleActionButton
              title="Toggle Left Explorer (Ctrl+B)"
              active={sidePanelVisible}
              onClick={() => onToggleSidePanel?.()}
            >
              <SidebarPaneIcon side="left" active={sidePanelVisible} />
            </TitleActionButton>

            <TitleActionButton
              title="Toggle Right Panel"
              active={knowledgeVisible}
              onClick={() => onToggleKnowledge?.()}
            >
              <SidebarPaneIcon side="right" active={knowledgeVisible} />
            </TitleActionButton>

            <div ref={exportRef} style={{ position: "relative" }}>
              <TitleActionButton
                title={canExport ? "Export" : "Open a note to export"}
                active={exportMenuOpen}
                disabled={!canExport}
                onClick={() => {
                  if (!canExport) return;
                  setExportMenuOpen((v) => !v);
                }}
              >
                <FileOutput size={14} />
              </TitleActionButton>

              {exportMenuOpen && canExport && (
                <div
                  style={{
                    position: "absolute",
                    top: "calc(100% + 6px)",
                    right: 0,
                    width: 240,
                    backgroundColor: "#1b1b1b",
                    border: "1px solid #303030",
                    borderRadius: 8,
                    padding: 5,
                    boxShadow: "0 14px 34px rgba(0, 0, 0, 0.72)",
                    zIndex: 200,
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      onExportMarkdown?.();
                    }}
                    style={titleExportItemStyle}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.backgroundColor = "#2d2036";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.backgroundColor = "transparent";
                    }}
                  >
                    <FileOutput size={14} color="#b48ead" style={{ flexShrink: 0 }} />
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: "#ffffff" }}>
                        Markdown (.md)
                      </span>
                      <span style={{ fontSize: 10.5, color: "#888888" }}>
                        Direct AppData image paths
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      onExportFolium?.();
                    }}
                    style={titleExportItemStyle}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.backgroundColor = "#2d2036";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.backgroundColor = "transparent";
                    }}
                  >
                    <Package size={14} color="#b48ead" style={{ flexShrink: 0 }} />
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: "#ffffff" }}>
                        Folium Package
                      </span>
                      <span style={{ fontSize: 10.5, color: "#888888" }}>
                        Self-contained note + images
                      </span>
                    </div>
                  </button>
                </div>
              )}
            </div>

            <div style={{ width: 1, height: 16, backgroundColor: "#2a2a2a", marginLeft: 4 }} />
          </div>
        )}

        {isWindows ? (
          <div style={{ width: 138, height: "100%", flexShrink: 0 }} aria-hidden="true" />
        ) : (
          <>
            <CaptionButton title="Minimize" onClick={() => win.minimize().catch(() => {})}>
              <Minus size={14} strokeWidth={1.6} />
            </CaptionButton>

            <CaptionButton
              title={maximized ? "Restore Down" : "Maximize"}
              onClick={() => win.toggleMaximize().catch(() => {})}
            >
              {maximized ? (
                <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
                  <rect x="3.5" y="1.5" width="7" height="7" rx="0.8" />
                  <path d="M1.5 3.5v7h7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
                  <rect x="1.5" y="1.5" width="9" height="9" rx="1" />
                </svg>
              )}
            </CaptionButton>

            <CaptionButton title="Close" danger onClick={() => win.close().catch(() => {})}>
              <X size={15} strokeWidth={1.6} />
            </CaptionButton>
          </>
        )}
      </div>
    </div>
  );
});

const SidebarPaneIcon: React.FC<{ side: "left" | "right"; active: boolean }> = ({ side, active }) => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
    <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
    {side === "left" ? (
      active ? (
        <path d="M2.2 3.2h3.6v9.6H2.2a.8.8 0 0 1-.7-.8V4a.8.8 0 0 1 .7-.8Z" fill="currentColor" />
      ) : (
        <path d="M6 3v10" stroke="currentColor" strokeWidth="1.3" />
      )
    ) : active ? (
      <path d="M10.2 3.2h3.6a.8.8 0 0 1 .7.8v8a.8.8 0 0 1-.7.8h-3.6V3.2Z" fill="currentColor" />
    ) : (
      <path d="M10 3v10" stroke="currentColor" strokeWidth="1.3" />
    )}
  </svg>
);

const TitleActionButton: React.FC<{
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ title, active = false, disabled = false, onClick, children }) => {
  const [hovered, setHovered] = useState(false);

  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: 26,
        height: 26,
        borderRadius: 5,
        border: "none",
        backgroundColor: hovered && !disabled ? "#262626" : active ? "#221b27" : "transparent",
        color: disabled ? "#555555" : active ? "#d4bfd9" : hovered ? "#ffffff" : "#9c9c9c",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: disabled ? "default" : "pointer",
        padding: 0,
        transition: "background-color 100ms ease, color 100ms ease",
      }}
    >
      {children}
    </button>
  );
};

const CaptionButton: React.FC<{
  title: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ title, danger, onClick, children }) => {
  const [hovered, setHovered] = useState(false);

  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: 46,
        height: "100%",
        border: "none",
        backgroundColor: hovered ? (danger ? "#c42b1c" : "#262626") : "transparent",
        color: hovered ? "#ffffff" : "#cfcfcf",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "default",
        padding: 0,
        transition: "background-color 100ms ease, color 100ms ease",
      }}
    >
      {children}
    </button>
  );
};

const titleExportItemStyle: React.CSSProperties = {
  width: "100%",
  border: "none",
  borderRadius: 6,
  backgroundColor: "transparent",
  padding: "8px 10px",
  display: "flex",
  alignItems: "center",
  gap: 10,
  cursor: "pointer",
  textAlign: "left",
};
