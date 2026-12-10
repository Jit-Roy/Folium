import React, { useEffect, useRef, useState } from "react";

interface SidebarResizerProps {
  onDragStart: (clientX: number) => void;
  onDragMove: (clientX: number) => void;
  onDragEnd: (clientX?: number) => void;
  title?: string;
}

export const SidebarResizer: React.FC<SidebarResizerProps> = ({
  onDragStart,
  onDragMove,
  onDragEnd,
  title = "Drag to resize",
}) => {
  const [hovered, setHovered] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const startDrag = (startX: number, targetEl: HTMLDivElement, pointerId?: number) => {
    cleanupRef.current?.();
    let active = true;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    if (typeof pointerId === "number") {
      try {
        targetEl.setPointerCapture(pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    }

    onDragStart(startX);

    const handleMove = (clientX: number) => {
      if (!active) return;
      onDragMove(clientX);
    };

    const onMouseMove = (ev: MouseEvent) => handleMove(ev.clientX);
    const onPointerMove = (ev: PointerEvent) => handleMove(ev.clientX);

    const finish = (finalX?: number) => {
      if (!active) return;
      active = false;
      cleanupRef.current = null;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      if (typeof pointerId === "number") {
        try {
          if (targetEl.hasPointerCapture(pointerId)) {
            targetEl.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore
        }
      }
      onDragEnd(finalX);
    };

    const onMouseUp = (ev: MouseEvent) => finish(ev.clientX);
    const onPointerUp = (ev: PointerEvent) => finish(ev.clientX);
    const onCancel = () => finish();
    const onBlur = () => finish();

    cleanupRef.current = () => finish();
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
  };

  return (
    <div
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        startDrag(e.clientX, e.currentTarget, e.pointerId);
      }}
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
        touchAction: "none",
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
