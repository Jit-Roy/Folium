import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  ExternalLink,
  FileDiff,
  Plus,
  Rows3,
  UnfoldVertical,
  X,
} from "lucide-react";
import { tokenizeMarkdownLines, type HighlightLine } from "../lib/markdownHighlight";
import type {
  ReviewChangesSession,
  StagedProposal,
  TurnChangedNote,
} from "./AntigravityPanel";

type DiffRow =
  | {
      kind: "unchanged";
      oldLine: number;
      newLine: number;
      text: string;
    }
  | {
      kind: "removed";
      oldLine: number;
      text: string;
    }
  | {
      kind: "added";
      newLine: number;
      text: string;
    };

type CollapsedItem =
  | { type: "row"; row: DiffRow; pairCounterpart?: string }
  | {
      type: "collapsed";
      id: string;
      hiddenCount: number;
      rows: DiffRow[];
    };

const CONTEXT_KEEP = 3; // Matches Antigravity IDE dFo = { top: 3, bottom: 3 }

function splitLinesForDiff(md: string): string[] {
  if (!md) return [];
  const clean = md.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trimmed = clean.endsWith("\n") ? clean.slice(0, -1) : clean;
  return trimmed === "" ? [] : trimmed.split("\n");
}

function buildLineDiffRows(
  beforeMd: string | undefined,
  afterMd: string | undefined,
  fallbackRemoved: string[],
  fallbackAdded: string[],
): DiffRow[] {
  if (beforeMd === undefined || afterMd === undefined) {
    const out: DiffRow[] = [];
    fallbackRemoved.forEach((text, i) =>
      out.push({ kind: "removed", oldLine: i + 1, text }),
    );
    fallbackAdded.forEach((text, i) =>
      out.push({ kind: "added", newLine: i + 1, text }),
    );
    return out;
  }

  const oldLines = splitLinesForDiff(beforeMd);
  const newLines = splitLinesForDiff(afterMd);

  // Fast prefix / suffix strip so large files diff in linear time
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    prefix + suffix < oldLines.length &&
    prefix + suffix < newLines.length &&
    oldLines[oldLines.length - 1 - suffix] ===
      newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const rows: DiffRow[] = [];
  for (let i = 0; i < prefix; i++) {
    rows.push({
      kind: "unchanged",
      oldLine: i + 1,
      newLine: i + 1,
      text: oldLines[i],
    });
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  if (midOld.length * midNew.length <= 45000) {
    // Standard Myers/LCS DP on the changed middle slice
    const m = midOld.length;
    const n = midNew.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[i][j] = 1 + dp[i + 1][j + 1];
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && midOld[i] === midNew[j]) {
        rows.push({
          kind: "unchanged",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midOld[i],
        });
        i++;
        j++;
      } else if (j < n && (i >= m || dp[i][j + 1] >= dp[i + 1][j])) {
        rows.push({
          kind: "added",
          newLine: prefix + j + 1,
          text: midNew[j],
        });
        j++;
      } else if (i < m) {
        rows.push({
          kind: "removed",
          oldLine: prefix + i + 1,
          text: midOld[i],
        });
        i++;
      }
    }
  } else {
    midOld.forEach((text, i) =>
      rows.push({ kind: "removed", oldLine: prefix + i + 1, text }),
    );
    midNew.forEach((text, j) =>
      rows.push({ kind: "added", newLine: prefix + j + 1, text }),
    );
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = oldLines.length - suffix + k;
    const newIdx = newLines.length - suffix + k;
    rows.push({
      kind: "unchanged",
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: oldLines[oldIdx],
    });
  }

  return rows;
}

function collapseUnchangedRows(
  rows: DiffRow[],
  expandedBlockIds: Record<string, boolean>,
): CollapsedItem[] {
  const result: CollapsedItem[] = [];
  let idx = 0;
  let blockCounter = 0;

  while (idx < rows.length) {
    if (rows[idx].kind !== "unchanged") {
      result.push({ type: "row", row: rows[idx] });
      idx++;
      continue;
    }

    let end = idx;
    while (end < rows.length && rows[end].kind === "unchanged") {
      end++;
    }
    const runLen = end - idx;
    const isStart = idx === 0;
    const isEnd = end === rows.length;
    const topKeep = isStart ? 0 : CONTEXT_KEEP;
    const bottomKeep = isEnd ? 0 : CONTEXT_KEEP;

    if (runLen <= topKeep + bottomKeep + 2) {
      for (let k = idx; k < end; k++) {
        result.push({ type: "row", row: rows[k] });
      }
    } else {
      const blockId = `blk-${blockCounter++}`;
      if (expandedBlockIds[blockId]) {
        for (let k = idx; k < end; k++) {
          result.push({ type: "row", row: rows[k] });
        }
      } else {
        for (let k = idx; k < idx + topKeep; k++) {
          result.push({ type: "row", row: rows[k] });
        }
        const hiddenRows = rows.slice(idx + topKeep, end - bottomKeep);
        result.push({
          type: "collapsed",
          id: blockId,
          hiddenCount: hiddenRows.length,
          rows: hiddenRows,
        });
        for (let k = end - bottomKeep; k < end; k++) {
          result.push({ type: "row", row: rows[k] });
        }
      }
    }
    idx = end;
  }

  return result;
}

