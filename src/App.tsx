import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { FolderTree, Settings } from "lucide-react";
import { api } from "./api";
import type {
  AiModuleScopeMode,
  ReviewChangesSession,
  ScopedModuleContext,
  StagedProposal,
  TurnChangedNote,
} from "./components/AntigravityPanel";
import { KnowledgePanel, type OutlineEntry, type RightPanelTab } from "./components/KnowledgePanel";
import { NoteEditorView, type AiEditorBridge } from "./components/NoteEditorView";
import { NotesSidebar } from "./components/NotesSidebar";
import { SearchOverlay } from "./components/SearchOverlay";
import { SettingsModal } from "./components/SettingsModal";
import { SidebarResizer } from "./components/SidebarResizer";
import { TitleBar } from "./components/TitleBar";
import {
  computeSha256HexSync,
  stripDangerousRawHtmlAndRemoteImages,
  type BlockEditPlan,
} from "./lib/aiBlockEdit";
import { createDefaultAiStatus, type AiStatusSnapshot } from "./lib/aiStateMachine";
import { looksLikeMarkdownOrMath, markdownAndLatexToHtml } from "./lib/markdown";
import type { StorageSectionType, TopicNode } from "./types";

function buildTopicPath(t: TopicNode, byId: Map<number, TopicNode>): string {
  const parts: string[] = [t.name];
  const seen = new Set<number>([t.id]);
  let cur = t.parent_id;
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const parent = byId.get(cur);
    if (!parent) break;
    parts.unshift(parent.name);
    cur = parent.parent_id;
  }
  return parts.join("/");
}

function htmlToPlainSnippet(html: string, queryLower: string): string {
  const plain = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const idx = plain.toLowerCase().indexOf(queryLower);
  if (idx < 0) return plain.slice(0, 140);
  const start = Math.max(0, idx - 40);
  const end = Math.min(plain.length, idx + queryLower.length + 80);
  return (start > 0 ? "..." : "") + plain.slice(start, end) + (end < plain.length ? "..." : "");
}

