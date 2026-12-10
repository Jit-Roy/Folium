import React, { useState } from "react";

interface SidebarResizerProps {
  onDragStart: (e: React.MouseEvent) => void;
  title?: string;
}

export const SidebarResizer: React.FC<SidebarResizerProps> = ({
  onDragStart,
  title = "Drag to resize",
}) => {
  const [hovered, setHovered] = useState(false);

  return (
    <div
      onMouseDown={onDragStart}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={title}
      style={{
        width: 5,
        marginLeft: -2,
        marginRight: -2,
        zIndex: 20,
        cursor: "col-resize",
        display: "flex",
        justifyContent: "center",
        alignItems: "stretch",
        flexShrink: 0,
        userSelect: "none",
      }}
    >
      <div
        style={{
          width: hovered ? 2 : 1,
          height: "100%",
          backgroundColor: hovered ? "#B48EAD" : "#2b2b2b",
          transition: "background-color 120ms ease, width 120ms ease",
        }}
      />
    </div>
  );
};
