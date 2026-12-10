import React from "react";
import { Search, X } from "lucide-react";

export interface HeaderAction {
  title: string;
  icon: React.ReactNode;
  active?: boolean;
  onClick: () => void;
}

interface ExplorerHeaderBarProps {
  query: string;
  onQueryChange: (val: string) => void;
  placeholder?: string;
  actions?: HeaderAction[];
  padding?: string;
}

export const ExplorerHeaderBar: React.FC<ExplorerHeaderBarProps> = ({
  query,
  onQueryChange,
  placeholder = "Search Name...",
  actions = [],
  padding = "0 20px",
}) => {
  return (
    <div
      style={{
        height: 40,
        padding,
        display: "flex",
        alignItems: "center",
        gap: 8,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          flex: 1,
          height: 26,
          backgroundColor: "#1A1A1A",
          border: "1px solid #2D2D2D",
          borderRadius: 4,
          display: "flex",
          alignItems: "center",
          padding: "0 8px",
          gap: 6,
        }}
      >
        <Search size={13} color="#8e8e93" style={{ flexShrink: 0 }} />
        <input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={placeholder}
          style={{
            flex: 1,
            minWidth: 0,
            background: "transparent",
            border: "none",
            color: "#FFFFFF",
            fontSize: 11,
          }}
        />
        {query && (
          <button
            onClick={() => onQueryChange("")}
            title="Clear"
            style={{
              background: "transparent",
              border: "none",
              color: "#8e8e93",
              cursor: "pointer",
              padding: 0,
              display: "flex",
            }}
          >
            <X size={12} />
          </button>
        )}
      </div>

      {actions.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          {actions.map((act) => (
            <button
              key={act.title}
              title={act.title}
              onClick={act.onClick}
              style={{
                width: 26,
                height: 26,
                border: "none",
                borderRadius: 5,
                background: act.active ? "#2D2036" : "transparent",
                color: act.active ? "#B48EAD" : "#d4d4d4",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              {act.icon}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
