import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  Globe,
  Maximize2,
  Minimize2,
  Monitor,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import { api } from "../api";
import type { AiStatusSnapshot } from "../lib/aiStateMachine";
import { renderKatexToHtml } from "../lib/katexExtension";
import type { TopicNode } from "../types";
import {
  AntigravityPanel,
  type AiModuleScopeMode,
  type ReviewChangesSession,
  type ScopedModuleContext,
  type StagedProposal,
  type TurnChangedNote,
} from "./AntigravityPanel";

export interface OutlinePart {
  type: "text" | "math";
  value: string;
}

export interface OutlineEntry {
  badge: string;
  text: string;
  tex?: string;
  parts?: OutlinePart[];
  pos: number;
}

interface BrowserTab {
  id: string;
  title: string;
  url: string | null;
}

export type RightPanelTab = "REFERENCE" | "OUTLINE" | "ANTIGRAVITY";

interface KnowledgePanelProps {
  visible: boolean;
  suspendWebview?: boolean;
  maximized: boolean;
  activeTab: RightPanelTab;
  onChangeTab: (tab: RightPanelTab) => void;
  onToggleMaximize: () => void;
  outlineItems: OutlineEntry[];
  onJumpToPos: (pos: number) => void;
  initialRefUrl?: string;
  initialRefTabsJson?: string;
  initialRefActiveTabId?: string;
  initialAiChatId?: string;
  initialAiChatScrollJson?: string;
  appHydrated?: boolean;
  onPersistState?: (patch: Record<string, string>) => void;
  onRegisterFlushHandler?: (fn: () => Promise<void>) => () => void;
  aiStatus: AiStatusSnapshot;
  aiInitializing?: boolean;
  onAiStatusChange: (next: AiStatusSnapshot) => void;
  activeTopic: TopicNode | null;
  activeSection: string;
  activeIsLocked: boolean;
  lockedIds: number[];
  scopedModule: ScopedModuleContext | null;
  activeModule?: ScopedModuleContext | null;
  aiScopeMode?: AiModuleScopeMode;
  onChangeAiScopeMode?: (mode: AiModuleScopeMode) => void;
  onChangeScopedModule: (id: number | null) => void;
  onOpenTopic: (id: number) => void;
  onSelectProposalTarget?: (topicId: number, section: string) => void;
  liveDocHashes: Record<string, string>;
  proposals: StagedProposal[];
  turnChangedNotes?: TurnChangedNote[];
  onAcceptProposal: (id: string) => void;
  onRejectProposal: (id: string) => void;
  onAcceptAllProposals: () => void;
  onRejectAllProposals: () => void;
  onUndoTurn?: (userMessageIds: string[]) => void;
  onActiveTurnChange?: (turn: { userMessageId: string; assistantMessageId: string } | null) => void;
  onClearChatProposals: () => void;
  onReplaceProposals?: (next: StagedProposal[]) => void;
  onReplaceTurnChangedNotes?: (next: TurnChangedNote[]) => void;
  onOpenReviewChanges?: (session: Omit<ReviewChangesSession, "triggerScroll">) => void;
  onCloseReviewChanges?: () => void;
  aiInputRef?: React.RefObject<HTMLTextAreaElement>;
}

const QUICK_SITES: ReadonlyArray<{ label: string; url: string }> = [
  { label: "ChatGPT", url: "https://chatgpt.com" },
  { label: "YouTube", url: "https://www.youtube.com" },
  { label: "Wikipedia", url: "https://en.wikipedia.org" },
  { label: "Google", url: "https://www.google.com" },
];

