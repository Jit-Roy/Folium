import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileDiff,
  FileText,
  Folder,
  Gauge,
  Globe,
  History,
  Info,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { api, type AiChatSummaryDto, type AiChatThreadDto } from "../api";
import type { BlockEditPlan } from "../lib/aiBlockEdit";
import type { AiStatusSnapshot } from "../lib/aiStateMachine";
import type { TopicNode } from "../types";
import { ConsentAiDialog } from "./ConsentAiDialog";
import { SafeAgentMarkdown } from "./SafeAgentMarkdown";

export interface ScopedModuleContext {
  id: number;
  name: string;
  path: string;
  noteCount: number;
  moduleCount: number;
  treeSummary: string;
}

export interface TurnChangedNote {
  id: string;
  topicId: number;
  section: string;
  noteTitle: string;
  notePath: string;
  diffType: "addition" | "modified";
  additions: number;
  deletions: number;
  diffAdded: string[];
  diffRemoved: string[];
  beforeMarkdown?: string;
  afterMarkdown?: string;
  proposalId?: string;
  userMessageId?: string;
  assistantMessageId?: string;
}

export interface ReviewChangesSession {
  title: string;
  turnLabel?: string;
  items: TurnChangedNote[];
  focusedNoteId?: string;
  triggerScroll: number;
}

export interface StagedProposal {
  id: string;
  plan: BlockEditPlan;
  status: "pending" | "applied" | "rejected";
  noteTitle?: string;
  notePath?: string;
  appliedLive?: boolean;
  previousHtml?: string;
  userMessageId?: string;
  assistantMessageId?: string;
}

export interface ToolActivityItem {
  id: string;
  toolName: string;
  label: string;
  status: "running" | "done" | "failed" | "rejected";
  detail?: string;
}

export type ChatTimelineEntry =
  | {
      id: string;
      kind: "thought";
      text: string;
      startedAt?: number;
      endedAt?: number;
    }
  | {
      id: string;
      kind: "tool";
      tool: ToolActivityItem;
    };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  thought?: string;
  tools?: ToolActivityItem[];
  timeline?: ChatTimelineEntry[];
  changedNotes?: TurnChangedNote[];
  error?: string;
  streaming?: boolean;
  createdAt?: number;
}

interface AcpUiEventPayload {
  kind:
    | "text_chunk"
    | "thought_chunk"
    | "tool_call"
    | "permission_rejected"
    | "turn_complete"
    | "notice"
    | "process_exited"
    | "auth_url";
  sessionId?: string | null;
  text?: string | null;
  toolCallId?: string | null;
  title?: string | null;
  status?: string | null;
  rawInput?: any;
  rawOutput?: any;
  notice?: string | null;
}

interface DownloadProgressPayload {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  version: string;
}

export type AiModuleScopeMode = "all" | "current";

interface AntigravityPanelProps {
  visible: boolean;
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
  inputRefExternal?: React.RefObject<HTMLTextAreaElement>;
}

const SINGLE_NOTE_SUGGESTIONS = [
  "Summarize this note",
  "Fix grammar",
  "Make a quiz from this note",
] as const;

const MODULE_SUGGESTIONS = [
  "Summarize this module",
  "Quiz across module",
  "Organize module notes",
] as const;

const DEFAULT_EFFORT_OPTIONS = [
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
  { value: "xhigh", name: "Extra" },
] as const;

interface CatalogModelMeta {
  modelId: string;
  name: string;
  family: "gemini" | "anthropic";
  description: string;
  planRequirement: string;
}

const ANTIGRAVITY_MODEL_CATALOG: ReadonlyArray<CatalogModelMeta> = [
  {
    modelId: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    family: "gemini",
    description: "Fast Gemini 4 model for everyday note edits, study summaries, and quizzes.",
    planRequirement: "Included on all plans (Free, Plus, Pro Trial & paid plans).",
  },
  {
    modelId: "gemini-4-carbon",
    name: "Gemini 4 Carbon",
    family: "gemini",
    description: "Heavy-duty deep-reasoning Gemini model for complex multi-note synthesis.",
    planRequirement: "Available on paid Google AI Pro, Ultra, and Enterprise plans.",
  },
  {
    modelId: "gemini-4-neon",
    name: "Gemini 4 Neon",
    family: "gemini",
    description: "Flagship Gemini reasoning model with long context and Low–Extra thinking.",
    planRequirement: "Available on paid Google AI Pro, Ultra, and Enterprise plans.",
  },
  {
    modelId: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    family: "anthropic",
    description: "Anthropic Claude Opus 5.5 with extended thinking.",
    planRequirement: "Available on paid plans / Workspace admin opt-in with prepaid AI credits.",
  },
  {
    modelId: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    family: "anthropic",
    description: "Anthropic Claude Sonnet 5.5 with balanced speed and reasoning.",
    planRequirement: "Available on paid plans / Workspace admin opt-in with prepaid AI credits.",
  },
];

function stripEffortSuffixJs(id: string | null | undefined): string {
  if (!id) return "";
  return id.replace(/-(xhigh|medium|high|low|max)$/i, "");
}

function stripEffortLabelJs(name: string | null | undefined): string {
  if (!name) return "";
  return name.replace(/\s*\((XHigh|Medium|High|Low|Max)\)\s*$/i, "").trim();
}

const ModelFamilyIcon: React.FC<{ family: "gemini" | "anthropic"; dimmed?: boolean }> = ({
  family,
  dimmed = false,
}) => {
  if (family === "anthropic") {
    return (
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        style={{ flexShrink: 0, opacity: dimmed ? 0.55 : 0.92 }}
      >
        <path
          d="M8 1.5V14.5M2.37 4.75L13.63 11.25M13.63 4.75L2.37 11.25"
          stroke={dimmed ? "#C48A72" : "#D98D6F"}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      style={{ flexShrink: 0, opacity: dimmed ? 0.55 : 1 }}
    >
      <path
        d="M8 1.2C8.4 4.8 11.2 7.6 14.8 8C11.2 8.4 8.4 11.2 8 14.8C7.6 11.2 4.8 8.4 1.2 8C4.8 7.6 7.6 4.8 8 1.2Z"
        fill={dimmed ? "#7D6FA3" : "#B48EAD"}
      />
    </svg>
  );
};

const VISIBLE_MSG_STEP = 30;
const MAX_STORED_SCROLL_ENTRIES = 40;

interface ChatScrollSnapshot {
  scrollTop: number;
  atBottom: boolean;
  ratio: number;
  visibleLimit: number;
  updatedAt?: number;
}

function parseChatScrollMap(raw: string): Record<string, ChatScrollSnapshot> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    const out: Record<string, ChatScrollSnapshot> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (!v || typeof v !== "object") continue;
      const rec = v as Partial<ChatScrollSnapshot>;
      if (typeof rec.scrollTop === "number" && Number.isFinite(rec.scrollTop)) {
        out[k] = {
          scrollTop: Math.max(0, rec.scrollTop),
          atBottom: Boolean(rec.atBottom),
          ratio:
            typeof rec.ratio === "number" && Number.isFinite(rec.ratio)
              ? Math.min(1, Math.max(0, rec.ratio))
              : 0,
          visibleLimit:
            typeof rec.visibleLimit === "number" && Number.isFinite(rec.visibleLimit) && rec.visibleLimit > 0
              ? Math.round(rec.visibleLimit)
              : VISIBLE_MSG_STEP,
          updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : undefined,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function trimChatScrollMap(
  map: Record<string, ChatScrollSnapshot>,
  keepChatId?: string,
): Record<string, ChatScrollSnapshot> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_STORED_SCROLL_ENTRIES) return map;
  entries.sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0));
  const kept = entries.slice(0, MAX_STORED_SCROLL_ENTRIES);
  if (keepChatId && map[keepChatId] && !kept.some(([k]) => k === keepChatId)) {
    kept[kept.length - 1] = [keepChatId, map[keepChatId]];
  }
  return Object.fromEntries(kept);
}

function buildNormalizedTimeline(msg: ChatMessage): ChatTimelineEntry[] {
  if (Array.isArray(msg.timeline) && msg.timeline.length > 0) {
    return msg.timeline;
  }
  const out: ChatTimelineEntry[] = [];
  if (msg.thought && msg.thought.trim().length > 0) {
    out.push({
      id: `th-${msg.id}-0`,
      kind: "thought",
      text: msg.thought,
    });
  }
  for (const t of msg.tools ?? []) {
    out.push({
      id: `tl-${t.id}`,
      kind: "tool",
      tool: t,
    });
  }
  return out;
}

function appendTimelineThought(
  existing: ChatTimelineEntry[],
  delta: string,
  nowMs: number,
): ChatTimelineEntry[] {
  if (!delta) return existing;
  const list = [...existing];
  const last = list[list.length - 1];
  if (last && last.kind === "thought") {
    list[list.length - 1] = {
      ...last,
      text: last.text + delta,
      endedAt: nowMs,
    };
  } else {
    list.push({
      id: `th-${nowMs}-${list.length}`,
      kind: "thought",
      text: delta,
      startedAt: nowMs,
      endedAt: nowMs,
    });
  }
  return list;
}

function upsertTimelineTool(
  existing: ChatTimelineEntry[],
  item: ToolActivityItem,
): ChatTimelineEntry[] {
  const list = [...existing];
  const idx = list.findIndex((e) => e.kind === "tool" && e.tool.id === item.id);
  if (idx >= 0) {
    list[idx] = { id: list[idx].id, kind: "tool", tool: item };
  } else {
    list.push({ id: `tl-${item.id}`, kind: "tool", tool: item });
  }
  return list;
}

