import React, { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, X } from "lucide-react";

export const TitleBar: React.FC = () => {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;

    win.isMaximized().then(setMaximized).catch(() => {});
    win
      .onResized(() => {
        win.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const win = getCurrentWindow();

  return (
    <div
      data-tauri-drag-region
      style={{
        height: 38,
        flexShrink: 0,
        backgroundColor: "#141414",
        borderBottom: "1px solid #242424",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      {/* Left App Icon + Name (drag region) */}
      <div
        data-tauri-drag-region
        style={{
          display: "flex",
          alignItems: "center",
          gap: 9,
          paddingLeft: 13,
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
        <span
          style={{
            fontSize: 13,
            fontWeight: 500,
            color: "#e6e6e6",
            letterSpacing: "0.01em",
            pointerEvents: "none",
          }}
        >
          Folium
        </span>
      </div>

      {/* Expandable middle drag spacer */}
      <div data-tauri-drag-region style={{ flex: 1, height: "100%" }} />

      {/* Window Caption Controls */}
      <div style={{ display: "flex", alignItems: "center", height: "100%", flexShrink: 0 }}>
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
      </div>
    </div>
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
