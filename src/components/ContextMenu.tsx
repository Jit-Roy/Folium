import React, { useEffect, useRef } from "react";

export type ContextMenuEntry =
  | { type: "divider"; key: string }
  | {
      type?: "item";
      key: string;
      label: string;
      icon?: React.ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    };

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuEntry[];
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onBlur = () => onClose();

    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [onClose]);

  const estimatedW = 220;
  const estimatedH = Math.min(420, items.length * 30 + 16);
  const clampedX = Math.max(8, Math.min(x, window.innerWidth - estimatedW - 8));
  const clampedY = Math.max(8, Math.min(y, window.innerHeight - estimatedH - 8));

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "fixed",
        left: clampedX,
        top: clampedY,
        zIndex: 300,
        minWidth: 205,
        maxWidth: 270,
        backgroundColor: "#1A1A1A",
        border: "1px solid #303030",
        borderRadius: 7,
        padding: "5px 4px",
        boxShadow: "0 14px 36px rgba(0, 0, 0, 0.72)",
        userSelect: "none",
      }}
    >
      {items.map((item) => {
        if (item.type === "divider") {
          return (
            <div
              key={item.key}
              style={{
                height: 1,
                backgroundColor: "#2C2C2C",
                margin: "4px 6px",
              }}
            />
          );
        }
        return (
          <button
            key={item.key}
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onClick();
            }}
            onMouseEnter={(e) => {
              if (!item.disabled) {
                e.currentTarget.style.backgroundColor = item.danger
                  ? "rgba(220, 75, 75, 0.16)"
                  : "#2D2036";
              }
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = "transparent";
            }}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 10px",
              border: "none",
              borderRadius: 5,
              backgroundColor: "transparent",
              color: item.disabled
                ? "#555555"
                : item.danger
                  ? "#e57373"
                  : "#E4E4E4",
              fontSize: 12,
              cursor: item.disabled ? "default" : "pointer",
              textAlign: "left",
            }}
          >
            <span
              style={{
                width: 15,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                color: item.disabled
                  ? "#555555"
                  : item.danger
                    ? "#e57373"
                    : "#B48EAD",
                flexShrink: 0,
              }}
            >
              {item.icon}
            </span>
            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {item.label}
            </span>
            {item.shortcut && (
              <span style={{ fontSize: 10.5, color: "#777777", marginLeft: 8 }}>
                {item.shortcut}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};