function createTabId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith("http://") || s.startsWith("https://") || s.startsWith("file://")) return s;
  if (/^[a-zA-Z]:[\\/]/.test(s)) return `file:///${s.replace(/\\/g, "/")}`;
  if (s.includes(".") && !s.includes(" ")) return `https://${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

function labelFromUrl(url: string | null): string {
  if (!url) return "New Tab";
  if (url.startsWith("file://")) {
    const parts = url.split("/");
    return decodeURIComponent(parts[parts.length - 1] || "Local File");
  }
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

function parseInitialTabs(
  tabsJson: string,
  fallbackUrl: string,
): BrowserTab[] {
  if (tabsJson) {
    try {
      const parsed = JSON.parse(tabsJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const clean = parsed
          .filter((item) => item && typeof item.id === "string")
          .map((item) => ({
            id: String(item.id),
            title: typeof item.title === "string" && item.title.trim() ? item.title : labelFromUrl(item.url ?? null),
            url: typeof item.url === "string" && item.url.trim() ? item.url : null,
          }));
        if (clean.length > 0) return clean;
      }
    } catch {
      // Ignore malformed stored JSON
    }
  }
  if (fallbackUrl && fallbackUrl.trim()) {
    return [{ id: "t1", title: labelFromUrl(fallbackUrl), url: fallbackUrl.trim() }];
  }
  return [{ id: "t1", title: "New Tab", url: null }];
}

const OutlineRow: React.FC<{
  item: OutlineEntry;
  onJumpToPos: (pos: number) => void;
}> = React.memo(({ item: it, onJumpToPos }) => (
  <div
    className="folium-outline-row"
    onClick={() => onJumpToPos(it.pos)}
    style={{
      display: "flex",
      alignItems: "center",
      gap: 10,
      padding: "6px 10px",
      borderRadius: 5,
      cursor: "pointer",
      background: "transparent",
      minWidth: 0,
    }}
  >
    <span
      style={{
        minWidth: 38,
        flexShrink: 0,
        textAlign: "right",
        color: "#B48EAD",
        fontWeight: 700,
        fontSize: 12,
      }}
    >
      [{it.badge}]
    </span>
    {it.tex ? (
      <span
        className="folium-outline-math"
        style={{ flex: 1, minWidth: 0 }}
        dangerouslySetInnerHTML={{ __html: renderKatexToHtml(it.tex, false) }}
      />
    ) : it.parts && it.parts.length > 0 ? (
      <span
        style={{
          flex: 1,
          minWidth: 0,
          color: "#fff",
          fontSize: 13,
          lineHeight: 1.45,
          wordBreak: "break-word",
        }}
      >
        {it.parts.map((part, pIdx) =>
          part.type === "math" ? (
            <span
              key={pIdx}
              className="folium-outline-math"
              dangerouslySetInnerHTML={{
                __html: renderKatexToHtml(part.value, false),
              }}
            />
          ) : (
            <React.Fragment key={pIdx}>{part.value}</React.Fragment>
          ),
        )}
      </span>
    ) : (
      <span
        style={{
          flex: 1,
          minWidth: 0,
          color: "#fff",
          fontSize: 13,
          lineHeight: 1.45,
          wordBreak: "break-word",
        }}
      >
        {it.text}
      </span>
    )}
  </div>
));

export const KnowledgePanel: React.FC<KnowledgePanelProps> = React.memo(({
  visible,
  suspendWebview = false,
  maximized,
  activeTab,
  onChangeTab,
  onToggleMaximize,
  outlineItems,
  onJumpToPos,
  initialRefUrl = "",
  initialRefTabsJson = "",
  initialRefActiveTabId = "",
  initialAiChatId = "",
  initialAiChatScrollJson = "",
  appHydrated = false,
  onPersistState,
  onRegisterFlushHandler,
  aiStatus,
  aiInitializing,
  onAiStatusChange,
  activeTopic,
  activeSection,
  activeIsLocked,
  lockedIds,
  scopedModule,
  activeModule = null,
  aiScopeMode = "all",
  onChangeAiScopeMode,
  onChangeScopedModule,
  onOpenTopic,
  onSelectProposalTarget,
  liveDocHashes,
  proposals,
  turnChangedNotes,
  onAcceptProposal,
  onRejectProposal,
  onAcceptAllProposals,
  onRejectAllProposals,
  onUndoTurn,
  onActiveTurnChange,
  onClearChatProposals,
  onReplaceProposals,
  onReplaceTurnChangedNotes,
  onOpenReviewChanges,
  onCloseReviewChanges,
  aiInputRef,
}) => {
  const initialTabs = useMemo(
    () => parseInitialTabs(initialRefTabsJson, initialRefUrl),
    [initialRefTabsJson, initialRefUrl],
  );
  const [browserTabs, setBrowserTabs] = useState<BrowserTab[]>(initialTabs);
  const [activeBrowserTabId, setActiveBrowserTabId] = useState<string>(() => {
    if (initialRefActiveTabId && initialTabs.some((t) => t.id === initialRefActiveTabId)) {
      return initialRefActiveTabId;
    }
    return initialTabs[0].id;
  });

  const activeBrowserTab =
    browserTabs.find((t) => t.id === activeBrowserTabId) ?? browserTabs[0];

  const [urlInput, setUrlInput] = useState<string>(activeBrowserTab?.url ?? "");
  const browserSlotRef = useRef<HTMLDivElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const urlInputFocusedRef = useRef(false);
  const navigatedTabsRef = useRef<Set<string>>(new Set());
  const activeBrowserTabIdRef = useRef(activeBrowserTab.id);
  activeBrowserTabIdRef.current = activeBrowserTab.id;
  const lastBoundKeyRef = useRef<string>("");

  const persistTabs = useCallback(
    (tabs: BrowserTab[], nextActiveId: string) => {
      const active = tabs.find((t) => t.id === nextActiveId) ?? tabs[0];
      onPersistState?.({
        ref_browser_tabs: JSON.stringify(tabs),
        ref_browser_active_tab_id: nextActiveId,
        ref_browser_url: active?.url ?? "",
      });
    },
    [onPersistState],
  );

  // Sync native WebView2 child window bounds/visibility whenever panel visibility, active browser tab, or slot size changes
  useEffect(() => {
    const syncBounds = () => {
      const tab = browserTabs.find((t) => t.id === activeBrowserTabId) ?? browserTabs[0];
      const shouldShow =
        visible && !suspendWebview && activeTab === "REFERENCE" && Boolean(tab?.url);
      const rect = shouldShow ? browserSlotRef.current?.getBoundingClientRect() : null;

      if (!shouldShow || !rect || rect.width <= 50 || rect.height <= 50 || !tab?.url) {
        if (lastBoundKeyRef.current !== "hidden") {
          lastBoundKeyRef.current = "hidden";
          api.refBrowserBounds(null, 0, 0, 0, 0, false).catch(() => {});
        }
        return;
      }

      const key = `${tab.id}|${tab.url}|${Math.round(rect.left)}|${Math.round(rect.top)}|${Math.round(rect.width)}|${Math.round(rect.height)}`;
      if (lastBoundKeyRef.current === key) return;
      lastBoundKeyRef.current = key;

      if (!navigatedTabsRef.current.has(tab.id)) {
        navigatedTabsRef.current.add(tab.id);
        api
          .refBrowserNavigate(tab.id, tab.url, rect.left, rect.top, rect.width, rect.height)
          .catch(() => {});
      } else {
        api
          .refBrowserBounds(tab.id, rect.left, rect.top, rect.width, rect.height, true)
          .catch(() => {});
      }
    };

    syncBounds();
    if (!visible || suspendWebview || activeTab !== "REFERENCE" || !activeBrowserTab?.url) {
      return;
    }

    let rafId = 0;
    const scheduleSync = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncBounds();
      });
    };
    const obs = new ResizeObserver(scheduleSync);
    if (browserSlotRef.current) obs.observe(browserSlotRef.current);
    window.addEventListener("resize", scheduleSync);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      obs.disconnect();
      window.removeEventListener("resize", scheduleSync);
    };
  }, [visible, suspendWebview, maximized, activeTab, activeBrowserTabId, activeBrowserTab?.url, browserTabs]);

  // Safety net: ensure all native WebView2 child views hide if KnowledgePanel ever unmounts
  useEffect(() => {
    return () => {
      api.refBrowserBounds(null, 0, 0, 0, 0, false).catch(() => {});
    };
  }, []);

  const navigateInTab = useCallback(
    (tabId: string, rawUrl: string) => {
      const target = normalizeUrl(rawUrl);
      if (!target) return;

      navigatedTabsRef.current.add(tabId);
      setUrlInput(target);
      setBrowserTabs((prev) => {
        const next = prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                url: target,
                title: t.url === target ? t.title : labelFromUrl(target),
              }
            : t,
        );
        persistTabs(next, tabId);
        return next;
      });

      const rect = browserSlotRef.current?.getBoundingClientRect();
      const x = rect?.left ?? 800;
      const y = rect?.top ?? 80;
      const w = rect && rect.width > 50 ? rect.width : 480;
      const h = rect && rect.height > 50 ? rect.height : 650;
      api.refBrowserNavigate(tabId, target, x, y, w, h).catch(() => {});
    },
    [persistTabs],
  );

  const openNewTab = useCallback(
    (initialUrl: string | null = null) => {
      const newId = createTabId();
      const normalized = initialUrl ? normalizeUrl(initialUrl) : null;
      const newTab: BrowserTab = {
        id: newId,
        title: labelFromUrl(normalized),
        url: normalized,
      };
      setBrowserTabs((prev) => {
        const next = [...prev, newTab];
        persistTabs(next, newId);
        return next;
      });
      setActiveBrowserTabId(newId);
      setUrlInput(normalized ?? "");

      if (normalized) {
        navigatedTabsRef.current.add(newId);
        const rect = browserSlotRef.current?.getBoundingClientRect();
        const x = rect?.left ?? 800;
        const y = rect?.top ?? 80;
        const w = rect && rect.width > 50 ? rect.width : 480;
        const h = rect && rect.height > 50 ? rect.height : 650;
        api.refBrowserNavigate(newId, normalized, x, y, w, h).catch(() => {});
      } else {
        api.refBrowserBounds(null, 0, 0, 0, 0, false).catch(() => {});
        window.setTimeout(() => urlInputRef.current?.focus(), 20);
      }
    },
    [persistTabs],
  );

  const switchBrowserTab = useCallback(
    (tabId: string) => {
      const target = browserTabs.find((t) => t.id === tabId);
      if (!target) return;
      setActiveBrowserTabId(tabId);
      setUrlInput(target.url ?? "");
      persistTabs(browserTabs, tabId);
    },
    [browserTabs, persistTabs],
  );

  const closeBrowserTab = useCallback(
    (tabId: string) => {
      navigatedTabsRef.current.delete(tabId);
      api.refBrowserCloseTab(tabId).catch(() => {});

      setBrowserTabs((prev) => {
        if (prev.length <= 1) {
          const resetTab: BrowserTab = { id: createTabId(), title: "New Tab", url: null };
          setActiveBrowserTabId(resetTab.id);
          setUrlInput("");
          persistTabs([resetTab], resetTab.id);
          return [resetTab];
        }
        const idx = prev.findIndex((t) => t.id === tabId);
        const next = prev.filter((t) => t.id !== tabId);
        let nextActiveId = activeBrowserTabIdRef.current;
        if (tabId === nextActiveId) {
          const fallback = next[Math.min(idx, next.length - 1)] ?? next[0];
          nextActiveId = fallback.id;
          setActiveBrowserTabId(nextActiveId);
          setUrlInput(fallback.url ?? "");
        }
        persistTabs(next, nextActiveId);
        return next;
      });
    },
    [persistTabs],
  );

  const goHome = useCallback(() => {
    const tabId = activeBrowserTab.id;
    navigatedTabsRef.current.delete(tabId);
    api.refBrowserCloseTab(tabId).catch(() => {});
    setUrlInput("");
    setBrowserTabs((prev) => {
      const next = prev.map((t) =>
        t.id === tabId ? { ...t, url: null, title: "New Tab" } : t,
      );
      persistTabs(next, tabId);
      return next;
    });
  }, [activeBrowserTab.id, persistTabs]);

  // Listen to WebView2 URL, Title, and target="_blank" events from Rust
  useEffect(() => {
    let unlistenUrl: (() => void) | null = null;
    let unlistenTitle: (() => void) | null = null;
    let unlistenNewWin: (() => void) | null = null;

    listen<{ tabId: string; url: string; loading: boolean }>(
      "ref-browser://url-changed",
      (ev) => {
        const { tabId, url } = ev.payload;
        if (!url || url === "about:blank") return;
        if (tabId === activeBrowserTabIdRef.current && !urlInputFocusedRef.current) {
          setUrlInput(url);
        }
        setBrowserTabs((prev) => {
          let changed = false;
          const next = prev.map((t) => {
            if (t.id !== tabId || t.url === url) return t;
            changed = true;
            return {
              ...t,
              url,
              title: t.title === "New Tab" ? labelFromUrl(url) : t.title,
            };
          });
          if (changed) persistTabs(next, activeBrowserTabIdRef.current);
          return changed ? next : prev;
        });
      },
    )
      .then((fn) => {
        unlistenUrl = fn;
      })
      .catch(() => {});

    listen<{ tabId: string; title: string }>(
      "ref-browser://title-changed",
      (ev) => {
        const { tabId, title } = ev.payload;
        const cleanTitle = title?.trim();
        if (!cleanTitle) return;
        setBrowserTabs((prev) => {
          let changed = false;
          const next = prev.map((t) => {
            if (t.id !== tabId || t.title === cleanTitle) return t;
            changed = true;
            return { ...t, title: cleanTitle };
          });
          if (changed) persistTabs(next, activeBrowserTabIdRef.current);
          return changed ? next : prev;
        });
      },
    )
      .then((fn) => {
        unlistenTitle = fn;
      })
      .catch(() => {});

    listen<{ url: string }>("ref-browser://open-tab", (ev) => {
      if (ev.payload?.url) {
        openNewTab(ev.payload.url);
      }
    })
      .then((fn) => {
        unlistenNewWin = fn;
      })
      .catch(() => {});

    return () => {
      unlistenUrl?.();
      unlistenTitle?.();
      unlistenNewWin?.();
    };
  }, [openNewTab, persistTabs]);

  const openLocalFile = async () => {
    const selected = await api.pickReferenceFile();
    if (typeof selected === "string" && selected) {
      navigateInTab(activeBrowserTab.id, selected);
    }
  };

  const openExternal = () => {
    const raw = activeBrowserTab.url || normalizeUrl(urlInput);
    if (!raw) return;
    api.refBrowserOpenExternal(raw).catch(() => {});
  };

  return (
    <div
      style={{
        width: "100%",
        flex: 1,
        minWidth: 0,
        height: "100%",
        background: "#000000",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      {/* Panel Header (REFERENCE / OUTLINE / Antigravity + Maximize) */}
      <div
        role="tablist"
        aria-label="Right panel views"
        style={{
          width: "100%",
          height: 38,
          background: "#181818",
          borderBottom: "1px solid #2a2a2a",
          display: "flex",
          alignItems: "center",
          padding: "0 8px",
          flexShrink: 0,
        }}
      >
        {(
          [
            { key: "REFERENCE", label: "REFERENCE" },
            { key: "OUTLINE", label: "OUTLINE" },
            { key: "ANTIGRAVITY", label: "Antigravity" },
          ] as const
        ).map((tab, idx, allTabs) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`folium-right-panel-${tab.key.toLowerCase()}`}
              tabIndex={0}
              className={`icon-hover-btn folium-focus-ring${active ? " icon-hover-btn--active" : ""}`}
              onClick={() => onChangeTab(tab.key)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight") {
                  e.preventDefault();
                  onChangeTab(allTabs[(idx + 1) % allTabs.length].key);
                } else if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  onChangeTab(allTabs[(idx - 1 + allTabs.length) % allTabs.length].key);
                }
              }}
              style={{
                height: 38,
                padding: "0 14px",
                border: "none",
                borderRadius: "4px 4px 0 0",
                borderBottom: active ? "2px solid #B48EAD" : "2px solid transparent",
                background: "transparent",
                color: active ? "#B48EAD" : "#666666",
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: 1,
                textTransform: "uppercase",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {tab.label}
            </button>
          );
        })}
        <div style={{ flex: 1, minWidth: 8 }} />
        <button
          type="button"
          className="icon-hover-btn folium-focus-ring"
          aria-label={maximized ? "Restore panel" : "Maximize panel"}
          title={maximized ? "Restore panel" : "Maximize panel"}
          onClick={onToggleMaximize}
          style={hdrBtn}
        >
          {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>

      {/* Page 0: Multi-Tab Reference Browser */}
      <div
        style={{
          flex: 1,
          width: "100%",
          display: activeTab === "REFERENCE" ? "flex" : "none",
          flexDirection: "column",
          minHeight: 0,
          minWidth: 0,
        }}
      >
        {/* Browser Tab Strip */}
        <div
          style={{
            width: "100%",
            height: 32,
            background: "#151515",
            borderBottom: "1px solid #252525",
            display: "flex",
            alignItems: "center",
            padding: "0 6px",
            gap: 4,
            flexShrink: 0,
            overflowX: "auto",
            overflowY: "hidden",
          }}
        >
          {browserTabs.map((t) => {
            const isActive = t.id === activeBrowserTab.id;
            return (
              <div
                key={t.id}
                role="button"
                tabIndex={0}
                className={`folium-row-hover${isActive ? " icon-hover-btn--active" : ""}`}
                onClick={() => switchBrowserTab(t.id)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeBrowserTab(t.id);
                  }
                }}
                title={t.url ? `${t.title} — ${t.url}` : t.title}
                style={{
                  height: 24,
                  minWidth: 88,
                  maxWidth: 164,
                  flexShrink: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "0 6px 0 8px",
                  borderRadius: 5,
                  border: isActive ? "1px solid rgba(180,142,173,0.45)" : "1px solid #282828",
                  background: isActive ? "#261e2c" : "#1c1c1c",
                  color: isActive ? "#ffffff" : "#9c9c9c",
                  fontSize: 11,
                  fontWeight: isActive ? 600 : 400,
                  cursor: "pointer",
                  userSelect: "none",
                }}
              >
                <Globe size={11} style={{ color: isActive ? "#B48EAD" : "#666666", flexShrink: 0 }} />
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {t.title || "New Tab"}
                </span>
                <button
                  type="button"
                  className="icon-hover-btn"
                  title="Close browser tab"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeBrowserTab(t.id);
                  }}
                  style={{
                    width: 16,
                    height: 16,
                    padding: 0,
                    border: "none",
                    borderRadius: 3,
                    background: "transparent",
                    color: "#888888",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="icon-hover-btn"
            title="New browser tab"
            onClick={() => openNewTab(null)}
            style={{
              width: 24,
              height: 24,
              border: "none",
              borderRadius: 5,
              background: "transparent",
              color: "#cccccc",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <Plus size={14} />
          </button>
        </div>

        {/* Navigation Toolbar */}
        <div
          style={{
            width: "100%",
            height: 38,
            background: "#1e1e1e",
            borderBottom: "1px solid #2a2a2a",
            display: "flex",
            alignItems: "center",
            gap: 3,
            padding: "0 6px",
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            className="icon-hover-btn"
            title="Back"
            disabled={!activeBrowserTab.url}
            onClick={() => api.refBrowserBack(activeBrowserTab.id).catch(() => {})}
            style={{ ...hdrBtn, opacity: activeBrowserTab.url ? 1 : 0.4 }}
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            className="icon-hover-btn"
            title="Forward"
            disabled={!activeBrowserTab.url}
            onClick={() => api.refBrowserForward(activeBrowserTab.id).catch(() => {})}
            style={{ ...hdrBtn, opacity: activeBrowserTab.url ? 1 : 0.4 }}
          >
            <ChevronRight size={15} />
          </button>
          <button
            type="button"
            className="icon-hover-btn"
            title="Reload"
            disabled={!activeBrowserTab.url}
            onClick={() => api.refBrowserReload(activeBrowserTab.id).catch(() => {})}
            style={{ ...hdrBtn, opacity: activeBrowserTab.url ? 1 : 0.4 }}
          >
            <RotateCw size={13} />
          </button>
          <input
            ref={urlInputRef}
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onFocus={(e) => {
              urlInputFocusedRef.current = true;
              e.currentTarget.select();
            }}
            onBlur={() => {
              urlInputFocusedRef.current = false;
            }}
            onKeyDown={(e) => e.key === "Enter" && navigateInTab(activeBrowserTab.id, urlInput)}
            placeholder="Paste URL, YouTube link, or search…"
            style={{
              flex: 1,
              minWidth: 0,
              height: 26,
              background: "#282828",
              border: "1px solid #333333",
              borderRadius: 5,
              padding: "0 8px",
              color: "#fff",
              fontSize: 12,
            }}
          />
          <button
            type="button"
            className="icon-hover-btn"
            title="Go"
            onClick={() => navigateInTab(activeBrowserTab.id, urlInput)}
            style={hdrBtn}
          >
            <ChevronRight size={15} />
          </button>
          <button
            type="button"
            className="icon-hover-btn"
            title="Open Local File (PDF, HTML, etc)"
            onClick={openLocalFile}
            style={hdrBtn}
          >
            <FolderOpen size={14} />
          </button>
          <button
            type="button"
            className="icon-hover-btn"
            title="Open in External Browser (Chrome / Default)"
            disabled={!activeBrowserTab.url && !urlInput.trim()}
            onClick={openExternal}
            style={{
              ...hdrBtn,
              opacity: activeBrowserTab.url || urlInput.trim() ? 1 : 0.4,
            }}
          >
            <ExternalLink size={13} />
          </button>
        </div>

        {/* Quick Links Row */}
        <div
          style={{
            width: "100%",
            height: 34,
            background: "#1a1a1a",
            borderBottom: "1px solid #2a2a2a",
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0 8px",
            flexShrink: 0,
            overflowX: "auto",
            overflowY: "hidden",
          }}
        >
          <button
            type="button"
            className={`icon-hover-btn${activeBrowserTab.url === null ? " icon-hover-btn--active" : ""}`}
            onClick={goHome}
            style={shortcutStyle(activeBrowserTab.url === null)}
          >
            Home
          </button>
          {QUICK_SITES.map(({ label, url }) => {
            const active = Boolean(
              activeBrowserTab.url?.toLowerCase().includes(label.toLowerCase()),
            );
            return (
              <button
                type="button"
                key={label}
                className={`icon-hover-btn${active ? " icon-hover-btn--active" : ""}`}
                onClick={() => navigateInTab(activeBrowserTab.id, url)}
                style={shortcutStyle(active)}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* WebView2 Host Slot */}
        <div ref={browserSlotRef} style={{ flex: 1, position: "relative", background: "#000000" }}>
          {activeBrowserTab.url === null && (
            <div
              style={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                padding: 24,
                color: "#777",
              }}
            >
              <Monitor size={42} color="#fff" strokeWidth={1.5} />
              <h2 style={{ color: "#fff", fontWeight: 500, fontSize: 18, margin: "14px 0 8px 0" }}>
                Reference Viewer
              </h2>
              <p style={{ fontSize: 12.5, maxWidth: 290, lineHeight: 1.6, margin: "0 0 18px 0" }}>
                Open ChatGPT, YouTube, PDFs, or docs side-by-side. Use <strong style={{ color: "#ccc" }}>+</strong> above to keep multiple tabs open at once.
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
                {QUICK_SITES.map(({ label, url }) => (
                  <button
                    type="button"
                    key={label}
                    className="icon-hover-box"
                    onClick={() => navigateInTab(activeBrowserTab.id, url)}
                    style={{
                      height: 30,
                      padding: "0 12px",
                      borderRadius: 6,
                      border: "1px solid #333333",
                      background: "#1e1e1e",
                      color: "#e6e6e6",
                      fontSize: 12,
                      cursor: "pointer",
                    }}
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  className="icon-hover-box"
                  onClick={openLocalFile}
                  style={{
                    height: 30,
                    padding: "0 12px",
                    borderRadius: 6,
                    border: "1px solid #333333",
                    background: "#1e1e1e",
                    color: "#e6e6e6",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  Open File
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Page 1: Outline (kept mounted so KaTeX DOM isn't rebuilt on tab switch) */}
      <div
        id="folium-right-panel-outline"
        role="tabpanel"
        style={{
          flex: 1,
          overflowY: "auto",
          padding: 15,
          background: "#000000",
          display: activeTab === "OUTLINE" ? "block" : "none",
        }}
      >
        {outlineItems.length === 0 ? (
          <div style={{ color: "#666", fontSize: 12, fontStyle: "italic", textAlign: "center", marginTop: 40 }}>
            No headings found.
          </div>
        ) : (
          <>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>Table of Contents</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {outlineItems.map((it, idx) => (
                <OutlineRow key={`${it.pos}:${it.badge}:${idx}`} item={it} onJumpToPos={onJumpToPos} />
              ))}
            </div>
          </>
        )}
      </div>

      {/* Page 2: Antigravity AI (kept mounted so streaming & chat history survive tab/note switches) */}
      <div
        id="folium-right-panel-antigravity"
        role="tabpanel"
        style={{
          flex: 1,
          minHeight: 0,
          background: "#000000",
          display: activeTab === "ANTIGRAVITY" ? "flex" : "none",
          flexDirection: "column",
        }}
      >
        <AntigravityPanel
          visible={visible && activeTab === "ANTIGRAVITY"}
          initialAiChatId={initialAiChatId}
          initialAiChatScrollJson={initialAiChatScrollJson}
          appHydrated={appHydrated}
          onPersistState={onPersistState}
          onRegisterFlushHandler={onRegisterFlushHandler}
          aiStatus={aiStatus}
          aiInitializing={aiInitializing}
          onAiStatusChange={onAiStatusChange}
          activeTopic={activeTopic}
          activeSection={activeSection}
          activeIsLocked={activeIsLocked}
          lockedIds={lockedIds}
          scopedModule={scopedModule}
          activeModule={activeModule}
          aiScopeMode={aiScopeMode}
          onChangeAiScopeMode={onChangeAiScopeMode}
          onChangeScopedModule={onChangeScopedModule}
          onOpenTopic={onOpenTopic}
          onSelectProposalTarget={onSelectProposalTarget}
          liveDocHashes={liveDocHashes}
          proposals={proposals}
          turnChangedNotes={turnChangedNotes}
          onAcceptProposal={onAcceptProposal}
          onRejectProposal={onRejectProposal}
          onAcceptAllProposals={onAcceptAllProposals}
          onRejectAllProposals={onRejectAllProposals}
          onUndoTurn={onUndoTurn}
          onActiveTurnChange={onActiveTurnChange}
          onClearChatProposals={onClearChatProposals}
          onReplaceProposals={onReplaceProposals}
          onReplaceTurnChangedNotes={onReplaceTurnChangedNotes}
          onOpenReviewChanges={onOpenReviewChanges}
          onCloseReviewChanges={onCloseReviewChanges}
          inputRefExternal={aiInputRef}
        />
      </div>
    </div>
  );
});

const hdrBtn: React.CSSProperties = {
  width: 26,
  height: 26,
  border: "none",
  borderRadius: 4,
  background: "transparent",
  color: "#cccccc",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "pointer",
  flexShrink: 0,
};

const shortcutStyle = (active: boolean): React.CSSProperties => ({
  height: 24,
  padding: "0 8px",
  borderRadius: 4,
  border: active ? "1px solid #B48EAD" : "1px solid #333333",
  background: active ? "rgba(180,142,173,0.15)" : "#242424",
  color: active ? "#B48EAD" : "#ffffff",
  fontSize: 10,
  fontWeight: active ? 700 : 400,
  cursor: "pointer",
  whiteSpace: "nowrap",
  flexShrink: 0,
});
