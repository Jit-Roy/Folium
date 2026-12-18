import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "../api";
import type { SearchResult, SectionType } from "../types";

interface SearchOverlayProps {
  visible: boolean;
  onClose: () => void;
  onSelectResult: (topicId: number, topicName: string, section: SectionType) => void;
}

const SECTION_COLORS: Record<string, string> = {
  NOTES: "#4C8BB5",
  QUESTIONS: "#B5844C",
  RESOURCES: "#4CB57A",
  "SUB TOPICS": "#4CB5B5",
  OVERVIEW: "#B48EAD",
};

function makeSnippet(plain: string, query: string): string {
  const idx = plain.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return plain.slice(0, 180);
  const start = Math.max(0, idx - 55);
  const end = Math.min(plain.length, idx + query.length + 75);
  return (start > 0 ? "…" : "") + plain.slice(start, end) + (end < plain.length ? "…" : "");
}

export const SearchOverlay: React.FC<SearchOverlayProps> = ({
  visible,
  onClose,
  onSelectResult,
}) => {
  const [query, setQuery] = useState("");
  const [section, setSection] = useState("All Sections");
  const [results, setResults] = useState<SearchResult[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (visible) {
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await api.searchNotes(trimmed, section);
        setResults(res);
      } catch {
        setResults([]);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query, section, visible]);

  if (!visible) return null;

  return (
    <div
      style={{
        position: "fixed",
        top: 54,
        right: 28,
        width: 430,
        maxWidth: "calc(100vw - 80px)",
        background: "#1e1e1e",
        border: "1px solid #3a3a3a",
        borderRadius: 8,
        boxShadow: "0 12px 32px rgba(0,0,0,0.55)",
        zIndex: 200,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: 10,
          background: "#252526",
        }}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onClose()}
          placeholder="Find in notes..."
          style={{
            flex: 1,
            height: 28,
            background: "#3c3c3c",
            border: "1px solid #3c3c3c",
            borderRadius: 4,
            padding: "0 8px",
            color: "#e0e0e0",
            fontSize: 13,
          }}
        />
        <select
          value={section}
          onChange={(e) => setSection(e.target.value)}
          style={{
            height: 28,
            background: "#3c3c3c",
            border: "1px solid #3c3c3c",
            borderRadius: 4,
            padding: "0 6px",
            color: "#cccccc",
            fontSize: 11,
          }}
        >
          <option>All Sections</option>
          <option>NOTES</option>
          <option>QUESTIONS</option>
          <option>RESOURCES</option>
          <option>SUB TOPICS</option>
          <option>OVERVIEW</option>
        </select>
        <button
          type="button"
          className="icon-hover-btn"
          aria-label="Close Search"
          onClick={onClose}
          style={{
            width: 26,
            height: 26,
            border: "none",
            background: "transparent",
            color: "#cccccc",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 4,
          }}
        >
          <X size={15} />
        </button>
      </div>

      {query.trim().length >= 2 && (
        <div
          style={{
            background: "#252526",
            color: "#888888",
            fontSize: 11,
            padding: "0 12px 8px 12px",
          }}
        >
          {results.length} result{results.length === 1 ? "" : "s"} for "{query.trim()}"
        </div>
      )}

      {results.length > 0 && (
        <div
          style={{
            maxHeight: 360,
            overflowY: "auto",
            padding: 8,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {results.map((r, i) => {
            const color = SECTION_COLORS[r.section_type] || "#888";
            return (
              <div
                key={`${r.topic_id}-${r.section_type}-${i}`}
                className="folium-row-hover folium-row-hover--card"
                onClick={() => onSelectResult(r.topic_id, r.topic_name, r.section_type)}
                style={{
                  background: "#1a1a1a",
                  border: "1px solid #2a2a2a",
                  borderRadius: 6,
                  padding: "10px 12px",
                  cursor: "pointer",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                  <span style={{ color: "#e0e0e0", fontWeight: 600, fontSize: 13 }}>
                    {r.topic_name}
                  </span>
                  <span style={{ flex: 1 }} />
                  <span
                    style={{
                      color,
                      border: `1px solid ${color}`,
                      borderRadius: 3,
                      fontSize: 10,
                      fontWeight: 700,
                      padding: "1px 5px",
                    }}
                  >
                    {r.section_type}
                  </span>
                </div>
                <div style={{ color: "#8e8e93", fontSize: 11, lineHeight: 1.4 }}>
                  {makeSnippet(r.plain_text, query.trim())}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
