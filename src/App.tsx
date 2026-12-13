import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { FolderTree, Settings } from "lucide-react";
import { api } from "./api";
import { KnowledgePanel, type OutlineEntry } from "./components/KnowledgePanel";
import { NoteEditorView } from "./components/NoteEditorView";
import { NotesSidebar } from "./components/NotesSidebar";
import { SearchOverlay } from "./components/SearchOverlay";
import { SettingsModal } from "./components/SettingsModal";
import { SidebarResizer } from "./components/SidebarResizer";
import { TitleBar } from "./components/TitleBar";
import type { TopicNode } from "./types";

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
  const [knowledgeTab, setKnowledgeTab] = useState<"REFERENCE" | "OUTLINE">("REFERENCE");
  const [knowledgeWidth, setKnowledgeWidth] = useState(450);
  const [outlineItems, setOutlineItems] = useState<OutlineEntry[]>([]);

  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [editorOverlayOpen, setEditorOverlayOpen] = useState(false);
  const [titleExportOpen, setTitleExportOpen] = useState(false);
  const [dbPath, setDbPath] = useState("");

  const jumpToPosRef = useRef<((pos: number) => void) | null>(null);
  const exportActionsRef = useRef<{ exportMarkdown: () => void; exportFolium: () => void } | null>(null);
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
        if (savedKTab === "REFERENCE" || savedKTab === "OUTLINE") {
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
  }, [hydrated, topics, topicsById, activeTopicId]);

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
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setShowGlobalSearch((prev) => !prev);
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
          onOverlayOpenChange={setEditorOverlayOpen}
          initialAppState={initialAppState}
          onPersistState={persistState}
          registerFlush={registerFlush}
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
          onPersistState={persistState}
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
        <SettingsModal dbPath={dbPath} onClose={() => setShowSettings(false)} />
      )}
      </div>
    </div>
  );
};

export default App;
