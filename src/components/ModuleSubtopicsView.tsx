import React, { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  FileText,
  Folder,
  FolderOpen,
} from "lucide-react";
import type { TopicNode } from "../types";

interface ModuleSubtopicsViewProps {
  rootTopic: TopicNode;
  topicsById: Map<number, TopicNode>;
  onSelectTopic: (topicId: number) => void;
}

export function buildSubtopicsTreeMarkdown(
  rootTopic: TopicNode,
  topicsById: Map<number, TopicNode>,
): string {
  const map = new Map<number | null, TopicNode[]>();
  for (const t of topicsById.values()) {
    const p = t.parent_id ?? null;
    const arr = map.get(p) ?? [];
    arr.push(t);
    map.set(p, arr);
  }
  for (const arr of map.values()) {
    arr.sort((a, b) => {
      const aIsMod = a.is_module || (map.get(a.id)?.length ?? 0) > 0;
      const bIsMod = b.is_module || (map.get(b.id)?.length ?? 0) > 0;
      if (aIsMod !== bIsMod) return aIsMod ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
    });
  }

  const lines: string[] = [`# ${rootTopic.name}`, ""];
  const seen = new Set<number>([rootTopic.id]);
  const walk = (parentId: number, depth: number) => {
    for (const node of map.get(parentId) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const kids = map.get(node.id) ?? [];
      const isMod = node.is_module || kids.length > 0;
      const indent = "  ".repeat(depth);
      lines.push(isMod ? `${indent}- **${node.name}/**` : `${indent}- ${node.name}`);
      if (isMod) walk(node.id, depth + 1);
    }
  };
  walk(rootTopic.id, 0);
  if (lines.length === 2) {
    lines.push("_No sub-modules or notes inside this module yet._");
  }
  return lines.join("\n");
}