function computeChangedSlice(a: string, b: string): [number, number] | null {
  if (!a || a === b) return null;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start >= endA) return null;
  return [start, endA];
}

function renderHighlightedLine(
  hlLine: HighlightLine | undefined,
  rawText: string,
  highlightRange: [number, number] | null,
  highlightBg: string,
): React.ReactNode {
  if (!rawText) return "\u00A0";
  const spans = hlLine?.spans?.length ? hlLine.spans : [{ text: rawText, role: "plain" as const }];
  if (!highlightRange) {
    return spans.map((sp, i) => (
      <span key={i} className={`folium-md-${sp.role}`}>
        {sp.text}
      </span>
    ));
  }

  const [hiStart, hiEnd] = highlightRange;
  let cursor = 0;
  const out: React.ReactNode[] = [];
  spans.forEach((sp, i) => {
    const segStart = cursor;
    const segEnd = cursor + sp.text.length;
    cursor = segEnd;
    if (segEnd <= hiStart || segStart >= hiEnd) {
      out.push(
        <span key={i} className={`folium-md-${sp.role}`}>
          {sp.text}
        </span>,
      );
      return;
    }
    const localA = Math.max(0, hiStart - segStart);
    const localB = Math.min(sp.text.length, hiEnd - segStart);
    if (localA > 0) {
      out.push(
        <span key={`${i}-a`} className={`folium-md-${sp.role}`}>
          {sp.text.slice(0, localA)}
        </span>,
      );
    }
    if (localB > localA) {
      out.push(
        <span
          key={`${i}-h`}
          className={`folium-md-${sp.role}`}
          style={{
            backgroundColor: highlightBg,
            borderRadius: 2,
          }}
        >
          {sp.text.slice(localA, localB)}
        </span>,
      );
    }
    if (localB < sp.text.length) {
      out.push(
        <span key={`${i}-b`} className={`folium-md-${sp.role}`}>
          {sp.text.slice(localB)}
        </span>,
      );
    }
  });
  return out;
}

interface ReviewNoteDiffCardProps {
  item: TurnChangedNote;
  proposal?: StagedProposal;
  isFocused: boolean;
  expanded: boolean;
  sideBySide: boolean;
  onToggleExpand: () => void;
  onAcceptProposal?: (id: string) => void;
  onRejectProposal?: (id: string) => void;
  onOpenNote: (topicId: number, section: string) => void;
  cardRef?: (el: HTMLDivElement | null) => void;
}