function newChatId(): string {
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function formatRelativeAge(ts?: number, nowMs?: number): string {
  if (!ts) return "";
  const diffSec = Math.max(0, Math.floor(((nowMs ?? Date.now()) - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function buildCompactHistoryContext(msgs: ChatMessage[]): string | null {
  const completed = msgs.filter((m) => !m.streaming && m.text.trim().length > 0);
  if (completed.length === 0) return null;
  const recent = completed.slice(-8);
  const lines: string[] = [];
  let total = 0;
  for (const m of recent) {
    const tag = m.role === "user" ? "User" : "Assistant";
    const snippet = m.text.trim().slice(0, 1000);
    const entry = `${tag}: ${snippet}`;
    if (total + entry.length > 5600) break;
    total += entry.length;
    lines.push(entry);
  }
  return lines.length > 0 ? lines.join("\n\n") : null;
}

function extractToolArgs(rawInput: any): { toolName: string; args: Record<string, any> } {
  if (!rawInput || typeof rawInput !== "object") {
    return { toolName: "tool", args: {} };
  }
  const toolName = String(rawInput.ToolName ?? rawInput.toolName ?? "tool");
  const args =
    rawInput.Arguments && typeof rawInput.Arguments === "object"
      ? rawInput.Arguments
      : rawInput;
  return { toolName, args };
}

function formatToolLabel(
  rawName: string,
  rawInput: any,
  status: string,
  topicNamesById?: Map<number, string>,
): string {
  const { toolName, args } = extractToolArgs(rawInput);
  const effective =
    rawName && rawName !== "call_mcp_tool" && rawName !== "tool" ? rawName : toolName;

  if (status === "rejected") {
    return `Blocked ${effective}`;
  }
  if (effective === "read_module_notes") {
    const id = Number(args.module_id);
    const title = Number.isFinite(id) ? topicNamesById?.get(id) : args.module_path;
    return title ? `Reading module "${title}"` : "Reading module notes";
  }
  if (effective === "read_note") {
    const id = Number(args.id);
    const title =
      (Number.isFinite(id) ? topicNamesById?.get(id) : undefined) ||
      (typeof args.path === "string" ? args.path : undefined);
    return title ? `Reading ${title}` : Number.isFinite(id) ? `Reading note #${id}` : "Reading note";
  }
  if (effective === "search_notes") {
    const q = typeof args.query === "string" ? args.query.trim() : "";
    return q ? `Searching "${q.slice(0, 26)}"` : "Searching notes";
  }
  if (effective === "list_notes") {
    return "Listing items in scope";
  }
  if (effective === "edit_note") {
    return status === "failed" ? "Edit rejected" : "Proposed edit";
  }
  if (effective === "create_note") {
    const t = typeof args.title === "string" ? args.title.trim() : "";
    return t ? `Creating note "${t.slice(0, 26)}"` : "Creating note";
  }
  if (effective === "create_module") {
    const t = typeof args.title === "string" ? args.title.trim() : "";
    return t ? `Creating module "${t.slice(0, 26)}"` : "Creating module";
  }
  if (effective === "move_items") {
    const count =
      (Array.isArray(args.ids) ? args.ids.length : 0) +
      (Array.isArray(args.paths) ? args.paths.length : 0);
    return count > 0 ? `Moving ${count} item(s)` : "Moving items";
  }
  if (effective === "read_file") {
    const p = typeof args.path === "string" ? args.path.split(/[\\/]/).pop() : "";
    return p ? `Reading ${p}` : "Reading file";
  }
  if (effective === "list_dir") {
    return "Listing files";
  }
  if (effective === "grep_search" || effective === "find_by_name") {
    return "Searching workspace";
  }
  return effective;
}

export const AntigravityPanel: React.FC<AntigravityPanelProps> = React.memo(({
  visible,
  initialAiChatId = "",
  initialAiChatScrollJson = "",
  appHydrated = false,
  onPersistState,
  onRegisterFlushHandler,
  aiStatus,
  aiInitializing = false,
  onAiStatusChange,
  activeTopic,
  activeSection,
  activeIsLocked,
  lockedIds,
  scopedModule,
  activeModule = null,
  aiScopeMode,
  onChangeAiScopeMode,
  onOpenTopic,
  onSelectProposalTarget,
  liveDocHashes,
  proposals,
  turnChangedNotes = [],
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
  inputRefExternal,
}) => {
  const [currentChatId, setCurrentChatId] = useState<string>(() => newChatId());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [visibleLimit, setVisibleLimit] = useState<number>(VISIBLE_MSG_STEP);
  const [inputText, setInputText] = useState("");
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [dlProgress, setDlProgress] = useState<DownloadProgressPayload | null>(null);
  const [permissionNotice, setPermissionNotice] = useState<string | null>(null);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [expandedChains, setExpandedChains] = useState<Record<string, boolean>>({});
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [expandedChangedCards, setExpandedChangedCards] = useState<Record<string, boolean>>({});
  const [workingChangesExpanded, setWorkingChangesExpanded] = useState<boolean>(true);
  const [localScopeMode, setLocalScopeMode] = useState<AiModuleScopeMode>("all");
  const scopeMode: AiModuleScopeMode = scopedModule
    ? "current"
    : (aiScopeMode ?? localScopeMode);
  const setScopeMode = useCallback(
    (mode: AiModuleScopeMode) => {
      if (onChangeAiScopeMode) onChangeAiScopeMode(mode);
      else setLocalScopeMode(mode);
    },
    [onChangeAiScopeMode],
  );

  // Chat history & model picker popover state
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chatHistoryList, setChatHistoryList] = useState<AiChatSummaryDto[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [switchingConfig, setSwitchingConfig] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [effortMenuOpen, setEffortMenuOpen] = useState(false);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [modelInfoId, setModelInfoId] = useState<string | null>(null);
  const [usageViewOpen, setUsageViewOpen] = useState(false);
  const [modelRefreshing, setModelRefreshing] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [signingOut, setSigningOut] = useState(false);
  const [authCodeInput, setAuthCodeInput] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const effortMenuRef = useRef<HTMLDivElement>(null);
  const scopeMenuRef = useRef<HTMLDivElement>(null);
  const internalInputRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = inputRefExternal ?? internalInputRef;
  const nearBottomRef = useRef(true);
  const activeAssistantIdRef = useRef<string | null>(null);
  const bufferedTextRef = useRef("");
  const bufferedThoughtRef = useRef("");
  const flushRafRef = useRef<number | null>(null);

  const currentChatIdRef = useRef(currentChatId);
  currentChatIdRef.current = currentChatId;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;
  const turnChangedNotesRef = useRef(turnChangedNotes);
  turnChangedNotesRef.current = turnChangedNotes;
  const resumedSessionIdRef = useRef<string | null>(null);
  const needsHistorySeedRef = useRef<boolean>(false);
  const restoredInitialChatRef = useRef<boolean>(false);
  const visibleLimitRef = useRef<number>(visibleLimit);
  visibleLimitRef.current = visibleLimit;
  const scrollMapRef = useRef<Record<string, ChatScrollSnapshot>>({});
  const hydratedScrollMapRef = useRef<boolean>(false);
  const pendingScrollRestoreRef = useRef<{
    chatId: string;
    mode: "bottom" | "offset";
    scrollTop: number;
    ratio: number;
  } | null>(null);
  const isApplyingScrollRestoreRef = useRef<boolean>(false);

  // Strict scope rule: if top Explorer is set to a Module View, ALWAYS restrict strictly to that module.
  // Otherwise use the composer Scope picker ("All Modules" vs "Current Module").
  const effectiveModule: ScopedModuleContext | null = useMemo(
    () => scopedModule ?? (scopeMode === "current" ? activeModule : null),
    [scopedModule, scopeMode, activeModule],
  );

  const effectiveScope: "note" | "module" | "workspace" = useMemo(() => {
    if (effectiveModule) return "module";
    if (scopeMode === "current" && activeTopic) return "note";
    return "workspace";
  }, [effectiveModule, scopeMode, activeTopic]);

  const formatSectionDisplay = (sec: string): string => {
    const u = sec.trim().toUpperCase();
    if (u === "NOTES") return "Notes";
    if (u === "QUESTIONS") return "Questions";
    if (u === "RESOURCES") return "Resources";
    if (u === "SUB TOPICS" || u === "SUBTOPICS") return "Subtopics";
    if (u === "OVERVIEW") return "Overview";
    return sec;
  };

  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === "pending"),
    [proposals],
  );

  const topicNameMap = useMemo(() => {
    const m = new Map<number, string>();
    if (activeTopic) m.set(activeTopic.id, activeTopic.name);
    if (scopedModule) m.set(scopedModule.id, scopedModule.name);
    return m;
  }, [activeTopic, scopedModule]);

  const persistCurrentChatToDb = useCallback(
    async (
      overrideMessages?: ChatMessage[],
      overrideProposals?: StagedProposal[],
      overrideTurnChanges?: TurnChangedNote[],
    ) => {
      const msgs = overrideMessages ?? messagesRef.current;
      const props = overrideProposals ?? proposalsRef.current;
      const changes = overrideTurnChanges ?? turnChangedNotesRef.current;
      if (msgs.length === 0 && props.length === 0 && changes.length === 0) return;

      const enrichedMsgs = msgs.map((m) => {
        if (m.role !== "assistant") return { ...m, streaming: false };
        const turnItems = changes.filter((c) => c.assistantMessageId === m.id);
        return {
          ...m,
          streaming: false,
          changedNotes: turnItems.length > 0 ? turnItems : m.changedNotes,
        };
      });

      const firstUser = msgs.find((m) => m.role === "user");
      const rawTitle = firstUser?.text.trim().replace(/\s+/g, " ") || "Antigravity Chat";
      const title = rawTitle.length > 52 ? `${rawTitle.slice(0, 49)}...` : rawTitle;
      const scopeLabel = effectiveModule
        ? `Module: ${effectiveModule.name}`
        : activeTopic
          ? activeTopic.name
          : "All Modules";

      onPersistState?.({ active_ai_chat_id: currentChatIdRef.current });

      await api
        .aiSaveChat({
          id: currentChatIdRef.current,
          title,
          scopeModuleId: scopedModule?.id ?? null,
          scopeLabel,
          acpSessionId: aiStatus.sessionId ?? null,
          messagesJson: JSON.stringify(enrichedMsgs),
          proposalsJson: JSON.stringify(props),
          messageCount: msgs.length,
        })
        .catch(() => {});
    },
    [effectiveModule, activeTopic, aiStatus.sessionId, onPersistState],
  );

  const refreshHistoryList = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const list = await api.aiListChats();
      setChatHistoryList(list);
    } catch {
      setChatHistoryList([]);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, [visible]);

  useEffect(() => {
    if (!modelMenuOpen && !effortMenuOpen && !scopeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modelMenuOpen && modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
        setUsageViewOpen(false);
      }
      if (effortMenuOpen && effortMenuRef.current && !effortMenuRef.current.contains(e.target as Node)) {
        setEffortMenuOpen(false);
      }
      if (scopeMenuOpen && scopeMenuRef.current && !scopeMenuRef.current.contains(e.target as Node)) {
        setScopeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelMenuOpen(false);
        setUsageViewOpen(false);
        setEffortMenuOpen(false);
        setScopeMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [modelMenuOpen, effortMenuOpen, scopeMenuOpen]);

  useEffect(() => {
    if (!historyOpen) return;
    void refreshHistoryList();
    const onDown = (e: MouseEvent) => {
      if (historyRef.current && !historyRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [historyOpen, refreshHistoryList]);

  // Hydrate initial per-chat scroll map once app_state loads
  useEffect(() => {
    if (!appHydrated || hydratedScrollMapRef.current) return;
    hydratedScrollMapRef.current = true;
    if (!initialAiChatScrollJson) return;
    const initialMap = parseChatScrollMap(initialAiChatScrollJson);
    scrollMapRef.current = trimChatScrollMap(
      { ...initialMap, ...scrollMapRef.current },
      currentChatIdRef.current,
    );
  }, [appHydrated, initialAiChatScrollJson]);

  const captureCurrentChatScroll = useCallback(
    (persistPatch = true) => {
      const chatId = currentChatIdRef.current;
      const el = listRef.current;
      if (!chatId || !el || el.clientHeight <= 0 || el.scrollHeight <= 0) return;
      if (pendingScrollRestoreRef.current?.chatId === chatId) return;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const atBottom = maxScroll <= 0 || maxScroll - el.scrollTop < 48;
      const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 1;
      scrollMapRef.current = trimChatScrollMap(
        {
          ...scrollMapRef.current,
          [chatId]: {
            scrollTop: el.scrollTop,
            atBottom,
            ratio,
            visibleLimit: visibleLimitRef.current,
            updatedAt: Date.now(),
          },
        },
        chatId,
      );
      if (persistPatch) {
        onPersistState?.({
          ai_chat_scroll_positions: JSON.stringify(scrollMapRef.current),
        });
      }
    },
    [onPersistState],
  );

  const hydrateLoadedChat = useCallback(
    (thread: AiChatThreadDto, options?: { fromStartup?: boolean }) => {
      const parsedMsgs: ChatMessage[] = (() => {
        try {
          const arr = JSON.parse(thread.messagesJson);
          return Array.isArray(arr) ? arr : [];
        } catch {
          return [];
        }
      })();
      const parsedProps: StagedProposal[] = (() => {
        try {
          const arr = JSON.parse(thread.proposalsJson);
          return Array.isArray(arr) ? arr : [];
        } catch {
          return [];
        }
      })();

      const initialParsedMap = hydratedScrollMapRef.current
        ? scrollMapRef.current
        : parseChatScrollMap(initialAiChatScrollJson);
      const savedSnap = scrollMapRef.current[thread.id] ?? initialParsedMap[thread.id];

      bufferedTextRef.current = "";
      bufferedThoughtRef.current = "";
      activeAssistantIdRef.current = null;
      setCurrentChatId(thread.id);
      setMessages(parsedMsgs);
      setVisibleLimit(
        savedSnap ? Math.max(VISIBLE_MSG_STEP, savedSnap.visibleLimit) : VISIBLE_MSG_STEP,
      );
      setExpandedChains({});
      setExpandedTools({});
      setExpandedThoughts({});
      setExpandedChangedCards({});
      if (!options?.fromStartup) {
        onCloseReviewChanges?.();
        setPermissionNotice(null);
      }
      const restoredChanges: TurnChangedNote[] = [];
      for (const pm of parsedMsgs) {
        if (Array.isArray(pm.changedNotes)) {
          restoredChanges.push(...pm.changedNotes);
        }
      }
      onReplaceTurnChangedNotes?.(restoredChanges);
      resumedSessionIdRef.current = thread.acpSessionId ?? null;
      needsHistorySeedRef.current = options?.fromStartup
        ? parsedMsgs.length > 0
        : !thread.acpSessionId || thread.acpSessionId !== aiStatus.sessionId;
      if (onReplaceProposals) {
        onReplaceProposals(parsedProps);
      } else if (!options?.fromStartup) {
        onClearChatProposals();
      }

      if (savedSnap && !savedSnap.atBottom) {
        nearBottomRef.current = false;
        pendingScrollRestoreRef.current = {
          chatId: thread.id,
          mode: "offset",
          scrollTop: savedSnap.scrollTop,
          ratio: savedSnap.ratio,
        };
      } else {
        nearBottomRef.current = true;
        pendingScrollRestoreRef.current = {
          chatId: thread.id,
          mode: "bottom",
          scrollTop: 0,
          ratio: 1,
        };
      }
    },
    [
      aiStatus.sessionId,
      initialAiChatScrollJson,
      onClearChatProposals,
      onCloseReviewChanges,
      onReplaceProposals,
      onReplaceTurnChangedNotes,
    ],
  );

  // Restore last opened AI chat on app startup once app_state has hydrated
  useEffect(() => {
    if (!appHydrated || restoredInitialChatRef.current) return;
    restoredInitialChatRef.current = true;
    const savedId = initialAiChatId.trim();
    if (!savedId || messagesRef.current.length > 0) return;

    let active = true;
    api
      .aiGetChat(savedId)
      .then((thread) => {
        if (!active || !thread || messagesRef.current.length > 0) return;
        hydrateLoadedChat(thread, { fromStartup: true });
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [appHydrated, initialAiChatId, hydrateLoadedChat]);

  // Apply pending scroll restore reliably once the panel is visible & layout finishes settling
  useLayoutEffect(() => {
    const pending = pendingScrollRestoreRef.current;
    if (!pending || pending.chatId !== currentChatId) return;
    if (!visible || aiStatus.installState !== "ready") return;
    const el = listRef.current;
    if (!el || el.clientHeight <= 0 || el.scrollHeight <= 0) return;

    const applyTarget = () => {
      const curPending = pendingScrollRestoreRef.current;
      if (!curPending || curPending.chatId !== currentChatIdRef.current) return;
      const targetEl = listRef.current;
      if (!targetEl || targetEl.clientHeight <= 0 || targetEl.scrollHeight <= 0) return;

      isApplyingScrollRestoreRef.current = true;
      const maxScroll = Math.max(0, targetEl.scrollHeight - targetEl.clientHeight);
      if (curPending.mode === "bottom") {
        targetEl.scrollTop = targetEl.scrollHeight;
        nearBottomRef.current = true;
      } else {
        const targetTop = maxScroll > 0 ? Math.min(maxScroll, curPending.scrollTop) : 0;
        targetEl.scrollTop = targetTop;
        nearBottomRef.current = maxScroll <= 0 || maxScroll - targetTop < 48;
      }
      window.requestAnimationFrame(() => {
        isApplyingScrollRestoreRef.current = false;
      });
    };

    const cancelOnUserInteraction = () => {
      if (pendingScrollRestoreRef.current?.chatId === currentChatId) {
        pendingScrollRestoreRef.current = null;
      }
    };

    el.addEventListener("wheel", cancelOnUserInteraction, { once: true, passive: true });
    el.addEventListener("pointerdown", cancelOnUserInteraction, { once: true, passive: true });
    el.addEventListener("touchstart", cancelOnUserInteraction, { once: true, passive: true });

    applyTarget();
    const raf1 = window.requestAnimationFrame(() => applyTarget());
    const raf2 = window.requestAnimationFrame(() => window.requestAnimationFrame(() => applyTarget()));
    const t1 = window.setTimeout(() => applyTarget(), 60);
    const t2 = window.setTimeout(() => applyTarget(), 180);
    const t3 = window.setTimeout(() => {
      if (pendingScrollRestoreRef.current?.chatId === currentChatId) {
        pendingScrollRestoreRef.current = null;
        captureCurrentChatScroll(false);
      }
    }, 280);

    return () => {
      el.removeEventListener("wheel", cancelOnUserInteraction);
      el.removeEventListener("pointerdown", cancelOnUserInteraction);
      el.removeEventListener("touchstart", cancelOnUserInteraction);
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [
    visible,
    aiStatus.installState,
    currentChatId,
    messages,
    proposals,
    visibleLimit,
    captureCurrentChatScroll,
  ]);

  // Flush active AI chat cleanly to SQLite before window closes
  useEffect(() => {
    if (!onRegisterFlushHandler) return;
    return onRegisterFlushHandler(async () => {
      if (
        messagesRef.current.length > 0 ||
        proposalsRef.current.length > 0 ||
        turnChangedNotesRef.current.length > 0
      ) {
        captureCurrentChatScroll(true);
        onPersistState?.({ active_ai_chat_id: currentChatIdRef.current });
        await persistCurrentChatToDb();
      }
    });
  }, [onRegisterFlushHandler, onPersistState, persistCurrentChatToDb, captureCurrentChatScroll]);

  // Save chat cleanly whenever proposals or turn changed notes change on a non-empty thread
  useEffect(() => {
    if (messagesRef.current.length > 0 || proposals.length > 0 || turnChangedNotes.length > 0) {
      void persistCurrentChatToDb(messagesRef.current, proposals, turnChangedNotes);
    }
  }, [proposals, turnChangedNotes, persistCurrentChatToDb]);

  const scrollToBottomIfFollowing = useCallback(() => {
    const el = listRef.current;
    if (!el || !nearBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const flushStreamBuffers = useCallback(() => {
    flushRafRef.current = null;
    const textDelta = bufferedTextRef.current;
    const thoughtDelta = bufferedThoughtRef.current;
    const aid = activeAssistantIdRef.current;
    if ((!textDelta && !thoughtDelta) || !aid) return;
    bufferedTextRef.current = "";
    bufferedThoughtRef.current = "";
    const nowMs = Date.now();

    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== aid) return m;
        let nextTimeline = buildNormalizedTimeline(m);
        if (thoughtDelta) {
          nextTimeline = appendTimelineThought(nextTimeline, thoughtDelta, nowMs);
        }
        return {
          ...m,
          text: m.text + textDelta,
          thought: (m.thought ?? "") + thoughtDelta,
          timeline: nextTimeline,
        };
      }),
    );
    window.requestAnimationFrame(scrollToBottomIfFollowing);
  }, [scrollToBottomIfFollowing]);

  useEffect(() => {
    let unlistenDl: (() => void) | null = null;
    let unlistenStatus: (() => void) | null = null;
    let unlistenAcp: (() => void) | null = null;

    listen<DownloadProgressPayload>("ai://download-progress", (ev) => {
      setDlProgress(ev.payload);
    }).then((fn) => {
      unlistenDl = fn;
    });

    listen<AiStatusSnapshot>("ai://status-changed", (ev) => {
      onAiStatusChange(ev.payload);
      if (ev.payload.installState !== "downloading") {
        setDlProgress(null);
      }
    }).then((fn) => {
      unlistenStatus = fn;
    });

    listen<AcpUiEventPayload>("ai://acp-event", (ev) => {
      const p = ev.payload;
      if (!p) return;

      if (p.kind === "text_chunk" && p.text) {
        bufferedTextRef.current += p.text;
        if (!flushRafRef.current) {
          flushRafRef.current = window.requestAnimationFrame(flushStreamBuffers);
        }
        return;
      }

      if (p.kind === "thought_chunk" && p.text) {
        bufferedThoughtRef.current += p.text;
        if (!flushRafRef.current) {
          flushRafRef.current = window.requestAnimationFrame(flushStreamBuffers);
        }
        return;
      }

      if (p.kind === "tool_call") {
        const aid = activeAssistantIdRef.current;
        if (!aid) return;
        // Flush any preceding thought/text BEFORE placing the tool call so execution order stays strictly chronological
        if (flushRafRef.current) {
          window.cancelAnimationFrame(flushRafRef.current);
          flushRafRef.current = null;
        }
        const preText = bufferedTextRef.current;
        const preThought = bufferedThoughtRef.current;
        bufferedTextRef.current = "";
        bufferedThoughtRef.current = "";
        const nowMs = Date.now();

        const tcId = p.toolCallId || `tc-${nowMs}`;
        const rawStatus = String(p.status ?? "in_progress");
        const mappedStatus: ToolActivityItem["status"] =
          rawStatus === "completed"
            ? "done"
            : rawStatus === "failed" || rawStatus === "error"
              ? "failed"
              : rawStatus === "rejected"
                ? "rejected"
                : "running";
        const label = formatToolLabel(p.text || "", p.rawInput, mappedStatus, topicNameMap);
        const detail =
          p.rawOutput !== undefined && p.rawOutput !== null
            ? typeof p.rawOutput === "string"
              ? p.rawOutput.slice(0, 400)
              : JSON.stringify(p.rawOutput).slice(0, 400)
            : p.rawInput
              ? JSON.stringify(p.rawInput).slice(0, 260)
              : undefined;

        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== aid) return m;
            const list = [...(m.tools ?? [])];
            const idx = list.findIndex((t) => t.id === tcId);
            const item: ToolActivityItem = {
              id: tcId,
              toolName: p.text || "tool",
              label,
              status: mappedStatus,
              detail,
            };
            if (idx >= 0) list[idx] = item;
            else list.push(item);

            let nextTimeline = buildNormalizedTimeline(m);
            if (preThought) {
              nextTimeline = appendTimelineThought(nextTimeline, preThought, nowMs);
            }
            nextTimeline = upsertTimelineTool(nextTimeline, item);

            return {
              ...m,
              text: m.text + preText,
              thought: (m.thought ?? "") + preThought,
              tools: list,
              timeline: nextTimeline,
            };
          }),
        );
        window.requestAnimationFrame(scrollToBottomIfFollowing);
        return;
      }

      if ((p.kind === "permission_rejected" || p.kind === "notice") && p.notice) {
        setPermissionNotice(p.notice);
        return;
      }

      if (p.kind === "turn_complete") {
        if (flushRafRef.current) {
          window.cancelAnimationFrame(flushRafRef.current);
        }
        flushStreamBuffers();
        const aid = activeAssistantIdRef.current;
        if (aid) {
          setMessages((prev) => {
            const next = prev.map((m) => (m.id === aid ? { ...m, streaming: false } : m));
            persistCurrentChatToDb(next, proposalsRef.current);
            return next;
          });
          activeAssistantIdRef.current = null;
        }
      }
    }).then((fn) => {
      unlistenAcp = fn;
    });

    return () => {
      unlistenDl?.();
      unlistenStatus?.();
      unlistenAcp?.();
      if (flushRafRef.current) {
        window.cancelAnimationFrame(flushRafRef.current);
      }
    };
  }, [flushStreamBuffers, onAiStatusChange, persistCurrentChatToDb, scrollToBottomIfFollowing, topicNameMap]);

  const handleConfirmDownload = async () => {
    setConsentBusy(true);
    setConsentOpen(false);
    try {
      const next = await api.aiInstallAgy(true, false);
      onAiStatusChange(next);
    } catch (err) {
      const fresh = await api.aiGetStatus().catch(() => null);
      if (fresh) {
        if (fresh.installState === "ready") {
          onAiStatusChange(fresh);
        } else {
          onAiStatusChange({ ...fresh, installState: "error", error: String(err) });
        }
      }
    } finally {
      setConsentBusy(false);
    }
  };

  const handleUsePathBinary = async () => {
    setConsentBusy(true);
    setConsentOpen(false);
    try {
      const next = await api.aiInstallAgy(true, true);
      onAiStatusChange(next);
    } catch (err) {
      const fresh = await api.aiGetStatus().catch(() => null);
      if (fresh) {
        if (fresh.installState === "ready") {
          onAiStatusChange(fresh);
        } else {
          onAiStatusChange({ ...fresh, installState: "error", error: String(err) });
        }
      }
    } finally {
      setConsentBusy(false);
    }
  };

  const handleSignIn = async () => {
    setAuthCodeInput("");
    try {
      onAiStatusChange({ ...aiStatus, authenticating: true, authUrl: null, authAwaitingCode: false, error: null });
      const next = await api.aiAuthenticate("oauth-personal");
      onAiStatusChange(next);
    } catch (err) {
      onAiStatusChange({
        ...aiStatus,
        authenticating: false,
        authUrl: null,
        authAwaitingCode: false,
        installState: "error",
        error: String(err),
      });
    }
  };

  const handleSubmitAuthCode = async () => {
    if (!authCodeInput.trim() || authSubmitting) return;
    setAuthSubmitting(true);
    try {
      const next = await api.aiSubmitAuthCode(authCodeInput.trim());
      onAiStatusChange(next);
      if (next.authenticated && next.installState === "ready") {
        setAuthCodeInput("");
      }
    } catch (err) {
      onAiStatusChange({
        ...aiStatus,
        authenticating: false,
        error: String(err),
      });
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const next = await api.aiSignOut();
      setModelMenuOpen(false);
      setAuthCodeInput("");
      onAiStatusChange(next);
    } catch (err) {
      onAiStatusChange({
        ...aiStatus,
        error: String(err),
      });
    } finally {
      setSigningOut(false);
    }
  };

  const handleRetry = async () => {
    try {
      const next = await api.aiGetStatus();
      onAiStatusChange(next);
    } catch (err) {
      onAiStatusChange({
        ...aiStatus,
        installState: "error",
        error: String(err),
      });
    }
  };

  const handleNewChat = async () => {
    captureCurrentChatScroll(true);
    persistCurrentChatToDb();
    if (aiStatus.working) {
      await api.aiCancelPrompt().catch(() => {});
    }
    pendingScrollRestoreRef.current = null;
    bufferedTextRef.current = "";
    bufferedThoughtRef.current = "";
    activeAssistantIdRef.current = null;
    resumedSessionIdRef.current = null;
    needsHistorySeedRef.current = false;
    setCurrentChatId(newChatId());
    setMessages([]);
    setVisibleLimit(VISIBLE_MSG_STEP);
    setExpandedChains({});
    setExpandedTools({});
    setExpandedThoughts({});
    setExpandedChangedCards({});
    onCloseReviewChanges?.();
    setPermissionNotice(null);
    setHistoryOpen(false);
    onClearChatProposals();
    onReplaceTurnChangedNotes?.([]);
    onPersistState?.({ active_ai_chat_id: "" });
    try {
      const next = await api.aiNewChat();
      onAiStatusChange(next);
    } catch (err) {
      onAiStatusChange({
        ...aiStatus,
        installState: "error",
        error: String(err),
      });
    }
  };

  const handleSelectChat = async (chatId: string) => {
    if (chatId === currentChatId) {
      setHistoryOpen(false);
      return;
    }
    captureCurrentChatScroll(true);
    persistCurrentChatToDb();
    if (aiStatus.working) {
      await api.aiCancelPrompt().catch(() => {});
    }
    try {
      const thread = await api.aiGetChat(chatId);
      if (!thread) return;
      hydrateLoadedChat(thread);
      onPersistState?.({ active_ai_chat_id: thread.id });
      setHistoryOpen(false);
      if (!thread.acpSessionId || thread.acpSessionId !== aiStatus.sessionId) {
        // Start clean ACP session for restored chat so old ACP session state doesn't bleed across chats
        void api
          .aiNewChat()
          .then((s) => onAiStatusChange(s))
          .catch(() => {});
      }
    } catch {}
  };

  const handleDeleteChat = async (e: React.MouseEvent, chatId: string) => {
    e.stopPropagation();
    await api.aiDeleteChat(chatId).catch(() => {});
    if (chatId in scrollMapRef.current) {
      const nextMap = { ...scrollMapRef.current };
      delete nextMap[chatId];
      scrollMapRef.current = nextMap;
      onPersistState?.({ ai_chat_scroll_positions: JSON.stringify(nextMap) });
    }
    setChatHistoryList((prev) => prev.filter((c) => c.id !== chatId));
    if (chatId === currentChatId) {
      pendingScrollRestoreRef.current = null;
      bufferedTextRef.current = "";
      bufferedThoughtRef.current = "";
      activeAssistantIdRef.current = null;
      needsHistorySeedRef.current = false;
      setCurrentChatId(newChatId());
      setMessages([]);
      onPersistState?.({ active_ai_chat_id: "" });
      setVisibleLimit(VISIBLE_MSG_STEP);
      onClearChatProposals();
      void api
        .aiNewChat()
        .then((s) => onAiStatusChange(s))
        .catch(() => {});
    }
  };

  const handleChangeEffort = async (nextLevel: string) => {
    setSwitchingConfig(true);
    try {
      const next = await api.aiSetConfigOption("thought_level", nextLevel);
      onAiStatusChange(next);
    } catch {
      onAiStatusChange({ ...aiStatus, thoughtLevel: nextLevel });
    } finally {
      setSwitchingConfig(false);
    }
  };

  const handleChangeModel = async (nextBaseModelId: string) => {
    setSwitchingConfig(true);
    setModelMenuOpen(false);
    try {
      const next = await api.aiSetConfigOption("model", nextBaseModelId);
      onAiStatusChange(next);
    } catch {
      try {
        const variantId = `${nextBaseModelId}-${currentEffort}`;
        const next = await api.aiSetModel(variantId);
        onAiStatusChange(next);
      } catch {
        const found = baseModels.find((m) => m.modelId === nextBaseModelId);
        onAiStatusChange({
          ...aiStatus,
          currentBaseModelId: nextBaseModelId,
          modelName: found?.name ?? nextBaseModelId,
        });
      }
    } finally {
      setSwitchingConfig(false);
    }
  };

  const handleRefreshModels = async () => {
    setModelRefreshing(true);
    try {
      const fresh = await api.aiGetStatus();
      onAiStatusChange(fresh);
    } catch {}
    setModelRefreshing(false);
  };

  const openExternalAntigravityUrl = (url: string) => {
    api.aiOpenExternalUrl(url).catch(() => {});
  };

  const sendPromptText = async (rawPrompt: string) => {
    const trimmed = rawPrompt.trim();
    if (!trimmed || aiStatus.installState !== "ready" || aiStatus.working) return;

    const uid = `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const aid = `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    pendingScrollRestoreRef.current = null;
    bufferedTextRef.current = "";
    bufferedThoughtRef.current = "";
    activeAssistantIdRef.current = aid;
    nearBottomRef.current = true;
    setPermissionNotice(null);

    const historySeed = needsHistorySeedRef.current
      ? buildCompactHistoryContext(messagesRef.current)
      : null;
    needsHistorySeedRef.current = false;

    const nextMessages: ChatMessage[] = [
      ...messagesRef.current,
      { id: uid, role: "user", text: trimmed, createdAt: Date.now() },
      { id: aid, role: "assistant", text: "", tools: [], streaming: true, createdAt: Date.now() },
    ];
    onActiveTurnChange?.({ userMessageId: uid, assistantMessageId: aid });
    setMessages(nextMessages);
    persistCurrentChatToDb(nextMessages, proposalsRef.current);
    setInputText("");
    window.requestAnimationFrame(scrollToBottomIfFollowing);

    try {
      await api.aiSendPrompt({
        prompt: trimmed,
        activeTopicId: activeTopic?.id ?? null,
        activeTopicName: activeTopic?.name ?? null,
        activeSection: activeTopic ? activeSection : null,
        activeIsModule: Boolean(activeTopic?.is_module),
        activeIsLocked,
        contextScope: effectiveScope,
        scopedModuleId: effectiveModule?.id ?? null,
        scopedModuleName: effectiveModule?.name ?? null,
        scopedModulePath: effectiveModule?.path ?? null,
        scopedTreeSummary: effectiveModule?.treeSummary ?? null,
        historyContext: historySeed,
      });
    } catch (err) {
      const errMsg = String(err);
      setMessages((prev) => {
        const updated = prev.map((m) =>
          m.id === aid ? { ...m, streaming: false, error: errMsg } : m,
        );
        persistCurrentChatToDb(updated, proposalsRef.current);
        return updated;
      });
      activeAssistantIdRef.current = null;
    }
  };

  const handleCopyMessage = (msgId: string, text: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedMsgId(msgId);
    window.setTimeout(() => {
      setCopiedMsgId((cur) => (cur === msgId ? null : cur));
    }, 1500);
  };

  const handleScrollToTop = () => {
    pendingScrollRestoreRef.current = null;
    nearBottomRef.current = false;
    if (messages.length > visibleLimit) {
      setVisibleLimit(messages.length);
      window.requestAnimationFrame(() => {
        if (listRef.current) {
          listRef.current.scrollTo({ top: 0, behavior: "smooth" });
        }
      });
    } else if (listRef.current) {
      listRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleScrollToBottom = () => {
    pendingScrollRestoreRef.current = null;
    nearBottomRef.current = true;
    if (listRef.current) {
      listRef.current.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (aiStatus.working) return;
      void sendPromptText(inputText);
    }
  };

  const handleListScroll = () => {
    if (isApplyingScrollRestoreRef.current) return;
    const el = listRef.current;
    if (!el) return;
    if (pendingScrollRestoreRef.current?.chatId === currentChatIdRef.current) {
      pendingScrollRestoreRef.current = null;
    }
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    captureCurrentChatScroll(true);
  };

  useEffect(() => {
    const ta = inputRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(120, Math.max(24, ta.scrollHeight))}px`;
  }, [inputText, visible, inputRef]);

  const pct = dlProgress?.percent ?? 0;
  const activeSuggestions = scopedModule ? MODULE_SUGGESTIONS : SINGLE_NOTE_SUGGESTIONS;

  const availableVariants = aiStatus.availableModels ?? [];
  const baseModels = useMemo(() => {
    const raw = aiStatus.baseModels ?? [];
    if (raw.length > 0) return raw;
    const seen = new Set<string>();
    const out: { modelId: string; name: string }[] = [];
    for (const v of availableVariants) {
      const baseId = stripEffortSuffixJs(v.modelId);
      if (!seen.has(baseId)) {
        seen.add(baseId);
        out.push({ modelId: baseId, name: stripEffortLabelJs(v.name) || baseId });
      }
    }
    return out;
  }, [aiStatus.baseModels, availableVariants]);

  const currentBaseModelId =
    aiStatus.currentBaseModelId ||
    stripEffortSuffixJs(aiStatus.currentModelId) ||
    baseModels[0]?.modelId ||
    "gemini-4-hydrogen";

  const activeBaseModelName =
    baseModels.find((m) => m.modelId === currentBaseModelId)?.name ||
    stripEffortLabelJs(aiStatus.modelName) ||
    "Gemini 4 Hydrogen";

  const lockedPaidModels = useMemo(() => {
    const includedIds = new Set(baseModels.map((m) => m.modelId));
    return ANTIGRAVITY_MODEL_CATALOG.filter((m) => !includedIds.has(m.modelId));
  }, [baseModels]);

  const upgradeUrl = aiStatus.tierUpgradeUri || "https://antigravity.google/g1-upgrade";
  const effortOptions =
    (aiStatus.thoughtLevelOptions ?? []).length > 0
      ? aiStatus.thoughtLevelOptions
      : [...DEFAULT_EFFORT_OPTIONS];
  const currentEffort =
    aiStatus.thoughtLevel ||
    (aiStatus.currentModelId?.endsWith("-xhigh")
      ? "xhigh"
      : aiStatus.currentModelId?.endsWith("-medium")
        ? "medium"
        : aiStatus.currentModelId?.endsWith("-low")
          ? "low"
          : "high");

  const hiddenCount = Math.max(0, messages.length - visibleLimit);
  const renderedMessages = hiddenCount > 0 ? messages.slice(hiddenCount) : messages;

  return (
    <div
      style={{
        flex: 1,
        width: "100%",
        minHeight: 0,
        display: visible ? "flex" : "none",
        flexDirection: "column",
        backgroundColor: "#121212",
      }}
    >
      {/* State: Checking / Connecting on startup before status resolves */}
      {aiInitializing && aiStatus.installState === "not_installed" && (
        <div
          style={{
            flex: 1,
            padding: 18,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            gap: 10,
          }}
        >
          <Loader2 size={20} color="#B48EAD" className="lucide-spin" />
          <div style={{ fontSize: 13, fontWeight: 600, color: "#FFFFFF" }}>
            Connecting to Antigravity...
          </div>
          <div style={{ fontSize: 11, color: "#8E8E93" }}>
            Checking installed CLI and session
          </div>
        </div>
      )}

      {/* State: Not Installed */}
      {!aiInitializing && aiStatus.installState === "not_installed" && (
        <div
          style={{
            flex: 1,
            padding: 18,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            gap: 12,
          }}
        >
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 9,
              backgroundColor: "#241C2B",
              border: "1px solid #3D3048",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Sparkles size={20} color="#B48EAD" />
          </div>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#FFFFFF" }}>
            Antigravity AI
          </div>
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: "#9A9A9A", maxWidth: 265 }}>
            Let AI read and edit your notes with Google Antigravity
          </p>
          <button
            type="button"
            onClick={() => setConsentOpen(true)}
            className="icon-hover-box icon-hover-box--active folium-focus-ring"
            style={{
              height: 32,
              padding: "0 16px",
              borderRadius: 6,
              border: "1px solid #B48EAD",
              backgroundColor: "#2D2036",
              color: "#FFFFFF",
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Enable AI
          </button>
        </div>
      )}

      {/* State: Downloading */}
      {aiStatus.installState === "downloading" && (
        <div
          style={{
            flex: 1,
            padding: 18,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
          }}
        >
          <Loader2 size={22} color="#B48EAD" className="lucide-spin" />
          <div style={{ fontSize: 13, fontWeight: 600, color: "#FFFFFF" }}>
            Downloading Antigravity CLI {dlProgress?.version ? `v${dlProgress.version}` : ""}
          </div>
          <div
            style={{
              width: "100%",
              maxWidth: 250,
              height: 5,
              borderRadius: 999,
              backgroundColor: "#242424",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${pct}%`,
                height: "100%",
                backgroundColor: "#B48EAD",
                transition: "width 150ms ease",
              }}
            />
          </div>
          <div style={{ fontSize: 11.5, color: "#9A9A9A" }}>
            {pct}%
            {dlProgress?.totalBytes
              ? ` · ${(dlProgress.downloadedBytes / (1024 * 1024)).toFixed(1)} / ${(dlProgress.totalBytes / (1024 * 1024)).toFixed(1)} MB`
              : ""}
          </div>
          <button
            type="button"
            onClick={() => api.aiCancelDownload().catch(() => {})}
            className="icon-hover-box folium-focus-ring"
            style={{
              height: 28,
              padding: "0 13px",
              borderRadius: 5,
              border: "1px solid #333333",
              backgroundColor: "#1E1E1E",
              color: "#E0E0E0",
              fontSize: 11.5,
              cursor: "pointer",
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {/* State: Needs Sign-in */}
      {aiStatus.installState === "needs_sign_in" && (
        <div
          style={{
            flex: 1,
            padding: 18,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            gap: 12,
          }}
        >
          <Sparkles size={24} color="#B48EAD" />
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "#FFFFFF" }}>
            Sign in to Google Antigravity
          </div>
          {aiStatus.error && (
            <div
              role="alert"
              style={{
                maxWidth: 290,
                padding: "7px 10px",
                borderRadius: 6,
                backgroundColor: "rgba(191,97,106,0.12)",
                border: "1px solid rgba(191,97,106,0.4)",
                color: "#e8929a",
                fontSize: 11.5,
                lineHeight: 1.45,
                wordBreak: "break-word",
              }}
            >
              {aiStatus.error}
            </div>
          )}
          {!aiStatus.authenticating ? (
            <>
              <p style={{ margin: 0, fontSize: 12, color: "#9A9A9A", maxWidth: 265, lineHeight: 1.55 }}>
                Connect your Google account via Antigravity to start chatting with your notes.
              </p>
              <button
                type="button"
                onClick={handleSignIn}
                className="icon-hover-box icon-hover-box--active folium-focus-ring"
                style={{
                  height: 32,
                  padding: "0 16px",
                  borderRadius: 6,
                  border: "1px solid #B48EAD",
                  backgroundColor: "#2D2036",
                  color: "#FFFFFF",
                  fontSize: 12,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  cursor: "pointer",
                }}
              >
                <LogIn size={13} />
                Sign in with Google
              </button>
            </>
          ) : aiStatus.authAwaitingCode ? (
            <div
              style={{
                width: "100%",
                maxWidth: 290,
                display: "flex",
                flexDirection: "column",
                gap: 9,
                textAlign: "left",
              }}
            >
              <div style={{ fontSize: 11.5, color: "#D8C2DE", lineHeight: 1.5, textAlign: "center" }}>
                Sign in with Google in your browser, then paste the authorization code or callback URL below.
              </div>
              {aiStatus.authUrl && (
                <button
                  type="button"
                  onClick={() => api.aiOpenExternalUrl(aiStatus.authUrl!).catch(() => {})}
                  className="icon-hover-box folium-focus-ring"
                  style={{
                    alignSelf: "center",
                    height: 26,
                    padding: "0 10px",
                    borderRadius: 5,
                    border: "1px solid #352743",
                    backgroundColor: "#1B1622",
                    color: "#D8C2DE",
                    fontSize: 11,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                  }}
                >
                  <ExternalLink size={11} />
                  Open browser again
                </button>
              )}
              <input
                type="text"
                aria-label="Google authorization code or callback URL"
                placeholder="Paste authorization code or URL..."
                value={authCodeInput}
                onChange={(e) => setAuthCodeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitAuthCode();
                  }
                }}
                disabled={authSubmitting}
                className="folium-focus-ring"
                style={{
                  width: "100%",
                  height: 32,
                  padding: "0 10px",
                  borderRadius: 6,
                  border: "1px solid #352743",
                  backgroundColor: "#141218",
                  color: "#F1EEF6",
                  fontSize: 12,
                  outline: "none",
                  boxSizing: "border-box",
                }}
              />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => void handleSubmitAuthCode()}
                  disabled={!authCodeInput.trim() || authSubmitting}
                  className="icon-hover-box icon-hover-box--active folium-focus-ring"
                  style={{
                    height: 30,
                    padding: "0 13px",
                    borderRadius: 6,
                    border: "1px solid #B48EAD",
                    backgroundColor: !authCodeInput.trim() || authSubmitting ? "#221A29" : "#2D2036",
                    color: !authCodeInput.trim() || authSubmitting ? "#8E849B" : "#FFFFFF",
                    fontSize: 11.5,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    cursor: !authCodeInput.trim() || authSubmitting ? "not-allowed" : "pointer",
                  }}
                >
                  {authSubmitting && <Loader2 size={12} className="lucide-spin" />}
                  {authSubmitting ? "Verifying..." : "Complete Sign In"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthCodeInput("");
                    void api.aiCancelAuth().catch(() => {});
                  }}
                  disabled={authSubmitting}
                  className="icon-hover-box folium-focus-ring"
                  style={{
                    height: 30,
                    padding: "0 12px",
                    borderRadius: 6,
                    border: "1px solid #333333",
                    backgroundColor: "#1E1E1E",
                    color: "#E0E0E0",
                    fontSize: 11.5,
                    cursor: authSubmitting ? "not-allowed" : "pointer",
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#D8C2DE", fontSize: 12 }}>
                <Loader2 size={14} className="lucide-spin" color="#B48EAD" />
                Opening Google sign-in...
              </div>
              <button
                type="button"
                onClick={() => api.aiCancelAuth().catch(() => {})}
                className="icon-hover-box folium-focus-ring"
                style={{
                  height: 28,
                  padding: "0 13px",
                  borderRadius: 5,
                  border: "1px solid #333333",
                  backgroundColor: "#1E1E1E",
                  color: "#E0E0E0",
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
            </>
          )}
        </div>
      )}

      {/* State: Error */}
      {aiStatus.installState === "error" && (
        <div
          style={{
            flex: 1,
            padding: 18,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            gap: 12,
          }}
        >
          <AlertCircle size={24} color="#bf616a" />
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "#FFFFFF" }}>
            Antigravity Unavailable
          </div>
          <p
            style={{
              margin: 0,
              fontSize: 12,
              lineHeight: 1.5,
              color: "#e8929a",
              maxWidth: 300,
              backgroundColor: "rgba(191,97,106,0.12)",
              border: "1px solid rgba(191,97,106,0.35)",
              borderRadius: 6,
              padding: "8px 12px",
            }}
          >
            {aiStatus.error || "An unexpected error occurred."}
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={handleRetry}
              className="icon-hover-box icon-hover-box--active folium-focus-ring"
              style={{
                height: 30,
                padding: "0 14px",
                borderRadius: 6,
                border: "1px solid #B48EAD",
                backgroundColor: "#2D2036",
                color: "#FFFFFF",
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Retry
            </button>
            {!aiStatus.binaryPath && (
              <button
                type="button"
                onClick={() => setConsentOpen(true)}
                className="icon-hover-box folium-focus-ring"
                style={{
                  height: 30,
                  padding: "0 12px",
                  borderRadius: 6,
                  border: "1px solid #333333",
                  backgroundColor: "#1E1E1E",
                  color: "#E0E0E0",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                Enable AI
              </button>
            )}
          </div>
        </div>
      )}

      {/* State: Ready (Antigravity + VS Code Chat Hybrid) */}
      {aiStatus.installState === "ready" && (
        <>
          {/* Compact Top Toolbar: Status + History + New Chat */}
          <div
            ref={historyRef}
            style={{
              height: 34,
              padding: "0 10px 0 12px",
              borderBottom: "1px solid #222222",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              flexShrink: 0,
              backgroundColor: "#141414",
              position: "relative",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
              <span
                title={aiStatus.working ? "Working" : "Ready"}
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  flexShrink: 0,
                  backgroundColor: aiStatus.working ? "#B48EAD" : "#a3be8c",
                  boxShadow: aiStatus.working ? "0 0 6px #B48EAD" : "none",
                }}
              />
              <span
                className={aiStatus.working ? "folium-chat-shimmer" : undefined}
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "#D0CCD6",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {aiStatus.working
                  ? "Working..."
                  : scopedModule
                    ? `Module · ${scopedModule.name}`
                    : "Ready"}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
              <button
                type="button"
                disabled={messages.length === 0}
                onClick={handleScrollToTop}
                className="icon-hover-btn folium-focus-ring"
                title="Scroll to top of chat"
                aria-label="Scroll to top"
                style={{
                  width: 24,
                  height: 24,
                  padding: 0,
                  borderRadius: 4,
                  border: "none",
                  backgroundColor: "transparent",
                  color: messages.length === 0 ? "#55505C" : "#B8B4BE",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: messages.length === 0 ? "default" : "pointer",
                }}
              >
                <ArrowUp size={13} />
              </button>

              <button
                type="button"
                disabled={messages.length === 0}
                onClick={handleScrollToBottom}
                className="icon-hover-btn folium-focus-ring"
                title="Scroll to bottom of chat"
                aria-label="Scroll to bottom"
                style={{
                  width: 24,
                  height: 24,
                  padding: 0,
                  borderRadius: 4,
                  border: "none",
                  backgroundColor: "transparent",
                  color: messages.length === 0 ? "#55505C" : "#B8B4BE",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: messages.length === 0 ? "default" : "pointer",
                }}
              >
                <ArrowDown size={13} />
              </button>

              <button
                type="button"
                onClick={() => setHistoryOpen((o) => !o)}
                className={`icon-hover-btn folium-focus-ring${historyOpen ? " icon-hover-btn--active" : ""}`}
                title="Chat history"
                aria-label="Chat history"
                style={{
                  width: 24,
                  height: 24,
                  padding: 0,
                  borderRadius: 4,
                  border: "none",
                  backgroundColor: historyOpen ? "#2D2036" : "transparent",
                  color: historyOpen ? "#B48EAD" : "#B8B4BE",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <History size={13} />
              </button>

              <button
                type="button"
                onClick={handleNewChat}
                className="icon-hover-btn folium-focus-ring"
                title="New chat"
                aria-label="New chat"
                style={{
                  width: 24,
                  height: 24,
                  padding: 0,
                  borderRadius: 4,
                  border: "none",
                  backgroundColor: "transparent",
                  color: "#B8B4BE",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <Plus size={13} />
              </button>
            </div>

            {/* Saved Chat History Popover */}
            {historyOpen && (
              <div
                role="dialog"
                aria-label="Saved chats"
                style={{
                  position: "absolute",
                  top: 34,
                  right: 8,
                  left: 8,
                  zIndex: 45,
                  backgroundColor: "#18161D",
                  border: "1px solid #322A3D",
                  borderRadius: 8,
                  boxShadow: "0 14px 36px rgba(0,0,0,0.72)",
                  maxHeight: 320,
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    padding: "8px 11px",
                    borderBottom: "1px solid #26212E",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: "#E4DCEB",
                  }}
                >
                  <span>Chat History</span>
                  <button
                    type="button"
                    className="icon-hover-btn"
                    aria-label="Close history"
                    onClick={() => setHistoryOpen(false)}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: "#8E8A94",
                      cursor: "pointer",
                      padding: 2,
                      display: "flex",
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>

                <div style={{ overflowY: "auto", padding: 5, display: "flex", flexDirection: "column", gap: 3 }}>
                  {historyLoading ? (
                    <div style={{ padding: 14, textAlign: "center", fontSize: 11.5, color: "#8E8A94" }}>
                      Loading chats...
                    </div>
                  ) : chatHistoryList.length === 0 ? (
                    <div style={{ padding: 14, textAlign: "center", fontSize: 11.5, color: "#777777" }}>
                      No saved chats yet. Start a conversation below!
                    </div>
                  ) : (
                    chatHistoryList.map((chat) => {
                      const active = chat.id === currentChatId;
                      return (
                        <div
                          key={chat.id}
                          className={`folium-row-hover${active ? " icon-hover-btn--active" : ""}`}
                          onClick={() => void handleSelectChat(chat.id)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "7px 8px",
                            borderRadius: 6,
                            backgroundColor: active ? "#2B2135" : "transparent",
                            border: active ? "1px solid rgba(180,142,173,0.4)" : "1px solid transparent",
                            cursor: "pointer",
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                fontSize: 12,
                                fontWeight: active ? 600 : 500,
                                color: "#F1EEF6",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {chat.title}
                            </div>
                            <div style={{ fontSize: 10.5, color: "#8A8494", marginTop: 2 }}>
                              {chat.scopeLabel || "All Notes"} · {chat.messageCount} msg
                              {chat.messageCount === 1 ? "" : "s"}
                            </div>
                          </div>

                          <button
                            type="button"
                            className="icon-hover-btn icon-hover-btn--danger"
                            title="Delete chat"
                            aria-label={`Delete chat ${chat.title}`}
                            onClick={(e) => void handleDeleteChat(e, chat.id)}
                            style={{
                              width: 24,
                              height: 24,
                              borderRadius: 4,
                              border: "none",
                              background: "transparent",
                              color: "#8E8A94",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                              flexShrink: 0,
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* One-line Permission Rejection / Notice Banner */}
          {permissionNotice && (
            <div
              style={{
                padding: "5px 12px",
                backgroundColor: "rgba(235, 203, 139, 0.08)",
                borderBottom: "1px solid rgba(235, 203, 139, 0.22)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                fontSize: 11,
                color: "#ebcb8b",
                flexShrink: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <Ban size={12} style={{ flexShrink: 0 }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {permissionNotice}
                </span>
              </div>
              <button
                type="button"
                className="icon-hover-btn"
                aria-label="Dismiss notice"
                onClick={() => setPermissionNotice(null)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "#ebcb8b",
                  cursor: "pointer",
                  padding: 2,
                  display: "flex",
                }}
              >
                <X size={12} />
              </button>
            </div>
          )}

          {/* Main Conversation List / Centered Welcome View */}
          <div
            ref={listRef}
            onScroll={handleListScroll}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              padding: messages.length === 0 && proposals.length === 0 ? "16px 14px" : "10px 12px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            {messages.length === 0 && proposals.length === 0 ? (
              <div
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  textAlign: "center",
                  padding: "12px 10px",
                  gap: 10,
                }}
              >
                <div
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 9,
                    backgroundColor: "#1D1723",
                    border: "1px solid #352743",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Sparkles size={17} color="#B48EAD" />
                </div>
                <div style={{ fontSize: 15, fontWeight: 600, color: "#ECEAEF" }}>
                  Ask Antigravity
                </div>
                <p
                  style={{
                    margin: 0,
                    fontSize: 12,
                    lineHeight: 1.5,
                    color: "#8E8A94",
                    maxWidth: 270,
                  }}
                >
                  {scopedModule
                    ? `Scoped strictly to "${scopedModule.name}" (${scopedModule.noteCount} note${scopedModule.noteCount === 1 ? "" : "s"}, ${scopedModule.moduleCount} submodule${scopedModule.moduleCount === 1 ? "" : "s"}).`
                    : "Access your whole workspace, summarize notes, organize modules, or stage section edits."}
                </p>

                <div
                  style={{
                    marginTop: 6,
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "center",
                    gap: 6,
                    maxWidth: 320,
                  }}
                >
                  {activeSuggestions.map((qa) => (
                    <button
                      key={qa}
                      type="button"
                      disabled={aiStatus.working}
                      onClick={() => {
                        setInputText(qa);
                        void sendPromptText(qa);
                      }}
                      className="icon-hover-box folium-focus-ring"
                      style={{
                        height: 24,
                        padding: "0 9px",
                        borderRadius: 4,
                        border: "1px solid #2D2634",
                        backgroundColor: "#18161C",
                        color: "#D0C6DA",
                        fontSize: 11.5,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {qa}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    className="icon-hover-box folium-focus-ring"
                    onClick={() => setVisibleLimit((v) => v + VISIBLE_MSG_STEP)}
                    style={{
                      alignSelf: "center",
                      height: 24,
                      padding: "0 11px",
                      borderRadius: 999,
                      border: "1px solid #2E2836",
                      backgroundColor: "#18161C",
                      color: "#C4B9CE",
                      fontSize: 11,
                      cursor: "pointer",
                      marginBottom: 4,
                    }}
                  >
                    Show {Math.min(VISIBLE_MSG_STEP, hiddenCount)} earlier message
                    {hiddenCount === 1 ? "" : "s"} ({hiddenCount} hidden)
                  </button>
                )}

                {renderedMessages.map((msg, rIdx) => {
                  if (msg.role === "user") {
                    const globalIdx = hiddenCount + rIdx;
                    const subsequentUserIds = messages
                      .slice(globalIdx)
                      .filter((m) => m.role === "user")
                      .map((m) => m.id);
                    const turnHasAppliedEdits = proposals.some(
                      (p) =>
                        p.status === "applied" &&
                        p.userMessageId &&
                        subsequentUserIds.includes(p.userMessageId),
                    );
                    const copied = copiedMsgId === msg.id;
                    const ageLabel = formatRelativeAge(msg.createdAt, nowTick);

                    return (
                      /* Antigravity-style right-aligned user prompt bubble + footer actions */
                      <div
                        key={msg.id}
                        style={{
                          alignSelf: "flex-end",
                          maxWidth: "84%",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-end",
                          gap: 4,
                        }}
                      >
                        <div
                          data-role="user-message"
                          style={{
                            padding: "8px 12px",
                            borderRadius: "11px 11px 3px 11px",
                            backgroundColor: "#251D2E",
                            border: "1px solid #3C2E4D",
                            color: "#F6F3FA",
                            fontSize: 12.5,
                            lineHeight: 1.5,
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                          }}
                        >
                          {msg.text}
                        </div>

                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 8,
                            paddingRight: 2,
                            color: "#7E7987",
                            fontSize: 10.5,
                          }}
                        >
                          {ageLabel && <span>{ageLabel}</span>}
                          <button
                            type="button"
                            className="icon-hover-btn folium-focus-ring"
                            onClick={() => handleCopyMessage(msg.id, msg.text)}
                            title={copied ? "Copied" : "Copy message"}
                            aria-label="Copy user message"
                            style={{
                              border: "none",
                              background: "transparent",
                              color: copied ? "#a3be8c" : "#8A8494",
                              padding: 2,
                              borderRadius: 4,
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                            }}
                          >
                            {copied ? <Check size={12} /> : <Copy size={12} />}
                          </button>
                          <button
                            type="button"
                            className="icon-hover-btn folium-focus-ring"
                            disabled={!turnHasAppliedEdits}
                            onClick={() => onUndoTurn?.(subsequentUserIds)}
                            title={
                              turnHasAppliedEdits
                                ? "Undo edits applied from this prompt"
                                : "No applied edits to undo for this turn"
                            }
                            aria-label="Undo turn edits"
                            style={{
                              border: "none",
                              background: "transparent",
                              color: turnHasAppliedEdits ? "#B48EAD" : "#514D58",
                              padding: 2,
                              borderRadius: 4,
                              cursor: turnHasAppliedEdits ? "pointer" : "default",
                              display: "inline-flex",
                              alignItems: "center",
                            }}
                          >
                            <Undo2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  }

                  const timeline = buildNormalizedTimeline(msg);
                  const thoughtCount = timeline.filter((e) => e.kind === "thought").length;
                  const toolCount = timeline.filter((e) => e.kind === "tool").length;
                  const hasRunning = timeline.some(
                    (e) => e.kind === "tool" && e.tool.status === "running",
                  );
                  const runningLabel = (() => {
                    const rt = [...timeline]
                      .reverse()
                      .find((e) => e.kind === "tool" && e.tool.status === "running");
                    return rt && rt.kind === "tool" ? rt.tool.label : null;
                  })();

                  // Per-turn changed notes (combining live turnChangedNotes + persisted msg.changedNotes)
                  const rawTurnChanges: TurnChangedNote[] = (() => {
                    const live = turnChangedNotes.filter((c) => c.assistantMessageId === msg.id);
                    if (live.length > 0) return live;
                    if (Array.isArray(msg.changedNotes) && msg.changedNotes.length > 0) {
                      return msg.changedNotes;
                    }
                    // Derive from proposals belonging to this assistant turn if needed
                    return proposals
                      .filter((p) => p.assistantMessageId === msg.id && p.status !== "rejected")
                      .map((p) => ({
                        id: `cn-${p.id}`,
                        topicId: p.plan.topicId,
                        section: p.plan.section,
                        noteTitle: p.noteTitle || p.plan.summary || "Note",
                        notePath: p.notePath || p.noteTitle || "Note",
                        diffType: p.plan.isEmptyNoteReplace ? ("addition" as const) : ("modified" as const),
                        additions: p.plan.diffAdded.length,
                        deletions: p.plan.diffRemoved.length,
                        diffAdded: p.plan.diffAdded,
                        diffRemoved: p.plan.diffRemoved,
                        beforeMarkdown: p.plan.beforeMarkdown,
                        afterMarkdown: p.plan.afterMarkdown,
                        proposalId: p.id,
                        userMessageId: p.userMessageId,
                        assistantMessageId: p.assistantMessageId,
                      }));
                  })();

                  const totalTurnAdd = rawTurnChanges.reduce((acc, c) => acc + c.additions, 0);
                  const totalTurnDel = rawTurnChanges.reduce((acc, c) => acc + c.deletions, 0);
                  const changesExpanded = Boolean(expandedChangedCards[msg.id]);
                  const agentCopied = copiedMsgId === msg.id;
                  const agentAgeLabel = formatRelativeAge(msg.createdAt, nowTick);
                  const turnPromptLabel = (() => {
                    const idxInAll = messages.findIndex((m) => m.id === msg.id);
                    for (let k = idxInAll - 1; k >= 0; k--) {
                      if (messages[k]?.role === "user") {
                        return messages[k].text;
                      }
                    }
                    return undefined;
                  })();

                  return (
                    /* Left-aligned Assistant Response + Chronological Timeline + Files Changed Card + Footer */
                    <div
                      key={msg.id}
                      style={{
                        alignSelf: "stretch",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        padding: "2px 0 6px 0",
                      }}
                    >
                      {timeline.length > 0 && (() => {
                        const chainOpen = Boolean(expandedChains[msg.id]);
                        const totalSteps = thoughtCount + toolCount;
                        const lastIsThought = timeline[timeline.length - 1]?.kind === "thought";
                        const activeLabel =
                          runningLabel ||
                          (msg.streaming && !msg.text && lastIsThought
                            ? "Thinking..."
                            : msg.streaming
                              ? "Working..."
                              : `Used ${totalSteps} step${totalSteps === 1 ? "" : "s"}`);

                        return (
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <button
                              type="button"
                              className="folium-text-hover"
                              onClick={() =>
                                setExpandedChains((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              style={{
                                border: "none",
                                background: "transparent",
                                padding: "2px 0",
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                color: "#9A94A3",
                                fontSize: 11.5,
                                cursor: "pointer",
                                textAlign: "left",
                              }}
                            >
                              {chainOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                              {hasRunning && <Loader2 size={11} className="lucide-spin" color="#B48EAD" />}
                              <span
                                className={
                                  hasRunning || (msg.streaming && !msg.text)
                                    ? "folium-chat-shimmer"
                                    : undefined
                                }
                              >
                                {activeLabel}
                              </span>
                            </button>

                            {chainOpen && (
                              <div
                                style={{
                                  marginLeft: 5,
                                  paddingLeft: 10,
                                  borderLeft: "1px solid #2D2634",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 5,
                                }}
                              >
                                {timeline.map((entry) => {
                                  if (entry.kind === "thought") {
                                    const thOpen = expandedThoughts[entry.id] ?? false;
                                    const durSec =
                                      entry.startedAt && entry.endedAt
                                        ? Math.max(1, Math.round((entry.endedAt - entry.startedAt) / 1000))
                                        : null;
                                    return (
                                      <div key={entry.id} style={{ fontSize: 11.5 }}>
                                        <button
                                          type="button"
                                          className="folium-text-hover"
                                          onClick={() =>
                                            setExpandedThoughts((prev) => ({
                                              ...prev,
                                              [entry.id]: !thOpen,
                                            }))
                                          }
                                          style={{
                                            border: "none",
                                            background: "transparent",
                                            padding: "2px 0",
                                            color: "#9A94A3",
                                            fontSize: 11.5,
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 5,
                                            cursor: "pointer",
                                          }}
                                        >
                                          {thOpen ? (
                                            <ChevronDown size={11} />
                                          ) : (
                                            <ChevronRight size={11} />
                                          )}
                                          <span>
                                            {durSec ? `Thought for ${durSec}s` : "Thought Process"}
                                          </span>
                                        </button>
                                        {thOpen && (
                                          <div
                                            style={{
                                              margin: "3px 0 2px 15px",
                                              padding: "5px 8px",
                                              borderRadius: 4,
                                              borderLeft: "1px solid #2F2838",
                                              backgroundColor: "#161519",
                                              color: "#8E8896",
                                              fontSize: 11,
                                              lineHeight: 1.45,
                                              whiteSpace: "pre-wrap",
                                              maxHeight: 180,
                                              overflowY: "auto",
                                            }}
                                          >
                                            {entry.text}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  }

                                  const t = entry.tool;
                                  const open = Boolean(expandedTools[t.id]);
                                  return (
                                    <div key={entry.id} style={{ fontSize: 11.5 }}>
                                      <button
                                        type="button"
                                        className="folium-text-hover"
                                        onClick={() =>
                                          setExpandedTools((prev) => ({
                                            ...prev,
                                            [t.id]: !prev[t.id],
                                          }))
                                        }
                                        style={{
                                          border: "none",
                                          background: "transparent",
                                          padding: "2px 0",
                                          color:
                                            t.status === "failed" || t.status === "rejected"
                                              ? "#e8929a"
                                              : "#C8C2D0",
                                          fontSize: 11.5,
                                          display: "inline-flex",
                                          alignItems: "center",
                                          gap: 6,
                                          cursor: "pointer",
                                        }}
                                      >
                                        {t.status === "running" && (
                                          <Loader2 size={11} className="lucide-spin" color="#B48EAD" />
                                        )}
                                        {t.status === "done" && <Check size={11} color="#a3be8c" />}
                                        {t.status === "failed" && <X size={11} color="#bf616a" />}
                                        {t.status === "rejected" && <Ban size={11} color="#ebcb8b" />}
                                        <span>{t.label}</span>
                                      </button>
                                      {open && t.detail && (
                                        <pre
                                          style={{
                                            margin: "3px 0 0 17px",
                                            padding: "5px 7px",
                                            borderRadius: 4,
                                            backgroundColor: "#161616",
                                            border: "1px solid #252525",
                                            color: "#8E8E93",
                                            fontFamily: "'Cascadia Code', Consolas, monospace",
                                            fontSize: 10.5,
                                            whiteSpace: "pre-wrap",
                                            wordBreak: "break-word",
                                            maxHeight: 130,
                                            overflowY: "auto",
                                          }}
                                        >
                                          {t.detail}
                                        </pre>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {msg.text && <SafeAgentMarkdown markdown={msg.text} />}

                      {msg.streaming && !msg.text && timeline.length === 0 && (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 0" }}>
                          <span className="folium-ai-dot" />
                          <span className="folium-ai-dot" />
                          <span className="folium-ai-dot" />
                        </div>
                      )}

                      {msg.error && (
                        <div
                          style={{
                            padding: "7px 10px",
                            borderRadius: 6,
                            backgroundColor: "rgba(191, 97, 106, 0.12)",
                            border: "1px solid rgba(191, 97, 106, 0.35)",
                            color: "#e8929a",
                            fontSize: 11.5,
                            lineHeight: 1.45,
                          }}
                        >
                          {msg.error}
                        </div>
                      )}

                      {/* Antigravity lja-style Turn Changed Notes Card ("N notes changed +A -D > | Review") */}
                      {!msg.streaming && rawTurnChanges.length > 0 && (
                        <div
                          data-testid="turn-changed-notes-card"
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            width: "100%",
                            marginTop: 2,
                            userSelect: "none",
                          }}
                        >
                          <div
                            onClick={() =>
                              setExpandedChangedCards((prev) => ({
                                ...prev,
                                [msg.id]: !changesExpanded,
                              }))
                            }
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              padding: "6px 8px 6px 10px",
                              border: "1px solid #2C2733",
                              borderRadius: changesExpanded ? "9px 9px 0 0" : 9,
                              backgroundColor: "#17151B",
                              cursor: "pointer",
                              gap: 8,
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                minWidth: 0,
                                overflow: "hidden",
                              }}
                            >
                              <span
                                style={{
                                  fontSize: 12,
                                  color: "#C4BDCF",
                                  whiteSpace: "nowrap",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                }}
                              >
                                {rawTurnChanges.length}{" "}
                                {rawTurnChanges.length === 1 ? "note" : "notes"} changed
                              </span>
                              <span style={{ fontSize: 11.5, color: "#88c070" }}>
                                +{totalTurnAdd}
                              </span>
                              <span style={{ fontSize: 11.5, color: "#e8929a" }}>
                                -{totalTurnDel}
                              </span>
                              {changesExpanded ? (
                                <ChevronDown size={13} color="#8E8A94" />
                              ) : (
                                <ChevronRight size={13} color="#8E8A94" />
                              )}
                            </div>

                            <button
                              type="button"
                              className="icon-hover-box"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenReviewChanges?.({
                                  title: `${rawTurnChanges.length} ${
                                    rawTurnChanges.length === 1 ? "note" : "notes"
                                  } changed`,
                                  turnLabel: turnPromptLabel,
                                  items: rawTurnChanges,
                                });
                              }}
                              style={{
                                height: 22,
                                padding: "0 8px",
                                borderRadius: 5,
                                border: "1px solid #352F3E",
                                backgroundColor: "#211E27",
                                color: "#DFDAE8",
                                fontSize: 11.5,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                cursor: "pointer",
                                flexShrink: 0,
                              }}
                            >
                              <FileDiff size={12} color="#B48EAD" />
                              <span>Review</span>
                            </button>
                          </div>

                          {changesExpanded && (
                            <div
                              style={{
                                border: "1px solid #2C2733",
                                borderTop: "none",
                                borderBottomLeftRadius: 9,
                                borderBottomRightRadius: 9,
                                padding: 4,
                                backgroundColor: "#141218",
                                maxHeight: 220,
                                overflowY: "auto",
                                display: "flex",
                                flexDirection: "column",
                                gap: 2,
                              }}
                            >
                              {rawTurnChanges.map((cn) => (
                                <button
                                  key={cn.id}
                                  type="button"
                                  className="folium-row-hover"
                                  onClick={() =>
                                    onOpenReviewChanges?.({
                                      title: `${rawTurnChanges.length} ${
                                        rawTurnChanges.length === 1 ? "note" : "notes"
                                      } changed`,
                                      turnLabel: turnPromptLabel,
                                      items: rawTurnChanges,
                                      focusedNoteId: cn.id,
                                    })
                                  }
                                  style={{
                                    width: "100%",
                                    border: "none",
                                    background: "transparent",
                                    padding: "4px 6px",
                                    borderRadius: 5,
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 7,
                                    cursor: "pointer",
                                    textAlign: "left",
                                  }}
                                >
                                  <FileText size={12} color="#B48EAD" style={{ flexShrink: 0 }} />
                                  <span
                                    style={{
                                      fontSize: 12,
                                      color: "#E4E0EC",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {cn.noteTitle}
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 9.5,
                                      color: "#9C92AA",
                                      backgroundColor: "#241E2B",
                                      padding: "1px 4px",
                                      borderRadius: 3,
                                      flexShrink: 0,
                                    }}
                                  >
                                    {cn.section}
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 10.5,
                                      color: "#7E7987",
                                      flex: 1,
                                      minWidth: 0,
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {cn.notePath}
                                  </span>
                                  <span style={{ fontSize: 11, color: "#88c070", flexShrink: 0 }}>
                                    +{cn.additions}
                                  </span>
                                  <span style={{ fontSize: 11, color: "#e8929a", flexShrink: 0 }}>
                                    -{cn.deletions}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Antigravity cascade-system-message-toolbar: left-aligned Copy + relative age */}
                      {!msg.streaming && msg.text.trim().length > 0 && (
                        <div
                          data-testid="agent-response-toolbar"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "flex-start",
                            gap: 8,
                            paddingTop: 2,
                            color: "#7E7987",
                            fontSize: 10.5,
                          }}
                        >
                          <button
                            type="button"
                            className="icon-hover-btn folium-focus-ring"
                            onClick={() => handleCopyMessage(msg.id, msg.text)}
                            title={agentCopied ? "Copied" : "Copy response"}
                            aria-label="Copy response"
                            style={{
                              border: "none",
                              background: "transparent",
                              color: agentCopied ? "#a3be8c" : "#8A8494",
                              padding: 2,
                              borderRadius: 4,
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                            }}
                          >
                            {agentCopied ? <Check size={13} /> : <Copy size={13} />}
                          </button>
                          {agentAgeLabel && <span>{agentAgeLabel}</span>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>

          {/* Bottom Composer Dock: Antigravity "N File(s) With Changes" Bar (t6a) + Unified Input Box */}
          <div
            style={{
              padding: "6px 12px 12px 12px",
              backgroundColor: "#121212",
              display: "flex",
              flexDirection: "column",
              flexShrink: 0,
            }}
          >
            {/* Docked Pending Changes Shelf — mirrors Antigravity t6a ("N File(s) With Changes | Reject all | Accept all") */}
            {pendingProposals.length > 0 && (
              <div
                style={{
                  backgroundColor: "#16141A",
                  border: "1px solid #30283B",
                  borderBottom: "none",
                  borderTopLeftRadius: 8,
                  borderTopRightRadius: 8,
                  overflow: "hidden",
                }}
              >
                {workingChangesExpanded && (
                  <div
                    style={{
                      borderBottom: "1px solid #26202F",
                      maxHeight: 192,
                      overflowY: "auto",
                      padding: 4,
                    }}
                  >
                    {pendingProposals.map((prop) => {
                      const hashKey = `${prop.plan.topicId}:${prop.plan.section}`;
                      const knownHash = liveDocHashes[hashKey];
                      const isLockedTarget = lockedIds.includes(prop.plan.topicId);
                      const isStale =
                        (knownHash !== undefined && knownHash !== prop.plan.baseHash) ||
                        isLockedTarget;

                      return (
                        <div
                          key={prop.id}
                          style={{
                            padding: "5px 8px",
                            borderRadius: 5,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                          }}
                        >
                          <button
                            type="button"
                            className="folium-text-hover"
                            onClick={() =>
                              onSelectProposalTarget
                                ? onSelectProposalTarget(prop.plan.topicId, prop.plan.section)
                                : onOpenTopic(prop.plan.topicId)
                            }
                            title={`Open inline diff in ${prop.notePath || prop.plan.summary}`}
                            style={{
                              border: "none",
                              background: "transparent",
                              padding: 0,
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              minWidth: 0,
                              flex: 1,
                              color: "#E4E0EC",
                              fontSize: 11.5,
                              fontWeight: 500,
                              cursor: "pointer",
                              textAlign: "left",
                            }}
                          >
                            <span style={{ fontSize: 11, color: "#88c070", flexShrink: 0 }}>
                              +{prop.plan.diffAdded.length}
                            </span>
                            <span style={{ fontSize: 11, color: "#e8929a", flexShrink: 0 }}>
                              -{prop.plan.diffRemoved.length}
                            </span>
                            <span
                              style={{
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {prop.noteTitle || prop.plan.summary || "Note"}
                            </span>
                            <span
                              style={{
                                fontSize: 9.5,
                                color: "#9C92AA",
                                backgroundColor: "#241E2B",
                                padding: "1px 4px",
                                borderRadius: 3,
                                flexShrink: 0,
                              }}
                            >
                              {prop.plan.section}
                            </span>
                            {prop.notePath && (
                              <span
                                style={{
                                  fontSize: 10.5,
                                  color: "#767180",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  minWidth: 0,
                                }}
                              >
                                {prop.notePath}
                              </span>
                            )}
                          </button>

                          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            {isStale && (
                              <span style={{ fontSize: 10, color: "#e8929a", marginRight: 2 }}>
                                Note changed, ask again
                              </span>
                            )}
                            <button
                              type="button"
                              disabled={isStale}
                              onClick={() => onAcceptProposal(prop.id)}
                              className="folium-ai-inline-accept folium-focus-ring"
                              style={{
                                height: 21,
                                padding: "0 7px",
                                borderRadius: 4,
                                border: "none",
                                backgroundColor: isStale ? "#1D1D1D" : "#2f5b38",
                                color: isStale ? "#666666" : "#e6f7dc",
                                fontSize: 10.5,
                                fontWeight: 600,
                                cursor: isStale ? "not-allowed" : "pointer",
                              }}
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              onClick={() => onRejectProposal(prop.id)}
                              className="icon-hover-btn folium-focus-ring"
                              style={{
                                height: 21,
                                padding: "0 6px",
                                borderRadius: 4,
                                border: "none",
                                backgroundColor: "transparent",
                                color: "#AAAAAA",
                                fontSize: 10.5,
                                cursor: "pointer",
                              }}
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div
                  style={{
                    minHeight: 28,
                    padding: "4px 8px",
                    backgroundColor: "#1C1822",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    data-testid="working-changes-expand-btn"
                    className="folium-text-hover"
                    onClick={() => setWorkingChangesExpanded((v) => !v)}
                    style={{
                      border: "none",
                      background: "transparent",
                      padding: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      color: "#D8C2DE",
                      fontSize: 11.5,
                      fontWeight: 500,
                      cursor: "pointer",
                      minWidth: 0,
                    }}
                  >
                    <FileText size={12.5} color="#8E8A94" style={{ flexShrink: 0 }} />
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {pendingProposals.length}{" "}
                      {pendingProposals.length === 1 ? "Note" : "Notes"} With Changes
                    </span>
                    {workingChangesExpanded ? (
                      <ChevronDown size={13} color="#8E8A94" />
                    ) : (
                      <ChevronRight size={13} color="#8E8A94" />
                    )}
                  </button>

                  <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={onRejectAllProposals}
                      className="icon-hover-btn folium-focus-ring"
                      style={{
                        height: 21,
                        padding: "0 7px",
                        borderRadius: 4,
                        border: "none",
                        backgroundColor: "transparent",
                        color: "#B4AEBB",
                        fontSize: 11,
                        cursor: "pointer",
                      }}
                    >
                      Reject all
                    </button>
                    <button
                      type="button"
                      onClick={onAcceptAllProposals}
                      className="icon-hover-box icon-hover-box--active folium-focus-ring"
                      style={{
                        height: 21,
                        padding: "0 8px",
                        borderRadius: 4,
                        border: "none",
                        backgroundColor: "#B48EAD",
                        color: "#121212",
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      Accept all
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Unified VS Code / Antigravity Composer Card */}
            <div
              className={`folium-chat-input-box${
                pendingProposals.length > 0 ? " folium-chat-input-box--stacked" : ""
              }${aiStatus.working ? " folium-chat-working-border" : ""}`}
              style={{
                padding: "8px 10px 7px 10px",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              {/* Passive Active Context Readout (non-button metadata line) */}
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                  paddingLeft: 1,
                }}
              >
                {scopedModule && (
                  <span
                    title={`Locked by Explorer Module View: ${scopedModule.path}`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 11,
                      color: "#C4A8CF",
                      minWidth: 0,
                    }}
                  >
                    <Lock size={10} color="#B48EAD" style={{ flexShrink: 0 }} />
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      Module: {scopedModule.name} ({scopedModule.noteCount} note
                      {scopedModule.noteCount === 1 ? "" : "s"})
                    </span>
                  </span>
                )}

                <span
                  title={
                    activeTopic
                      ? `Currently open ${activeTopic.is_module ? "module" : "note"}: ${activeTopic.name} (${activeSection})`
                      : "No note currently open in editor"
                  }
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 11,
                    color: "#8E8A94",
                    minWidth: 0,
                  }}
                >
                  {activeTopic?.is_module ? (
                    <Folder size={10.5} color="#8E8A94" style={{ flexShrink: 0 }} />
                  ) : (
                    <FileText size={10.5} color="#8E8A94" style={{ flexShrink: 0 }} />
                  )}
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {activeTopic
                      ? `Open: ${activeTopic.name} · ${formatSectionDisplay(activeSection)}`
                      : "Open: No item selected"}
                  </span>
                </span>
              </div>

              {/* Borderless Auto-Growing Prompt Input */}
              <textarea
                ref={inputRef}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={aiStatus.installState !== "ready"}
                placeholder={
                  effectiveModule
                    ? `Ask or organize in ${effectiveModule.name}…`
                    : scopeMode === "current" && activeTopic
                      ? `Ask about ${activeTopic.name}…`
                      : "Ask Antigravity across All Modules… (@ relative path supported)"
                }
                aria-label="Antigravity prompt input"
                rows={1}
                className="folium-chat-textarea"
                style={{
                  width: "100%",
                  minHeight: 24,
                  maxHeight: 120,
                  resize: "none",
                  border: "none",
                  backgroundColor: "transparent",
                  color: "#F3F1F6",
                  fontFamily: "inherit",
                  fontSize: 12.5,
                  lineHeight: 1.45,
                  padding: "2px 0",
                }}
              />

              {/* Bottom Composer Toolbar: Model Popover + Thinking Effort Picker + Send/Stop */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  paddingTop: 2,
                }}
              >
                <div
                  ref={modelMenuRef}
                  style={{
                    position: "relative",
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 5,
                    minWidth: 0,
                    flex: 1,
                  }}
                >
                  <button
                    type="button"
                    aria-label="Select Antigravity model"
                    aria-expanded={modelMenuOpen}
                    disabled={aiStatus.working || switchingConfig}
                    onClick={() => {
                      setEffortMenuOpen(false);
                      setScopeMenuOpen(false);
                      setModelMenuOpen((v) => !v);
                      setUsageViewOpen(false);
                    }}
                    title="Choose Antigravity model"
                    className={`icon-hover-box folium-focus-ring${modelMenuOpen ? " icon-hover-box--active" : ""}`}
                    style={{
                      height: 22,
                      maxWidth: 185,
                      padding: "0 7px",
                      borderRadius: 4,
                      border: modelMenuOpen ? "1px solid #B48EAD" : "1px solid #2A2630",
                      backgroundColor: modelMenuOpen ? "#221A29" : "#141317",
                      color: "#D8C2DE",
                      fontSize: 10.5,
                      fontWeight: 500,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      cursor: aiStatus.working || switchingConfig ? "not-allowed" : "pointer",
                      minWidth: 0,
                    }}
                  >
                    <ModelFamilyIcon
                      family={currentBaseModelId.startsWith("claude") ? "anthropic" : "gemini"}
                    />
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {activeBaseModelName}
                    </span>
                    <ChevronDown size={11} color="#8E8A94" style={{ flexShrink: 0 }} />
                  </button>

                  {modelMenuOpen && (
                    <div
                      role="dialog"
                      aria-label="Antigravity models"
                      style={{
                        position: "absolute",
                        left: 0,
                        bottom: "calc(100% + 8px)",
                        width: 296,
                        maxWidth: "calc(100vw - 40px)",
                        backgroundColor: "#1A181E",
                        border: "1px solid #352743",
                        borderRadius: 8,
                        boxShadow: "0 12px 30px rgba(0, 0, 0, 0.72)",
                        zIndex: 90,
                        maxHeight: "min(560px, calc(100vh - 140px))",
                        overflowY: "auto",
                      }}
                    >
                      {usageViewOpen ? (
                        <div style={{ padding: "10px 12px" }}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              marginBottom: 10,
                            }}
                          >
                            <button
                              type="button"
                              className="folium-text-hover"
                              onClick={() => setUsageViewOpen(false)}
                              style={{
                                border: "none",
                                background: "transparent",
                                color: "#D8C2DE",
                                fontSize: 11.5,
                                fontWeight: 600,
                                cursor: "pointer",
                                padding: 0,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                              }}
                            >
                              <ChevronDown
                                size={12}
                                style={{ transform: "rotate(90deg)" }}
                              />
                              <span>Plan & Usage</span>
                            </button>
                            <button
                              type="button"
                              className="icon-hover-btn"
                              onClick={() => void handleRefreshModels()}
                              title="Refresh status"
                              style={{
                                border: "none",
                                background: "transparent",
                                color: "#8E8A94",
                                cursor: "pointer",
                                padding: 2,
                                display: "inline-flex",
                              }}
                            >
                              <RefreshCw
                                size={12}
                                className={modelRefreshing ? "lucide-spin" : undefined}
                              />
                            </button>
                          </div>

                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                              fontSize: 11.5,
                              color: "#C4BDCF",
                              backgroundColor: "#141217",
                              border: "1px solid #2A2431",
                              borderRadius: 6,
                              padding: "8px 10px",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                              <span style={{ color: "#8E8A94" }}>Plan</span>
                              <span style={{ color: "#FFFFFF", fontWeight: 600 }}>
                                {aiStatus.tierName || "Antigravity"}
                              </span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                              <span style={{ color: "#8E8A94" }}>Active Model</span>
                              <span style={{ color: "#E4E0EC" }}>{activeBaseModelName}</span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                              <span style={{ color: "#8E8A94" }}>Thinking Effort</span>
                              <span style={{ color: "#D8C2DE" }}>
                                {effortOptions.find((o) => o.value === currentEffort)?.name ||
                                  currentEffort}
                              </span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                              <span style={{ color: "#8E8A94" }}>Messages in Chat</span>
                              <span style={{ color: "#E4E0EC" }}>{messages.length}</span>
                            </div>
                          </div>

                          <p
                            style={{
                              margin: "8px 0 10px",
                              fontSize: 10.5,
                              lineHeight: 1.45,
                              color: "#8E8A94",
                            }}
                          >
                            Usage counts directly against your signed-in Google Antigravity quota.
                            Pro Trial plans default to Gemini 4 Hydrogen until upgraded.
                          </p>

                          <button
                            type="button"
                            className="icon-hover-box icon-hover-box--active"
                            onClick={() => openExternalAntigravityUrl(upgradeUrl)}
                            style={{
                              width: "100%",
                              height: 28,
                              borderRadius: 5,
                              border: "1px solid #4E3764",
                              backgroundColor: "#2D2036",
                              color: "#FFFFFF",
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: 5,
                            }}
                          >
                            <span>Manage Antigravity Plan & Quota</span>
                            <ExternalLink size={11} />
                          </button>
                        </div>
                      ) : (
                        <>
                          {/* Header */}
                          <div
                            style={{
                              padding: "8px 10px 6px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              borderBottom: "1px solid #2A2431",
                            }}
                          >
                            <span style={{ fontSize: 11.5, fontWeight: 600, color: "#B8B2C2" }}>
                              Model
                            </span>
                            <button
                              type="button"
                              className="icon-hover-btn"
                              aria-label="Refresh available models"
                              title="Refresh available models & tier from Antigravity"
                              onClick={() => void handleRefreshModels()}
                              style={{
                                border: "none",
                                background: "transparent",
                                color: "#8E8A94",
                                cursor: "pointer",
                                padding: 2,
                                borderRadius: 4,
                                display: "inline-flex",
                              }}
                            >
                              <RefreshCw
                                size={12}
                                className={modelRefreshing ? "lucide-spin" : undefined}
                              />
                            </button>
                          </div>

                          {/* Included Models */}
                          <div style={{ padding: "4px 4px" }}>
                            {(baseModels.length > 0
                              ? baseModels
                              : [{ modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }]
                            ).map((m) => {
                              const selected = m.modelId === currentBaseModelId;
                              const meta = ANTIGRAVITY_MODEL_CATALOG.find(
                                (c) => c.modelId === m.modelId,
                              );
                              const family: "gemini" | "anthropic" = m.modelId.startsWith("claude")
                                ? "anthropic"
                                : "gemini";
                              const infoOpen = modelInfoId === m.modelId;
                              return (
                                <div key={m.modelId}>
                                  <div
                                    className={`folium-row-hover${selected ? " icon-hover-btn--active" : ""}`}
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "space-between",
                                      borderRadius: 5,
                                      padding: "5px 7px",
                                      backgroundColor: selected
                                        ? "rgba(180, 142, 173, 0.14)"
                                        : "transparent",
                                    }}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => void handleChangeModel(m.modelId)}
                                      style={{
                                        border: "none",
                                        background: "transparent",
                                        padding: 0,
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 7,
                                        flex: 1,
                                        minWidth: 0,
                                        color: "#F3F1F6",
                                        fontSize: 12,
                                        fontWeight: selected ? 600 : 400,
                                        cursor: "pointer",
                                        textAlign: "left",
                                      }}
                                    >
                                      <ModelFamilyIcon family={family} />
                                      <span
                                        style={{
                                          overflow: "hidden",
                                          textOverflow: "ellipsis",
                                          whiteSpace: "nowrap",
                                        }}
                                      >
                                        {m.name}
                                      </span>
                                    </button>

                                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                      <button
                                        type="button"
                                        className="icon-hover-btn"
                                        aria-label={`Model info for ${m.name}`}
                                        title={
                                          meta
                                            ? `${meta.description} ${meta.planRequirement}`
                                            : "Available on your current Antigravity plan."
                                        }
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setModelInfoId((cur) =>
                                            cur === m.modelId ? null : m.modelId,
                                          );
                                        }}
                                        style={{
                                          border: "none",
                                          background: "transparent",
                                          color: infoOpen ? "#D8C2DE" : "#7F7A87",
                                          cursor: "pointer",
                                          padding: 2,
                                          display: "inline-flex",
                                        }}
                                      >
                                        <Info size={12} />
                                      </button>
                                      {selected ? (
                                        <Check size={13} color="#D8C2DE" />
                                      ) : (
                                        <span style={{ width: 13 }} />
                                      )}
                                    </div>
                                  </div>
                                  {infoOpen && (
                                    <div
                                      style={{
                                        margin: "2px 7px 5px",
                                        padding: "5px 8px",
                                        borderRadius: 4,
                                        backgroundColor: "#141217",
                                        border: "1px solid #2E2538",
                                        fontSize: 10.5,
                                        lineHeight: 1.4,
                                        color: "#B4AEBB",
                                      }}
                                    >
                                      {meta?.description || "Supported Antigravity model."}{" "}
                                      <span style={{ color: "#D8C2DE" }}>
                                        {meta?.planRequirement ||
                                          "Included with your active plan."}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {/* Unavailable / Paid-Plan Models */}
                          {lockedPaidModels.length > 0 && (
                            <div
                              style={{
                                borderTop: "1px solid #2A2431",
                                padding: "7px 4px 5px",
                              }}
                            >
                              <div
                                style={{
                                  padding: "0 7px 5px",
                                  fontSize: 10.5,
                                  lineHeight: 1.35,
                                  color: "#8E8A94",
                                }}
                              >
                                Available on paid plans. Not included with your current plan.
                              </div>

                              {lockedPaidModels.map((m) => {
                                const infoOpen = modelInfoId === m.modelId;
                                return (
                                  <div key={m.modelId}>
                                    <div
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        padding: "4px 7px",
                                        borderRadius: 5,
                                        gap: 6,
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
                                        <ModelFamilyIcon family={m.family} dimmed />
                                        <span
                                          style={{
                                            fontSize: 11.5,
                                            color: "#7E7987",
                                            overflow: "hidden",
                                            textOverflow: "ellipsis",
                                            whiteSpace: "nowrap",
                                          }}
                                        >
                                          {m.name}
                                        </span>
                                      </div>

                                      <div
                                        style={{
                                          display: "flex",
                                          alignItems: "center",
                                          gap: 5,
                                          flexShrink: 0,
                                        }}
                                      >
                                        <button
                                          type="button"
                                          className="icon-hover-btn"
                                          aria-label={`Model info for ${m.name}`}
                                          title={`Unavailable on ${aiStatus.tierName || "current plan"}. ${m.planRequirement}`}
                                          onClick={() =>
                                            setModelInfoId((cur) =>
                                              cur === m.modelId ? null : m.modelId,
                                            )
                                          }
                                          style={{
                                            border: "none",
                                            background: "transparent",
                                            color: infoOpen ? "#D8C2DE" : "#736E7B",
                                            cursor: "pointer",
                                            padding: 2,
                                            display: "inline-flex",
                                          }}
                                        >
                                          <Info size={11.5} />
                                        </button>
                                        <button
                                          type="button"
                                          className="icon-hover-btn"
                                          onClick={() => openExternalAntigravityUrl(upgradeUrl)}
                                          title={`Upgrade plan to unlock ${m.name}`}
                                          style={{
                                            border: "none",
                                            background: "transparent",
                                            padding: "1px 3px",
                                            color: "#9A94A3",
                                            fontSize: 10.5,
                                            cursor: "pointer",
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 3,
                                          }}
                                        >
                                          <span>Paid plan</span>
                                          <ExternalLink size={10} />
                                        </button>
                                      </div>
                                    </div>
                                    {infoOpen && (
                                      <div
                                        style={{
                                          margin: "2px 7px 5px",
                                          padding: "5px 8px",
                                          borderRadius: 4,
                                          backgroundColor: "#141217",
                                          border: "1px solid #2E2538",
                                          fontSize: 10.5,
                                          lineHeight: 1.4,
                                          color: "#A49EAD",
                                        }}
                                      >
                                        <div>{m.description}</div>
                                        <div style={{ color: "#D8C2DE", marginTop: 2 }}>
                                          Not available on {aiStatus.tierName || "your current plan"}.{" "}
                                          {m.planRequirement}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* View Usage Row */}
                          <div style={{ borderTop: "1px solid #2A2431", padding: "3px 4px" }}>
                            <button
                              type="button"
                              className="icon-hover-btn"
                              onClick={() => setUsageViewOpen(true)}
                              style={{
                                width: "100%",
                                padding: "6px 7px",
                                borderRadius: 5,
                                border: "none",
                                background: "transparent",
                                color: "#D4CFD9",
                                fontSize: 11.5,
                                cursor: "pointer",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                              }}
                            >
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                                <Gauge size={12.5} color="#9E82A8" />
                                <span>View Usage</span>
                              </span>
                              <ChevronRight size={12} color="#7F7A87" />
                            </button>
                          </div>

                          {/* Tier & Upgrade Footer */}
                          <div
                            style={{
                              borderTop: "1px solid #2A2431",
                              backgroundColor: "#151319",
                              padding: "8px 10px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: 700,
                                  color: "#F3F1F6",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {aiStatus.tierName || "Google AI Plan"}
                              </div>
                              <div
                                style={{
                                  fontSize: 10.5,
                                  color: "#8E8A94",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {lockedPaidModels.length > 0
                                  ? "Start paid Pro for Carbon & Neon"
                                  : "Active Antigravity quota tier"}
                              </div>
                            </div>

                            <button
                              type="button"
                              className="icon-hover-box icon-hover-box--active"
                              onClick={() => openExternalAntigravityUrl(upgradeUrl)}
                              style={{
                                height: 24,
                                padding: "0 10px",
                                borderRadius: 12,
                                border: "1px solid #52465E",
                                backgroundColor: "#241E2B",
                                color: "#FFFFFF",
                                fontSize: 11,
                                fontWeight: 600,
                                cursor: "pointer",
                                flexShrink: 0,
                              }}
                            >
                              Upgrade
                            </button>
                          </div>

                          {/* Account Settings & Sign Out / Sign In below Pro Trial */}
                          <div
                            style={{
                              borderTop: "1px solid #2A2431",
                              backgroundColor: "#121016",
                              padding: "8px 10px 9px",
                              display: "flex",
                              flexDirection: "column",
                              gap: 7,
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  minWidth: 0,
                                  flex: 1,
                                }}
                              >
                                <span
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: "50%",
                                    backgroundColor: aiStatus.authenticated ? "#a3be8c" : "#ebcb8b",
                                    flexShrink: 0,
                                  }}
                                />
                                <span
                                  title={aiStatus.accountEmail || undefined}
                                  style={{
                                    fontSize: 11,
                                    color: "#A8A2B2",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {aiStatus.authenticated
                                    ? aiStatus.accountEmail || "Signed in"
                                    : "Not signed in"}
                                </span>
                              </div>
                              {aiStatus.tierUpgradeUri && (
                                <button
                                  type="button"
                                  className="folium-text-hover"
                                  onClick={() => openExternalAntigravityUrl(aiStatus.tierUpgradeUri!)}
                                  title="Manage Antigravity plan"
                                  style={{
                                    border: "none",
                                    background: "transparent",
                                    padding: 0,
                                    color: "#9E82A8",
                                    fontSize: 10.5,
                                    cursor: "pointer",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 3,
                                    flexShrink: 0,
                                  }}
                                >
                                  <span>Plan</span>
                                  <ExternalLink size={10} />
                                </button>
                              )}
                            </div>

                            {aiStatus.authenticated ? (
                              <button
                                type="button"
                                disabled={signingOut}
                                onClick={() => void handleSignOut()}
                                className="icon-hover-box folium-focus-ring"
                                style={{
                                  width: "100%",
                                  height: 27,
                                  padding: "0 10px",
                                  borderRadius: 5,
                                  border: "1px solid #35303C",
                                  backgroundColor: "#1D1B22",
                                  color: "#E6E2EC",
                                  fontSize: 11,
                                  fontWeight: 500,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  gap: 6,
                                  cursor: signingOut ? "wait" : "pointer",
                                }}
                              >
                                {signingOut ? (
                                  <Loader2 size={11.5} className="lucide-spin" />
                                ) : (
                                  <LogOut size={11.5} />
                                )}
                                {signingOut ? "Signing Out..." : "Sign Out"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setModelMenuOpen(false);
                                  void handleSignIn();
                                }}
                                className="icon-hover-box icon-hover-box--active folium-focus-ring"
                                style={{
                                  width: "100%",
                                  height: 27,
                                  padding: "0 10px",
                                  borderRadius: 5,
                                  border: "1px solid #4E3764",
                                  backgroundColor: "#2D2036",
                                  color: "#FFFFFF",
                                  fontSize: 11,
                                  fontWeight: 600,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  gap: 6,
                                  cursor: "pointer",
                                }}
                              >
                                <LogIn size={11.5} />
                                Sign In
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  <div ref={effortMenuRef} style={{ position: "relative", flexShrink: 0 }}>
                    <button
                      type="button"
                      aria-label="Thinking level"
                      aria-haspopup="listbox"
                      aria-expanded={effortMenuOpen}
                      title="Thinking effort level (Low / Medium / High / Extra)"
                      disabled={aiStatus.working || switchingConfig}
                      onClick={() => {
                        setModelMenuOpen(false);
                        setUsageViewOpen(false);
                        setScopeMenuOpen(false);
                        setEffortMenuOpen((v) => !v);
                      }}
                      className={`icon-hover-box folium-focus-ring${effortMenuOpen ? " icon-hover-box--active" : ""}`}
                      style={{
                        height: 22,
                        padding: "0 7px",
                        borderRadius: 4,
                        border: effortMenuOpen ? "1px solid #B48EAD" : "1px solid #352743",
                        backgroundColor: effortMenuOpen ? "#221A29" : "#1D1824",
                        color: "#D8C2DE",
                        fontSize: 10.5,
                        fontWeight: 500,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        cursor: aiStatus.working || switchingConfig ? "default" : "pointer",
                      }}
                    >
                      <span>
                        {effortOptions.find((opt) => opt.value === currentEffort)?.name ||
                          currentEffort}
                      </span>
                      <ChevronDown
                        size={11}
                        color="#8E8A94"
                        style={{
                          flexShrink: 0,
                          transform: effortMenuOpen ? "rotate(180deg)" : "none",
                          transition: "transform 120ms ease",
                        }}
                      />
                    </button>

                    {effortMenuOpen && (
                      <div
                        role="dialog"
                        aria-label="Thinking level options"
                        style={{
                          position: "absolute",
                          left: 0,
                          bottom: "calc(100% + 8px)",
                          minWidth: 144,
                          backgroundColor: "#1A181E",
                          border: "1px solid #352743",
                          borderRadius: 8,
                          boxShadow: "0 12px 30px rgba(0, 0, 0, 0.72)",
                          zIndex: 90,
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            padding: "6px 10px 5px",
                            borderBottom: "1px solid #2A2431",
                            fontSize: 11,
                            fontWeight: 600,
                            color: "#B8B2C2",
                          }}
                        >
                          Thinking
                        </div>
                        <div
                          role="listbox"
                          aria-label="Thinking level choices"
                          style={{
                            padding: 4,
                            display: "flex",
                            flexDirection: "column",
                            gap: 2,
                          }}
                        >
                          {effortOptions.map((opt) => {
                            const selected = opt.value === currentEffort;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                data-value={opt.value}
                                className={`icon-hover-btn${selected ? " icon-hover-btn--active" : ""}`}
                                onClick={() => {
                                  setEffortMenuOpen(false);
                                  void handleChangeEffort(opt.value);
                                }}
                                style={{
                                  width: "100%",
                                  padding: "5px 8px",
                                  borderRadius: 5,
                                  border: "none",
                                  backgroundColor: selected
                                    ? "rgba(180, 142, 173, 0.14)"
                                    : "transparent",
                                  color: selected ? "#FFFFFF" : "#D4CFD9",
                                  fontSize: 11.5,
                                  fontWeight: selected ? 600 : 400,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  cursor: "pointer",
                                  textAlign: "left",
                                }}
                              >
                                <span>{opt.name}</span>
                                {selected && <Check size={12} color="#D8C2DE" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Scope Selector Dropdown (All Modules / Current Module) */}
                  <div ref={scopeMenuRef} style={{ position: "relative", flexShrink: 0 }}>
                    <button
                      type="button"
                      aria-label="Module scope"
                      aria-haspopup="listbox"
                      aria-expanded={scopeMenuOpen}
                      title={
                        scopedModule
                          ? `Locked by Explorer Module View (${scopedModule.name})`
                          : "Switch AI access between All Modules or Current Module"
                      }
                      onClick={() => {
                        setModelMenuOpen(false);
                        setUsageViewOpen(false);
                        setEffortMenuOpen(false);
                        setScopeMenuOpen((v) => !v);
                      }}
                      className={`icon-hover-box folium-focus-ring${scopeMenuOpen ? " icon-hover-box--active" : ""}`}
                      style={{
                        height: 22,
                        padding: "0 7px",
                        borderRadius: 4,
                        border: scopeMenuOpen ? "1px solid #B48EAD" : "1px solid #352743",
                        backgroundColor: scopeMenuOpen ? "#221A29" : "#1D1824",
                        color: "#D8C2DE",
                        fontSize: 10.5,
                        fontWeight: 500,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        cursor: "pointer",
                      }}
                    >
                      {scopedModule ? (
                        <Lock size={10} color="#B48EAD" style={{ flexShrink: 0 }} />
                      ) : scopeMode === "current" ? (
                        <Folder size={10.5} color="#B48EAD" style={{ flexShrink: 0 }} />
                      ) : (
                        <Globe size={10.5} color="#B48EAD" style={{ flexShrink: 0 }} />
                      )}
                      <span>{scopeMode === "current" ? "Current Module" : "All Modules"}</span>
                      <ChevronDown
                        size={11}
                        color="#8E8A94"
                        style={{
                          flexShrink: 0,
                          transform: scopeMenuOpen ? "rotate(180deg)" : "none",
                          transition: "transform 120ms ease",
                        }}
                      />
                    </button>

                    {scopeMenuOpen && (
                      <div
                        role="dialog"
                        aria-label="Module scope options"
                        style={{
                          position: "absolute",
                          right: 0,
                          bottom: "calc(100% + 8px)",
                          width: 244,
                          backgroundColor: "#1A181E",
                          border: "1px solid #352743",
                          borderRadius: 8,
                          boxShadow: "0 12px 30px rgba(0, 0, 0, 0.72)",
                          zIndex: 90,
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            padding: "6px 10px 5px",
                            borderBottom: "1px solid #2A2431",
                            fontSize: 11,
                            fontWeight: 600,
                            color: "#B8B2C2",
                          }}
                        >
                          Scope
                        </div>
                        <div
                          role="listbox"
                          aria-label="Module scope choices"
                          style={{
                            padding: 4,
                            display: "flex",
                            flexDirection: "column",
                            gap: 2,
                          }}
                        >
                          <button
                            type="button"
                            role="option"
                            aria-selected={scopeMode === "all" && !scopedModule}
                            data-value="all"
                            disabled={Boolean(scopedModule)}
                            className={`icon-hover-btn${scopeMode === "all" && !scopedModule ? " icon-hover-btn--active" : ""}`}
                            onClick={() => {
                              if (scopedModule) return;
                              setScopeMode("all");
                              setScopeMenuOpen(false);
                            }}
                            style={{
                              width: "100%",
                              padding: "6px 8px",
                              borderRadius: 5,
                              border: "none",
                              backgroundColor:
                                scopeMode === "all" && !scopedModule
                                  ? "rgba(180, 142, 173, 0.14)"
                                  : "transparent",
                              color: scopedModule
                                ? "#6C6774"
                                : scopeMode === "all"
                                  ? "#FFFFFF"
                                  : "#D4CFD9",
                              display: "flex",
                              alignItems: "flex-start",
                              justifyContent: "space-between",
                              gap: 8,
                              cursor: scopedModule ? "not-allowed" : "pointer",
                              textAlign: "left",
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 11.5, fontWeight: scopeMode === "all" && !scopedModule ? 600 : 500 }}>
                                All Modules
                              </div>
                              <div style={{ fontSize: 10, color: scopedModule ? "#6C6774" : "#8E8A94", marginTop: 1 }}>
                                {scopedModule
                                  ? `Locked by Explorer Module View (${scopedModule.name})`
                                  : "Access all modules & notes in your workspace"}
                              </div>
                            </div>
                            {scopeMode === "all" && !scopedModule && (
                              <Check size={12} color="#D8C2DE" style={{ marginTop: 2, flexShrink: 0 }} />
                            )}
                          </button>

                          <button
                            type="button"
                            role="option"
                            aria-selected={scopeMode === "current"}
                            data-value="current"
                            className={`icon-hover-btn${scopeMode === "current" ? " icon-hover-btn--active" : ""}`}
                            onClick={() => {
                              setScopeMode("current");
                              setScopeMenuOpen(false);
                            }}
                            style={{
                              width: "100%",
                              padding: "6px 8px",
                              borderRadius: 5,
                              border: "none",
                              backgroundColor:
                                scopeMode === "current"
                                  ? "rgba(180, 142, 173, 0.14)"
                                  : "transparent",
                              color: scopeMode === "current" ? "#FFFFFF" : "#D4CFD9",
                              display: "flex",
                              alignItems: "flex-start",
                              justifyContent: "space-between",
                              gap: 8,
                              cursor: "pointer",
                              textAlign: "left",
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 11.5, fontWeight: scopeMode === "current" ? 600 : 500 }}>
                                Current Module
                              </div>
                              <div style={{ fontSize: 10, color: "#8E8A94", marginTop: 1 }}>
                                {effectiveModule
                                  ? `Restrict strictly to "${effectiveModule.name}"`
                                  : activeModule
                                    ? `Restrict strictly to "${activeModule.name}"`
                                    : activeTopic
                                      ? `Only open note "${activeTopic.name}"`
                                      : "Open a module or note to scope"}
                              </div>
                            </div>
                            {scopeMode === "current" && (
                              <Check size={12} color="#D8C2DE" style={{ marginTop: 2, flexShrink: 0 }} />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {aiStatus.working ? (
                  <button
                    type="button"
                    onClick={() => api.aiCancelPrompt().catch(() => {})}
                    title="Stop response"
                    aria-label="Stop response"
                    className="icon-hover-box icon-hover-box--danger folium-focus-ring"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: "50%",
                      border: "1px solid rgba(191, 97, 106, 0.55)",
                      backgroundColor: "rgba(191, 97, 106, 0.18)",
                      color: "#e8929a",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    <Square size={10} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!inputText.trim() || aiStatus.installState !== "ready"}
                    onClick={() => void sendPromptText(inputText)}
                    title="Send (Enter)"
                    aria-label="Send message"
                    className="icon-hover-box icon-hover-box--active folium-focus-ring"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: "50%",
                      border: inputText.trim() ? "1px solid #B48EAD" : "1px solid #2D2D2D",
                      backgroundColor: inputText.trim() ? "#B48EAD" : "#222222",
                      color: inputText.trim() ? "#121212" : "#666666",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: inputText.trim() ? "pointer" : "not-allowed",
                      flexShrink: 0,
                      transition: "background-color 120ms ease, color 120ms ease",
                    }}
                  >
                    <ArrowUp size={14} strokeWidth={2.4} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      <ConsentAiDialog
        open={consentOpen}
        pathAvailable={aiStatus.pathAvailable}
        busy={consentBusy}
        onClose={() => setConsentOpen(false)}
        onConfirmDownload={handleConfirmDownload}
        onUsePathBinary={handleUsePathBinary}
      />
    </div>
  );
});
