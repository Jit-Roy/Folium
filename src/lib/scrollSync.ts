import type { BlockLineRange } from "./markdown";

export interface ScrollAnchor {
  rawY: number;
  canvasY: number;
}

export interface BlockRectInput {
  top: number;
  bottom: number;
}

export interface ScrollAnchorsInput {
  maxRaw: number;
  maxCanvas: number;
  ranges: BlockLineRange[];
  topPxByLine: number[];
  heightPxByLine: number[];
  blockRects: BlockRectInput[];
  defaultLineHeight?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * Builds strictly increasing anchor pairs mapping Raw Markdown vertical offsets
 * to Canvas Preview vertical offsets across top-level document blocks.
 */
export function computeScrollAnchors({
  maxRaw,
  maxCanvas,
  ranges,
  topPxByLine,
  heightPxByLine,
  blockRects,
  defaultLineHeight = 22,
}: ScrollAnchorsInput): { anchors: ScrollAnchor[]; maxRaw: number; maxCanvas: number } {
  const safeMaxRaw = Math.max(0, maxRaw);
  const safeMaxCanvas = Math.max(0, maxCanvas);
  const anchors: ScrollAnchor[] = [{ rawY: 0, canvasY: 0 }];
  if (safeMaxRaw <= 1 || safeMaxCanvas <= 1) {
    return { anchors, maxRaw: safeMaxRaw, maxCanvas: safeMaxCanvas };
  }

  const pushIfStrictlyIncreasing = (rawY: number, canvasY: number) => {
    const prev = anchors[anchors.length - 1];
    if (rawY > prev.rawY && canvasY > prev.canvasY) {
      anchors.push({ rawY, canvasY });
    }
  };

  const count = Math.min(ranges.length, blockRects.length);
  for (let i = 0; i < count; i++) {
    const r = ranges[i];
    const rect = blockRects[i];
    const rawTop = clamp(topPxByLine[r.startLine] ?? 0, 0, safeMaxRaw);
    const canvasTop = clamp(rect.top, 0, safeMaxCanvas);
    pushIfStrictlyIncreasing(rawTop, canvasTop);

    // Anchor bottom of multi-line / tall blocks and the final block so long
    // code blocks, lists, and the end of the document interpolate accurately.
    const isLast = i === count - 1;
    if (isLast || r.endLine > r.startLine) {
      const endLineTop = topPxByLine[r.endLine] ?? rawTop;
      const endLineH = heightPxByLine[r.endLine] ?? defaultLineHeight;
      const rawBottom = clamp(endLineTop + endLineH, 0, safeMaxRaw);
      const canvasBottom = clamp(rect.bottom, 0, safeMaxCanvas);
      pushIfStrictlyIncreasing(rawBottom, canvasBottom);
    }
  }

  const last = anchors[anchors.length - 1];
  if (last.rawY < safeMaxRaw || last.canvasY < safeMaxCanvas) {
    anchors.push({ rawY: safeMaxRaw, canvasY: safeMaxCanvas });
  }

  return { anchors, maxRaw: safeMaxRaw, maxCanvas: safeMaxCanvas };
}

/**
 * Piecewise-linearly maps a scrollTop value between Raw Markdown and Canvas Preview.
 */
export function mapScrollPosition(
  y: number,
  anchors: ScrollAnchor[],
  direction: "rawToCanvas" | "canvasToRaw",
  maxRaw: number,
  maxCanvas: number,
): number {
  const maxSource = direction === "rawToCanvas" ? maxRaw : maxCanvas;
  const maxTarget = direction === "rawToCanvas" ? maxCanvas : maxRaw;
  if (maxSource <= 0 || maxTarget <= 0 || anchors.length === 0) return 0;
  if (y <= 1) return 0;
  if (y >= maxSource - 1) return maxTarget;

  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const srcA = direction === "rawToCanvas" ? a.rawY : a.canvasY;
    const srcB = direction === "rawToCanvas" ? b.rawY : b.canvasY;
    const dstA = direction === "rawToCanvas" ? a.canvasY : a.rawY;
    const dstB = direction === "rawToCanvas" ? b.canvasY : b.rawY;

    if (y >= srcA && y <= srcB) {
      const span = srcB - srcA;
      const t = span > 0 ? (y - srcA) / span : 0;
      return dstA + t * (dstB - dstA);
    }
  }

  return clamp((y / maxSource) * maxTarget, 0, maxTarget);
}