function parseJsonArray<T>(raw: string | undefined, fallback: T[]): T[] {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export const App: React.FC = () => {
  const [hydrated, setHydrated] = useState(false);
  const [initialAppState, setInitialAppState] = useState<Record<string, string>>({});

  const [sidePanelVisible, setSidePanelVisible] = useState(true);
  const [sideWidth, setSideWidth] = useState(265);

  const [topics, setTopics] = useState<TopicNode[]>([]);
  const [openTabIds, setOpenTabIds] = useState<number[]>([]);
  const [activeTopicId, setActiveTopicId] = useState<number | null>(null);
  const [pinnedIds, setPinnedIds] = useState<number[]>([]);
  const [lockedIds, setLockedIds] = useState<number[]>([]);

  const [knowledgeVisible, setKnowledgeVisible] = useState(true);
  const [knowledgeMax, setKnowledgeMax] = useState(false);
  const [knowledgeTab, setKnowledgeTab] = useState<RightPanelTab>("REFERENCE");
  const [knowledgeWidth, setKnowledgeWidth] = useState(450);
  const [outlineItems, setOutlineItems] = useState<OutlineEntry[]>([]);

  const [aiStatus, setAiStatus] = useState<AiStatusSnapshot>(() => createDefaultAiStatus());
  const [aiInitializing, setAiInitializing] = useState(true);
  const [activeEditorSection, setActiveEditorSection] = useState<StorageSectionType>("NOTES");
  const [scopedRootId, setScopedRootId] = useState<number | null>(null);
  const [aiScopeMode, setAiScopeMode] = useState<AiModuleScopeMode>("all");
  const [proposals, setProposals] = useState<StagedProposal[]>([]);
  const [turnChangedNotes, setTurnChangedNotes] = useState<TurnChangedNote[]>([]);
  const [liveDocHashes, setLiveDocHashes] = useState<Record<string, string>>({});
  const [reviewSession, setReviewSession] = useState<ReviewChangesSession | null>(null);
  const [reviewTabActive, setReviewTabActive] = useState<boolean>(false);

  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [editorOverlayOpen, setEditorOverlayOpen] = useState(false);
  const [titleExportOpen, setTitleExportOpen] = useState(false);
  const [dbPath, setDbPath] = useState("");

  const jumpToPosRef = useRef<((pos: number) => void) | null>(null);
  const exportActionsRef = useRef<{ exportMarkdown: () => void; exportFolium: () => void } | null>(null);
  const aiEditorBridgeRef = useRef<AiEditorBridge | null>(null);
  const aiInputRef = useRef<HTMLTextAreaElement>(null);
  const hasPendingProposalsRef = useRef<boolean>(false);
  const proposalsRef = useRef<StagedProposal[]>(proposals);
  proposalsRef.current = proposals;
  hasPendingProposalsRef.current = proposals.some((p) => p.status === "pending");
  const topicsRef = useRef<TopicNode[]>(topics);
  topicsRef.current = topics;
  const activeTopicIdRef = useRef<number | null>(activeTopicId);
  activeTopicIdRef.current = activeTopicId;
  const activeEditorSectionRef = useRef<StorageSectionType>(activeEditorSection);
  activeEditorSectionRef.current = activeEditorSection;
  const scopedRootIdRef = useRef<number | null>(scopedRootId);
  scopedRootIdRef.current = scopedRootId;
  const aiScopeModeRef = useRef<AiModuleScopeMode>(aiScopeMode);
  aiScopeModeRef.current = aiScopeMode;
  const lockedIdsRef = useRef<number[]>(lockedIds);
  lockedIdsRef.current = lockedIds;
  const activeTurnRef = useRef<{ userMessageId: string; assistantMessageId: string } | null>(null);
  const flushHandlersRef = useRef<Set<() => Promise<void>>>(new Set());
  const pendingPatchRef = useRef<Record<string, string>>({});
  const patchTimerRef = useRef<number | null>(null);
  const latestStateRef = useRef<Record<string, string>>({});

  const persistState = useCallback((patch: Record<string, string>) => {
    Object.assign(latestStateRef.current, patch);
    Object.assign(pendingPatchRef.current, patch);
    if (patchTimerRef.current) window.clearTimeout(patchTimerRef.current);
    patchTimerRef.current = window.setTimeout(() => {
      const toSave = { ...pendingPatchRef.current };
      pendingPatchRef.current = {};
      if (Object.keys(toSave).length > 0) {
        api.setAppStateBatch(toSave).catch(() => {});
      }
    }, 150);
  }, []);

  const registerFlush = useCallback((fn: () => Promise<void>) => {
    flushHandlersRef.current.add(fn);
    return () => {
      flushHandlersRef.current.delete(fn);
    };
  }, []);

  const flushAllEditors = useCallback(async () => {
    await Promise.all(Array.from(flushHandlersRef.current).map((fn) => fn().catch(() => {})));
  }, []);

  const refreshTree = useCallback(async () => {
    try {
      const res = await api.listTopicsTree();
      setTopics(res.topics);
    } catch (e) {
      console.error("Failed to load topics tree:", e);
    }
  }, []);

  const topicsById = useMemo(() => {
    const m = new Map<number, TopicNode>();
    for (const t of topics) m.set(t.id, t);
    return m;
  }, [topics]);

  useEffect(() => {
    (async () => {
      try {
        const [, allState, resolvedDbPath] = await Promise.all([
          refreshTree(),
          api.getAllAppState(),
          api.getDbPath(),
        ]);

        latestStateRef.current = { ...allState };
        setInitialAppState(allState);

        if (allState["side_panel_visible"] !== undefined) {
          setSidePanelVisible(allState["side_panel_visible"] !== "false");
        }
        if (allState["side_width"]) {
          const w = Number(allState["side_width"]);
          if (w >= 200 && w <= 460) setSideWidth(w);
        }
        if (allState["knowledge_visible"] !== undefined) {
          setKnowledgeVisible(allState["knowledge_visible"] !== "false");
        }
        if (allState["knowledge_maximized"] !== undefined) {
          setKnowledgeMax(allState["knowledge_maximized"] === "true");
        }
        const savedKTab = allState["knowledge_tab"];
        if (savedKTab === "REFERENCE" || savedKTab === "OUTLINE" || savedKTab === "ANTIGRAVITY") {
          setKnowledgeTab(savedKTab);
        }
        if (allState["knowledge_width"]) {
          const w = Number(allState["knowledge_width"]);
          if (w >= 400 && w <= 820) setKnowledgeWidth(w);
        }

        setOpenTabIds(parseJsonArray<number>(allState["open_tab_ids"], []));
        setPinnedIds(parseJsonArray<number>(allState["pinned_topic_ids"], []));
        setLockedIds(parseJsonArray<number>(allState["locked_topic_ids"], []));
        if (allState["active_topic_id"]) {
          const aid = Number(allState["active_topic_id"]);
          if (!Number.isNaN(aid) && aid > 0) setActiveTopicId(aid);
        }
        if (allState["explorer_scoped_root_id"]) {
          const sid = Number(allState["explorer_scoped_root_id"]);
          if (!Number.isNaN(sid) && sid > 0) setScopedRootId(sid);
        }
        setDbPath(resolvedDbPath);
      } catch (e) {
        console.error("Failed to hydrate app state:", e);
      } finally {
        setHydrated(true);
      }
    })();
  }, [refreshTree]);

  useEffect(() => {
    if (!hydrated || topics.length === 0) return;
    setOpenTabIds((prev) => prev.filter((id) => topicsById.has(id)));
    if (activeTopicId !== null && !topicsById.has(activeTopicId)) {
      setActiveTopicId(null);
    }
    if (scopedRootId !== null && !topicsById.has(scopedRootId)) {
      setScopedRootId(null);
    }
  }, [hydrated, topics, topicsById, activeTopicId, scopedRootId]);

  const buildModuleContext = useCallback(
    (root: TopicNode): ScopedModuleContext => {
      const childrenMap = new Map<number | null, TopicNode[]>();
      for (const t of topics) {
        const pid = t.parent_id ?? null;
        const list = childrenMap.get(pid);
        if (list) list.push(t);
        else childrenMap.set(pid, [t]);
      }

      let noteCount = 0;
      let moduleCount = 0;
      const lines: string[] = [];
      const seen = new Set<number>([root.id]);

      const walk = (parentId: number, depth: number) => {
        const kids = childrenMap.get(parentId) ?? [];
        for (const k of kids) {
          if (seen.has(k.id)) continue;
          seen.add(k.id);
          const hasKids = (childrenMap.get(k.id)?.length ?? 0) > 0;
          const isMod = k.is_module || hasKids;
          if (isMod) moduleCount += 1;
          else noteCount += 1;
          if (lines.length < 60) {
            lines.push(
              `${"  ".repeat(Math.min(depth, 5))}- [${isMod ? "Module" : "Note"} id=${k.id}] ${k.name}`,
            );
          }
          walk(k.id, depth + 1);
        }
      };
      walk(root.id, 0);
      if (noteCount + moduleCount > lines.length) {
        lines.push(`... (${noteCount + moduleCount - lines.length} more items in subtree)`);
      }

      return {
        id: root.id,
        name: root.name,
        path: buildTopicPath(root, topicsById),
        noteCount,
        moduleCount,
        treeSummary: lines.join("\n"),
      };
    },
    [topics, topicsById],
  );

  const scopedModuleContext = useMemo(() => {
    if (scopedRootId === null) return null;
    const root = topicsById.get(scopedRootId);
    return root ? buildModuleContext(root) : null;
  }, [scopedRootId, topicsById, buildModuleContext]);

  const activeModuleContext = useMemo(() => {
    if (scopedRootId !== null) return scopedModuleContext;
    if (!activeTopicId) return null;
    let cur = topicsById.get(activeTopicId);
    while (cur) {
      if (cur.is_module) return buildModuleContext(cur);
      cur = cur.parent_id !== null ? topicsById.get(cur.parent_id) : undefined;
    }
    return null;
  }, [scopedRootId, scopedModuleContext, activeTopicId, topicsById, buildModuleContext]);

  useEffect(() => {
    if (!hydrated) return;
    persistState({
      side_panel_visible: String(sidePanelVisible),
      side_width: String(sideWidth),
      knowledge_visible: String(knowledgeVisible),
      knowledge_maximized: String(knowledgeMax),
      knowledge_tab: knowledgeTab,
      knowledge_width: String(knowledgeWidth),
      open_tab_ids: JSON.stringify(openTabIds),
      active_topic_id: activeTopicId ? String(activeTopicId) : "",
      explorer_scoped_root_id: scopedRootId !== null ? String(scopedRootId) : "",
      pinned_topic_ids: JSON.stringify(pinnedIds),
      locked_topic_ids: JSON.stringify(lockedIds),
    });
  }, [
    hydrated,
    sidePanelVisible,
    sideWidth,
    knowledgeVisible,
    knowledgeMax,
    knowledgeTab,
    knowledgeWidth,
    openTabIds,
    activeTopicId,
    scopedRootId,
    pinnedIds,
    lockedIds,
    persistState,
  ]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen("folium://close-requested", async () => {
      try {
        if (patchTimerRef.current) {
          window.clearTimeout(patchTimerRef.current);
          patchTimerRef.current = null;
        }
        await Promise.all(Array.from(flushHandlersRef.current).map((fn) => fn().catch(() => {})));
        await api.setAppStateBatch(latestStateRef.current).catch(() => {});
      } finally {
        await api.confirmAppClose().catch(() => {});
      }
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    api
      .aiGetStatus()
      .then((s) => {
        if (active) setAiStatus(s);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setAiInitializing(false);
      });
    return () => {
      active = false;
    };
  }, [hydrated]);

  // Localhost MCP tool bridge: Rust emits ai://mcp-tool-call -> Frontend executes against live editor/cache
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<{ requestId: string; toolName: string; arguments: Record<string, any> }>(
      "ai://mcp-tool-call",
      async (ev) => {
        const { requestId, toolName, arguments: args } = ev.payload;
        try {
          const curTopics = topicsRef.current;
          const byId = new Map<number, TopicNode>();
          const childrenMap = new Map<number | null, TopicNode[]>();
          for (const t of curTopics) {
            byId.set(t.id, t);
            const pid = t.parent_id ?? null;
            const arr = childrenMap.get(pid);
            if (arr) arr.push(t);
            else childrenMap.set(pid, [t]);
          }
          const activeId = activeTopicIdRef.current;
          const activeSec = activeEditorSectionRef.current;
          const activeParentModId = (() => {
            if (activeId === null) return null;
            let cur = byId.get(activeId);
            while (cur) {
              if (cur.is_module) return cur.id;
              cur = cur.parent_id !== null ? byId.get(cur.parent_id) : undefined;
            }
            return null;
          })();
          const curScopedId =
            scopedRootIdRef.current ??
            (aiScopeModeRef.current === "current" ? activeParentModId : null);
          const singleNoteScopeOnly =
            scopedRootIdRef.current === null &&
            aiScopeModeRef.current === "current" &&
            activeParentModId === null &&
            activeId !== null;
          const bridge = aiEditorBridgeRef.current;

          const collectSubtreeIds = (rootId: number | null): Set<number> | null => {
            if (rootId === null) return null;
            const set = new Set<number>();
            const queue: number[] = [rootId];
            while (queue.length > 0) {
              const cur = queue.shift()!;
              if (set.has(cur)) continue;
              set.add(cur);
              for (const k of childrenMap.get(cur) ?? []) {
                queue.push(k.id);
              }
            }
            return set;
          };

          const collectOrderedSubtree = (rootId: number | null): TopicNode[] => {
            const out: TopicNode[] = [];
            const seen = new Set<number>();
            const walk = (pid: number | null) => {
              for (const child of childrenMap.get(pid) ?? []) {
                if (seen.has(child.id)) continue;
                seen.add(child.id);
                out.push(child);
                walk(child.id);
              }
            };
            if (rootId !== null) {
              const rootTopic = byId.get(rootId);
              if (rootTopic) {
                seen.add(rootTopic.id);
                out.push(rootTopic);
                walk(rootTopic.id);
              }
            } else {
              walk(null);
            }
            return out;
          };

          const resolveNoteHtml = async (targetId: number, sec: string): Promise<string> => {
            let html = bridge?.getCachedHtml(targetId, sec);
            if (html === undefined) {
              const note = await api.getNote(targetId, sec);
              const raw = note?.content ?? "";
              const trimmed = raw.trim();
              if (trimmed && !trimmed.startsWith("<") && looksLikeMarkdownOrMath(raw)) {
                html = markdownAndLatexToHtml(raw, undefined, {
                  parseQaCards: sec === "QUESTIONS" || sec === "QUESTIONS_STUDY",
                });
              } else {
                html = raw;
              }
            }
            return html || "";
          };

          const activeScopeSet = singleNoteScopeOnly
            ? new Set<number>([activeId!])
            : collectSubtreeIds(curScopedId);
          const isInScope = (id: number | null): boolean => {
            if (!activeScopeSet) return true;
            return id !== null && activeScopeSet.has(id);
          };

          const pathIndex = new Map<string, TopicNode>();
          const pathIndexLower = new Map<string, TopicNode>();
          for (const t of curTopics) {
            const rel = buildTopicPath(t, byId);
            pathIndex.set(rel, t);
            pathIndexLower.set(rel.toLowerCase(), t);
          }

          const resolveTargetTopic = (idArg: unknown, pathArg: unknown): TopicNode | null => {
            if (idArg !== undefined && idArg !== null && idArg !== "") {
              const n = Number(idArg);
              if (Number.isFinite(n)) return byId.get(n) ?? null;
            }
            if (typeof pathArg === "string" && pathArg.trim()) {
              const cleaned = pathArg
                .trim()
                .replace(/\\/g, "/")
                .replace(/\s*\/\s*/g, "/")
                .replace(/^\/+|\/+$/g, "");
              return pathIndex.get(cleaned) ?? pathIndexLower.get(cleaned.toLowerCase()) ?? null;
            }
            return null;
          };

          const normalizeSectionForTopic = (
            topic: TopicNode,
            rawSec: unknown,
            allowAllKeyword: boolean,
          ): { ok: true; section: string } | { ok: false; error: string } => {
            const upper = String(rawSec ?? "")
              .trim()
              .toUpperCase()
              .replace(/_/g, " ");
            if (allowAllKeyword && upper === "ALL") {
              return { ok: true, section: "ALL" };
            }
            if (topic.is_module) {
              if (!upper || upper === "OVERVIEW") return { ok: true, section: "OVERVIEW" };
              if (upper === "SUBTOPICS" || upper === "SUB TOPICS") {
                return { ok: true, section: "SUBTOPICS" };
              }
              return {
                ok: false,
                error: `Modules only support OVERVIEW (high-level summary) and read-only SUBTOPICS. Put actual notes in Note files.`,
              };
            }
            if (!upper || upper === "NOTES" || upper === "MAIN" || upper === "MAIN NOTES") {
              return { ok: true, section: "NOTES" };
            }
            if (upper === "QUESTIONS" || upper === "QA" || upper === "Q&A") {
              return { ok: true, section: "QUESTIONS" };
            }
            if (upper === "RESOURCES" || upper === "LINKS") {
              return { ok: true, section: "RESOURCES" };
            }
            if (upper === "SUB TOPICS" || upper === "SUBTOPICS") {
              return { ok: true, section: "SUB TOPICS" };
            }
            return {
              ok: false,
              error: `Unsupported note section "${String(rawSec)}". Valid note sections: NOTES, QUESTIONS, RESOURCES, SUB TOPICS.`,
            };
          };

          const readSectionSnapshot = async (
            topic: TopicNode,
            sec: string,
          ): Promise<{ markdown: string; hash: string }> => {
            const snap = bridge?.getActiveSnapshot();
            if (snap && snap.topicId === topic.id && snap.section === sec) {
              return { markdown: snap.markdown, hash: snap.baseHash };
            }
            const html = await resolveNoteHtml(topic.id, sec);
            return (
              bridge?.convertHtmlToMarkdown(html) ?? {
                markdown: html,
                hash: computeSha256HexSync(html),
              }
            );
          };

          if (toolName === "list_notes") {
            let filterRootId: number | null = curScopedId;
            if (args?.module_id !== undefined || args?.module_path !== undefined) {
              if (args?.module_id === null && curScopedId === null) {
                filterRootId = null;
              } else {
                const modTarget = resolveTargetTopic(args?.module_id, args?.module_path);
                if (!modTarget || !isInScope(modTarget.id)) {
                  await api.aiResolveMcpToolCall(
                    requestId,
                    false,
                    "Requested module is outside the active Module View scope or does not exist.",
                  );
                  return;
                }
                filterRootId = modTarget.id;
              }
            }

            const ordered = collectOrderedSubtree(filterRootId);
            const list = ordered
              .filter((t) => isInScope(t.id))
              .map((t) => ({
                id: t.id,
                name: t.name,
                path: buildTopicPath(t, byId),
                parent_id: t.parent_id,
                is_module: t.is_module,
                sections: t.is_module
                  ? ["OVERVIEW", "SUBTOPICS"]
                  : ["NOTES", "QUESTIONS", "RESOURCES", "SUB TOPICS"],
                is_active: t.id === activeId,
                editable: !lockedIdsRef.current.includes(t.id),
              }));
            await api.aiResolveMcpToolCall(requestId, true, list);
            return;
          }

          if (toolName === "search_notes") {
            const query = String(args?.query ?? "").trim();
            const limit = Math.max(1, Math.min(30, Number(args?.limit ?? 12) || 12));
            let filterSet = activeScopeSet;
            if (args?.module_id !== undefined || args?.module_path !== undefined) {
              if (args?.module_id !== null) {
                const modTarget = resolveTargetTopic(args?.module_id, args?.module_path);
                if (!modTarget || !isInScope(modTarget.id)) {
                  await api.aiResolveMcpToolCall(
                    requestId,
                    false,
                    "Requested search module is outside the active Module View scope.",
                  );
                  return;
                }
                filterSet = collectSubtreeIds(modTarget.id);
              }
            }
            if (!query) {
              await api.aiResolveMcpToolCall(requestId, false, "search_notes requires a non-empty query");
              return;
            }
            const qLower = query.toLowerCase();
            const resultsMap = new Map<
              string,
              { id: number; name: string; path: string; section: string; snippet: string }
            >();

            // 1. Live active note first (unsaved typing)
            const snap = bridge?.getActiveSnapshot();
            if (snap && snap.topicId !== null && (!filterSet || filterSet.has(snap.topicId))) {
              const t = byId.get(snap.topicId);
              if (
                t &&
                (t.name.toLowerCase().includes(qLower) || snap.markdown.toLowerCase().includes(qLower))
              ) {
                resultsMap.set(`${t.id}:${snap.section}`, {
                  id: t.id,
                  name: t.name,
                  path: buildTopicPath(t, byId),
                  section: snap.section,
                  snippet: snap.markdown.slice(0, 160),
                });
              }
            }

            // 2. Cached notes in editor memory
            for (const c of bridge?.listCachedEntries() ?? []) {
              const key = `${c.topicId}:${c.section}`;
              if (resultsMap.has(key)) continue;
              if (filterSet && !filterSet.has(c.topicId)) continue;
              const t = byId.get(c.topicId);
              if (!t) continue;
              const snip = htmlToPlainSnippet(c.html, qLower);
              if (t.name.toLowerCase().includes(qLower) || snip.toLowerCase().includes(qLower)) {
                resultsMap.set(key, {
                  id: t.id,
                  name: t.name,
                  path: buildTopicPath(t, byId),
                  section: c.section,
                  snippet: snip,
                });
              }
            }

            // 3. Backend SQLite index across All Sections (NOTES, QUESTIONS, RESOURCES, SUB TOPICS, OVERVIEW)
            const dbHits = await api.searchNotes(query, "All Sections");
            for (const hit of dbHits) {
              const key = `${hit.topic_id}:${hit.section_type}`;
              if (resultsMap.has(key)) continue;
              if (filterSet && !filterSet.has(hit.topic_id)) continue;
              const t = byId.get(hit.topic_id);
              resultsMap.set(key, {
                id: hit.topic_id,
                name: hit.topic_name,
                path: t ? buildTopicPath(t, byId) : hit.topic_name,
                section: hit.section_type,
                snippet: hit.plain_text.slice(0, 160),
              });
            }

            await api.aiResolveMcpToolCall(
              requestId,
              true,
              Array.from(resultsMap.values()).slice(0, limit),
            );
            return;
          }

          if (toolName === "read_note") {
            const topic =
              args?.id !== undefined || args?.path !== undefined
                ? resolveTargetTopic(args?.id, args?.path)
                : activeId !== null
                  ? byId.get(activeId) ?? null
                  : null;
            if (!topic) {
              await api.aiResolveMcpToolCall(
                requestId,
                false,
                "Target note or module not found. Provide a valid id or workspace-relative path.",
              );
              return;
            }
            if (!isInScope(topic.id)) {
              await api.aiResolveMcpToolCall(
                requestId,
                false,
                `Access denied: "${buildTopicPath(topic, byId)}" is outside the currently open Module View.`,
              );
              return;
            }

            const norm = normalizeSectionForTopic(
              topic,
              args?.section || (topic.id === activeId ? activeSec : undefined),
              true,
            );
            if (!norm.ok) {
              await api.aiResolveMcpToolCall(requestId, false, norm.error);
              return;
            }

            if (norm.section === "ALL") {
              const sectionsToRead = topic.is_module
                ? ["OVERVIEW"]
                : ["NOTES", "QUESTIONS", "RESOURCES", "SUB TOPICS"];
              const sectionsData: Record<string, { markdown: string; base_hash: string }> = {};
              const hashUpdates: Record<string, string> = {};
              for (const s of sectionsToRead) {
                const { markdown, hash } = await readSectionSnapshot(topic, s);
                sectionsData[s] = { markdown, base_hash: hash };
                hashUpdates[`${topic.id}:${s}`] = hash;
              }
              setLiveDocHashes((prev) => ({ ...prev, ...hashUpdates }));
              await api.aiResolveMcpToolCall(requestId, true, {
                id: topic.id,
                name: topic.name,
                path: buildTopicPath(topic, byId),
                is_module: topic.is_module,
                editable: !lockedIdsRef.current.includes(topic.id),
                sections: sectionsData,
              });
              return;
            }

            const requestedSec = norm.section;
            const { markdown, hash } = await readSectionSnapshot(topic, requestedSec);
            setLiveDocHashes((prev) => ({
              ...prev,
              [`${topic.id}:${requestedSec}`]: hash,
            }));
            const editable =
              !lockedIdsRef.current.includes(topic.id) && requestedSec !== "SUBTOPICS";
            await api.aiResolveMcpToolCall(requestId, true, {
              id: topic.id,
              name: topic.name,
              path: buildTopicPath(topic, byId),
              is_module: topic.is_module,
              section: requestedSec,
              is_active: topic.id === activeId && requestedSec === activeSec,
              editable,
              markdown,
              base_hash: hash,
            });
            return;
          }

          if (toolName === "read_module_notes") {
            let targetModId: number | null = curScopedId;
            if (args?.module_id !== undefined || args?.module_path !== undefined) {
              if (args?.module_id === null && curScopedId === null) {
                targetModId = null;
              } else {
                const modTarget = resolveTargetTopic(args?.module_id, args?.module_path);
                if (!modTarget || !isInScope(modTarget.id)) {
                  await api.aiResolveMcpToolCall(
                    requestId,
                    false,
                    "Requested module is outside the active Module View scope or does not exist.",
                  );
                  return;
                }
                targetModId = modTarget.id;
              }
            }

            const maxChars = Math.min(
              120000,
              Math.max(4000, Number(args?.max_chars ?? 48000) || 48000),
            );
            const ordered = collectOrderedSubtree(targetModId).filter((t) => isInScope(t.id));
            const rawSecReq = String(args?.section ?? "").trim().toUpperCase();
            const readAllSections = rawSecReq === "ALL";
            const outNotes: Array<Record<string, unknown>> = [];
            const hashUpdates: Record<string, string> = {};
            let usedChars = 0;
            let truncated = false;

            for (const item of ordered) {
              const sectionsForItem = readAllSections
                ? item.is_module
                  ? ["OVERVIEW"]
                  : ["NOTES", "QUESTIONS", "RESOURCES", "SUB TOPICS"]
                : [
                    (() => {
                      const n = normalizeSectionForTopic(item, args?.section, false);
                      return n.ok ? n.section : item.is_module ? "OVERVIEW" : "NOTES";
                    })(),
                  ];

              for (const sec of sectionsForItem) {
                if (sec === "SUBTOPICS") continue;
                const { markdown, hash } = await readSectionSnapshot(item, sec);
                hashUpdates[`${item.id}:${sec}`] = hash;
                if (readAllSections && sec !== "NOTES" && sec !== "OVERVIEW" && !markdown.trim()) {
                  continue;
                }
                const projected = usedChars + markdown.length;
                if (outNotes.length > 0 && projected > maxChars) {
                  truncated = true;
                  break;
                }
                usedChars = projected;
                outNotes.push({
                  id: item.id,
                  name: item.name,
                  path: buildTopicPath(item, byId),
                  is_module: item.is_module,
                  section: sec,
                  is_active: item.id === activeId && sec === activeSec,
                  editable: !lockedIdsRef.current.includes(item.id),
                  markdown,
                  base_hash: hash,
                });
              }
              if (truncated) break;
            }

            setLiveDocHashes((prev) => ({ ...prev, ...hashUpdates }));
            const modTopic = targetModId !== null ? byId.get(targetModId) : undefined;
            await api.aiResolveMcpToolCall(requestId, true, {
              module_id: targetModId,
              module_path: modTopic ? buildTopicPath(modTopic, byId) : "All Notes",
              total_items: ordered.length,
              included_count: outNotes.length,
              truncated,
              notes: outNotes,
            });
            return;
          }

          if (toolName === "edit_note") {
            const oldStr = String(args?.old_str ?? "");
            const newStr = String(args?.new_str ?? "");
            const baseHash = String(args?.base_hash ?? "");
            const summary = typeof args?.summary === "string" ? args.summary : undefined;

            if (!bridge) {
              await api.aiResolveMcpToolCall(requestId, false, "Editor is not ready");
              return;
            }
            const topic = resolveTargetTopic(args?.id, args?.path);
            if (!topic) {
              await api.aiResolveMcpToolCall(
                requestId,
                false,
                "Target note or module not found. Provide a valid id or workspace-relative path.",
              );
              return;
            }
            if (!isInScope(topic.id)) {
              await api.aiResolveMcpToolCall(
                requestId,
                false,
                `Access denied: "${buildTopicPath(topic, byId)}" is outside the currently open Module View.`,
              );
              return;
            }
            if (lockedIdsRef.current.includes(topic.id)) {
              await api.aiResolveMcpToolCall(
                requestId,
                false,
                `Note "${topic.name}" is locked and cannot be edited.`,
              );
              return;
            }

            const norm = normalizeSectionForTopic(
              topic,
              args?.section || (topic.id === activeId ? activeSec : undefined),
              false,
            );
            if (!norm.ok) {
              await api.aiResolveMcpToolCall(requestId, false, norm.error);
              return;
            }
            const requestedSec = norm.section;
            if (requestedSec === "SUBTOPICS") {
              await api.aiResolveMcpToolCall(
                requestId,
                false,
                "Module Subtopics view is read-only.",
              );
              return;
            }

            const isActiveTarget = topic.id === activeId && requestedSec === activeSec;

            let staged: { ok: true; plan: BlockEditPlan } | { ok: false; error: string };
            if (isActiveTarget) {
              staged = bridge.stageEdit({
                id: topic.id,
                oldStr,
                newStr,
                baseHash,
                summary,
              });
            } else {
              const html = await resolveNoteHtml(topic.id, requestedSec);
              staged = bridge.stageEditFromHtml({
                id: topic.id,
                section: requestedSec,
                html,
                oldStr,
                newStr,
                baseHash,
                summary,
              });
            }

            if (!staged.ok) {
              await api.aiResolveMcpToolCall(requestId, false, staged.error);
              return;
            }
            const propId = `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const notePath = buildTopicPath(topic, byId);
            setLiveDocHashes((prev) => ({
              ...prev,
              [`${topic.id}:${staged.plan.section}`]: staged.plan.baseHash,
            }));
            const turn = activeTurnRef.current;
            setProposals((prev) => [
              ...prev,
              {
                id: propId,
                plan: staged.plan,
                status: "pending",
                noteTitle: topic.name,
                notePath,
                userMessageId: turn?.userMessageId,
                assistantMessageId: turn?.assistantMessageId,
              },
            ]);
            setTurnChangedNotes((prev) => [
              ...prev,
              {
                id: `cn-${propId}`,
                topicId: topic.id,
                section: staged.plan.section,
                noteTitle: topic.name,
                notePath,
                diffType: staged.plan.isEmptyNoteReplace ? "addition" : "modified",
                additions: staged.plan.diffAdded.length,
                deletions: staged.plan.diffRemoved.length,
                diffAdded: staged.plan.diffAdded,
                diffRemoved: staged.plan.diffRemoved,
                beforeMarkdown: staged.plan.beforeMarkdown,
                afterMarkdown: staged.plan.afterMarkdown,
                proposalId: propId,
                userMessageId: turn?.userMessageId,
                assistantMessageId: turn?.assistantMessageId,
              },
            ]);
            await api.aiResolveMcpToolCall(requestId, true, {
              proposal_id: propId,
              note_id: topic.id,
              note_title: topic.name,
              path: notePath,
              section: staged.plan.section,
              status: "proposed",
              blocks_changed: staged.plan.blocksChanged,
              summary: staged.plan.summary,
              message:
                "Edit staged for user review. Do not claim it is applied until the user accepts.",
            });
            return;
          }

          if (toolName === "create_note") {
            const title = String(args?.title ?? "").trim();
            if (!title) {
              await api.aiResolveMcpToolCall(requestId, false, "create_note requires a non-empty title");
              return;
            }
            let parentId: number | null = curScopedId;
            if (args?.parent_id !== undefined || args?.parent_path !== undefined) {
              if (args?.parent_id === null && !args?.parent_path) {
                if (curScopedId !== null) {
                  await api.aiResolveMcpToolCall(
                    requestId,
                    false,
                    "Cannot create notes outside the active Module View.",
                  );
                  return;
                }
                parentId = null;
              } else {
                const parentTopic = resolveTargetTopic(args?.parent_id, args?.parent_path);
                if (!parentTopic || !parentTopic.is_module || !isInScope(parentTopic.id)) {
                  await api.aiResolveMcpToolCall(
                    requestId,
                    false,
                    "Target parent module is invalid or outside the active Module View.",
                  );
                  return;
                }
                parentId = parentTopic.id;
              }
            }

            const newId = await api.createTopic(title, parentId, false);
            const createdSections: Array<{ sec: string; lines: string[] }> = [];
            const saveSectionMd = async (sec: string, raw: string, parseQa = false) => {
              const safe = stripDangerousRawHtmlAndRemoteImages(raw);
              const html = safe.trim()
                ? markdownAndLatexToHtml(safe, undefined, { parseQaCards: parseQa }) || "<p></p>"
                : "<p></p>";
              await api.saveNote(newId, sec, html, true);
              createdSections.push({
                sec,
                lines: safe.trim() ? safe.replace(/\r\n/g, "\n").split("\n") : [],
              });
            };
            await saveSectionMd("NOTES", String(args?.markdown ?? ""), false);
            if (typeof args?.questions_markdown === "string" && args.questions_markdown.trim()) {
              await saveSectionMd("QUESTIONS", args.questions_markdown, true);
            }
            if (typeof args?.resources_markdown === "string" && args.resources_markdown.trim()) {
              await saveSectionMd("RESOURCES", args.resources_markdown, false);
            }
            if (typeof args?.subtopics_markdown === "string" && args.subtopics_markdown.trim()) {
              await saveSectionMd("SUB TOPICS", args.subtopics_markdown, false);
            }
            const turnNow = activeTurnRef.current;
            const parentTopicNode = parentId !== null ? byId.get(parentId) : undefined;
            const createdPath = parentTopicNode
              ? `${buildTopicPath(parentTopicNode, byId)}/${title}`
              : title;
            const primaryCreated =
              createdSections.find((s) => s.lines.length > 0) ?? createdSections[0];
            if (primaryCreated) {
              setTurnChangedNotes((prev) => [
                ...prev,
                {
                  id: `cn-create-${newId}-${Date.now()}`,
                  topicId: newId,
                  section: primaryCreated.sec,
                  noteTitle: title,
                  notePath: createdPath,
                  diffType: "addition",
                  additions: createdSections.reduce((acc, s) => acc + s.lines.length, 0),
                  deletions: 0,
                  diffAdded: primaryCreated.lines,
                  diffRemoved: [],
                  beforeMarkdown: "",
                  afterMarkdown: primaryCreated.lines.join("\n"),
                  userMessageId: turnNow?.userMessageId,
                  assistantMessageId: turnNow?.assistantMessageId,
                },
              ]);
            }
            await refreshTree();
            await api.aiResolveMcpToolCall(requestId, true, {
              id: newId,
              title,
              parent_id: parentId,
              message: `Created note '${title}' (id=${newId}).`,
            });
            return;
          }

          if (toolName === "create_module") {
            const title = String(args?.title ?? "").trim();
            if (!title) {
              await api.aiResolveMcpToolCall(requestId, false, "create_module requires a non-empty title");
              return;
            }
            let parentId: number | null = curScopedId;
            if (args?.parent_id !== undefined || args?.parent_path !== undefined) {
              if (args?.parent_id === null && !args?.parent_path) {
                if (curScopedId !== null) {
                  await api.aiResolveMcpToolCall(
                    requestId,
                    false,
                    "Cannot create modules outside the active Module View.",
                  );
                  return;
                }
                parentId = null;
              } else {
                const parentTopic = resolveTargetTopic(args?.parent_id, args?.parent_path);
                if (!parentTopic || !parentTopic.is_module || !isInScope(parentTopic.id)) {
                  await api.aiResolveMcpToolCall(
                    requestId,
                    false,
                    "Target parent module is invalid or outside the active Module View.",
                  );
                  return;
                }
                parentId = parentTopic.id;
              }
            }

            const newId = await api.createTopic(title, parentId, true);
            const rawOv = String(args?.overview_markdown ?? "");
            if (rawOv.trim()) {
              const safeOv = stripDangerousRawHtmlAndRemoteImages(rawOv);
              const html = markdownAndLatexToHtml(safeOv) || "<p></p>";
              await api.saveNote(newId, "OVERVIEW", html, true);
            } else {
              await api.saveNote(newId, "OVERVIEW", "<p></p>", true);
            }
            await refreshTree();
            await api.aiResolveMcpToolCall(requestId, true, {
              id: newId,
              title,
              parent_id: parentId,
              message: `Created module '${title}' (id=${newId}).`,
            });
            return;
          }

          if (toolName === "move_items") {
            const rawIds = Array.isArray(args?.ids) ? args.ids : [];
            const rawPaths = Array.isArray(args?.paths) ? args.paths : [];
            const targetTopics: TopicNode[] = [];
            const seenTargets = new Set<number>();

            for (const rid of rawIds) {
              const t = resolveTargetTopic(rid, null);
              if (!t) {
                await api.aiResolveMcpToolCall(requestId, false, `Item id=${rid} not found.`);
                return;
              }
              if (!seenTargets.has(t.id)) {
                seenTargets.add(t.id);
                targetTopics.push(t);
              }
            }
            for (const rp of rawPaths) {
              const t = resolveTargetTopic(null, rp);
              if (!t) {
                await api.aiResolveMcpToolCall(requestId, false, `Item path=${rp} not found.`);
                return;
              }
              if (!seenTargets.has(t.id)) {
                seenTargets.add(t.id);
                targetTopics.push(t);
              }
            }
            if (targetTopics.length === 0) {
              await api.aiResolveMcpToolCall(
                requestId,
                false,
                "move_items requires at least one item in ids or paths.",
              );
              return;
            }

            let targetParentId: number | null = null;
            let targetParentPath = "All Notes";
            if (args?.target_parent_id === null && !args?.target_parent_path) {
              if (curScopedId !== null) {
                await api.aiResolveMcpToolCall(
                  requestId,
                  false,
                  "Cannot move items out of the active Module View to root.",
                );
                return;
              }
              targetParentId = null;
            } else {
              const destTopic = resolveTargetTopic(args?.target_parent_id, args?.target_parent_path);
              if (!destTopic || !destTopic.is_module || !isInScope(destTopic.id)) {
                await api.aiResolveMcpToolCall(
                  requestId,
                  false,
                  "Target parent module is invalid, not a module, or outside the active Module View.",
                );
                return;
              }
              targetParentId = destTopic.id;
              targetParentPath = buildTopicPath(destTopic, byId);
            }

            for (const t of targetTopics) {
              if (!isInScope(t.id) || t.id === curScopedId) {
                await api.aiResolveMcpToolCall(
                  requestId,
                  false,
                  `Access denied or invalid move for "${buildTopicPath(t, byId)}" under active Module View.`,
                );
                return;
              }
            }

            for (const t of targetTopics) {
              await api.moveTopic(t.id, targetParentId);
            }
            await refreshTree();
            await api.aiResolveMcpToolCall(requestId, true, {
              moved_count: targetTopics.length,
              moved_ids: targetTopics.map((t) => t.id),
              target_parent_id: targetParentId,
              target_parent_path: targetParentPath,
              message: `Moved ${targetTopics.length} item(s) to ${targetParentPath}.`,
            });
            return;
          }

          await api.aiResolveMcpToolCall(requestId, false, `Unsupported tool: ${toolName}`);
        } catch (err) {
          await api.aiResolveMcpToolCall(requestId, false, String(err)).catch(() => {});
        }
      },
    )
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      unlisten?.();
    };
  }, [refreshTree]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setShowGlobalSearch((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setKnowledgeVisible(true);
        setKnowledgeTab("ANTIGRAVITY");
        window.requestAnimationFrame(() => {
          aiInputRef.current?.focus();
        });
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidePanelVisible((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSelectTopic = useCallback((id: number) => {
    setOpenTabIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setActiveTopicId(id);
    setReviewTabActive(false);
  }, []);

  const handleCloseTab = useCallback(
    (id: number) => {
      setOpenTabIds((prev) => {
        const next = prev.filter((x) => x !== id);
        if (activeTopicId === id) {
          const idx = prev.indexOf(id);
          const fallback = next[Math.min(idx, next.length - 1)] ?? null;
          setActiveTopicId(fallback);
        }
        return next;
      });
    },
    [activeTopicId],
  );

  const handleTogglePin = useCallback((id: number) => {
    setPinnedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const handleToggleLock = useCallback((id: number) => {
    setLockedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const sideDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const knowledgeDragRef = useRef<{ startX: number; startW: number } | null>(null);

  const handleSideDragStart = useCallback(
    (clientX: number) => {
      sideDragRef.current = { startX: clientX, startW: sideWidth };
    },
    [sideWidth],
  );
  const handleSideDragMove = useCallback((clientX: number) => {
    const drag = sideDragRef.current;
    if (!drag) return;
    setSideWidth(Math.max(200, Math.min(460, drag.startW + (clientX - drag.startX))));
  }, []);
  const handleSideDragEnd = useCallback(
    (clientX?: number) => {
      const drag = sideDragRef.current;
      sideDragRef.current = null;
      if (drag && typeof clientX === "number") {
        const finalW = Math.max(200, Math.min(460, drag.startW + (clientX - drag.startX)));
        setSideWidth(finalW);
        persistState({ side_width: String(finalW) });
      }
    },
    [persistState],
  );

  const handleKnowledgeDragStart = useCallback(
    (clientX: number) => {
      knowledgeDragRef.current = { startX: clientX, startW: knowledgeWidth };
      api.refBrowserSetInteractive(false).catch(() => {});
    },
    [knowledgeWidth],
  );
  const handleKnowledgeDragMove = useCallback((clientX: number) => {
    const drag = knowledgeDragRef.current;
    if (!drag) return;
    setKnowledgeWidth(Math.max(400, Math.min(820, drag.startW - (clientX - drag.startX))));
  }, []);
  const handleKnowledgeDragEnd = useCallback(
    (clientX?: number) => {
      const drag = knowledgeDragRef.current;
      knowledgeDragRef.current = null;
      api.refBrowserSetInteractive(true).catch(() => {});
      if (drag && typeof clientX === "number") {
        const finalW = Math.max(400, Math.min(820, drag.startW - (clientX - drag.startX)));
        setKnowledgeWidth(finalW);
        persistState({ knowledge_width: String(finalW) });
      }
    },
    [persistState],
  );

  const handleToggleSidePanel = useCallback(() => {
    if (knowledgeMax) {
      setKnowledgeMax(false);
      setSidePanelVisible(true);
    } else {
      setSidePanelVisible((v) => !v);
    }
  }, [knowledgeMax]);

  const handleToggleKnowledge = useCallback(() => {
    if (knowledgeMax) {
      setKnowledgeMax(false);
      setKnowledgeVisible(false);
    } else {
      setKnowledgeVisible((v) => !v);
    }
  }, [knowledgeMax]);

  const handleExportMarkdown = useCallback(() => {
    exportActionsRef.current?.exportMarkdown();
  }, []);

  const handleExportFolium = useCallback(() => {
    exportActionsRef.current?.exportFolium();
  }, []);

  const handleOpenSettings = useCallback(() => setShowSettings(true), []);
  const handleCollapseSidebar = useCallback(() => setSidePanelVisible(false), []);
  const handleToggleKnowledgeMax = useCallback(() => setKnowledgeMax((m) => !m), []);
  const handleJumpToPos = useCallback((pos: number) => jumpToPosRef.current?.(pos), []);
  const handleLiveDocHashChange = useCallback((topicId: number | null, hash: string | null) => {
    if (topicId === null || hash === null) return;
    const sec = activeEditorSectionRef.current;
    setLiveDocHashes((prev) => {
      const key = `${topicId}:${sec}`;
      if (prev[key] === hash) return prev;
      return { ...prev, [key]: hash };
    });
  }, []);

  const applySingleProposal = useCallback(async (target: StagedProposal): Promise<boolean> => {
    const bridge = aiEditorBridgeRef.current;
    if (!bridge) return false;
    const isLiveTarget =
      target.plan.topicId === activeTopicIdRef.current &&
      target.plan.section === activeEditorSectionRef.current;

    if (isLiveTarget) {
      const snapBefore = bridge.getActiveSnapshot();
      const prevHtml =
        snapBefore.html ??
        bridge.getCachedHtml(target.plan.topicId, target.plan.section) ??
        "<p></p>";
      const res = bridge.applyProposal(target.plan);
      if (!res.ok) return false;
      setProposals((prev) =>
        prev.map((p) =>
          p.id === target.id
            ? { ...p, status: "applied", appliedLive: true, previousHtml: prevHtml }
            : p,
        ),
      );
      return true;
    }

    // Cross-note proposal: apply safely against cached/DB HTML and persist
    if (lockedIdsRef.current.includes(target.plan.topicId)) return false;
    let html = bridge.getCachedHtml(target.plan.topicId, target.plan.section);
    if (html === undefined) {
      const note = await api.getNote(target.plan.topicId, target.plan.section);
      const raw = note?.content ?? "";
      const trimmed = raw.trim();
      if (trimmed && !trimmed.startsWith("<") && looksLikeMarkdownOrMath(raw)) {
        html = markdownAndLatexToHtml(raw, undefined, {
          parseQaCards:
            target.plan.section === "QUESTIONS" || target.plan.section === "QUESTIONS_STUDY",
        });
      } else {
        html = raw;
      }
    }
    const previousHtml = html || "<p></p>";
    const res = bridge.applyProposalToHtml(previousHtml, target.plan);
    if (!res.ok) return false;

    bridge.setCachedHtml(target.plan.topicId, target.plan.section, res.nextHtml);
    await api.saveNote(target.plan.topicId, target.plan.section, res.nextHtml, true);
    setLiveDocHashes((prev) => ({
      ...prev,
      [`${target.plan.topicId}:${target.plan.section}`]: res.nextHash,
    }));
    setProposals((prev) =>
      prev.map((p) =>
        p.id === target.id ? { ...p, status: "applied", appliedLive: false, previousHtml } : p,
      ),
    );
    return true;
  }, []);

  const handleAcceptProposal = useCallback(
    (id: string) => {
      const target = proposalsRef.current.find((p) => p.id === id);
      if (!target || target.status !== "pending") return;
      void applySingleProposal(target);
    },
    [applySingleProposal],
  );

  const handleRejectProposal = useCallback((id: string) => {
    setProposals((prev) => prev.map((p) => (p.id === id ? { ...p, status: "rejected" } : p)));
    setTurnChangedNotes((prev) => prev.filter((c) => c.proposalId !== id));
  }, []);

  const handleAcceptAllProposals = useCallback(() => {
    const pending = proposalsRef.current.filter((p) => p.status === "pending");
    void (async () => {
      for (const p of pending) {
        await applySingleProposal(p);
      }
    })();
  }, [applySingleProposal]);

  const handleRejectAllProposals = useCallback(() => {
    const pendingIds = new Set(
      proposalsRef.current.filter((p) => p.status === "pending").map((p) => p.id),
    );
    setProposals((prev) =>
      prev.map((p) => (p.status === "pending" ? { ...p, status: "rejected" } : p)),
    );
    setTurnChangedNotes((prev) => prev.filter((c) => !c.proposalId || !pendingIds.has(c.proposalId)));
  }, []);

  const handleUndoTurn = useCallback((userMessageIds: string[]) => {
    const idSet = new Set(userMessageIds);
    const matching = proposalsRef.current.filter(
      (p) => p.status === "applied" && p.userMessageId && idSet.has(p.userMessageId),
    );
    if (matching.length === 0) return;

    const bridge = aiEditorBridgeRef.current;
    const revertedIds = new Set<string>();
    const hashUpdates: Record<string, string> = {};

    for (const target of [...matching].reverse()) {
      if (target.previousHtml !== undefined) {
        const prevHtml = target.previousHtml;
        if (bridge) {
          bridge.restoreHtml(target.plan.topicId, target.plan.section, prevHtml);
          const conv = bridge.convertHtmlToMarkdown(prevHtml);
          hashUpdates[`${target.plan.topicId}:${target.plan.section}`] = conv.hash;
        } else {
          void api.saveNote(target.plan.topicId, target.plan.section, prevHtml, true);
        }
        revertedIds.add(target.id);
      } else if (
        target.appliedLive &&
        target.plan.topicId === activeTopicIdRef.current &&
        target.plan.section === activeEditorSectionRef.current &&
        bridge?.undoLastEdit()
      ) {
        revertedIds.add(target.id);
      }
    }

    if (Object.keys(hashUpdates).length > 0) {
      setLiveDocHashes((prev) => ({ ...prev, ...hashUpdates }));
    }
    if (revertedIds.size > 0) {
      setProposals((prev) =>
        prev.map((p) => (revertedIds.has(p.id) ? { ...p, status: "rejected" } : p)),
      );
      setTurnChangedNotes((prev) =>
        prev.filter((c) => !c.proposalId || !revertedIds.has(c.proposalId)),
      );
    }
  }, []);

  const handleSelectProposalTarget = useCallback(
    (topicId: number, section: string) => {
      handleSelectTopic(topicId);
      aiEditorBridgeRef.current?.switchToSection(section);
    },
    [handleSelectTopic],
  );

  // Sync inline Canvas review decorations in editor whenever proposals, active note/section, or hashes change
  useEffect(() => {
    const bridge = aiEditorBridgeRef.current;
    if (!bridge) return;
    const pendingItems = proposals
      .filter((p) => p.status === "pending")
      .map((p) => {
        const knownHash = liveDocHashes[`${p.plan.topicId}:${p.plan.section}`];
        const stale =
          (knownHash !== undefined && knownHash !== p.plan.baseHash) ||
          lockedIds.includes(p.plan.topicId);
        return { id: p.id, plan: p.plan, stale };
      });
    bridge.setPendingHighlights(pendingItems, {
      onAccept: handleAcceptProposal,
      onReject: handleRejectProposal,
    });
  }, [
    proposals,
    activeTopicId,
    activeEditorSection,
    liveDocHashes,
    lockedIds,
    handleAcceptProposal,
    handleRejectProposal,
  ]);

  const handleClearChatProposals = useCallback(() => {
    setProposals([]);
  }, []);

  const handleOpenReviewChanges = useCallback(
    (session: Omit<ReviewChangesSession, "triggerScroll">) => {
      setReviewSession((prev) => ({
        ...session,
        triggerScroll: (prev?.triggerScroll ?? 0) + 1,
      }));
      setReviewTabActive(false);
      setKnowledgeMax(false);
      const targetItem =
        (session.focusedNoteId
          ? session.items.find((it) => it.id === session.focusedNoteId)
          : undefined) ?? session.items[0];
      if (targetItem) {
        handleSelectProposalTarget(targetItem.topicId, targetItem.section);
      }
    },
    [handleSelectProposalTarget],
  );

  const handleCloseReviewChanges = useCallback(() => {
    setReviewTabActive(false);
    setReviewSession(null);
  }, []);

  const anyOverlayOpen =
    showGlobalSearch || showSettings || editorOverlayOpen || titleExportOpen;

  if (!hydrated) {
    return (
      <div
        style={{
          width: "100vw",
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#121212",
        }}
      >
        <TitleBar
        showControls
        sidePanelVisible={sidePanelVisible && !knowledgeMax}
        onToggleSidePanel={handleToggleSidePanel}
        knowledgeVisible={knowledgeVisible}
        onToggleKnowledge={handleToggleKnowledge}
        canExport={Boolean(activeTopicId) && !knowledgeMax}
        onExportMarkdown={handleExportMarkdown}
        onExportFolium={handleExportFolium}
        onExportMenuOpenChange={setTitleExportOpen}
      />
        <div style={{ flex: 1 }} />
      </div>
    );
  }

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        backgroundColor: "#121212",
        color: "#ffffff",
      }}
    >
      <TitleBar
        showControls
        sidePanelVisible={sidePanelVisible && !knowledgeMax}
        onToggleSidePanel={handleToggleSidePanel}
        knowledgeVisible={knowledgeVisible}
        onToggleKnowledge={handleToggleKnowledge}
        canExport={Boolean(activeTopicId) && !knowledgeMax}
        onExportMarkdown={handleExportMarkdown}
        onExportFolium={handleExportFolium}
        onExportMenuOpenChange={setTitleExportOpen}
      />
      <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
      {sidePanelVisible && !knowledgeMax ? (
        <>
          <div style={{ width: sideWidth, flexShrink: 0, display: "flex" }}>
            <NotesSidebar
              topics={topics}
              selectedTopicId={activeTopicId}
              onSelectTopic={handleSelectTopic}
              onTreeChanged={refreshTree}
              onFlushBeforeExport={flushAllEditors}
              onOpenSettings={handleOpenSettings}
              onCollapseSidebar={handleCollapseSidebar}
              scopedRootId={scopedRootId}
              onChangeScopedRootId={setScopedRootId}
              initialAppState={initialAppState}
              onPersistState={persistState}
            />
          </div>
          <SidebarResizer
            onDragStart={handleSideDragStart}
            onDragMove={handleSideDragMove}
            onDragEnd={handleSideDragEnd}
            title="Drag to resize Explorer"
          />
        </>
      ) : (
        !knowledgeMax && (
          <div
            style={{
              width: 48,
              backgroundColor: "#181818",
              borderRight: "1px solid #2A2A2A",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "12px 0",
              flexShrink: 0,
            }}
          >
            <button
              className="icon-hover-btn icon-hover-btn--active"
              type="button"
              onClick={() => setSidePanelVisible(true)}
              title="Expand Explorer (Ctrl+B)"
              style={{
                width: 36,
                height: 36,
                borderRadius: 7,
                border: "none",
                borderLeft: "3px solid #B48EAD",
                backgroundColor: "#2D2036",
                color: "#B48EAD",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <FolderTree size={19} />
            </button>

            <button
              className="icon-hover-btn"
              type="button"
              onClick={() => setShowSettings(true)}
              title="Folium Settings"
              style={{
                width: 36,
                height: 36,
                borderRadius: 7,
                border: "none",
                backgroundColor: "transparent",
                color: "#8E8E93",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Settings size={19} />
            </button>
          </div>
        )
      )}

      <div
        style={{
          display: knowledgeMax ? "none" : "flex",
          flex: 1,
          minWidth: 0,
          height: "100%",
          overflow: "hidden",
        }}
      >
        <NoteEditorView
          openTabIds={openTabIds}
          activeTopicId={activeTopicId}
          pinnedIds={pinnedIds}
          lockedIds={lockedIds}
          topicsById={topicsById}
          onSelectTopic={handleSelectTopic}
          onCloseTab={handleCloseTab}
          onTogglePin={handleTogglePin}
          onToggleLock={handleToggleLock}
          onOutlineChange={setOutlineItems}
          jumpToPosRef={jumpToPosRef}
          exportActionsRef={exportActionsRef}
          aiEditorBridgeRef={aiEditorBridgeRef}
          onActiveSectionChange={setActiveEditorSection}
          onLiveDocHashChange={handleLiveDocHashChange}
          hasPendingProposalsRef={hasPendingProposalsRef}
          onOverlayOpenChange={setEditorOverlayOpen}
          initialAppState={initialAppState}
          onPersistState={persistState}
          registerFlush={registerFlush}
          reviewSession={reviewSession}
          reviewActive={reviewTabActive}
          proposals={proposals}
          onActivateReviewTab={() => setReviewTabActive(true)}
          onCloseReviewTab={handleCloseReviewChanges}
          onAcceptProposal={handleAcceptProposal}
          onRejectProposal={handleRejectProposal}
          onOpenReviewNote={handleSelectProposalTarget}
        />
      </div>

      {knowledgeVisible && !knowledgeMax && (
        <SidebarResizer
          onDragStart={handleKnowledgeDragStart}
          onDragMove={handleKnowledgeDragMove}
          onDragEnd={handleKnowledgeDragEnd}
          title="Drag to resize Reference Panel"
        />
      )}
      <div
        style={{
          width: knowledgeMax ? "100%" : knowledgeWidth,
          minWidth: knowledgeMax ? 0 : 400,
          flex: knowledgeMax ? 1 : undefined,
          flexShrink: 0,
          display: knowledgeVisible ? "flex" : "none",
        }}
      >
        <KnowledgePanel
          visible={knowledgeVisible}
          suspendWebview={anyOverlayOpen}
          maximized={knowledgeMax}
          activeTab={knowledgeTab}
          onChangeTab={setKnowledgeTab}
          onToggleMaximize={handleToggleKnowledgeMax}
          outlineItems={outlineItems}
          onJumpToPos={handleJumpToPos}
          initialRefUrl={initialAppState["ref_browser_url"] || ""}
          initialRefTabsJson={initialAppState["ref_browser_tabs"] || ""}
          initialRefActiveTabId={initialAppState["ref_browser_active_tab_id"] || ""}
          initialAiChatId={initialAppState["active_ai_chat_id"] || ""}
          initialAiChatScrollJson={initialAppState["ai_chat_scroll_positions"] || ""}
          appHydrated={hydrated}
          onPersistState={persistState}
          onRegisterFlushHandler={registerFlush}
          aiStatus={aiStatus}
          aiInitializing={aiInitializing}
          onAiStatusChange={setAiStatus}
          activeTopic={activeTopicId ? topicsById.get(activeTopicId) ?? null : null}
          activeSection={activeEditorSection}
          activeIsLocked={activeTopicId ? lockedIds.includes(activeTopicId) : false}
          lockedIds={lockedIds}
          scopedModule={scopedModuleContext}
          activeModule={activeModuleContext}
          aiScopeMode={aiScopeMode}
          onChangeAiScopeMode={setAiScopeMode}
          onChangeScopedModule={setScopedRootId}
          onOpenTopic={handleSelectTopic}
          onSelectProposalTarget={handleSelectProposalTarget}
          liveDocHashes={liveDocHashes}
          proposals={proposals}
          turnChangedNotes={turnChangedNotes}
          onAcceptProposal={handleAcceptProposal}
          onRejectProposal={handleRejectProposal}
          onAcceptAllProposals={handleAcceptAllProposals}
          onRejectAllProposals={handleRejectAllProposals}
          onUndoTurn={handleUndoTurn}
          onActiveTurnChange={(turn) => {
            activeTurnRef.current = turn;
          }}
          onClearChatProposals={handleClearChatProposals}
          onReplaceProposals={setProposals}
          onReplaceTurnChangedNotes={setTurnChangedNotes}
          onOpenReviewChanges={handleOpenReviewChanges}
          onCloseReviewChanges={handleCloseReviewChanges}
          aiInputRef={aiInputRef}
        />
      </div>

      <SearchOverlay
        visible={showGlobalSearch}
        onClose={() => setShowGlobalSearch(false)}
        onSelectResult={(topicId) => {
          setShowGlobalSearch(false);
          handleSelectTopic(topicId);
        }}
      />

      {showSettings && (
        <SettingsModal
          dbPath={dbPath}
          aiStatus={aiStatus}
          aiInitializing={aiInitializing}
          onAiStatusChange={setAiStatus}
          onClose={() => setShowSettings(false)}
        />
      )}
      </div>
    </div>
  );
};

export default App;