const ReviewNoteDiffCard: React.FC<ReviewNoteDiffCardProps> = ({
  item,
  proposal,
  isFocused,
  expanded,
  sideBySide,
  onToggleExpand,
  onAcceptProposal,
  onRejectProposal,
  onOpenNote,
  cardRef,
}) => {
  const [expandedContextBlocks, setExpandedContextBlocks] = useState<
    Record<string, boolean>
  >({});

  const allRows = useMemo(
    () =>
      buildLineDiffRows(
        item.beforeMarkdown,
        item.afterMarkdown,
        item.diffRemoved,
        item.diffAdded,
      ),
    [item.beforeMarkdown, item.afterMarkdown, item.diffRemoved, item.diffAdded],
  );

  const oldHighlighted = useMemo(() => {
    const src =
      item.beforeMarkdown !== undefined
        ? item.beforeMarkdown
        : item.diffRemoved.join("\n");
    return tokenizeMarkdownLines(src);
  }, [item.beforeMarkdown, item.diffRemoved]);

  const newHighlighted = useMemo(() => {
    const src =
      item.afterMarkdown !== undefined
        ? item.afterMarkdown
        : item.diffAdded.join("\n");
    return tokenizeMarkdownLines(src);
  }, [item.afterMarkdown, item.diffAdded]);

  const displayItems = useMemo(
    () => collapseUnchangedRows(allRows, expandedContextBlocks),
    [allRows, expandedContextBlocks],
  );

  // Pair adjacent removed <-> added blocks so character-level highlights match Antigravity
  const pairedCounterparts = useMemo(() => {
    const map = new Map<number, string>();
    let idx = 0;
    while (idx < allRows.length) {
      if (allRows[idx].kind !== "removed") {
        idx++;
        continue;
      }
      const remStart = idx;
      while (idx < allRows.length && allRows[idx].kind === "removed") idx++;
      const remEnd = idx;
      const addStart = idx;
      while (idx < allRows.length && allRows[idx].kind === "added") idx++;
      const addEnd = idx;
      const pairs = Math.min(remEnd - remStart, addEnd - addStart);
      for (let p = 0; p < pairs; p++) {
        map.set(remStart + p, allRows[addStart + p].text);
        map.set(addStart + p, allRows[remStart + p].text);
      }
    }
    return map;
  }, [allRows]);

  const sideBySideRows = useMemo(() => {
    const pairs: Array<{ left: DiffRow | null; right: DiffRow | null }> = [];
    let i = 0;
    while (i < allRows.length) {
      const r = allRows[i];
      if (r.kind === "unchanged") {
        pairs.push({ left: r, right: r });
        i++;
      } else if (r.kind === "removed") {
        const rem: DiffRow[] = [];
        while (i < allRows.length && allRows[i].kind === "removed") {
          rem.push(allRows[i]);
          i++;
        }
        const add: DiffRow[] = [];
        while (i < allRows.length && allRows[i].kind === "added") {
          add.push(allRows[i]);
          i++;
        }
        const len = Math.max(rem.length, add.length);
        for (let k = 0; k < len; k++) {
          pairs.push({
            left: rem[k] ?? null,
            right: add[k] ?? null,
          });
        }
      } else {
        pairs.push({ left: null, right: r });
        i++;
      }
    }
    return pairs;
  }, [allRows]);

  return (
    <div
      ref={cardRef}
      data-testid={`review-note-card-${item.id}`}
      style={{
        width: "100%",
        border: "none",
        borderBottom: "1px solid #26222E",
        borderRadius: 0,
        backgroundColor: "#141414",
      }}
    >
      {/* Sticky Edge-to-Edge File Header (Antigravity _Cd pattern) */}
      <div
        role="button"
        tabIndex={0}
        className="folium-row-hover"
        onClick={onToggleExpand}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleExpand();
          }
        }}
        style={{
          position: "sticky",
          top: 0,
          zIndex: 10,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "7px 14px",
          backgroundColor: "#161519",
          borderBottom: "1px solid #26222E",
          boxShadow: isFocused ? "inset 2px 0 0 #B48EAD" : "none",
          cursor: "pointer",
          userSelect: "none",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 7,
            minWidth: 0,
            flex: 1,
          }}
        >
          {expanded ? (
            <ChevronDown size={14} color="#8E8A94" style={{ flexShrink: 0 }} />
          ) : (
            <ChevronRight size={14} color="#8E8A94" style={{ flexShrink: 0 }} />
          )}
          <span
            style={{
              width: 13,
              height: 13,
              borderRadius: 3,
              border:
                item.diffType === "addition"
                  ? "1px solid rgba(156, 204, 44, 0.75)"
                  : "1px solid rgba(235, 203, 139, 0.75)",
              color: item.diffType === "addition" ? "#9ccc2c" : "#ebcb8b",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {item.diffType === "addition" ? (
              <Plus size={10} />
            ) : (
              <span
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: "50%",
                  backgroundColor: "#ebcb8b",
                }}
              />
            )}
          </span>
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: "#EFEBF5",
              whiteSpace: "nowrap",
            }}
          >
            {item.noteTitle}
          </span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 600,
              color: "#B48EAD",
              backgroundColor: "#251E2E",
              padding: "1px 6px",
              borderRadius: 4,
              flexShrink: 0,
            }}
          >
            {item.section}
          </span>
          <span
            style={{
              fontSize: 11,
              color: "#7E7987",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {item.notePath}
          </span>
          <span style={{ fontSize: 11.5, color: "#88c070", flexShrink: 0 }}>
            +{item.additions}
          </span>
          <span style={{ fontSize: 11.5, color: "#e8929a", flexShrink: 0 }}>
            -{item.deletions}
          </span>
        </div>

        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexShrink: 0,
          }}
        >
          {proposal?.status === "pending" && onAcceptProposal && onRejectProposal && (
            <>
              <button
                type="button"
                className="folium-ai-inline-accept"
                onClick={() => onAcceptProposal(proposal.id)}
                style={{
                  height: 22,
                  padding: "0 8px",
                  borderRadius: 4,
                  border: "1px solid rgba(156, 204, 44, 0.45)",
                  backgroundColor: "rgba(155, 185, 85, 0.22)",
                  color: "#e6f5d0",
                  fontSize: 11,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  cursor: "pointer",
                }}
              >
                <Check size={11} />
                <span>Accept</span>
              </button>
              <button
                type="button"
                className="icon-hover-box"
                onClick={() => onRejectProposal(proposal.id)}
                style={{
                  height: 22,
                  padding: "0 8px",
                  borderRadius: 4,
                  border: "1px solid #35303F",
                  backgroundColor: "#211E27",
                  color: "#CCC6D4",
                  fontSize: 11,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  cursor: "pointer",
                }}
              >
                <X size={11} />
                <span>Reject</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-hover-box"
            onClick={() => onOpenNote(item.topicId, item.section)}
            title="Open note in Canvas"
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid #3B2E4C",
              backgroundColor: "#221B29",
              color: "#D8C2DE",
              fontSize: 11,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              cursor: "pointer",
            }}
          >
            <ExternalLink size={11} />
            <span>Open Note</span>
          </button>
        </div>
      </div>

      {/* Diff Code Surface (edge-to-edge Antigravity iCd / $2o layout) */}
      {expanded && (
        <div
          style={{
            fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
            fontSize: 12.5,
            lineHeight: "20px",
            overflowX: "auto",
            backgroundColor: "#141414",
          }}
        >
          {!sideBySide ? (
            <div style={{ minWidth: "100%" }}>
              {displayItems.map((entry) => {
                if (entry.type === "collapsed") {
                  return (
                    <div
                      key={entry.id}
                      onClick={() =>
                        setExpandedContextBlocks((prev) => ({
                          ...prev,
                          [entry.id]: true,
                        }))
                      }
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "3px 14px",
                        backgroundColor: "#191820",
                        borderTop: "1px solid #24212C",
                        borderBottom: "1px solid #24212C",
                        color: "#8A8496",
                        fontSize: 11,
                        cursor: "pointer",
                        userSelect: "none",
                      }}
                    >
                      <UnfoldVertical size={12} color="#B48EAD" />
                      <span>
                        Show {entry.hiddenCount} unchanged line
                        {entry.hiddenCount === 1 ? "" : "s"}
                      </span>
                    </div>
                  );
                }

                const row = entry.row;
                const rowIdx = allRows.indexOf(row);
                const counterpart = pairedCounterparts.get(rowIdx);
                const isRemoved = row.kind === "removed";
                const isAdded = row.kind === "added";
                const codeBg = isRemoved
                  ? "rgba(255, 0, 0, 0.14)"
                  : isAdded
                    ? "rgba(155, 185, 85, 0.14)"
                    : "transparent";
                const dirtyBar = isRemoved
                  ? "inset 3px 0 0 rgba(235, 92, 102, 0.85)"
                  : isAdded
                    ? "inset 3px 0 0 rgba(156, 204, 44, 0.72)"
                    : "none";
                const lineHl =
                  row.kind === "removed"
                    ? oldHighlighted[row.oldLine - 1]
                    : newHighlighted[row.newLine - 1];
                const charRange =
                  counterpart !== undefined && (isRemoved || isAdded)
                    ? computeChangedSlice(row.text, counterpart)
                    : null;

                return (
                  <div
                    key={`${row.kind}-${row.kind !== "added" ? row.oldLine : ""}-${row.kind !== "removed" ? row.newLine : ""}`}
                    style={{
                      display: "flex",
                      alignItems: "stretch",
                      minWidth: "100%",
                    }}
                  >
                    <span
                      style={{
                        width: 40,
                        paddingRight: 6,
                        textAlign: "right",
                        color: "#5D5868",
                        backgroundColor: "#141414",
                        userSelect: "none",
                        flexShrink: 0,
                        fontSize: 11.5,
                      }}
                    >
                      {row.kind !== "added" ? row.oldLine : ""}
                    </span>
                    <span
                      style={{
                        width: 40,
                        paddingRight: 8,
                        textAlign: "right",
                        color: "#5D5868",
                        backgroundColor: "#141414",
                        userSelect: "none",
                        flexShrink: 0,
                        fontSize: 11.5,
                      }}
                    >
                      {row.kind !== "removed" ? row.newLine : ""}
                    </span>
                    <span
                      style={{
                        width: 18,
                        textAlign: "center",
                        userSelect: "none",
                        flexShrink: 0,
                        fontWeight: 700,
                        backgroundColor: "#141414",
                        color: isRemoved
                          ? "#eb5c66"
                          : isAdded
                            ? "#9ccc2c"
                            : "transparent",
                      }}
                    >
                      {isRemoved ? "−" : isAdded ? "+" : " "}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        padding: "0 16px 0 8px",
                        backgroundColor: codeBg,
                        boxShadow: dirtyBar,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        color: "#E4E0EC",
                      }}
                    >
                      {renderHighlightedLine(
                        lineHl,
                        row.text,
                        charRange,
                        isRemoved
                          ? "rgba(235, 92, 102, 0.34)"
                          : "rgba(156, 204, 44, 0.30)",
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {sideBySideRows.map((pair, idx) => {
                const l = pair.left;
                const r = pair.right;
                const lRange =
                  l && r && l.kind === "removed" && r.kind === "added"
                    ? computeChangedSlice(l.text, r.text)
                    : null;
                const rRange =
                  l && r && l.kind === "removed" && r.kind === "added"
                    ? computeChangedSlice(r.text, l.text)
                    : null;

                return (
                  <div
                    key={idx}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      borderBottom: "1px solid rgba(255,255,255,0.02)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        borderRight: "1px solid #26222E",
                      }}
                    >
                      <span
                        style={{
                          width: 38,
                          paddingRight: 8,
                          textAlign: "right",
                          color: "#5D5868",
                          backgroundColor: "#141414",
                          userSelect: "none",
                          flexShrink: 0,
                          fontSize: 11.5,
                        }}
                      >
                        {l && l.kind !== "added" ? l.oldLine : ""}
                      </span>
                      <span
                        style={{
                          flex: 1,
                          padding: "0 10px 0 8px",
                          backgroundColor:
                            l?.kind === "removed"
                              ? "rgba(255, 0, 0, 0.14)"
                              : !l
                                ? "rgba(255,255,255,0.015)"
                                : "transparent",
                          boxShadow:
                            l?.kind === "removed"
                              ? "inset 3px 0 0 rgba(235, 92, 102, 0.85)"
                              : "none",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          color: "#E4E0EC",
                        }}
                      >
                        {l
                          ? renderHighlightedLine(
                              l.kind !== "added"
                                ? oldHighlighted[l.oldLine - 1]
                                : newHighlighted[l.newLine - 1],
                              l.text,
                              lRange,
                              "rgba(235, 92, 102, 0.34)",
                            )
                          : "\u00A0"}
                      </span>
                    </div>

                    <div
                      style={{
                        display: "flex",
                      }}
                    >
                      <span
                        style={{
                          width: 38,
                          paddingRight: 8,
                          textAlign: "right",
                          color: "#5D5868",
                          backgroundColor: "#141414",
                          userSelect: "none",
                          flexShrink: 0,
                          fontSize: 11.5,
                        }}
                      >
                        {r && r.kind !== "removed" ? r.newLine : ""}
                      </span>
                      <span
                        style={{
                          flex: 1,
                          padding: "0 10px 0 8px",
                          backgroundColor:
                            r?.kind === "added"
                              ? "rgba(155, 185, 85, 0.14)"
                              : !r
                                ? "rgba(255,255,255,0.015)"
                                : "transparent",
                          boxShadow:
                            r?.kind === "added"
                              ? "inset 3px 0 0 rgba(156, 204, 44, 0.72)"
                              : "none",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          color: "#E4E0EC",
                        }}
                      >
                        {r
                          ? renderHighlightedLine(
                              r.kind !== "removed"
                                ? newHighlighted[r.newLine - 1]
                                : oldHighlighted[r.oldLine - 1],
                              r.text,
                              rRange,
                              "rgba(156, 204, 44, 0.30)",
                            )
                          : "\u00A0"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface ReviewChangesViewProps {
  session: ReviewChangesSession;
  proposals: StagedProposal[];
  onClearTurnFilter?: () => void;
  onAcceptProposal?: (id: string) => void;
  onRejectProposal?: (id: string) => void;
  onOpenNote: (topicId: number, section: string) => void;
  onClose: () => void;
}

export const ReviewChangesView: React.FC<ReviewChangesViewProps> = ({
  session,
  proposals,
  onClearTurnFilter,
  onAcceptProposal,
  onRejectProposal,
  onOpenNote,
  onClose,
}) => {
  const [sideBySide, setSideBySide] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    // Expand all items initially and force focused item expanded + scroll to it
    setExpandedCards((prev) => {
      const next = { ...prev };
      for (const item of session.items) {
        if (next[item.id] === undefined || item.id === session.focusedNoteId) {
          next[item.id] = true;
        }
      }
      return next;
    });

    if (session.focusedNoteId) {
      const el = cardRefs.current.get(session.focusedNoteId);
      if (el) {
        requestAnimationFrame(() => {
          el.scrollIntoView({ block: "start", behavior: "smooth" });
        });
      }
    }
  }, [session.focusedNoteId, session.triggerScroll, session.items]);

  return (
    <div
      data-testid="review-changes-editor-pane"
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        backgroundColor: "#141414",
        overflow: "hidden",
      }}
    >
      {/* Top Bar (Antigravity jcu Review Changes header) */}
      <div
        style={{
          height: 38,
          padding: "0 14px",
          borderBottom: "1px solid #26222E",
          backgroundColor: "#161519",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <FileDiff size={15} color="#B48EAD" style={{ flexShrink: 0 }} />
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: "#EFEBF5",
              whiteSpace: "nowrap",
            }}
          >
            Review Changes
          </span>
          {session.turnLabel && (
            <>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  backgroundColor: "#241E2B",
                  color: "#CBBAD2",
                  padding: "2px 7px",
                  borderRadius: 5,
                  fontSize: 11,
                  whiteSpace: "nowrap",
                }}
              >
                <span>For turn</span>
                {onClearTurnFilter && (
                  <button
                    type="button"
                    className="icon-hover-btn"
                    aria-label="Clear filter"
                    onClick={onClearTurnFilter}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: "#9A94A3",
                      padding: 0,
                      cursor: "pointer",
                      display: "inline-flex",
                    }}
                  >
                    <X size={12} />
                  </button>
                )}
              </span>
              <span
                title={session.turnLabel}
                style={{
                  fontSize: 11.5,
                  color: "#8E8A94",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  minWidth: 0,
                }}
              >
                {session.turnLabel}
              </span>
            </>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className={`icon-hover-btn${sideBySide ? " icon-hover-btn--active" : ""}`}
            onClick={() => setSideBySide((v) => !v)}
            title={sideBySide ? "View unified diff" : "View side-by-side diff"}
            aria-label={sideBySide ? "View unified diff" : "View side-by-side diff"}
            style={{
              width: 26,
              height: 24,
              borderRadius: 5,
              border: sideBySide ? "1px solid #4D305A" : "1px solid transparent",
              backgroundColor: sideBySide ? "#2D2036" : "transparent",
              color: sideBySide ? "#D8C2DE" : "#9E98A8",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            {sideBySide ? <Rows3 size={14} /> : <Columns2 size={14} />}
          </button>
          <button
            type="button"
            className="icon-hover-btn"
            onClick={onClose}
            title="Close Review Changes"
            aria-label="Close Review Changes"
            style={{
              width: 26,
              height: 24,
              borderRadius: 5,
              border: "none",
              backgroundColor: "transparent",
              color: "#9E98A8",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Scrollable Stacked Edge-to-Edge Diffs (zero outer card margins/borders) */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: 0,
          display: "flex",
          flexDirection: "column",
          gap: 0,
        }}
      >
        {session.items.map((item) => {
          const proposal = item.proposalId
            ? proposals.find((p) => p.id === item.proposalId)
            : undefined;
          const expanded = expandedCards[item.id] ?? true;
          return (
            <ReviewNoteDiffCard
              key={item.id}
              item={item}
              proposal={proposal}
              isFocused={session.focusedNoteId === item.id}
              expanded={expanded}
              sideBySide={sideBySide}
              onToggleExpand={() =>
                setExpandedCards((prev) => ({
                  ...prev,
                  [item.id]: !(prev[item.id] ?? true),
                }))
              }
              onAcceptProposal={onAcceptProposal}
              onRejectProposal={onRejectProposal}
              onOpenNote={onOpenNote}
              cardRef={(el) => {
                if (el) cardRefs.current.set(item.id, el);
                else cardRefs.current.delete(item.id);
              }}
            />
          );
        })}
      </div>
    </div>
  );
};