export const ModuleSubtopicsView: React.FC<ModuleSubtopicsViewProps> = ({
  rootTopic,
  topicsById,
  onSelectTopic,
}) => {
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(new Set());
  const [hoveredId, setHoveredId] = useState<number | null>(null);

  const { childrenMap, stats, descendantCountMap } = useMemo(() => {
    const map = new Map<number | null, TopicNode[]>();
    for (const t of topicsById.values()) {
      const p = t.parent_id ?? null;
      const arr = map.get(p) ?? [];
      arr.push(t);
      map.set(p, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => {
        const aIsMod = a.is_module || (map.get(a.id)?.length ?? 0) > 0;
        const bIsMod = b.is_module || (map.get(b.id)?.length ?? 0) > 0;
        if (aIsMod !== bIsMod) return aIsMod ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
      });
    }

    let subModules = 0;
    let notes = 0;
    const descCount = new Map<number, number>();
    const visited = new Set<number>([rootTopic.id]);

    const walk = (nodeId: number): number => {
      const kids = map.get(nodeId) ?? [];
      let total = 0;
      for (const k of kids) {
        if (visited.has(k.id)) continue;
        visited.add(k.id);
        const isMod = k.is_module || (map.get(k.id)?.length ?? 0) > 0;
        if (isMod) subModules += 1;
        else notes += 1;
        const childDesc = walk(k.id);
        descCount.set(k.id, childDesc);
        total += 1 + childDesc;
      }
      return total;
    };
    walk(rootTopic.id);

    return {
      childrenMap: map,
      stats: { subModules, notes },
      descendantCountMap: descCount,
    };
  }, [topicsById, rootTopic.id]);

  const toggleCollapse = (id: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const collapseAllNested = () => {
    const allMods = new Set<number>();
    const collectMods = (parentId: number, seen: Set<number>) => {
      for (const k of childrenMap.get(parentId) ?? []) {
        if (seen.has(k.id)) continue;
        seen.add(k.id);
        const isMod = k.is_module || (childrenMap.get(k.id)?.length ?? 0) > 0;
        if (isMod) {
          allMods.add(k.id);
          collectMods(k.id, seen);
        }
      }
    };
    collectMods(rootTopic.id, new Set([rootTopic.id]));
    setCollapsedIds(allMods);
  };

  const directChildren = childrenMap.get(rootTopic.id) ?? [];

  const renderTree = (parentId: number, depth: number, seen: Set<number>): React.ReactNode => {
    const items = childrenMap.get(parentId) ?? [];
    if (items.length === 0) return null;

    return items.map((node) => {
      if (seen.has(node.id)) return null;
      const nextSeen = new Set(seen);
      nextSeen.add(node.id);

      const kids = childrenMap.get(node.id) ?? [];
      const isMod = node.is_module || kids.length > 0;
      const isOpen = isMod && !collapsedIds.has(node.id);
      const isHovered = hoveredId === node.id;
      const totalInside = descendantCountMap.get(node.id) ?? 0;

      return (
        <div key={node.id} style={{ position: "relative" }}>
          {depth > 0 &&
            Array.from({ length: depth }).map((_, idx) => (
              <div
                key={idx}
                style={{
                  position: "absolute",
                  left: 16 + idx * 20,
                  top: 0,
                  bottom: 0,
                  width: 1,
                  backgroundColor: "rgba(180, 142, 173, 0.14)",
                  pointerEvents: "none",
                }}
              />
            ))}

          <div
            onClick={() => {
              if (isMod) {
                toggleCollapse(node.id);
              } else {
                onSelectTopic(node.id);
              }
            }}
            onMouseEnter={() => setHoveredId(node.id)}
            onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              height: 36,
              paddingLeft: 8 + depth * 20,
              paddingRight: 12,
              margin: "2px 0",
              borderRadius: 7,
              cursor: "pointer",
              backgroundColor: isHovered ? "#231c29" : "transparent",
              border: isHovered ? "1px solid #3f2b4e" : "1px solid transparent",
              transition: "background-color 110ms ease, border-color 110ms ease",
              userSelect: "none",
            }}
          >
            <span
              onClick={(e) => {
                if (isMod) {
                  e.stopPropagation();
                  toggleCollapse(node.id);
                }
              }}
              style={{
                width: 18,
                height: 18,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#8E8E93",
                borderRadius: 4,
                flexShrink: 0,
              }}
            >
              {isMod ? (
                isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />
              ) : (
                <span style={{ width: 6, height: 6, borderRadius: "50%", backgroundColor: "#3e3447" }} />
              )}
            </span>

            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                color: isMod ? "#B48EAD" : isHovered ? "#E2BFFF" : "#8E8E93",
                flexShrink: 0,
              }}
            >
              {isMod ? (
                isOpen ? <FolderOpen size={15} /> : <Folder size={15} />
              ) : (
                <FileText size={14} />
              )}
            </span>

            <span
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 13.5,
                fontWeight: isMod ? 600 : 400,
                color: isMod ? "#F2E9F5" : "#DCDCDC",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {node.name}
            </span>

            {isMod ? (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <span
                  style={{
                    fontSize: 11,
                    color: "#B48EAD",
                    backgroundColor: "#251c2c",
                    border: "1px solid #3a2946",
                    borderRadius: 999,
                    padding: "2px 8px",
                    flexShrink: 0,
                  }}
                >
                  {totalInside === 1 ? "1 item" : `${totalInside} items`}
                </span>
                <button
                  type="button"
                  title={`Open ${node.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectTopic(node.id);
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.backgroundColor = "#382546";
                    e.currentTarget.style.borderColor = "#7d5596";
                    e.currentTarget.style.color = "#ffffff";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.backgroundColor = "#241b2b";
                    e.currentTarget.style.borderColor = "#473156";
                    e.currentTarget.style.color = "#e2c8e0";
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    height: 22,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "1px solid #473156",
                    backgroundColor: "#241b2b",
                    color: "#e2c8e0",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                    transition: "background-color 110ms ease, border-color 110ms ease, color 110ms ease",
                  }}
                >
                  Open →
                </button>
              </div>
            ) : (
              <span
                style={{
                  fontSize: 11,
                  color: isHovered ? "#B48EAD" : "#666666",
                  flexShrink: 0,
                }}
              >
                {isHovered ? "Open →" : "Note"}
              </span>
            )}
          </div>

          {isMod && isOpen && renderTree(node.id, depth + 1, nextSeen)}
        </div>
      );
    });
  };

  return (
    <div style={{ width: "100%", marginTop: 10, userSelect: "none" }}>
      {/* Stats & Expand/Collapse bar aligned left with title */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          marginBottom: 14,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={statPillStyle}>
            {stats.subModules} {stats.subModules === 1 ? "Sub-module" : "Sub-modules"}
          </span>
          <span style={statPillStyle}>
            {stats.notes} {stats.notes === 1 ? "Note" : "Notes"}
          </span>
          <span style={{ fontSize: 11, color: "#666666", marginLeft: 4 }}>Read-only</span>
        </div>

        {stats.subModules > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="icon-hover-box"
              onClick={() => setCollapsedIds(new Set())}
              style={treeActionBtnStyle}
            >
              <FolderOpen size={13} />
              Expand All
            </button>
            <button
              type="button"
              className="icon-hover-box"
              onClick={collapseAllNested}
              style={treeActionBtnStyle}
            >
              <ChevronsDownUp size={13} />
              Collapse All
            </button>
          </div>
        )}
      </div>

      {/* Tree Container */}
      {directChildren.length === 0 ? (
        <div
          style={{
            backgroundColor: "#161618",
            border: "1px dashed #2e2636",
            borderRadius: 10,
            padding: "32px 20px",
            color: "#777777",
          }}
        >
          <div style={{ fontSize: 13.5, fontWeight: 600, color: "#cccccc", marginBottom: 4 }}>
            This module has no sub-modules or notes yet
          </div>
          <div style={{ fontSize: 12, color: "#777777" }}>
            Add notes or sub-modules from the Explorer sidebar on the left and they will appear here automatically.
          </div>
        </div>
      ) : (
        <div
          style={{
            backgroundColor: "#161618",
            border: "1px solid #26232a",
            borderRadius: 10,
            padding: "8px 8px",
          }}
        >
          {renderTree(rootTopic.id, 0, new Set([rootTopic.id]))}
        </div>
      )}
    </div>
  );
};

const statPillStyle: React.CSSProperties = {
  fontSize: 11.5,
  color: "#d4c3db",
  backgroundColor: "#1d1822",
  border: "1px solid #32263b",
  borderRadius: 6,
  padding: "3px 9px",
  fontWeight: 500,
};

const treeActionBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  height: 26,
  padding: "0 10px",
  borderRadius: 6,
  border: "1px solid #2e2636",
  backgroundColor: "#19171d",
  color: "#d4d4d4",
  fontSize: 11.5,
  fontWeight: 500,
  cursor: "pointer",
};
