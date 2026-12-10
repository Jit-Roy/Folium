import React, { useState } from "react";
import { Check, Copy, Database, Info, Keyboard, Palette, X } from "lucide-react";

type SettingsSection = "appearance" | "shortcuts" | "storage" | "about";

interface SettingsModalProps {
  dbPath: string;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ dbPath, onClose }) => {
  const [section, setSection] = useState<SettingsSection>("appearance");
  const [copiedPath, setCopiedPath] = useState(false);

  const navItems: { key: SettingsSection; label: string; icon: React.ReactNode }[] = [
    { key: "appearance", label: "Appearance", icon: <Palette size={14} /> },
    { key: "shortcuts", label: "Shortcuts & Editor", icon: <Keyboard size={14} /> },
    { key: "storage", label: "Data & Storage", icon: <Database size={14} /> },
    { key: "about", label: "About Folium", icon: <Info size={14} /> },
  ];

  const handleCopyPath = async () => {
    if (!dbPath) return;
    await navigator.clipboard.writeText(dbPath).catch(() => {});
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1600);
  };

  return (
    <div
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.68)",
        zIndex: 120,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 700,
          height: 490,
          maxWidth: "92vw",
          maxHeight: "88vh",
          backgroundColor: "#141414",
          border: "1px solid #2E2E2E",
          borderRadius: 8,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 20px 50px rgba(0, 0, 0, 0.78)",
        }}
      >
        {/* Top Header Strip */}
        <div
          style={{
            height: 40,
            backgroundColor: "#181818",
            borderBottom: "1px solid #2A2A2A",
            padding: "0 14px 0 18px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 700, color: "#FFFFFF", letterSpacing: 0.3 }}>
            Settings
          </span>
          <button
            onClick={onClose}
            title="Close Settings"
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

        {/* Body: Left Nav Rail + Right Detail Pane */}
        <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
          {/* Left Navigation List */}
          <div
            style={{
              width: 185,
              backgroundColor: "#181818",
              borderRight: "1px solid #2A2A2A",
              padding: "12px 8px",
              display: "flex",
              flexDirection: "column",
              gap: 3,
              flexShrink: 0,
            }}
          >
            {navItems.map((item) => {
              const active = section === item.key;
              return (
                <button
                  key={item.key}
                  onClick={() => setSection(item.key)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "9px 12px",
                    border: "none",
                    borderLeft: active ? "3px solid #B48EAD" : "3px solid transparent",
                    borderRadius: 5,
                    backgroundColor: active ? "#2D2036" : "transparent",
                    color: active ? "#B48EAD" : "#A0A0A0",
                    fontSize: 12.5,
                    fontWeight: active ? 700 : 500,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Right Page Content */}
          <div style={{ flex: 1, padding: "26px 30px", overflowY: "auto" }}>
            {section === "appearance" && (
              <div>
                <h2 style={pageTitleStyle}>Appearance</h2>
                <p style={pageDescStyle}>
                  Consistent Obsidian dark surface and lavender accents across the study workspace.
                </p>

                <div style={settingRowStyle}>
                  <div>
                    <div style={rowLabelStyle}>App Theme</div>
                    <div style={rowSubStyle}>High-contrast dark canvas (#121212 / #181818)</div>
                  </div>
                  <div style={pillValueStyle}>Dark (Default)</div>
                </div>

                <div style={settingRowStyle}>
                  <div>
                    <div style={rowLabelStyle}>Accent Color</div>
                    <div style={rowSubStyle}>Active tabs, selection rails, and formulas</div>
                  </div>
                  <div style={{ ...pillValueStyle, display: "flex", alignItems: "center", gap: 8 }}>
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        backgroundColor: "#B48EAD",
                      }}
                    />
                    <span>Purple (#B48EAD)</span>
                  </div>
                </div>
              </div>
            )}

            {section === "shortcuts" && (
              <div>
                <h2 style={pageTitleStyle}>Shortcuts & Editor</h2>
                <p style={pageDescStyle}>
                  Notes save automatically while typing and flush immediately on tab switch or app
                  close. Column Split Rule: each column holds either one complete image or text
                  blocks (never mixed inside a column).
                </p>

                <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 12 }}>
                  {[
                    ["Global Note Search", "Ctrl + Shift + F"],
                    ["Find & Replace in Current Page", "Ctrl + F"],
                    ["Toggle Left Sidebar", "Ctrl + B"],
                    ["Save Note Immediately", "Ctrl + S"],
                    ["Indent / Outdent List Items", "Tab / Shift + Tab"],
                    ["Smart ChatGPT / Gemini Paste", "Ctrl + V"],
                  ].map(([label, keys]) => (
                    <div key={label} style={shortcutRowStyle}>
                      <span style={{ color: "#E0E0E0", fontSize: 12.5 }}>{label}</span>
                      <kbd style={kbdStyle}>{keys}</kbd>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {section === "storage" && (
              <div>
                <h2 style={pageTitleStyle}>Data & Storage</h2>
                <p style={pageDescStyle}>
                  Every note is saved in its own self-contained <code>.folium</code> archive
                  alongside embedded images inside Windows AppData Local, with SQLite acting as a
                  fast workspace &amp; search index.
                </p>

                <div style={{ marginTop: 14 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "#9A9A9A", marginBottom: 6 }}>
                    Database Location (C: Drive AppData)
                  </div>
                  <div
                    style={{
                      backgroundColor: "#1A1A1A",
                      border: "1px solid #2E2E2E",
                      borderRadius: 6,
                      padding: "10px 12px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "Consolas, monospace",
                        fontSize: 12,
                        color: "#B48EAD",
                        wordBreak: "break-all",
                      }}
                    >
                      {dbPath || "Loading..."}
                    </span>
                    <button
                      onClick={handleCopyPath}
                      style={{
                        border: "1px solid #3A3A3A",
                        backgroundColor: copiedPath ? "#2D2036" : "#242424",
                        color: copiedPath ? "#B48EAD" : "#E0E0E0",
                        borderRadius: 5,
                        padding: "5px 10px",
                        fontSize: 11.5,
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      {copiedPath ? <Check size={12} /> : <Copy size={12} />}
                      {copiedPath ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {section === "about" && (
              <div>
                <h2 style={pageTitleStyle}>About Folium</h2>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#B48EAD", marginBottom: 10 }}>
                  Folium 2.0 (Tauri v2 + Windows WebView2)
                </div>
                <p style={{ color: "#CCCCCC", fontSize: 12.5, lineHeight: 1.65, margin: 0 }}>
                  Fast offline Markdown &amp; LaTeX study notebook built with Rust, SQLite, React,
                  TipTap, and KaTeX.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const pageTitleStyle: React.CSSProperties = {
  margin: "0 0 6px 0",
  fontSize: 20,
  fontWeight: 700,
  color: "#FFFFFF",
};

const pageDescStyle: React.CSSProperties = {
  margin: "0 0 20px 0",
  fontSize: 12,
  color: "#888888",
  lineHeight: 1.5,
};

const settingRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 16,
  padding: "12px 14px",
  marginBottom: 10,
  backgroundColor: "#1A1A1A",
  border: "1px solid #2A2A2A",
  borderRadius: 6,
};

const rowLabelStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "#FFFFFF",
};

const rowSubStyle: React.CSSProperties = {
  fontSize: 11.5,
  color: "#808080",
  marginTop: 2,
};

const pillValueStyle: React.CSSProperties = {
  backgroundColor: "#222222",
  border: "1px solid #333333",
  borderRadius: 5,
  padding: "5px 12px",
  fontSize: 12,
  color: "#E0E0E0",
  whiteSpace: "nowrap",
};

const shortcutRowStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  padding: "8px 10px",
  borderBottom: "1px solid #222222",
};

const kbdStyle: React.CSSProperties = {
  backgroundColor: "#1E1E1E",
  border: "1px solid #353535",
  borderRadius: 4,
  padding: "2px 8px",
  fontFamily: "Consolas, monospace",
  fontSize: 11,
  color: "#B48EAD",
};
