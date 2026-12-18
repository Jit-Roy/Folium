import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ClipboardPaste,
  Copy,
  Edit3,
  FileInput,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Package,
  PanelLeftClose,
  Plus,
  Scissors,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type { TopicNode } from "../types";
import { ContextMenu, type ContextMenuEntry } from "./ContextMenu";

type ExplorerHistoryEntry =
  | {
      type: "move";
      moves: Array<{ id: number; fromParentId: number | null; toParentId: number | null }>;
    }
  | {
      type: "rename";
      id: number;
      oldName: string;
      newName: string;
    };

interface NotesSidebarProps {
  topics: TopicNode[];
  selectedTopicId: number | null;
  onSelectTopic: (topicId: number) => void;
  onTreeChanged: (deletedIds?: number[]) => Promise<void>;
  onFlushBeforeExport?: () => Promise<void>;
  onOpenSettings: () => void;
  onCollapseSidebar: () => void;
  scopedRootId: number | null;
  onChangeScopedRootId: (id: number | null) => void;
  initialAppState: Record<string, string>;
  onPersistState: (patch: Record<string, string>) => void;
}

export const NotesSidebar: React.FC<NotesSidebarProps> = React.memo(({
  topics,
  selectedTopicId,
  onSelectTopic,
  onTreeChanged,
  onFlushBeforeExport,
  onOpenSettings,
  onCollapseSidebar,
  scopedRootId,
  onChangeScopedRootId,
  initialAppState,
  onPersistState,
}) => {
  const [search, setSearch] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [filesSectionCollapsed, setFilesSectionCollapsed] = useState(
    () => initialAppState["explorer_files_collapsed"] === "true",
  );
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => {
    try {
      const parsed = JSON.parse(initialAppState["notes_tree_expanded_ids"] || "[]");
      return Array.isArray(parsed) ? new Set<number>(parsed.map(Number)) : new Set<number>();
    } catch {
      return new Set<number>();
    }
  });
  const [collapsedAll, setCollapsedAll] = useState(
    () => initialAppState["notes_tree_collapsed_all"] === "true",
  );

  const [creatingParentId, setCreatingParentId] = useState<number | null | undefined>(undefined);
  const [creatingAsModule, setCreatingAsModule] = useState(false);
  const [newName, setNewName] = useState("");
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [scopedBarHovered, setScopedBarHovered] = useState(false);
  const [activeAddMenuId, setActiveAddMenuId] = useState<number | null>(null);
  const [draggedIds, setDraggedIds] = useState<number[]>([]);
  const [cutTopicIds, setCutTopicIds] = useState<number[]>([]);
  const [multiSelectedIds, setMultiSelectedIds] = useState<number[]>([]);
  const [treeFocus, setTreeFocus] = useState<{ kind: "node"; id: number } | { kind: "root" } | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; items: ContextMenuEntry[] } | null>(
    null,
  );

  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const treeContainerRef = useRef<HTMLDivElement | null>(null);
  const selectionAnchorIdRef = useRef<number | null>(null);
  const renameCommittedRef = useRef(false);
  const undoStackRef = useRef<ExplorerHistoryEntry[]>([]);
  const redoStackRef = useRef<ExplorerHistoryEntry[]>([]);
  const historyBusyRef = useRef(false);

  useEffect(() => {
    onPersistState({
      explorer_files_collapsed: String(filesSectionCollapsed),
      notes_tree_expanded_ids: JSON.stringify(Array.from(expandedIds)),
      notes_tree_collapsed_all: String(collapsedAll),
    });
  }, [
    filesSectionCollapsed,
    expandedIds,
    collapsedAll,
    onPersistState,
  ]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDropdownOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [dropdownOpen]);

  const childrenMap = useMemo(() => {
    const map = new Map<number | null, TopicNode[]>();
    for (const t of topics) {
      const p = t.parent_id ?? null;
      const arr = map.get(p) ?? [];
      arr.push(t);
      map.set(p, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => {
        const aIsFolder = a.is_module || (map.get(a.id)?.length ?? 0) > 0;
        const bIsFolder = b.is_module || (map.get(b.id)?.length ?? 0) > 0;
        if (aIsFolder !== bIsFolder) return aIsFolder ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
      });
    }
    return map;
  }, [topics]);

  const topicsById = useMemo(() => {
    const m = new Map<number, TopicNode>();
    for (const t of topics) m.set(t.id, t);
    return m;
  }, [topics]);

  // Clear scopedRootId / cutTopicIds / multiSelectedIds / treeFocus if topics were deleted
  useEffect(() => {
    if (scopedRootId !== null && topics.length > 0 && !topicsById.has(scopedRootId)) {
      onChangeScopedRootId(null);
    }
    setCutTopicIds((prev) => {
      const next = prev.filter((id) => topicsById.has(id));
      return next.length === prev.length ? prev : next;
    });
    setMultiSelectedIds((prev) => {
      const next = prev.filter((id) => topicsById.has(id));
      return next.length === prev.length ? prev : next;
    });
    if (treeFocus?.kind === "node" && topics.length > 0 && !topicsById.has(treeFocus.id)) {
      setTreeFocus(null);
    }
  }, [scopedRootId, onChangeScopedRootId, treeFocus, topics.length, topicsById]);

  useEffect(() => {
    if (selectedTopicId !== null) {
      setTreeFocus({ kind: "node", id: selectedTopicId });
      setMultiSelectedIds([selectedTopicId]);
      selectionAnchorIdRef.current = selectedTopicId;
    } else {
      setMultiSelectedIds([]);
    }
  }, [selectedTopicId]);

  const isModule = (node: TopicNode): boolean => {
    return node.is_module || (childrenMap.get(node.id)?.length ?? 0) > 0;
  };

  const buildRelativePath = (nodeId: number): string => {
    const parts: string[] = [];
    const seen = new Set<number>();
    let cur: number | null = nodeId;
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const t = topicsById.get(cur);
      if (!t) break;
      parts.unshift(t.name);
      cur = t.parent_id ?? null;
    }
    return parts.join("/");
  };

  const copyRelativePath = (nodeId: number) => {
    const relPath = buildRelativePath(nodeId);
    if (!relPath) return;
    navigator.clipboard?.writeText(relPath).catch(() => {});
  };

  // Items eligible for the top dropdown: all Modules recursively (top-level & nested)
  const moduleDropdownEntries = useMemo(() => {
    const out: Array<{ node: TopicNode; depth: number }> = [];
    const seen = new Set<number>();
    const walk = (parentId: number | null, depth: number) => {
      const children = childrenMap.get(parentId) ?? [];
      for (const child of children) {
        if (seen.has(child.id)) continue;
        if (child.is_module || (childrenMap.get(child.id)?.length ?? 0) > 0) {
          seen.add(child.id);
          out.push({ node: child, depth });
          walk(child.id, depth + 1);
        }
      }
    };
    walk(null, 0);
    return out;
  }, [childrenMap]);

  const scopedRootTopic = scopedRootId !== null ? topicsById.get(scopedRootId) ?? null : null;
  const effectiveRootParentId: number | null = scopedRootTopic ? scopedRootTopic.id : null;

  const visibleIds = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matched = new Set<number>();

    const checkNode = (node: TopicNode): boolean => {
      const kids = childrenMap.get(node.id) ?? [];
      let childMatch = false;
      for (const k of kids) {
        if (checkNode(k)) childMatch = true;
      }
      const nameMatch = !q || node.name.toLowerCase().includes(q);
      const ok = nameMatch || childMatch;
      if (ok) matched.add(node.id);
      return ok;
    };

    for (const root of childrenMap.get(effectiveRootParentId) ?? []) {
      checkNode(root);
    }
    return matched;
  }, [childrenMap, effectiveRootParentId, search]);

  const isExpanded = (id: number) => {
    if (search.trim()) return true;
    if (collapsedAll) return expandedIds.has(id);
    return !expandedIds.has(-id);
  };

  const visibleTreeOrder = useMemo(() => {
    const order: number[] = [];
    const walk = (parentId: number | null) => {
      const list = (childrenMap.get(parentId) ?? []).filter((t) => visibleIds.has(t.id));
      for (const node of list) {
        order.push(node.id);
        const nodeExpanded = search.trim()
          ? true
          : collapsedAll
            ? expandedIds.has(node.id)
            : !expandedIds.has(-node.id);
        if (nodeExpanded) {
          walk(node.id);
        }
      }
    };
    walk(effectiveRootParentId);
    return order;
  }, [childrenMap, visibleIds, effectiveRootParentId, search, collapsedAll, expandedIds]);

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (collapsedAll) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      } else {
        if (next.has(-id)) next.delete(-id);
        else next.add(-id);
      }
      return next;
    });
  };

  const handleCollapseAll = () => {
    setCollapsedAll(true);
    setExpandedIds(new Set());
  };

  const startCreate = (parentId: number | null, asModule: boolean) => {
    setFilesSectionCollapsed(false);
    setCreatingAsModule(asModule);
    setCreatingParentId(parentId);
    setNewName("");
    if (parentId !== null && !isExpanded(parentId)) {
      toggleExpand(parentId);
    }
  };

  const submitCreate = async () => {
    const trimmed = newName.trim();
    const pId = creatingParentId === undefined ? effectiveRootParentId : creatingParentId;
    const asMod = creatingAsModule;
    setCreatingParentId(undefined);
    setCreatingAsModule(false);
    setNewName("");
    if (!trimmed) return;
    try {
      setErrorMsg(null);
      const newId = await api.createTopic(trimmed, pId, asMod);
      if (pId !== null && collapsedAll) {
        setExpandedIds((prev) => new Set(prev).add(pId));
      }
      await onTreeChanged();
      onSelectTopic(newId);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const startRename = (id: number, currentName: string) => {
    renameCommittedRef.current = false;
    setRenamingId(id);
    setRenameText(currentName);
  };

  const submitRename = async (id: number, restoreFocus = false) => {
    if (renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    const trimmed = renameText.trim();
    const prevName = topicsById.get(id)?.name ?? "";
    setRenamingId(null);
    if (restoreFocus) focusTree();
    if (!trimmed || trimmed === prevName) return;
    try {
      setErrorMsg(null);
      await api.renameTopic(id, trimmed);
      undoStackRef.current = [
        ...undoStackRef.current.slice(-49),
        { type: "rename", id, oldName: prevName, newName: trimmed },
      ];
      redoStackRef.current = [];
      await onTreeChanged();
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleDelete = async (id: number) => {
    setConfirmDeleteId(null);
    const deleted = await api.deleteTopic(id);
    if (scopedRootId !== null && deleted.includes(scopedRootId)) {
      onChangeScopedRootId(null);
    }
    setCutTopicIds((prev) => prev.filter((cid) => !deleted.includes(cid)));
    setMultiSelectedIds((prev) => prev.filter((sid) => !deleted.includes(sid)));
    await onTreeChanged(deleted);
  };

  const handleDeleteMany = async (ids: number[]) => {
    const targets = pruneNestedIds(ids);
    if (targets.length === 0) return;
    setConfirmDeleteId(null);
    const allDeleted = new Set<number>();
    for (const id of targets) {
      if (allDeleted.has(id)) continue;
      const deleted = await api.deleteTopic(id);
      for (const d of deleted) allDeleted.add(d);
    }
    if (scopedRootId !== null && allDeleted.has(scopedRootId)) {
      onChangeScopedRootId(null);
    }
    setCutTopicIds((prev) => prev.filter((cid) => !allDeleted.has(cid)));
    setMultiSelectedIds((prev) => prev.filter((sid) => !allDeleted.has(sid)));
    await onTreeChanged(Array.from(allDeleted));
  };

  const focusTree = () => {
    window.requestAnimationFrame(() => {
      treeContainerRef.current?.focus({ preventScroll: true });
    });
  };

  const pruneNestedIds = (ids: number[]): number[] => {
    const idSet = new Set(ids.filter((id) => topicsById.has(id)));
    return Array.from(idSet).filter((id) => {
      let cur = topicsById.get(id)?.parent_id ?? null;
      const seen = new Set<number>();
      while (cur !== null && !seen.has(cur)) {
        if (idSet.has(cur)) return false;
        seen.add(cur);
        cur = topicsById.get(cur)?.parent_id ?? null;
      }
      return true;
    });
  };

  const isInvalidMoveTarget = (sourceId: number, targetParentId: number | null): boolean => {
    if (targetParentId === null) return false;
    if (sourceId === targetParentId) return true;
    const seen = new Set<number>();
    let cur: number | null = targetParentId;
    while (cur !== null && !seen.has(cur)) {
      if (cur === sourceId) return true;
      seen.add(cur);
      cur = topicsById.get(cur)?.parent_id ?? null;
    }
    return false;
  };

  const canPasteIdsInto = (sourceIds: number[], targetParentId: number | null): boolean => {
    if (sourceIds.length === 0) return false;
    return sourceIds.every((id) => !isInvalidMoveTarget(id, targetParentId));
  };

  const getPasteTargetParentId = (targetNodeId: number | null): number | null => {
    if (targetNodeId === null) return effectiveRootParentId;
    const targetNode = topicsById.get(targetNodeId);
    if (!targetNode) return effectiveRootParentId;
    return isModule(targetNode) ? targetNode.id : (targetNode.parent_id ?? null);
  };

  const moveTopicsToParent = async (
    sourceIds: number[],
    targetParentId: number | null,
    expandTarget = false,
    recordHistory = true,
  ) => {
    const validIds = pruneNestedIds(sourceIds);
    const toMove = validIds.filter(
      (id) => (topicsById.get(id)?.parent_id ?? null) !== targetParentId,
    );
    const moves = toMove.map((id) => ({
      id,
      fromParentId: topicsById.get(id)?.parent_id ?? null,
      toParentId: targetParentId,
    }));
    for (const id of toMove) {
      await api.moveTopic(id, targetParentId);
    }
    if (targetParentId !== null && expandTarget) {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        if (collapsedAll) next.add(targetParentId);
        else next.delete(-targetParentId);
        return next;
      });
    }
    if (toMove.length > 0) {
      if (recordHistory) {
        undoStackRef.current = [
          ...undoStackRef.current.slice(-49),
          { type: "move", moves },
        ];
        redoStackRef.current = [];
      }
      await onTreeChanged();
    }
  };

  const applyHistoryEntry = async (
    entry: ExplorerHistoryEntry,
    direction: "undo" | "redo",
  ): Promise<boolean> => {
    if (entry.type === "rename") {
      if (!topicsById.has(entry.id)) {
        setErrorMsg("Cannot undo/redo rename: item was deleted.");
        return false;
      }
      const targetName = direction === "undo" ? entry.oldName : entry.newName;
      await api.renameTopic(entry.id, targetName);
      await onTreeChanged();
      setMultiSelectedIds([entry.id]);
      setTreeFocus({ kind: "node", id: entry.id });
      return true;
    }

    const activeMoves = entry.moves.filter((m) => topicsById.has(m.id));
    if (activeMoves.length === 0) {
      setErrorMsg("Cannot undo/redo move: items were deleted.");
      return false;
    }
    const parentsToExpand = new Set<number>();
    for (const m of activeMoves) {
      const destRaw = direction === "undo" ? m.fromParentId : m.toParentId;
      const dest =
        destRaw !== null && topicsById.has(destRaw) && !isInvalidMoveTarget(m.id, destRaw)
          ? destRaw
          : null;
      await api.moveTopic(m.id, dest);
      if (dest !== null) parentsToExpand.add(dest);
    }
    if (parentsToExpand.size > 0) {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        for (const pid of parentsToExpand) {
          if (collapsedAll) next.add(pid);
          else next.delete(-pid);
        }
        return next;
      });
    }
    await onTreeChanged();
    const movedIds = activeMoves.map((m) => m.id);
    setMultiSelectedIds(movedIds);
    setTreeFocus({ kind: "node", id: movedIds[0] });
    return true;
  };

  const handleExplorerUndo = async () => {
    if (historyBusyRef.current || undoStackRef.current.length === 0) return;
    const entry = undoStackRef.current.pop()!;
    historyBusyRef.current = true;
    try {
      setErrorMsg(null);
      const ok = await applyHistoryEntry(entry, "undo");
      if (ok) {
        redoStackRef.current = [...redoStackRef.current.slice(-49), entry];
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      historyBusyRef.current = false;
      focusTree();
    }
  };

  const handleExplorerRedo = async () => {
    if (historyBusyRef.current || redoStackRef.current.length === 0) return;
    const entry = redoStackRef.current.pop()!;
    historyBusyRef.current = true;
    try {
      setErrorMsg(null);
      const ok = await applyHistoryEntry(entry, "redo");
      if (ok) {
        undoStackRef.current = [...undoStackRef.current.slice(-49), entry];
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      historyBusyRef.current = false;
      focusTree();
    }
  };

  const handleDropOn = async (targetParentId: number | null) => {
    if (draggedIds.length === 0) return;
    const movingIds = pruneNestedIds(draggedIds);
    if (!canPasteIdsInto(movingIds, targetParentId)) {
      setDraggedIds([]);
      return;
    }
    try {
      setErrorMsg(null);
      await moveTopicsToParent(movingIds, targetParentId, true);
      const movingSet = new Set(movingIds);
      setCutTopicIds((prev) => prev.filter((id) => !movingSet.has(id)));
      setDraggedIds([]);
    } catch (e) {
      setErrorMsg(String(e));
      setDraggedIds([]);
    }
  };

  const handleCutNodes = (ids: number[], focusId?: number) => {
    const pruned = pruneNestedIds(ids);
    if (pruned.length === 0) return;
    setErrorMsg(null);
    setCutTopicIds(pruned);
    const fId = focusId ?? pruned[0];
    setTreeFocus({ kind: "node", id: fId });
    focusTree();
  };

  const handlePasteInto = async (targetParentId: number | null) => {
    const validIds = pruneNestedIds(cutTopicIds);
    if (validIds.length === 0) {
      setCutTopicIds([]);
      return;
    }
    if (!canPasteIdsInto(validIds, targetParentId)) {
      setErrorMsg("Cannot move a module into itself or its own sub-module.");
      return;
    }
    const toMove = validIds.filter(
      (id) => (topicsById.get(id)?.parent_id ?? null) !== targetParentId,
    );
    if (toMove.length === 0) {
      setCutTopicIds([]);
      return;
    }
    try {
      setErrorMsg(null);
      await moveTopicsToParent(validIds, targetParentId, true);
      setCutTopicIds([]);
      focusTree();
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (renamingId !== null || creatingParentId !== undefined) return;

    if (e.key === "Escape") {
      if (cutTopicIds.length > 0) {
        e.preventDefault();
        setCutTopicIds([]);
        return;
      }
      if (multiSelectedIds.length > 1) {
        e.preventDefault();
        setMultiSelectedIds(selectedTopicId !== null ? [selectedTopicId] : []);
        return;
      }
    }

    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();

    if (key === "z" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      void handleExplorerUndo();
      return;
    }
    if ((key === "y" && !e.shiftKey) || (key === "z" && e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      void handleExplorerRedo();
      return;
    }

    if (e.shiftKey) return;

    if (key === "x") {
      const rawIds =
        multiSelectedIds.length > 0
          ? multiSelectedIds
          : treeFocus?.kind === "node"
            ? [treeFocus.id]
            : treeFocus?.kind === "root"
              ? []
              : selectedTopicId !== null
                ? [selectedTopicId]
                : [];
      const cutIds = pruneNestedIds(rawIds);
      if (cutIds.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        setErrorMsg(null);
        setCutTopicIds(cutIds);
      }
    } else if (key === "v") {
      if (cutTopicIds.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const targetParentId =
        treeFocus?.kind === "root"
          ? effectiveRootParentId
          : treeFocus?.kind === "node"
            ? getPasteTargetParentId(treeFocus.id)
            : selectedTopicId !== null
              ? getPasteTargetParentId(selectedTopicId)
              : effectiveRootParentId;
      void handlePasteInto(targetParentId);
    }
  };

  const handleImportFolium = async (parentId: number | null) => {
    const srcPath = await api.pickFoliumFile();
    if (!srcPath) return;
    try {
      const imported = await api.importFoliumPackage(srcPath, parentId);
      const addedModules = imported.imported_module_ids ?? [];
      if (parentId !== null || addedModules.includes(imported.id)) {
        setExpandedIds((prev) => {
          const next = new Set(prev);
          const expandId = (id: number) => {
            if (collapsedAll) next.add(id);
            else next.delete(-id);
          };
          if (parentId !== null) expandId(parentId);
          if (addedModules.includes(imported.id)) expandId(imported.id);
          return next;
        });
      }
      await onTreeChanged();
      onSelectTopic(imported.id);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleExportFolium = async (node: TopicNode, asModule: boolean) => {
    const safeName = node.name.replace(/[<>:"/\\|?*]/g, "_") || "folium_export";
    const dest = await api.pickSavePath(
      `${safeName}.folium`,
      asModule ? "Folium Module Package" : "Folium Note Package",
      ["folium"],
    );
    if (!dest) return;
    try {
      setErrorMsg(null);
      await onFlushBeforeExport?.();
      if (asModule) {
        await api.exportFoliumModule(node.id, dest);
      } else {
        await api.exportFoliumPackage(node.id, dest);
      }
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const openAddMenuForModule = (moduleId: number, buttonEl: HTMLElement) => {
    if (activeAddMenuId === moduleId && ctxMenu) {
      setCtxMenu(null);
      setActiveAddMenuId(null);
      return;
    }
    const rect = buttonEl.getBoundingClientRect();
    setActiveAddMenuId(moduleId);
    setCtxMenu({
      x: rect.left,
      y: rect.bottom + 4,
      items: [
        {
          key: "add-note",
          label: "New Note",
          icon: <FilePlus size={13} />,
          onClick: () => startCreate(moduleId, false),
        },
        {
          key: "add-submodule",
          label: "New Sub-Module",
          icon: <FolderPlus size={13} />,
          onClick: () => startCreate(moduleId, true),
        },
      ],
    });
  };

  const renderNodeActionButtons = (
    node: TopicNode,
    isMod: boolean,
    confirming: boolean,
  ) => (
    <div
      style={{ display: "flex", alignItems: "center", gap: 2, marginLeft: 4, flexShrink: 0 }}
      onClick={(e) => e.stopPropagation()}
    >
      {confirming ? (
        <>
          <button
            className="sidebar-action-btn"
            title="Confirm Delete"
            onClick={() => handleDelete(node.id)}
            style={{ background: "#5a2a2a" }}
          >
            <Check size={14} color="#ff8080" />
          </button>
          <button
            className="sidebar-action-btn"
            title="Cancel"
            onClick={() => setConfirmDeleteId(null)}
          >
            <X size={14} />
          </button>
        </>
      ) : (
        <>
          <button
            className="sidebar-action-btn"
            title="Rename"
            onClick={() => startRename(node.id, node.name)}
          >
            <Edit3 size={14} />
          </button>
          {isMod && (
            <button
              className="sidebar-action-btn"
              title="Add Note or Sub-Module"
              style={
                activeAddMenuId === node.id
                  ? { backgroundColor: "#2d2036", color: "#e2bfff" }
                  : undefined
              }
              onClick={(e) => openAddMenuForModule(node.id, e.currentTarget)}
            >
              <Plus size={15} />
            </button>
          )}
          <button
            className="sidebar-action-btn sidebar-action-btn--danger"
            title="Delete"
            onClick={() => setConfirmDeleteId(node.id)}
          >
            <Trash2 size={14} />
          </button>
        </>
      )}
    </div>
  );

  const renderNodes = (parentId: number | null, depth: number): React.ReactNode => {
    const list = (childrenMap.get(parentId) ?? []).filter((t) => visibleIds.has(t.id));
    return (
      <>
        {list.map((node) => {
          const kids = (childrenMap.get(node.id) ?? []).filter((k) => visibleIds.has(k.id));
          const nodeIsModule = isModule(node);
          const hasExpandable = nodeIsModule || kids.length > 0 || creatingParentId === node.id;
          const open = isExpanded(node.id);
          const selected =
            multiSelectedIds.length > 0
              ? multiSelectedIds.includes(node.id)
              : selectedTopicId === node.id;
          const hovered = hoveredId === node.id;
          const confirming = confirmDeleteId === node.id;
          const isCut = cutTopicIds.includes(node.id);
          const pasteTargetForNode = getPasteTargetParentId(node.id);
          const canPasteHere = canPasteIdsInto(cutTopicIds, pasteTargetForNode);

          return (
            <div key={node.id} style={{ position: "relative" }}>
              {/* VS Code vertical indent guide lines */}
              {depth > 0 &&
                Array.from({ length: depth }).map((_, idx) => (
                  <div
                    key={idx}
                    style={{
                      position: "absolute",
                      left: 16 + idx * 14,
                      top: 0,
                      bottom: 0,
                      width: 1,
                      backgroundColor: "rgba(255,255,255,0.06)",
                      pointerEvents: "none",
                    }}
                  />
                ))}

              <div
                draggable={renamingId !== node.id}
                onDragStart={(e) => {
                  e.stopPropagation();
                  const ids =
                    multiSelectedIds.includes(node.id) && multiSelectedIds.length > 1
                      ? pruneNestedIds(multiSelectedIds)
                      : [node.id];
                  setDraggedIds(ids);
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleDropOn(pasteTargetForNode);
                }}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
                onClick={(e) => {
                  setTreeFocus({ kind: "node", id: node.id });
                  treeContainerRef.current?.focus({ preventScroll: true });

                  if (e.ctrlKey || e.metaKey) {
                    e.stopPropagation();
                    setMultiSelectedIds((prev) => {
                      const base =
                        prev.length > 0
                          ? prev
                          : selectedTopicId !== null && topicsById.has(selectedTopicId)
                            ? [selectedTopicId]
                            : [];
                      if (base.includes(node.id)) {
                        return base.filter((id) => id !== node.id);
                      }
                      return [...base, node.id];
                    });
                    selectionAnchorIdRef.current = node.id;
                    return;
                  }

                  if (e.shiftKey) {
                    e.stopPropagation();
                    const anchor = selectionAnchorIdRef.current ?? selectedTopicId ?? node.id;
                    const startIdx = visibleTreeOrder.indexOf(anchor);
                    const endIdx = visibleTreeOrder.indexOf(node.id);
                    if (startIdx >= 0 && endIdx >= 0) {
                      const lo = Math.min(startIdx, endIdx);
                      const hi = Math.max(startIdx, endIdx);
                      setMultiSelectedIds(visibleTreeOrder.slice(lo, hi + 1));
                    } else {
                      setMultiSelectedIds([node.id]);
                    }
                    return;
                  }

                  setMultiSelectedIds([node.id]);
                  selectionAnchorIdRef.current = node.id;
                  if (nodeIsModule && selectedTopicId === node.id && multiSelectedIds.length <= 1) {
                    toggleExpand(node.id);
                  }
                  onSelectTopic(node.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setActiveAddMenuId(null);
                  const inMulti =
                    multiSelectedIds.length > 1 && multiSelectedIds.includes(node.id);
                  const effectiveTargets = inMulti ? pruneNestedIds(multiSelectedIds) : [node.id];
                  if (!inMulti) {
                    setMultiSelectedIds([node.id]);
                    selectionAnchorIdRef.current = node.id;
                  }
                  const multiCount = effectiveTargets.length;
                  const items: ContextMenuEntry[] = [
                    {
                      key: "open",
                      label: nodeIsModule ? "Open Module" : "Open Note",
                      icon: nodeIsModule ? <FolderOpen size={13} /> : <FileText size={13} />,
                      onClick: () => onSelectTopic(node.id),
                    },
                  ];
                  if (nodeIsModule) {
                    items.push(
                      {
                        key: "new-subnote",
                        label: "New Note Inside",
                        icon: <FilePlus size={13} />,
                        onClick: () => startCreate(node.id, false),
                      },
                      {
                        key: "new-submodule",
                        label: "New Sub-Module",
                        icon: <FolderPlus size={13} />,
                        onClick: () => startCreate(node.id, true),
                      },
                      {
                        key: "import-folium-in",
                        label: "Import Note / Import Module",
                        icon: <FileInput size={13} />,
                        onClick: () => handleImportFolium(node.id),
                      },
                    );
                  }
                  items.push({
                    key: "export-folium",
                    label: nodeIsModule ? "Export Module" : "Export Note",
                    icon: <Package size={13} />,
                    onClick: () => handleExportFolium(node, nodeIsModule),
                  });
                  if (nodeIsModule) {
                    items.push({
                      key: "zoom",
                      label: scopedRootId === node.id ? "Show All Notes" : "Open Module View",
                      icon: <FolderOpen size={13} />,
                      onClick: () => {
                        onChangeScopedRootId(scopedRootId === node.id ? null : node.id);
                      },
                    });
                  }
                  items.push(
                    {
                      key: "copy-path",
                      label: "Copy Path",
                      icon: <Copy size={13} />,
                      onClick: () => copyRelativePath(node.id),
                    },
                    {
                      key: "rename",
                      label: "Rename",
                      icon: <Edit3 size={13} />,
                      onClick: () => startRename(node.id, node.name),
                    },
                    { type: "divider", key: "d-clip" },
                    {
                      key: "cut",
                      label: multiCount > 1 ? `Cut (${multiCount} items)` : "Cut",
                      icon: <Scissors size={13} />,
                      shortcut: "Ctrl+X",
                      onClick: () => handleCutNodes(effectiveTargets, node.id),
                    },
                    {
                      key: "paste",
                      label:
                        cutTopicIds.length > 1
                          ? `Paste (${cutTopicIds.length} items)`
                          : "Paste",
                      icon: <ClipboardPaste size={13} />,
                      shortcut: "Ctrl+V",
                      disabled: !canPasteHere,
                      onClick: () => {
                        void handlePasteInto(pasteTargetForNode);
                        focusTree();
                      },
                    },
                    { type: "divider", key: "d2" },
                    {
                      key: "delete",
                      label: multiCount > 1 ? `Delete (${multiCount} items)` : "Delete",
                      icon: <Trash2 size={13} />,
                      danger: true,
                      onClick: () => {
                        if (multiCount > 1) {
                          void handleDeleteMany(effectiveTargets);
                        } else {
                          setConfirmDeleteId(node.id);
                        }
                      },
                    },
                  );
                  setCtxMenu({ x: e.clientX, y: e.clientY, items });
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  height: 28,
                  paddingLeft: 8 + depth * 14,
                  paddingRight: 8,
                  margin: "1px 8px",
                  borderRadius: 6,
                  cursor: "pointer",
                  backgroundColor: selected
                    ? "#2D2036"
                    : hovered || activeAddMenuId === node.id
                      ? "#212121"
                      : "transparent",
                  border: isCut
                    ? "1px dashed #7D5B8C"
                    : selected
                      ? "1px solid #4A315A"
                      : "1px solid transparent",
                  color: selected ? "#FFFFFF" : "#D4D4D4",
                  opacity: isCut ? 0.5 : 1,
                  userSelect: "none",
                }}
              >
                <span
                  onClick={(e) => {
                    if (hasExpandable) {
                      e.stopPropagation();
                      setTreeFocus({ kind: "node", id: node.id });
                      treeContainerRef.current?.focus({ preventScroll: true });
                      toggleExpand(node.id);
                    }
                  }}
                  style={{
                    width: 15,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "#777777",
                    flexShrink: 0,
                  }}
                >
                  {hasExpandable ? (
                    open ? <ChevronDown size={13} /> : <ChevronRight size={13} />
                  ) : null}
                </span>

                <span
                  style={{
                    width: 18,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    marginRight: 5,
                    color: nodeIsModule ? "#B48EAD" : selected ? "#E2BFFF" : "#8E8E93",
                    flexShrink: 0,
                  }}
                >
                  {nodeIsModule ? (
                    open ? <FolderOpen size={14} /> : <Folder size={14} />
                  ) : (
                    <FileText size={13.5} />
                  )}
                </span>

                {renamingId === node.id ? (
                  <input
                    autoFocus
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void submitRename(node.id, true);
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        renameCommittedRef.current = true;
                        setRenamingId(null);
                        focusTree();
                      }
                    }}
                    onBlur={() => void submitRename(node.id, false)}
                    style={inlineInputStyle}
                  />
                ) : (
                  <span
                    style={{
                      flex: 1,
                      fontSize: 12.5,
                      fontWeight: nodeIsModule ? 600 : selected ? 500 : 400,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {node.name}
                  </span>
                )}

                {(hovered || confirming || activeAddMenuId === node.id) &&
                  renamingId !== node.id &&
                  renderNodeActionButtons(node, nodeIsModule, confirming)}
              </div>

              {open && (
                <div>
                  {renderNodes(node.id, depth + 1)}
                  {creatingParentId === node.id && (
                    <div
                      style={{
                        paddingLeft: 28 + (depth + 1) * 14,
                        paddingRight: 12,
                        margin: "3px 0",
                      }}
                    >
                      <input
                        autoFocus
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") submitCreate();
                          if (e.key === "Escape") setCreatingParentId(undefined);
                        }}
                        onBlur={submitCreate}
                        placeholder={creatingAsModule ? "Module name..." : "Note name..."}
                        style={inlineInputStyle}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {parentId === effectiveRootParentId && creatingParentId === effectiveRootParentId && (
          <div style={{ padding: "4px 12px 4px 28px" }}>
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitCreate();
                if (e.key === "Escape") setCreatingParentId(undefined);
              }}
              onBlur={submitCreate}
              placeholder={creatingAsModule ? "New module name..." : "New note name..."}
              style={inlineInputStyle}
            />
          </div>
        )}
      </>
    );
  };

  return (
    <div
      tabIndex={-1}
      onKeyDown={handleTreeKeyDown}
      style={{
        width: "100%",
        flex: 1,
        minWidth: 0,
        height: "100%",
        backgroundColor: "#181818",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        outline: "none",
      }}
    >
      {/* Top Workspace / Module Dropdown Header + Collapse Sidebar Button */}
      <div
        ref={dropdownRef}
        style={{
          padding: "14px 12px 10px 14px",
          borderBottom: "1px solid rgba(255,255,255,0.06)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          position: "relative",
          flexShrink: 0,
        }}
      >
        <button
          className={`icon-hover-btn ${dropdownOpen ? "icon-hover-btn--active" : ""}`}
          type="button"
          onClick={() => setDropdownOpen((o) => !o)}
          style={{
            maxWidth: "calc(100% - 34px)",
            minWidth: 0,
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 8px",
            borderRadius: 6,
            border: "none",
            backgroundColor: dropdownOpen ? "#2d2036" : "transparent",
            color: dropdownOpen ? "#e2bfff" : "#FFFFFF",
            fontSize: 14,
            fontWeight: 700,
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {scopedRootTopic ? scopedRootTopic.name : "All Notes"}
          </span>
          <ChevronDown
            size={14}
            style={{
              color: "#8E8E93",
              flexShrink: 0,
              transform: dropdownOpen ? "rotate(180deg)" : "none",
              transition: "transform 120ms ease",
            }}
          />
        </button>

        <button
          className="icon-hover-btn"
          type="button"
          title="Collapse Explorer Sidebar (Ctrl+B)"
          onClick={onCollapseSidebar}
          style={{
            width: 26,
            height: 26,
            border: "none",
            background: "transparent",
            color: "#8E8E93",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <PanelLeftClose size={15} />
        </button>

        {dropdownOpen && (
          <div
            style={{
              position: "absolute",
              top: "calc(100% - 2px)",
              left: 12,
              right: 12,
              zIndex: 110,
              backgroundColor: "#1B1B1B",
              border: "1px solid #303030",
              borderRadius: 8,
              padding: 5,
              boxShadow: "0 14px 36px rgba(0, 0, 0, 0.72)",
              maxHeight: 320,
              overflowY: "auto",
            }}
          >
            <button
              type="button"
              className={`icon-hover-btn${scopedRootId === null ? " icon-hover-btn--active" : ""}`}
              onClick={() => {
                onChangeScopedRootId(null);
                setDropdownOpen(false);
              }}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "7px 10px",
                borderRadius: 5,
                border: "none",
                backgroundColor: scopedRootId === null ? "#2D2036" : "transparent",
                color: scopedRootId === null ? "#FFFFFF" : "#D4D4D4",
                fontSize: 12.5,
                fontWeight: scopedRootId === null ? 600 : 400,
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <span style={{ flex: 1 }}>All Notes</span>
              {scopedRootId === null && <Check size={13} style={{ color: "#B48EAD" }} />}
            </button>

            <div
              style={{
                height: 1,
                backgroundColor: "#2A2A2A",
                margin: "5px 6px",
              }}
            />

            <div
              style={{
                padding: "3px 10px 4px 10px",
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: 0.8,
                color: "#777777",
              }}
            >
              MODULES
            </div>

            {moduleDropdownEntries.length === 0 ? (
              <div style={{ padding: "6px 10px", fontSize: 11.5, color: "#666666" }}>
                Create a module (+Folder) to scope into it cleanly.
              </div>
            ) : (
              moduleDropdownEntries.map(({ node: folder, depth }) => {
                const active = scopedRootId === folder.id;
                return (
                  <button
                    key={folder.id}
                    type="button"
                    className={`icon-hover-btn${active ? " icon-hover-btn--active" : ""}`}
                    onClick={() => {
                      onChangeScopedRootId(folder.id);
                      setDropdownOpen(false);
                    }}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      gap: 7,
                      padding: `6px 10px 6px ${10 + Math.min(depth, 5) * 14}px`,
                      borderRadius: 5,
                      border: "none",
                      backgroundColor: active ? "#2D2036" : "transparent",
                      color: active ? "#FFFFFF" : "#D4D4D4",
                      fontSize: 12.5,
                      fontWeight: active ? 600 : 400,
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    <Folder size={13} style={{ color: "#B48EAD", flexShrink: 0 }} />
                    <span
                      style={{
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {folder.name}
                    </span>
                    {active && <Check size={13} style={{ color: "#B48EAD" }} />}
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Search + New Note / New Module Row */}
      <div
        style={{
          padding: "10px 12px 8px 12px",
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            flex: 1,
            minWidth: 0,
            height: 28,
            backgroundColor: "#141414",
            border: "1px solid #2A2A2A",
            borderRadius: 6,
            display: "flex",
            alignItems: "center",
            padding: "0 8px",
            gap: 6,
          }}
        >
          <Search size={13} color="#8E8E93" style={{ flexShrink: 0 }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={scopedRootTopic ? `Search in ${scopedRootTopic.name}...` : "Search notes..."}
            style={{
              flex: 1,
              minWidth: 0,
              background: "transparent",
              border: "none",
              color: "#FFFFFF",
              fontSize: 11.5,
            }}
          />
          {search && (
            <button
              className="icon-hover-btn"
              onClick={() => setSearch("")}
              title="Clear"
              style={{
                width: 18,
                height: 18,
                background: "transparent",
                border: "none",
                color: "#8E8E93",
                cursor: "pointer",
                padding: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>

        <button
          className="icon-hover-box"
          type="button"
          title={scopedRootTopic ? `New Note in ${scopedRootTopic.name}` : "New Note"}
          onClick={() => startCreate(effectiveRootParentId, false)}
          style={squareActionBtnStyle}
        >
          <FilePlus size={14} />
        </button>

        <button
          className="icon-hover-box"
          type="button"
          title={scopedRootTopic ? `New Sub-Module in ${scopedRootTopic.name}` : "New Module"}
          onClick={() => startCreate(effectiveRootParentId, true)}
          style={squareActionBtnStyle}
        >
          <FolderPlus size={14} />
        </button>
      </div>

      {errorMsg && (
        <div
          onClick={() => setErrorMsg(null)}
          style={{
            margin: "4px 12px",
            padding: "6px 10px",
            background: "#3a1a1a",
            borderRadius: 4,
            color: "#ffb4b4",
            fontSize: 11,
            cursor: "pointer",
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* VS Code-Style Collapsible Section Bar for File / Module Architecture */}
      <div
        onMouseEnter={() => setScopedBarHovered(true)}
        onMouseLeave={() => setScopedBarHovered(false)}
        onClick={() => {
          if (scopedRootTopic) {
            setTreeFocus({ kind: "node", id: scopedRootTopic.id });
            treeContainerRef.current?.focus({ preventScroll: true });
            if (selectedTopicId === scopedRootTopic.id) {
              setFilesSectionCollapsed((v) => !v);
            } else {
              onSelectTopic(scopedRootTopic.id);
            }
          } else {
            setFilesSectionCollapsed((v) => !v);
          }
        }}
        onContextMenu={(e) => {
          if (!scopedRootTopic) return;
          e.preventDefault();
          e.stopPropagation();
          setActiveAddMenuId(null);
          const pasteTarget = scopedRootTopic.id;
          const canPasteHere = canPasteIdsInto(cutTopicIds, pasteTarget);
          setCtxMenu({
            x: e.clientX,
            y: e.clientY,
            items: [
              {
                key: "open",
                label: "Open Module",
                icon: <FolderOpen size={13} />,
                onClick: () => onSelectTopic(scopedRootTopic.id),
              },
              {
                key: "new-subnote",
                label: "New Note Inside",
                icon: <FilePlus size={13} />,
                onClick: () => startCreate(scopedRootTopic.id, false),
              },
              {
                key: "new-submodule",
                label: "New Sub-Module",
                icon: <FolderPlus size={13} />,
                onClick: () => startCreate(scopedRootTopic.id, true),
              },
              {
                key: "import-folium-in",
                label: "Import Note / Import Module",
                icon: <FileInput size={13} />,
                onClick: () => handleImportFolium(scopedRootTopic.id),
              },
              {
                key: "export-folium",
                label: "Export Module",
                icon: <Package size={13} />,
                onClick: () => handleExportFolium(scopedRootTopic, true),
              },
              ...(scopedRootTopic.parent_id !== null
                ? [
                    {
                      key: "zoom-parent",
                      label: "Open Parent Module",
                      icon: <FolderOpen size={13} />,
                      onClick: () => onChangeScopedRootId(scopedRootTopic.parent_id),
                    },
                  ]
                : []),
              {
                key: "zoom-out",
                label: "Show All Notes",
                icon: <FolderOpen size={13} />,
                onClick: () => onChangeScopedRootId(null),
              },
              {
                key: "copy-path",
                label: "Copy Path",
                icon: <Copy size={13} />,
                onClick: () => copyRelativePath(scopedRootTopic.id),
              },
              {
                key: "rename",
                label: "Rename",
                icon: <Edit3 size={13} />,
                onClick: () => startRename(scopedRootTopic.id, scopedRootTopic.name),
              },
              { type: "divider", key: "d-clip" },
              {
                key: "paste",
                label: "Paste",
                icon: <ClipboardPaste size={13} />,
                shortcut: "Ctrl+V",
                disabled: !canPasteHere,
                onClick: () => {
                  void handlePasteInto(pasteTarget);
                  focusTree();
                },
              },
              { type: "divider", key: "d2" },
              {
                key: "delete",
                label: "Delete",
                icon: <Trash2 size={13} />,
                danger: true,
                onClick: () => setConfirmDeleteId(scopedRootTopic.id),
              },
            ],
          });
        }}
        style={{
          height: 28,
          minHeight: 28,
          padding: "0 10px 0 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          cursor: "pointer",
          backgroundColor:
            scopedRootTopic && selectedTopicId === scopedRootTopic.id
              ? "#2D2036"
              : scopedBarHovered ||
                  (scopedRootTopic && activeAddMenuId === scopedRootTopic.id)
                ? "#1E1E1E"
                : "#151515",
          borderTop: "1px solid #242424",
          borderBottom:
            scopedRootTopic && selectedTopicId === scopedRootTopic.id
              ? "1px solid #4A315A"
              : "1px solid #242424",
          userSelect: "none",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            minWidth: 0,
            flex: 1,
            color:
              scopedRootTopic && selectedTopicId === scopedRootTopic.id
                ? "#FFFFFF"
                : "#A0A0A0",
            fontSize: 10.5,
            fontWeight: 700,
            letterSpacing: 0.8,
          }}
        >
          <span
            onClick={(e) => {
              e.stopPropagation();
              setFilesSectionCollapsed((v) => !v);
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {filesSectionCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </span>
          {scopedRootTopic && renamingId === scopedRootTopic.id ? (
            <input
              autoFocus
              value={renameText}
              onChange={(e) => setRenameText(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submitRename(scopedRootTopic.id, true);
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  renameCommittedRef.current = true;
                  setRenamingId(null);
                  focusTree();
                }
              }}
              onBlur={() => void submitRename(scopedRootTopic.id, false)}
              style={{ ...inlineInputStyle, fontSize: 11.5, padding: "1px 5px" }}
            />
          ) : (
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {scopedRootTopic ? scopedRootTopic.name.toUpperCase() : "WORKSPACE"}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
          {scopedRootTopic &&
            renamingId !== scopedRootTopic.id &&
            (scopedBarHovered ||
              confirmDeleteId === scopedRootTopic.id ||
              activeAddMenuId === scopedRootTopic.id) &&
            renderNodeActionButtons(
              scopedRootTopic,
              true,
              confirmDeleteId === scopedRootTopic.id,
            )}

          <button
            className="icon-hover-btn"
            type="button"
            title="Collapse All Modules"
            onClick={(e) => {
              e.stopPropagation();
              handleCollapseAll();
            }}
            style={{
              width: 22,
              height: 22,
              border: "none",
              background: "transparent",
              color: "#8E8E93",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <ChevronsDownUp size={13} />
          </button>
        </div>
      </div>

      {/* Topics / Modules Tree */}
      <div
        ref={treeContainerRef}
        tabIndex={0}
        onKeyDown={handleTreeKeyDown}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setMultiSelectedIds([]);
            setTreeFocus({ kind: "root" });
            treeContainerRef.current?.focus({ preventScroll: true });
          }
        }}
        style={{
          flex: 1,
          overflowY: "auto",
          paddingTop: 4,
          paddingBottom: 40,
          outline: "none",
          display: filesSectionCollapsed ? "none" : "block",
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={() => handleDropOn(effectiveRootParentId)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setActiveAddMenuId(null);
          const canPasteAtRoot = canPasteIdsInto(cutTopicIds, effectiveRootParentId);
          const items: ContextMenuEntry[] = [
            {
              key: "new-note",
              label: scopedRootTopic ? `New Note in ${scopedRootTopic.name}` : "New Note",
              icon: <FilePlus size={13} />,
              onClick: () => startCreate(effectiveRootParentId, false),
            },
            {
              key: "new-module",
              label: scopedRootTopic ? `New Sub-Module in ${scopedRootTopic.name}` : "New Module",
              icon: <FolderPlus size={13} />,
              onClick: () => startCreate(effectiveRootParentId, true),
            },
            {
              key: "import-folium",
              label: "Import Note / Import Module",
              icon: <FileInput size={13} />,
              onClick: () => handleImportFolium(effectiveRootParentId),
            },
            { type: "divider", key: "d-paste-root" },
            {
              key: "paste-root",
              label: "Paste",
              icon: <ClipboardPaste size={13} />,
              shortcut: "Ctrl+V",
              disabled: !canPasteAtRoot,
              onClick: () => {
                void handlePasteInto(effectiveRootParentId);
                focusTree();
              },
            },
            { type: "divider", key: "d-view-root" },
            {
              key: "expand-all",
              label: "Expand All Modules",
              icon: <FolderOpen size={13} />,
              onClick: () => {
                setCollapsedAll(false);
                setExpandedIds(new Set());
              },
            },
            {
              key: "collapse-all",
              label: "Collapse All Modules",
              icon: <ChevronsDownUp size={13} />,
              onClick: handleCollapseAll,
            },
          ];
          if (scopedRootTopic) {
            if (scopedRootTopic.parent_id !== null) {
              items.push(
                { type: "divider", key: "d-scope" },
                {
                  key: "up-parent",
                  label: "Open Parent Module",
                  icon: <FolderOpen size={13} />,
                  onClick: () => onChangeScopedRootId(scopedRootTopic.parent_id),
                },
                {
                  key: "show-all",
                  label: "Back to All Notes",
                  icon: <FolderOpen size={13} />,
                  onClick: () => onChangeScopedRootId(null),
                },
              );
            } else {
              items.push(
                { type: "divider", key: "d-scope" },
                {
                  key: "show-all",
                  label: "Back to All Notes",
                  icon: <FolderOpen size={13} />,
                  onClick: () => onChangeScopedRootId(null),
                },
              );
            }
          }
          setCtxMenu({ x: e.clientX, y: e.clientY, items });
        }}
      >
        {renderNodes(effectiveRootParentId, 0)}
      </div>

      {filesSectionCollapsed && <div style={{ flex: 1 }} />}

      {/* Bottom Footer: Standalone Settings Row */}
      <div
        style={{
          borderTop: "1px solid #2a2a2a",
          height: 44,
          minHeight: 44,
          padding: "0 10px",
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          title="Folium Settings"
          onClick={onOpenSettings}
          onMouseEnter={(e) => {
            e.currentTarget.style.backgroundColor = "#242424";
            e.currentTarget.style.color = "#FFFFFF";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.backgroundColor = "transparent";
            e.currentTarget.style.color = "#B0B0B0";
          }}
          style={{
            width: "100%",
            height: 32,
            padding: "0 10px",
            borderRadius: 6,
            border: "none",
            background: "transparent",
            color: "#B0B0B0",
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 12.5,
            fontWeight: 500,
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <Settings size={14} style={{ color: "#B48EAD" }} />
          <span>Settings</span>
        </button>
      </div>
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxMenu.items}
          onClose={() => {
            setCtxMenu(null);
            setActiveAddMenuId(null);
          }}
        />
      )}
    </div>
  );
});

const squareActionBtnStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  borderRadius: 6,
  border: "1px solid #2E2E2E",
  backgroundColor: "#202020",
  color: "#D4D4D4",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "pointer",
  flexShrink: 0,
};

const inlineInputStyle: React.CSSProperties = {
  width: "100%",
  background: "#1e1e1e",
  border: "1px solid #B48EAD",
  borderRadius: 4,
  color: "#fff",
  fontSize: 13,
  padding: "3px 6px",
};
