import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Extension } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { NodeSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table, { TableView } from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  BookOpen,
  Check,
  CheckSquare,
  ClipboardPaste,
  Code,
  Code2,
  Columns,
  Columns2,
  Columns3,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileDiff,
  FileOutput,
  FileText,
  Folder,
  GitBranch,
  HelpCircle,
  Image as ImageIcon,
  Italic,
  LayoutDashboard,
  Link as LinkIcon,
  List,
  ListOrdered,
  Lock,
  Minus,
  Package,
  Pin,
  Plus,
  Quote,
  RotateCcw,
  Rows,
  Scissors,
  Search,
  Sigma,
  Sparkles,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Underline as UnderlineIcon,
  Unlock,
  X,
} from "lucide-react";
import { api } from "../api";
import {
  applyBlockEditToHtmlDoc,
  applyBlockEditTransaction,
  computeHighlightRangesForPlan,
  computeSha256HexSync,
  getTopLevelBlockRanges,
  planBlockEdit,
  type BlockEditPlan,
} from "../lib/aiBlockEdit";
import {
  AiProposalHighlight,
  setEditorAiHighlightRanges,
  type AiInlineReviewCallbacks,
  type AppliedRemovedChunk,
  type HighlightRange,
  type InlineReviewHunk,
} from "../lib/aiProposalHighlightExtension";
import {
  ColumnCell,
  ColumnLayout,
  type ColumnLayoutPreset,
  type ColumnMode,
} from "../lib/columnLayoutExtension";
import { openDarkPrompt } from "../lib/darkPrompt";
import { FoliumHorizontalRule } from "../lib/horizontalRuleExtension";
import { FoliumImage, ImageRow } from "../lib/imageExtension";
import { MathBlock, MathInline } from "../lib/katexExtension";
import { FoliumDocument, QaAnswer, QaCard, QaQuestion } from "../lib/qaCardExtension";
import {
  looksLikeMarkdownOrMath,
  looksLikeQaPaste,
  markdownAndLatexToHtml,
  plainContainsImageRef,
  sliceToMarkdown,
  tiptapJsonToMarkdown,
  tiptapJsonToMarkdownWithLineMap,
  type BlockLineRange,
} from "../lib/markdown";
import { computeScrollAnchors, mapScrollPosition } from "../lib/scrollSync";
import { tokenizeMarkdownLines } from "../lib/markdownHighlight";
import type {
  CopyMode,
  ModuleSectionType,
  SectionType,
  StorageSectionType,
  StudyCapableSection,
  TopicNode,
} from "../types";
import { ContextMenu, type ContextMenuEntry } from "./ContextMenu";
import type { ReviewChangesSession, StagedProposal, TurnChangedNote } from "./AntigravityPanel";
import type { OutlineEntry } from "./KnowledgePanel";
import { buildSubtopicsTreeMarkdown, ModuleSubtopicsView } from "./ModuleSubtopicsView";
import { buildLineDiffRows, RawMarkdownDiffBody } from "./ReviewChangesView";
import { SidebarResizer } from "./SidebarResizer";

const SECTION_ITEMS: { key: SectionType; label: string; icon: React.ReactNode }[] = [
  { key: "NOTES", label: "NOTES", icon: <FileText size={16} /> },
  { key: "QUESTIONS", label: "QUESTIONS", icon: <HelpCircle size={16} /> },
  { key: "RESOURCES", label: "RESOURCES", icon: <LinkIcon size={16} /> },
  { key: "SUB TOPICS", label: "SUB TOPICS", icon: <GitBranch size={16} /> },
];

const MODULE_SECTION_ITEMS: { key: ModuleSectionType; label: string; icon: React.ReactNode }[] = [
  { key: "OVERVIEW", label: "Overview", icon: <LayoutDashboard size={16} /> },
  { key: "SUBTOPICS", label: "Subtopics", icon: <GitBranch size={16} /> },
];

class FoliumTableView extends TableView {
  constructor(node: any, cellMinWidth: number) {
    super(node, cellMinWidth);
    this.dom.style.position = "relative";
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "folium-block-del-btn folium-table-del-btn";
    delBtn.contentEditable = "false";
    delBtn.title = "Delete Table";
    delBtn.innerHTML =
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';
    this.dom.appendChild(delBtn);
  }
}

const AlignableTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      textAlign: {
        default: null,
        parseHTML: (el) => el.style.textAlign || el.getAttribute("align") || null,
        renderHTML: (attrs) => (attrs.textAlign ? { style: `text-align: ${attrs.textAlign}` } : {}),
      },
    };
  },
});

const AlignableTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      textAlign: {
        default: null,
        parseHTML: (el) => el.style.textAlign || el.getAttribute("align") || null,
        renderHTML: (attrs) => (attrs.textAlign ? { style: `text-align: ${attrs.textAlign}` } : {}),
      },
    };
  },
});

function hydrateHtmlImages(html: string): string {
  if (!html || !html.includes("<img")) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("img").forEach((img) => {
    const localPath = img.getAttribute("data-local-path");
    if (localPath) {
      img.setAttribute("src", api.toAssetUrl(localPath));
    }
  });
  return doc.body.innerHTML;
}

const resolvePasteImage = (fsPath: string) => ({
  src: api.toAssetUrl(fsPath),
  localPath: fsPath,
});

function blobToBase64(blob: Blob): Promise<{ base64: string; ext: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      const base64 = comma >= 0 ? result.slice(comma + 1) : result;
      const mime = blob.type || "image/png";
      let ext = mime.split("/")[1]?.split(";")[0]?.toLowerCase() || "png";
      if (ext === "jpeg") ext = "jpg";
      if (ext === "svg+xml") ext = "svg";
      resolve({ base64, ext });
    };
    reader.onerror = () => reject(new Error("Failed to read clipboard image"));
    reader.readAsDataURL(blob);
  });
}

async function copyImageToClipboard(src: string, fallbackText: string) {
  try {
    const imgEl = new window.Image();
    imgEl.crossOrigin = "anonymous";
    await new Promise<void>((resolve, reject) => {
      imgEl.onload = () => resolve();
      imgEl.onerror = () => reject(new Error("Image load failed"));
      imgEl.src = src;
    });
    const canvas = document.createElement("canvas");
    canvas.width = imgEl.naturalWidth || imgEl.width;
    canvas.height = imgEl.naturalHeight || imgEl.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No canvas context");
    ctx.drawImage(imgEl, 0, 0);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
    if (!blob) throw new Error("Blob export failed");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  } catch {
    if (fallbackText) {
      await navigator.clipboard.writeText(fallbackText).catch(() => {});
    }
  }
}

function parseLocalPathFromImgSrc(src: string): string | null {
  if (/^file:\/\//i.test(src)) {
    return decodeURI(src.replace(/^file:\/+/i, "")).replace(/\//g, "\\");
  }
  if (/^[a-zA-Z]:[\\/]/.test(src)) {
    return decodeURI(src).replace(/\//g, "\\");
  }
  return null;
}

function shouldPreferHtmlImages(plainClip: string, htmlClip: string): boolean {
  if (!htmlClip || !/<img\b/i.test(htmlClip)) return false;
  if (/data-pm-slice=/i.test(htmlClip)) return false;
  if (plainContainsImageRef(plainClip)) return false;
  if (looksLikeQaPaste(plainClip)) return false;
  if (/\\\[[\s\S]+?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]+?\$\$/.test(plainClip)) return false;
  return true;
}

function normalizeClipboardHtmlGalleries(doc: Document) {
  const isImageOnlyText = (el: Element): boolean => {
    const t = (el.textContent ?? "").trim();
    if (!t) return true;
    const hasOpenAi = Array.from(el.querySelectorAll("img")).some((img) =>
      /images\.openai\.com|[?&]purpose=inline/i.test(img.getAttribute("src") ?? ""),
    );
    return hasOpenAi && /^\d{1,2}$/.test(t);
  };

  // Find innermost multi-image containers (e.g. ChatGPT collage wrapper divs or <p><img><img></p>)
  // that contain 2+ images and no real prose text, and normalize into ImageRow.
  const candidates = Array.from(doc.body.querySelectorAll("div, section, figure, p, span"));
  for (const el of candidates) {
    if (!el.isConnected || el.closest('[data-folium-image-row="true"]')) continue;
    const imgs = Array.from(el.querySelectorAll("img"));
    if (imgs.length < 2) continue;
    if (el.querySelector("h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, pre")) continue;
    if (!isImageOnlyText(el)) continue;

    // Skip outer page wrapper if a smaller direct child container holds the exact same images
    const hasTighterChild = Array.from(el.children).some(
      (child) => child.querySelectorAll("img").length === imgs.length,
    );
    if (hasTighterChild) continue;

    const row = doc.createElement("div");
    row.setAttribute("data-folium-image-row", "true");
    imgs.forEach((img) => {
      img.removeAttribute("width");
      img.removeAttribute("height");
      img.removeAttribute("style");
      row.appendChild(img);
    });
    el.replaceWith(row);
  }

  // Also group consecutive top-level single-image blocks with no intervening text
  const children = Array.from(doc.body.children);
  let run: { nodes: Element[]; imgs: Element[] } | null = null;
  const flushRun = () => {
    if (!run) return;
    if (run.imgs.length >= 2) {
      const row = doc.createElement("div");
      row.setAttribute("data-folium-image-row", "true");
      run.imgs.forEach((img) => {
        img.removeAttribute("width");
        img.removeAttribute("height");
        img.removeAttribute("style");
        row.appendChild(img);
      });
      run.nodes[0].before(row);
      run.nodes.forEach((n) => n.remove());
    }
    run = null;
  };

  for (const child of children) {
    if (child.getAttribute("data-folium-image-row") === "true") {
      flushRun();
      continue;
    }
    const imgs = child.tagName === "IMG" ? [child] : Array.from(child.querySelectorAll("img"));
    if (imgs.length === 1 && isImageOnlyText(child)) {
      if (!run) run = { nodes: [], imgs: [] };
      run.nodes.push(child);
      run.imgs.push(imgs[0]);
    } else {
      flushRun();
    }
  }
  flushRun();

  // Remove stray ChatGPT gallery counter badges (e.g. "4" or "+4") sitting right after an OpenAI imageRow
  const isBadgeText = (el: Element): boolean => {
    if (el.querySelector("img, ul, ol, h1, h2, h3, h4, h5, h6, table, pre, blockquote")) return false;
    const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    return /^[+@]?\d{1,2}$/.test(t);
  };

  for (const row of Array.from(doc.body.querySelectorAll('[data-folium-image-row="true"]'))) {
    const hasOpenAi = Array.from(row.querySelectorAll("img")).some((img) =>
      /images\.openai\.com|[?&]purpose=inline/i.test(img.getAttribute("src") ?? ""),
    );
    if (!hasOpenAi) continue;

    // 1. Check direct next siblings of the row (skipping empty spacers)
    let cur: Element | null = row.nextElementSibling;
    while (cur) {
      const nextEl = cur.nextElementSibling;
      const t = (cur.textContent ?? "").trim();
      if (!t && !cur.querySelector("img")) {
        cur = nextEl;
        continue;
      }
      if (isBadgeText(cur)) {
        cur.remove();
      }
      break;
    }

    // 2. If row sits inside a wrapper container (like ChatGPT's outer gallery box), also check wrapper's siblings
    let ancestor: HTMLElement | null = row.parentElement;
    while (ancestor && ancestor !== doc.body) {
      let sib: Element | null = ancestor.nextElementSibling;
      while (sib) {
        const nextSib = sib.nextElementSibling;
        const t = (sib.textContent ?? "").trim();
        if (!t && !sib.querySelector("img")) {
          sib = nextSib;
          continue;
        }
        if (isBadgeText(sib)) {
          sib.remove();
        }
        break;
      }
      // Also clean any stray badge elements left inside the same wrapper after the row
      for (const child of Array.from(ancestor.children)) {
        if (child !== row && !child.contains(row) && isBadgeText(child)) {
          child.remove();
        }
      }
      ancestor = ancestor.parentElement;
    }
  }
}

async function hydrateClipboardHtmlImages(html: string, topicId: number | null): Promise<string> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const imgs = Array.from(doc.querySelectorAll("img"));
  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute("src") ?? "";
      if (src.startsWith("data:image/")) {
        const match = /^data:image\/([a-zA-Z0-9+.-]+);base64,([\s\S]+)$/.exec(src);
        if (match) {
          let ext = match[1].toLowerCase();
          if (ext === "jpeg") ext = "jpg";
          if (ext === "svg+xml") ext = "svg";
          try {
            const stored = await api.saveUploadedImageBytes(match[2], ext, topicId ?? undefined);
            img.setAttribute("src", api.toAssetUrl(stored));
            img.setAttribute("data-local-path", stored);
          } catch {
            // Keep original if write fails
          }
        }
      } else {
        const fsPath = parseLocalPathFromImgSrc(src);
        if (fsPath) {
          img.setAttribute("src", api.toAssetUrl(fsPath));
          img.setAttribute("data-local-path", fsPath);
        }
        // Remote http(s) URLs stay untouched as remote links
      }
    }),
  );
  normalizeClipboardHtmlGalleries(doc);
  return doc.body.innerHTML;
}

function insertImagesSmart(ed: Editor, imgNodes: Record<string, any>[]) {
  if (imgNodes.length === 0) return;
  const sel = ed.state.selection;
  const { $from } = sel;

  // Enforce column split rule: each column holds EITHER 1 complete image OR text blocks.
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === "columnCell") {
      const cellNode = $from.node(d);
      const cellStart = $from.start(d);
      const cellEnd = $from.end(d);
      const isEmptyTextCell =
        cellNode.childCount === 1 &&
        cellNode.firstChild?.type.name === "paragraph" &&
        cellNode.firstChild.content.size === 0;

      if (imgNodes.length === 1 && isEmptyTextCell) {
        const cellPos = $from.before(d);
        const imgType = ed.state.schema.nodes.image;
        const created = imgType?.create(imgNodes[0].attrs ?? {});
        if (created) {
          const tr = ed.state.tr;
          tr.setNodeMarkup(cellPos, undefined, { ...cellNode.attrs, mode: "image" });
          tr.replaceWith(cellStart, cellEnd, created);
          ed.view.dispatch(tr);
          ed.view.focus();
          return;
        }
      }

      // Column already occupied (image or text): add each image into its own Image Column
      const layoutNode = d > 1 ? $from.node(d - 1) : null;
      const room = layoutNode ? Math.max(0, 6 - layoutNode.childCount) : 0;
      if (room >= imgNodes.length && d > 1) {
        const layoutEndPos = $from.end(d - 1);
        const newCells = imgNodes.map((n) => ({
          type: "columnCell",
          attrs: { weight: 1, mode: "image" },
          content: [n],
        }));
        ed.chain().focus().insertContentAt(layoutEndPos, newCells).run();
        return;
      }

      // If layout already has 6 columns, insert after the layout cleanly
      const layoutDepth = d - 1;
      const afterLayout = layoutDepth >= 0 ? $from.after(layoutDepth) : ed.state.doc.content.size;
      const payload =
        imgNodes.length >= 2
          ? [{ type: "imageRow", content: imgNodes }, { type: "paragraph" }]
          : [imgNodes[0], { type: "paragraph" }];
      ed.chain().focus().insertContentAt(afterLayout, payload).run();
      return;
    }
  }

  if (imgNodes.length === 1 && sel instanceof NodeSelection && sel.node.type.name === "image") {
    const pos = sel.from;
    const $pos = ed.state.doc.resolve(pos);
    if ($pos.parent.type.name === "imageRow") {
      ed.chain()
        .focus()
        .insertContentAt(pos + sel.node.nodeSize, imgNodes[0])
        .run();
      return;
    }
    ed.chain()
      .focus()
      .insertContentAt(
        { from: sel.from, to: sel.to },
        { type: "imageRow", content: [sel.node.toJSON(), imgNodes[0]] },
      )
      .run();
    return;
  }

  if (imgNodes.length >= 2) {
    ed.chain()
      .focus()
      .insertContent([{ type: "imageRow", content: imgNodes }, { type: "paragraph" }])
      .run();
    return;
  }

  ed.chain()
    .focus()
    .insertContent([imgNodes[0], { type: "paragraph" }])
    .run();
}

export interface AiActiveNoteSnapshot {
  topicId: number | null;
  section: StorageSectionType;
  isModule: boolean;
  isLocked: boolean;
  editableInV1: boolean;
  markdown: string;
  baseHash: string;
  html?: string;
}

export interface AiEditorBridge {
  getActiveSnapshot: () => AiActiveNoteSnapshot;
  stageEdit: (params: {
    id: number;
    oldStr: string;
    newStr: string;
    baseHash: string;
    summary?: string;
  }) =>
    | { ok: true; plan: BlockEditPlan; highlightRanges: HighlightRange[] }
    | { ok: false; error: string };
  applyProposal: (plan: BlockEditPlan) => { ok: true } | { ok: false; error: string };
  undoLastEdit: () => boolean;
  setPendingHighlights: (
    proposals: { id: string; plan: BlockEditPlan; stale?: boolean }[],
    callbacks?: AiInlineReviewCallbacks,
  ) => void;
  switchToSection: (section: string) => void;
  restoreHtml: (topicId: number, section: string, html: string) => void;
  convertHtmlToMarkdown: (html: string) => { markdown: string; hash: string };
  stageEditFromHtml: (params: {
    id: number;
    section: string;
    html: string;
    oldStr: string;
    newStr: string;
    baseHash: string;
    summary?: string;
  }) => { ok: true; plan: BlockEditPlan } | { ok: false; error: string };
  applyProposalToHtml: (
    html: string,
    plan: BlockEditPlan,
  ) => { ok: true; nextHtml: string; nextHash: string } | { ok: false; error: string };
  getCachedHtml: (topicId: number, section: string) => string | undefined;
  setCachedHtml: (topicId: number, section: string, html: string) => void;
  listCachedEntries: () => { key: string; topicId: number; section: string; html: string }[];
}

interface Props {
  openTabIds: number[];
  activeTopicId: number | null;
  pinnedIds: number[];
  lockedIds: number[];
  topicsById: Map<number, TopicNode>;
  onSelectTopic: (id: number) => void;
  onCloseTab: (id: number) => void;
  onTogglePin: (id: number) => void;
  onToggleLock: (id: number) => void;
  onOutlineChange: (items: OutlineEntry[]) => void;
  jumpToPosRef: React.MutableRefObject<((pos: number) => void) | null>;
  exportActionsRef?: React.MutableRefObject<{ exportMarkdown: () => void; exportFolium: () => void } | null>;
  aiEditorBridgeRef?: React.MutableRefObject<AiEditorBridge | null>;
  onActiveSectionChange?: (section: StorageSectionType) => void;
  onLiveDocHashChange?: (topicId: number | null, hash: string | null) => void;
  hasPendingProposalsRef?: React.MutableRefObject<boolean>;
  onOverlayOpenChange?: (open: boolean) => void;
  initialAppState: Record<string, string>;
  onPersistState: (patch: Record<string, string>) => void;
  registerFlush: (fn: () => Promise<void>) => () => void;
  reviewSession?: ReviewChangesSession | null;
  reviewActive?: boolean;
  proposals?: StagedProposal[];
  onActivateReviewTab?: () => void;
  onCloseReviewTab?: () => void;
  onAcceptProposal?: (id: string) => void;
  onRejectProposal?: (id: string) => void;
  onOpenReviewNote?: (topicId: number, section: string) => void;
}

const CodeMarkSplitGuard = Extension.create({
  name: "foliumCodeMarkSplitGuard",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          if (transactions.some((tr) => tr.getMeta("paste") || tr.getMeta("history$"))) return null;
          const { selection } = newState;
          if (!selection.empty) return null;
          const { $from } = selection;
          // When Enter creates a new empty block/list item, clear sticky inline `code` marks
          if ($from.parent.type.name === "codeBlock") return null;
          if ($from.parent.content.size !== 0) return null;
          if (oldState.selection.$from.parent === $from.parent) return null;
          const codeMark = newState.schema.marks.code;
          if (!codeMark) return null;
          const activeMarks = newState.storedMarks ?? $from.marks();
          if (!activeMarks.some((m) => m.type === codeMark)) return null;
          return newState.tr.removeStoredMark(codeMark);
        },
      }),
    ];
  },
});

export const NoteEditorView: React.FC<Props> = React.memo(({
  openTabIds,
  activeTopicId,
  pinnedIds,
  lockedIds,
  topicsById,
  onSelectTopic,
  onCloseTab,
  onTogglePin,
  onToggleLock,
  onOutlineChange,
  jumpToPosRef,
  exportActionsRef,
  aiEditorBridgeRef,
  onActiveSectionChange,
  onLiveDocHashChange,
  hasPendingProposalsRef,
  onOverlayOpenChange,
  initialAppState,
  onPersistState,
  registerFlush,
  reviewSession = null,
  reviewActive = false,
  proposals = [],
  onActivateReviewTab,
  onCloseReviewTab,
  onAcceptProposal,
  onRejectProposal,
  onOpenReviewNote,
}) => {
  const [section, setSection] = useState<SectionType>(() => {
    const saved = initialAppState["active_note_section"] as SectionType | undefined;
    return saved && ["NOTES", "QUESTIONS", "RESOURCES", "SUB TOPICS"].includes(saved)
      ? saved
      : "NOTES";
  });
  const [moduleSection, setModuleSection] = useState<ModuleSectionType>(() => {
    const saved = initialAppState["active_module_section"];
    return saved === "SUBTOPICS" ? "SUBTOPICS" : "OVERVIEW";
  });
  const [copyModeBySection, setCopyModeBySection] = useState<
    Record<StudyCapableSection, CopyMode>
  >(() => ({
    NOTES: initialAppState["study_mode_NOTES"] === "study" ? "study" : "master",
    QUESTIONS: initialAppState["study_mode_QUESTIONS"] === "study" ? "study" : "master",
  }));
  const [quizMode, setQuizMode] = useState<boolean>(
    () => initialAppState["questions_quiz_mode"] !== "false",
  );
  const [qaCardCount, setQaCardCount] = useState<number>(0);
  const [viewMode, setViewMode] = useState<"canvas" | "raw" | "split">(() => {
    const saved = initialAppState["note_view_mode"];
    return saved === "raw" || saved === "split" || saved === "canvas" ? saved : "canvas";
  });
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    const saved = Number(initialAppState["note_split_ratio"]);
    return Number.isFinite(saved) && saved >= 0.25 && saved <= 0.75 ? saved : 0.48;
  });
  const [rawMarkdown, setRawMarkdown] = useState("");
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [rawWordWrap, setRawWordWrap] = useState(true);
  const syncRawMetricsRef = useRef<() => void>(() => {});
  const [saveStatus, setSaveStatus] = useState("Saved");
  const [wordCount, setWordCount] = useState(0);
  const [showFind, setShowFind] = useState(false);
  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [showColumnMenu, setShowColumnMenu] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; items: ContextMenuEntry[] } | null>(
    null,
  );
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const columnMenuRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const rawTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const rawDiffPaneRef = useRef<HTMLDivElement | null>(null);
  const rawHighlightRef = useRef<HTMLDivElement | null>(null);
  const rawHighlightInnerRef = useRef<HTMLDivElement | null>(null);
  const rawGutterRef = useRef<HTMLDivElement | null>(null);
  const rawMirrorRef = useRef<HTMLDivElement | null>(null);
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const rawLineMetricsRef = useRef<{ tops: number[]; heights: number[] }>({ tops: [], heights: [] });
  const [gutterHeights, setGutterHeights] = useState<number[]>([]);
  const splitDragRef = useRef<{ startX: number; startRatio: number; totalW: number } | null>(null);

  const saveTimerRef = useRef<number | null>(null);
  const rawApplyTimerRef = useRef<number | null>(null);
  const metaTimerRef = useRef<number | null>(null);
  const rawSyncTimerRef = useRef<number | null>(null);
  const suppressSaveRef = useRef<boolean>(false);
  const suppressRawSyncRef = useRef<boolean>(false);
  const isNoteLoadedRef = useRef<boolean>(false);
  const markdownStaleRef = useRef<boolean>(false);
  const hasUnflushedVaultRef = useRef<boolean>(false);
  const lastOutlineSigRef = useRef<string>("");
  const activeKeyRef = useRef<string>("");
  const activeTopic = activeTopicId ? topicsById.get(activeTopicId) ?? null : null;
  const isLocked = activeTopicId ? lockedIds.includes(activeTopicId) : false;
  const isActiveModule = Boolean(activeTopic?.is_module);
  const isReadOnlyModuleSubtopics = isActiveModule && moduleSection === "SUBTOPICS";

  const activeTopicIdRef = useRef<number | null>(activeTopicId);
  const sectionRef = useRef<SectionType>(section);
  const supportsStudyCopy = !isActiveModule && (section === "NOTES" || section === "QUESTIONS");
  const activeCopyMode: CopyMode = supportsStudyCopy
    ? copyModeBySection[section as StudyCapableSection]
    : "master";
  const effectiveSection: StorageSectionType = isActiveModule
    ? "OVERVIEW"
    : supportsStudyCopy && activeCopyMode === "study"
      ? `${section}_STUDY`
      : section;
  const effectiveSectionRef = useRef<StorageSectionType>(effectiveSection);
  const isReadOnlyModuleSubtopicsRef = useRef<boolean>(isReadOnlyModuleSubtopics);
  const reviewSessionRef = useRef<ReviewChangesSession | null>(reviewSession);
  reviewSessionRef.current = reviewSession;

  const activeReviewItem: TurnChangedNote | null = useMemo(() => {
    if (!reviewSession || activeTopicId === null) return null;
    return (
      reviewSession.items.find(
        (it) => it.topicId === activeTopicId && it.section === effectiveSection,
      ) ?? null
    );
  }, [reviewSession, activeTopicId, effectiveSection]);

  const activePendingDiffItem = useMemo(() => {
    if (activeTopicId === null) return null;
    const p = proposals.find(
      (prop) =>
        prop.status === "pending" &&
        prop.plan.topicId === activeTopicId &&
        prop.plan.section === effectiveSection,
    );
    if (!p) return null;
    return {
      beforeMarkdown: p.plan.beforeMarkdown,
      afterMarkdown: p.plan.afterMarkdown,
      diffRemoved: p.plan.diffRemoved,
      diffAdded: p.plan.diffAdded,
      additions: p.plan.diffAdded.length,
      deletions: p.plan.diffRemoved.length,
      proposalId: p.id,
    };
  }, [proposals, activeTopicId, effectiveSection]);

  const rawDiffSource = activeReviewItem ?? activePendingDiffItem;
  const showRawDiffView = Boolean(rawDiffSource);
  const noteCacheRef = useRef<Map<string, string>>(new Map());
  const currentLoadKey =
    activeTopicId !== null && !isReadOnlyModuleSubtopics
      ? `${activeTopicId}:${effectiveSection}`
      : "";
  const isContentReady =
    isReadOnlyModuleSubtopics || (currentLoadKey !== "" && loadedKey === currentLoadKey);
  const viewModeRef = useRef<"canvas" | "raw" | "split">(viewMode);
  const editorRef = useRef<Editor | null>(null);
  const latestPendingReviewRef = useRef<{
    proposals: { id: string; plan: BlockEditPlan; stale?: boolean }[];
    callbacks?: AiInlineReviewCallbacks;
  }>({ proposals: [] });
  const blockLineRangesRef = useRef<BlockLineRange[]>([]);
  const scrollLockRef = useRef<{ source: "raw" | "canvas" | null; timer: number | null }>({
    source: null,
    timer: null,
  });
  activeTopicIdRef.current = activeTopicId;
  sectionRef.current = section;
  effectiveSectionRef.current = effectiveSection;
  isReadOnlyModuleSubtopicsRef.current = isReadOnlyModuleSubtopics;
  viewModeRef.current = viewMode;
  const isLockedRef = useRef(isLocked);
  isLockedRef.current = isLocked;

  const pendingDirtyRef = useRef<{
    topicId: number;
    section: StorageSectionType;
    html?: string;
  } | null>(null);
  const pendingRawRef = useRef<{
    topicId: number;
    section: StorageSectionType;
    md: string;
  } | null>(null);

  useEffect(() => {
    onPersistState({
      active_note_section: section,
      active_module_section: moduleSection,
    });
  }, [section, moduleSection, onPersistState]);

  useEffect(() => {
    onPersistState({
      study_mode_NOTES: copyModeBySection.NOTES,
      study_mode_QUESTIONS: copyModeBySection.QUESTIONS,
    });
  }, [copyModeBySection, onPersistState]);

  useEffect(() => {
    onPersistState({
      questions_quiz_mode: quizMode ? "true" : "false",
    });
  }, [quizMode, onPersistState]);

  const updateQaStats = useCallback((doc: any) => {
    let total = 0;
    doc?.forEach?.((node: any) => {
      if (node?.type?.name === "qaCard") {
        total += 1;
      }
    });
    setQaCardCount(total);
  }, []);

  useEffect(() => {
    onPersistState({ note_view_mode: viewMode });
  }, [viewMode, onPersistState]);

  useEffect(() => {
    const ta = rawTextareaRef.current;
    if (!ta) return;
    let rafId = 0;
    let settleTimer: number | null = null;
    let lastW = ta.clientWidth;

    const applyDirectWidth = (w: number) => {
      if (w <= 40) return;
      if (rawMirrorRef.current) {
        rawMirrorRef.current.style.width = `${w}px`;
      }
      if (rawHighlightInnerRef.current) {
        rawHighlightInnerRef.current.style.minWidth = `${w}px`;
        if (rawHighlightInnerRef.current.dataset.wrap === "true") {
          rawHighlightInnerRef.current.style.width = `${w}px`;
        }
      }
    };

    if (lastW > 40) {
      applyDirectWidth(lastW);
    }

    const obs = new ResizeObserver(() => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const w = ta.clientWidth;
        if (w <= 40 || w === lastW) return;
        lastW = w;
        applyDirectWidth(w);
      });
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        const w = ta.clientWidth;
        if (w > 40) {
          applyDirectWidth(w);
        }
        syncRawMetricsRef.current();
      }, 350);
    });
    obs.observe(ta);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      obs.disconnect();
    };
  }, [viewMode, splitRatio, showRawDiffView]);

  useEffect(() => {
    onOverlayOpenChange?.(showColumnMenu);
  }, [showColumnMenu, onOverlayOpenChange]);

  const extractOutline = useCallback(
    (doc: any) => {
      const entries: OutlineEntry[] = [];
      doc?.descendants?.((node: any, nodePos: number) => {
        if (node.type?.name === "heading") {
          const lvl = node.attrs?.level ?? 1;
          const parts: Array<{ type: "text" | "math"; value: string }> = [];
          const textPieces: string[] = [];
          node.descendants?.((child: any) => {
            if (child.isText && child.text) {
              parts.push({ type: "text", value: child.text });
              textPieces.push(child.text);
            } else if (child.type?.name === "mathInline") {
              const t = String(child.attrs?.tex ?? "").trim();
              if (t) {
                parts.push({ type: "math", value: t });
                textPieces.push(t);
              }
            }
          });
          const text = textPieces.join("").trim();
          if (text) {
            entries.push({ badge: `H${lvl}`, text, parts, pos: nodePos + 1 });
          }
          return false;
        }
        if (node.type?.name === "mathBlock") {
          const tex = String(node.attrs?.tex ?? "").trim();
          if (tex) {
            entries.push({ badge: "$$", text: tex, tex, pos: nodePos });
          }
          return false;
        }
      });
      const sig = entries.map((e) => `${e.badge}:${e.text}@${e.pos}`).join("|");
      if (sig !== lastOutlineSigRef.current) {
        lastOutlineSigRef.current = sig;
        onOutlineChange(entries);
      }
    },
    [onOutlineChange],
  );

  const syncMarkdownFromEditor = useCallback((ed: Editor) => {
    markdownStaleRef.current = false;
    const { markdown, blockLineRanges } = tiptapJsonToMarkdownWithLineMap(ed.getJSON());
    blockLineRangesRef.current = blockLineRanges;
    setRawMarkdown(markdown);
  }, []);

  const persistEditor = useCallback(
    async (topicId: number, sec: StorageSectionType, html: string, packNow = false) => {
      pendingDirtyRef.current = null;
      noteCacheRef.current.set(`${topicId}:${sec}`, html);
      try {
        await api.saveNote(topicId, sec, html, packNow);
        hasUnflushedVaultRef.current = !packNow;
        if (activeKeyRef.current === `${topicId}:${sec}`) {
          setSaveStatus("Saved");
        }
      } catch (err) {
        console.error("Failed to save note:", err);
        setSaveStatus("Error saving");
      }
    },
    [],
  );

  const applyRawToEditor = useCallback(
    (topicId: number, sec: StorageSectionType, md: string, packNow = false): string | null => {
      if (rawApplyTimerRef.current) {
        window.clearTimeout(rawApplyTimerRef.current);
        rawApplyTimerRef.current = null;
      }
      pendingRawRef.current = null;
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed || activeKeyRef.current !== `${topicId}:${sec}`) {
        return null;
      }
      const isQuestionsSec = sec === "QUESTIONS" || sec === "QUESTIONS_STUDY";
      const parsedHtml =
        markdownAndLatexToHtml(md, resolvePasteImage, { parseQaCards: isQuestionsSec }) ||
        "<p></p>";
      suppressRawSyncRef.current = true;
      suppressSaveRef.current = true;
      try {
        ed.commands.setContent(parsedHtml, false);
      } finally {
        suppressSaveRef.current = false;
        suppressRawSyncRef.current = false;
      }

      const plain = ed.getText();
      const wc = plain.trim() ? plain.trim().split(/\s+/).length : 0;
      setWordCount(wc);
      extractOutline(ed.state.doc);
      updateQaStats(ed.state.doc);
      blockLineRangesRef.current = tiptapJsonToMarkdownWithLineMap(ed.getJSON()).blockLineRanges;

      const html = ed.getHTML();
      noteCacheRef.current.set(`${topicId}:${sec}`, html);
      if (packNow) {
        return html;
      }
      pendingDirtyRef.current = { topicId, section: sec, html };
      if (hasPendingProposalsRef?.current && onLiveDocHashChange) {
        const mdNow = tiptapJsonToMarkdownWithLineMap(ed.getJSON()).markdown;
        onLiveDocHashChange(topicId, computeSha256HexSync(mdNow));
      }

      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        persistEditor(topicId, sec, html);
      }, 450);
      return html;
    },
    [extractOutline, persistEditor],
  );

  const flushPendingSave = useCallback(async () => {
    if (metaTimerRef.current) {
      window.clearTimeout(metaTimerRef.current);
      metaTimerRef.current = null;
    }
    if (rawSyncTimerRef.current) {
      window.clearTimeout(rawSyncTimerRef.current);
      rawSyncTimerRef.current = null;
    }
    if (rawApplyTimerRef.current) {
      window.clearTimeout(rawApplyTimerRef.current);
      rawApplyTimerRef.current = null;
    }
    const r = pendingRawRef.current;
    if (r) {
      const html = applyRawToEditor(r.topicId, r.section, r.md, true);
      if (html !== null) {
        await persistEditor(r.topicId, r.section, html, true);
        return;
      }
      // If activeKeyRef already changed before flush ran, convert pending raw markdown directly
      pendingRawRef.current = null;
      const isQuestionsSec = r.section === "QUESTIONS" || r.section === "QUESTIONS_STUDY";
      const fallbackHtml =
        markdownAndLatexToHtml(r.md, resolvePasteImage, { parseQaCards: isQuestionsSec }) ||
        "<p></p>";
      await persistEditor(r.topicId, r.section, fallbackHtml, true);
      return;
    }
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const p = pendingDirtyRef.current;
    if (p) {
      const ed = editorRef.current;
      const html = p.html ?? (ed && !ed.isDestroyed && activeKeyRef.current === `${p.topicId}:${p.section}` ? ed.getHTML() : null);
      if (html !== null) {
        await persistEditor(p.topicId, p.section, html, true);
        return;
      }
    }
    if (hasUnflushedVaultRef.current) {
      hasUnflushedVaultRef.current = false;
      await api.flushVault().catch(() => {});
    }
  }, [applyRawToEditor, persistEditor]);

  useEffect(() => {
    return registerFlush(flushPendingSave);
  }, [registerFlush, flushPendingSave]);

  useEffect(() => {
    const onBlur = () => {
      flushPendingSave();
    };
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      flushPendingSave();
    };
  }, [flushPendingSave]);

  const insertSmartPastedText = useCallback((ed: Editor, plainClip: string): boolean => {
    const isQuestionsActive = sectionRef.current === "QUESTIONS";
    const isQa = isQuestionsActive && looksLikeQaPaste(plainClip);
    if (!isQa && !looksLikeMarkdownOrMath(plainClip)) {
      return false;
    }

    const parsedHtml = markdownAndLatexToHtml(plainClip, resolvePasteImage, {
      parseQaCards: isQuestionsActive,
    });

    if (isQa && ed.isActive("qaCard")) {
      const { $from } = ed.state.selection;
      let cardDepth = -1;
      for (let d = $from.depth; d >= 1; d--) {
        if ($from.node(d).type.name === "qaCard") {
          cardDepth = d;
          break;
        }
      }
      if (cardDepth >= 1) {
        const cardNode = $from.node(cardDepth);
        const isCardEmpty =
          cardNode.textContent.trim().length === 0 &&
          !cardNode.content.firstChild?.content.firstChild?.isAtom;
        const fromPos = $from.before(cardDepth);
        const toPos = $from.after(cardDepth);
        if (isCardEmpty) {
          ed.chain().focus().insertContentAt({ from: fromPos, to: toPos }, parsedHtml).run();
        } else {
          ed.chain().focus().insertContentAt(toPos, parsedHtml).run();
        }
        return true;
      }
    }

    ed.chain().focus().insertContent(parsedHtml).run();
    return true;
  }, []);

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: [
      FoliumDocument,
      StarterKit.configure({
        document: false,
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        codeBlock: { HTMLAttributes: { class: "folium-codeblock" } },
        horizontalRule: false,
      }),
      FoliumHorizontalRule,
      Underline,
      Link.configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: "noopener noreferrer" },
      }),
      FoliumImage,
      ImageRow,
      Placeholder.configure({
        placeholder: "Start Writing",
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true, View: FoliumTableView as any }),
      TableRow,
      AlignableTableHeader,
      AlignableTableCell,
      ColumnLayout,
      ColumnCell,
      QaCard,
      QaQuestion,
      QaAnswer,
      MathInline,
      MathBlock,
      CodeMarkSplitGuard,
      AiProposalHighlight,
    ],
    editorProps: {
      attributes: {
        class: "folium-editor",
      },
      clipboardTextSerializer: (slice) => sliceToMarkdown(slice),
      handlePaste: (_view, event) => {
        if (!editor || !editor.isEditable) return false;
        const htmlClip = event.clipboardData?.getData("text/html") ?? "";
        const plainClip = event.clipboardData?.getData("text/plain") ?? "";

        // 1. Collect all external pasted image files/blobs (screenshots, explorer files, browser images)
        const imageFiles: File[] = [];
        if (event.clipboardData?.items) {
          for (const item of Array.from(event.clipboardData.items)) {
            if (item.kind === "file" && item.type.startsWith("image/")) {
              const f = item.getAsFile();
              if (f) imageFiles.push(f);
            }
          }
        }
        if (imageFiles.length === 0 && event.clipboardData?.files) {
          for (const f of Array.from(event.clipboardData.files)) {
            if (f.type.startsWith("image/")) imageFiles.push(f);
          }
        }

        // Handle pure image(s) paste (1 or multiple images at once)
        if (
          imageFiles.length > 0 &&
          (!plainClip.trim() || !looksLikeMarkdownOrMath(plainClip))
        ) {
          event.preventDefault();
          const tId = activeTopicIdRef.current;
          Promise.all(
            imageFiles.map(async (file) => {
              const { base64, ext } = await blobToBase64(file);
              const stored = await api.saveUploadedImageBytes(base64, ext, tId ?? undefined);
              return {
                type: "image",
                attrs: {
                  src: api.toAssetUrl(stored),
                  alt: file.name || "image",
                  "data-local-path": stored,
                },
              };
            }),
          )
            .then((nodes) => {
              if (nodes.length > 0) {
                insertImagesSmart(editor, nodes);
              }
            })
            .catch((err) => console.error("Image paste failed:", err));
          return true;
        }

        // 2. Rich HTML containing <img> tags when plain text doesn't carry image markdown or LaTeX
        if (shouldPreferHtmlImages(plainClip, htmlClip)) {
          event.preventDefault();
          const tId = activeTopicIdRef.current;
          hydrateClipboardHtmlImages(htmlClip, tId)
            .then((processedHtml) => {
              editor.chain().focus().insertContent(processedHtml).run();
            })
            .catch((err) => console.error("HTML image paste failed:", err));
          return true;
        }

        // 3. Smart Markdown/LaTeX & Questions Q&A auto-split conversion
        if (plainClip && insertSmartPastedText(editor, plainClip)) {
          event.preventDefault();
          return true;
        }

        // 4. Rich HTML containing embedded data:image/* or local file:/// images (supports multiple)
        if (htmlClip && /<img\b/i.test(htmlClip)) {
          event.preventDefault();
          const tId = activeTopicIdRef.current;
          hydrateClipboardHtmlImages(htmlClip, tId)
            .then((processedHtml) => {
              editor.chain().focus().insertContent(processedHtml).run();
            })
            .catch((err) => console.error("HTML image paste failed:", err));
          return true;
        }

        return false;
      },
    },
    onUpdate: ({ editor: ed, transaction }) => {
      if (
        suppressSaveRef.current ||
        !isNoteLoadedRef.current ||
        !transaction.docChanged ||
        !activeTopicIdRef.current
      ) {
        return;
      }
      const tId = activeTopicIdRef.current;
      const sec = effectiveSectionRef.current;
      setSaveStatus("Typing...");

      pendingDirtyRef.current = { topicId: tId, section: sec };
      if (sec === "QUESTIONS" || sec === "QUESTIONS_STUDY") {
        updateQaStats(ed.state.doc);
      }

      if (metaTimerRef.current) window.clearTimeout(metaTimerRef.current);
      metaTimerRef.current = window.setTimeout(() => {
        metaTimerRef.current = null;
        if (ed.isDestroyed || activeKeyRef.current !== `${tId}:${sec}`) return;
        const plain = ed.getText();
        const wc = plain.trim() ? plain.trim().split(/\s+/).length : 0;
        setWordCount(wc);
        extractOutline(ed.state.doc);
      }, 200);

      if (!suppressRawSyncRef.current) {
        if (viewModeRef.current === "canvas") {
          markdownStaleRef.current = true;
        } else {
          if (rawSyncTimerRef.current) window.clearTimeout(rawSyncTimerRef.current);
          rawSyncTimerRef.current = window.setTimeout(() => {
            rawSyncTimerRef.current = null;
            if (!ed.isDestroyed && activeKeyRef.current === `${tId}:${sec}`) {
              syncMarkdownFromEditor(ed);
            }
          }, 90);
        }
      }

      if (hasPendingProposalsRef?.current && onLiveDocHashChange) {
        const mdNow = tiptapJsonToMarkdownWithLineMap(ed.getJSON()).markdown;
        onLiveDocHashChange(tId, computeSha256HexSync(mdNow));
      }

      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        if (!ed.isDestroyed && activeKeyRef.current === `${tId}:${sec}`) {
          persistEditor(tId, sec, ed.getHTML());
        }
      }, 450);
    },
  });
  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!isLocked && !isReadOnlyModuleSubtopics);
  }, [editor, isLocked, isReadOnlyModuleSubtopics]);

  useEffect(() => {
    if (!editor) return;
    jumpToPosRef.current = (pos: number) => {
      try {
        editor.chain().focus().setTextSelection(Math.min(pos, editor.state.doc.content.size)).run();
        const domInfo = editor.view.domAtPos(Math.min(pos, editor.state.doc.content.size));
        const el =
          domInfo.node instanceof HTMLElement ? domInfo.node : domInfo.node.parentElement;
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        // Ignore out-of-range jumps
      }
    };
    return () => {
      jumpToPosRef.current = null;
    };
  }, [editor, jumpToPosRef]);

  useEffect(() => {
    onActiveSectionChange?.(effectiveSection);
  }, [effectiveSection, onActiveSectionChange]);

  useEffect(() => {
    if (!aiEditorBridgeRef) return;
    aiEditorBridgeRef.current = {
      getActiveSnapshot: () => {
        const ed = editorRef.current;
        const tId = activeTopicIdRef.current;
        const sec = effectiveSectionRef.current;
        const isMod = Boolean(tId ? topicsById.get(tId)?.is_module : false);
        const locked = isLockedRef.current;
        const editable = Boolean(
          ed &&
            !ed.isDestroyed &&
            tId !== null &&
            !locked &&
            !isReadOnlyModuleSubtopicsRef.current,
        );
        if (pendingRawRef.current && ed && !ed.isDestroyed) {
          const r = pendingRawRef.current;
          applyRawToEditor(r.topicId, r.section, r.md, false);
        }
        const markdown =
          ed && !ed.isDestroyed && tId !== null && !isReadOnlyModuleSubtopicsRef.current
            ? tiptapJsonToMarkdownWithLineMap(ed.getJSON()).markdown
            : isReadOnlyModuleSubtopicsRef.current && tId !== null
              ? buildSubtopicsTreeMarkdown(
                  topicsById.get(tId) ?? {
                    id: tId,
                    name: "",
                    order_index: 0,
                    parent_id: null,
                    tag_ids: [],
                    is_module: true,
                  },
                  topicsById,
                )
              : "";
        return {
          topicId: tId,
          section: sec,
          isModule: isMod,
          isLocked: locked,
          editableInV1: editable,
          markdown,
          baseHash: computeSha256HexSync(markdown),
          html: ed && !ed.isDestroyed ? ed.getHTML() : undefined,
        };
      },
      stageEdit: ({ id, oldStr, newStr, baseHash, summary }) => {
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed || activeTopicIdRef.current === null) {
          return { ok: false, error: "No active note is open in Folium." };
        }
        if (activeTopicIdRef.current !== id) {
          return {
            ok: false,
            error: `Only the currently open note (id=${activeTopicIdRef.current}) can be edited in v1. Note id=${id} is read-only.`,
          };
        }
        if (isLockedRef.current) {
          return { ok: false, error: "The active note is locked and cannot be edited." };
        }
        if (isReadOnlyModuleSubtopicsRef.current) {
          return { ok: false, error: "Module Subtopics view is read-only." };
        }
        if (pendingRawRef.current) {
          const r = pendingRawRef.current;
          applyRawToEditor(r.topicId, r.section, r.md, false);
        }
        const planned = planBlockEdit({
          topicId: id,
          docJson: ed.getJSON(),
          section: effectiveSectionRef.current,
          oldStr,
          newStr,
          baseHash,
          summary,
        });
        if (!planned.ok) return planned;
        const highlightRanges = computeHighlightRangesForPlan(ed.state.doc, planned.plan);
        return { ok: true, plan: planned.plan, highlightRanges };
      },
      applyProposal: (plan) => {
        const ed = editorRef.current;
        if (
          !ed ||
          ed.isDestroyed ||
          activeTopicIdRef.current !== plan.topicId ||
          effectiveSectionRef.current !== plan.section
        ) {
          return { ok: false, error: "Open the target note and section to apply this edit." };
        }
        if (isLockedRef.current || isReadOnlyModuleSubtopicsRef.current) {
          return { ok: false, error: "Note is locked or read-only." };
        }
        if (pendingRawRef.current) {
          const r = pendingRawRef.current;
          applyRawToEditor(r.topicId, r.section, r.md, false);
        }
        const res = applyBlockEditTransaction(ed, plan);
        if (res.ok && onLiveDocHashChange) {
          const mdNow = tiptapJsonToMarkdownWithLineMap(ed.getJSON()).markdown;
          onLiveDocHashChange(plan.topicId, computeSha256HexSync(mdNow));
        }
        return res;
      },
      undoLastEdit: () => {
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed) return false;
        const ok = ed.commands.undo();
        if (ok && onLiveDocHashChange && activeTopicIdRef.current !== null) {
          const mdNow = tiptapJsonToMarkdownWithLineMap(ed.getJSON()).markdown;
          onLiveDocHashChange(activeTopicIdRef.current, computeSha256HexSync(mdNow));
        }
        return ok;
      },
      setPendingHighlights: (proposals, callbacks) => {
        latestPendingReviewRef.current = { proposals, callbacks };
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed || !isNoteLoadedRef.current) return;
        const tId = activeTopicIdRef.current;
        const sec = effectiveSectionRef.current;
        const blockRanges = getTopLevelBlockRanges(ed.state.doc);
        const docSize = ed.state.doc.content.size;
        const hunks: InlineReviewHunk[] = [];
        for (const item of proposals) {
          const p = item.plan;
          if (p.topicId !== tId || p.section !== sec) continue;
          let removedRanges: HighlightRange[] = [];
          let insertPos = docSize;
          if (p.isEmptyNoteReplace) {
            removedRanges = [];
            insertPos = 0;
          } else if (p.isInsertion) {
            removedRanges = [];
            if (p.startBlockIndex >= blockRanges.length) {
              insertPos = docSize;
            } else {
              insertPos = blockRanges[Math.max(0, p.startBlockIndex)].from;
            }
          } else {
            removedRanges = computeHighlightRangesForPlan(ed.state.doc, p);
            if (removedRanges.length > 0) {
              insertPos = removedRanges[removedRanges.length - 1].to;
            } else if (p.startBlockIndex < blockRanges.length) {
              insertPos = blockRanges[Math.max(0, p.startBlockIndex)].to;
            }
          }
          hunks.push({
            proposalId: item.id,
            insertPos,
            isEmptyReplace: Boolean(p.isEmptyNoteReplace),
            removedRanges,
            replacementMarkdown: p.replacementMarkdown,
            section: p.section,
            diffAddedCount: p.diffAdded.length,
            diffRemovedCount: p.diffRemoved.length,
            summary: p.summary,
            stale: Boolean(item.stale),
          });
        }

        const appliedAddedRanges: HighlightRange[] = [];
        const appliedRemovedChunks: AppliedRemovedChunk[] = [];
        const revItem = reviewSessionRef.current?.items.find(
          (it) => it.topicId === tId && it.section === sec,
        );
        const hasPendingForActive = hunks.length > 0;
        if (
          revItem &&
          !hasPendingForActive &&
          revItem.beforeMarkdown !== undefined &&
          revItem.afterMarkdown !== undefined
        ) {
          const curMap = tiptapJsonToMarkdownWithLineMap(ed.getJSON());
          const normalizeCmp = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();
          if (normalizeCmp(curMap.markdown) !== normalizeCmp(revItem.beforeMarkdown)) {
            const diffRows = buildLineDiffRows(
              revItem.beforeMarkdown,
              curMap.markdown,
              revItem.diffRemoved,
              revItem.diffAdded,
            );
            const addedLines0 = new Set<number>();
            for (const row of diffRows) {
              if (row.kind === "added" && row.text.trim() !== "") {
                addedLines0.add(row.newLine - 1);
              }
            }
            const addedBlockIndexSet = new Set<number>();
            for (let bi = 0; bi < curMap.blockLineRanges.length && bi < blockRanges.length; bi++) {
              const lr = curMap.blockLineRanges[bi];
              let touched = false;
              for (let ln = lr.startLine; ln <= lr.endLine; ln++) {
                if (addedLines0.has(ln)) {
                  touched = true;
                  break;
                }
              }
              if (touched) {
                addedBlockIndexSet.add(bi);
                appliedAddedRanges.push(blockRanges[bi]);
              }
            }

            const beforeLines = revItem.beforeMarkdown.replace(/\r\n/g, "\n").split("\n");
            const groupedRemovedByPos = new Map<
              number,
              { minOld: number; maxOld: number; lines: string[] }
            >();
            let ri = 0;
            while (ri < diffRows.length) {
              if (diffRows[ri].kind !== "removed") {
                ri++;
                continue;
              }
              const runStartIdx = ri;
              const removedLines: string[] = [];
              let minOld = Infinity;
              let maxOld = 0;
              while (ri < diffRows.length && diffRows[ri].kind === "removed") {
                const rr = diffRows[ri] as { kind: "removed"; oldLine: number; text: string };
                removedLines.push(rr.text);
                minOld = Math.min(minOld, rr.oldLine);
                maxOld = Math.max(maxOld, rr.oldLine);
                ri++;
              }
              if (!removedLines.join("\n").trim()) continue;

              // If the preceding row lies inside an added/modified block (e.g. Answer row inside a Q&A card),
              // keep this removed run anchored to that same block instead of splitting below it.
              let anchorBlockIdx: number | null = null;
              if (runStartIdx > 0 && diffRows[runStartIdx - 1].kind !== "removed") {
                const prevRow = diffRows[runStartIdx - 1] as { newLine: number };
                const prevNew0 = prevRow.newLine - 1;
                const prevIdx = curMap.blockLineRanges.findIndex(
                  (lr) => lr.startLine <= prevNew0 && prevNew0 <= lr.endLine,
                );
                if (prevIdx >= 0 && addedBlockIndexSet.has(prevIdx)) {
                  anchorBlockIdx = prevIdx;
                }
              }

              let insertPos = docSize;
              if (anchorBlockIdx !== null && anchorBlockIdx < blockRanges.length) {
                insertPos = blockRanges[anchorBlockIdx].from;
              } else {
                let anchorNewLine0: number | null = null;
                for (let k = ri; k < diffRows.length; k++) {
                  const dk = diffRows[k];
                  if (dk.kind !== "removed") {
                    anchorNewLine0 = dk.newLine - 1;
                    break;
                  }
                }
                if (anchorNewLine0 !== null) {
                  const targetIdx = curMap.blockLineRanges.findIndex(
                    (lr) => lr.endLine >= anchorNewLine0!,
                  );
                  if (targetIdx >= 0 && targetIdx < blockRanges.length) {
                    insertPos = blockRanges[targetIdx].from;
                  }
                }
              }

              const existing = groupedRemovedByPos.get(insertPos);
              if (existing) {
                existing.minOld = Math.min(existing.minOld, minOld);
                existing.maxOld = Math.max(existing.maxOld, maxOld);
                existing.lines = beforeLines.slice(existing.minOld - 1, existing.maxOld);
              } else {
                groupedRemovedByPos.set(insertPos, {
                  minOld,
                  maxOld,
                  lines: removedLines,
                });
              }
            }

            let chunkCounter = 0;
            for (const [insertPos, grp] of groupedRemovedByPos.entries()) {
              const removedMd = grp.lines.join("\n").trim();
              if (!removedMd) continue;
              appliedRemovedChunks.push({
                pos: insertPos,
                markdown: removedMd,
                section: revItem.section,
                key: `ai-applied-rem-${revItem.id}-${chunkCounter++}-${insertPos}`,
              });
            }
          }
        }

        setEditorAiHighlightRanges(ed, {
          hunks,
          callbacks,
          appliedAddedRanges,
          appliedRemovedChunks,
        });
      },
      switchToSection: (targetSec: string) => {
        if (targetSec === "OVERVIEW" || targetSec === "SUBTOPICS") {
          setModuleSection(targetSec as ModuleSectionType);
          return;
        }
        if (targetSec === "NOTES_STUDY") {
          setSection("NOTES");
          setCopyModeBySection((prev) => ({ ...prev, NOTES: "study" }));
          return;
        }
        if (targetSec === "QUESTIONS_STUDY") {
          setSection("QUESTIONS");
          setCopyModeBySection((prev) => ({ ...prev, QUESTIONS: "study" }));
          return;
        }
        if (["NOTES", "QUESTIONS", "RESOURCES", "SUB TOPICS"].includes(targetSec)) {
          setSection(targetSec as SectionType);
          if (targetSec === "NOTES" || targetSec === "QUESTIONS") {
            setCopyModeBySection((prev) => ({ ...prev, [targetSec]: "master" }));
          }
        }
      },
      restoreHtml: (topicId: number, sec: string, html: string) => {
        const cleanHtml = html && html.trim() ? html : "<p></p>";
        noteCacheRef.current.set(`${topicId}:${sec}`, cleanHtml);
        const ed = editorRef.current;
        if (
          ed &&
          !ed.isDestroyed &&
          activeTopicIdRef.current === topicId &&
          effectiveSectionRef.current === sec
        ) {
          const container = document.createElement("div");
          container.innerHTML = cleanHtml;
          const parsedDoc = PMDOMParser.fromSchema(ed.schema).parse(container);
          ed.view.dispatch(
            ed.state.tr.replaceWith(0, ed.state.doc.content.size, parsedDoc.content),
          );
          if (viewModeRef.current === "canvas") {
            markdownStaleRef.current = true;
          } else {
            syncMarkdownFromEditor(ed);
          }
          extractOutline(ed.state.doc);
          updateQaStats(ed.state.doc);
          void persistEditor(topicId, sec as StorageSectionType, ed.getHTML(), true);
          if (onLiveDocHashChange) {
            const mdNow = tiptapJsonToMarkdownWithLineMap(ed.getJSON()).markdown;
            onLiveDocHashChange(topicId, computeSha256HexSync(mdNow));
          }
        } else {
          void api.saveNote(topicId, sec, cleanHtml, true);
        }
      },
      convertHtmlToMarkdown: (html: string) => {
        const ed = editorRef.current;
        if (!ed || !html || !html.trim()) {
          return { markdown: "", hash: computeSha256HexSync("") };
        }
        const container = document.createElement("div");
        container.innerHTML = html;
        const parsedDoc = PMDOMParser.fromSchema(ed.schema).parse(container);
        const markdown = tiptapJsonToMarkdownWithLineMap(parsedDoc.toJSON()).markdown;
        return { markdown, hash: computeSha256HexSync(markdown) };
      },
      stageEditFromHtml: ({ id, section, html, oldStr, newStr, baseHash, summary }) => {
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed) {
          return { ok: false, error: "Editor schema is not ready." };
        }
        if (section === "SUBTOPICS") {
          return { ok: false, error: "Module Subtopics view is read-only." };
        }
        const container = document.createElement("div");
        container.innerHTML = html && html.trim() ? html : "<p></p>";
        const parsedDoc = PMDOMParser.fromSchema(ed.schema).parse(container);
        const planned = planBlockEdit({
          topicId: id,
          docJson: parsedDoc.toJSON(),
          section,
          oldStr,
          newStr,
          baseHash,
          summary,
        });
        if (!planned.ok) return planned;
        return { ok: true, plan: planned.plan };
      },
      applyProposalToHtml: (html, plan) => {
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed) {
          return { ok: false, error: "Editor schema is not ready." };
        }
        return applyBlockEditToHtmlDoc(ed.schema, html, plan);
      },
      getCachedHtml: (topicId: number, sec: string) => noteCacheRef.current.get(`${topicId}:${sec}`),
      setCachedHtml: (topicId: number, sec: string, html: string) => {
        noteCacheRef.current.set(`${topicId}:${sec}`, html);
      },
      listCachedEntries: () => {
        const out: { key: string; topicId: number; section: string; html: string }[] = [];
        for (const [k, html] of noteCacheRef.current.entries()) {
          const [idStr, ...rest] = k.split(":");
          const topicId = Number(idStr);
          if (Number.isFinite(topicId)) {
            out.push({ key: k, topicId, section: rest.join(":"), html });
          }
        }
        return out;
      },
    };
    return () => {
      if (aiEditorBridgeRef) aiEditorBridgeRef.current = null;
    };
  }, [
    aiEditorBridgeRef,
    applyRawToEditor,
    extractOutline,
    onLiveDocHashChange,
    persistEditor,
    syncMarkdownFromEditor,
    topicsById,
    updateQaStats,
  ]);

  useEffect(() => {
    if (!loadedKey) return;
    aiEditorBridgeRef?.current?.setPendingHighlights(
      latestPendingReviewRef.current.proposals,
      latestPendingReviewRef.current.callbacks,
    );
  }, [loadedKey, aiEditorBridgeRef, reviewSession]);

  useLayoutEffect(() => {
    if (!editor || activeTopicId === null) {
      isNoteLoadedRef.current = false;
      lastOutlineSigRef.current = "";
      onOutlineChange([]);
      setLoadedKey("");
      return;
    }

    // Snapshot unsaved editor HTML or raw markdown before changing activeKeyRef
    if (
      pendingDirtyRef.current &&
      !pendingDirtyRef.current.html &&
      !editor.isDestroyed &&
      activeKeyRef.current === `${pendingDirtyRef.current.topicId}:${pendingDirtyRef.current.section}`
    ) {
      const snapHtml = editor.getHTML();
      pendingDirtyRef.current.html = snapHtml;
      noteCacheRef.current.set(activeKeyRef.current, snapHtml);
    }
    if (pendingRawRef.current) {
      const r = pendingRawRef.current;
      const isQ = r.section === "QUESTIONS" || r.section === "QUESTIONS_STUDY";
      const snapHtml =
        markdownAndLatexToHtml(r.md, resolvePasteImage, { parseQaCards: isQ }) || "<p></p>";
      noteCacheRef.current.set(`${r.topicId}:${r.section}`, snapHtml);
    }

    if (isReadOnlyModuleSubtopics) {
      void flushPendingSave();
      activeKeyRef.current = `${activeTopicId}:SUBTOPICS`;
      isNoteLoadedRef.current = false;
      lastOutlineSigRef.current = "";
      onOutlineChange([]);
      setLoadedKey("");
      return;
    }

    const targetTopicId = activeTopicId;
    const targetStorageSection = effectiveSection;
    const isStudyTarget = targetStorageSection.endsWith("_STUDY");
    const masterBaseSection = (
      isStudyTarget ? targetStorageSection.replace(/_STUDY$/, "") : targetStorageSection
    ) as SectionType;
    const key = `${targetTopicId}:${targetStorageSection}`;
    activeKeyRef.current = key;

    const cachedHtml = noteCacheRef.current.get(key);
    if (cachedHtml !== undefined) {
      suppressSaveRef.current = true;
      suppressRawSyncRef.current = true;
      try {
        editor.commands.setContent(cachedHtml, false);
      } finally {
        suppressSaveRef.current = false;
        suppressRawSyncRef.current = false;
      }
      isNoteLoadedRef.current = true;
      if (viewModeRef.current === "canvas") {
        markdownStaleRef.current = true;
      } else {
        syncMarkdownFromEditor(editor);
      }
      const plain = editor.getText();
      const wc = plain.trim() ? plain.trim().split(/\s+/).length : 0;
      setWordCount(wc);
      extractOutline(editor.state.doc);
      updateQaStats(editor.state.doc);
      setSaveStatus(
        pendingDirtyRef.current?.topicId === targetTopicId &&
          pendingDirtyRef.current?.section === targetStorageSection
          ? "Typing..."
          : "Saved",
      );
      setLoadedKey(key);
      if (onLiveDocHashChange) {
        const mdNow = tiptapJsonToMarkdownWithLineMap(editor.getJSON()).markdown;
        onLiveDocHashChange(targetTopicId, computeSha256HexSync(mdNow));
      }
      void flushPendingSave();
      return;
    }

    // Clear stale editor content immediately before async flush/fetch
    isNoteLoadedRef.current = false;
    setLoadedKey("");
    setSaveStatus("Loading...");
    setWordCount(0);
    setQaCardCount(0);
    lastOutlineSigRef.current = "";
    onOutlineChange([]);
    setRawMarkdown("");
    suppressSaveRef.current = true;
    suppressRawSyncRef.current = true;
    try {
      editor.commands.setContent("<p></p>", false);
    } finally {
      suppressSaveRef.current = false;
      suppressRawSyncRef.current = false;
    }

    flushPendingSave().then(async () => {
      try {
        if (activeKeyRef.current !== key) return;
        const loaded = await api.getNote(targetTopicId, targetStorageSection);
        if (activeKeyRef.current !== key) return;

        let raw = loaded?.content ?? "";
        // First-time Study Copy initialization: only when Study Copy has never been created yet
        // (id === null and empty) AND Master actually contains content.
        if (isStudyTarget && loaded.id === null && !raw.trim()) {
          const master = await api.getNote(targetTopicId, masterBaseSection);
          if (activeKeyRef.current !== key) return;
          const masterRaw = master?.content ?? "";
          const masterTrimmed = masterRaw.trim();
          const isQuestionsSec =
            masterBaseSection === "QUESTIONS";
          if (masterTrimmed && masterTrimmed !== "<p></p>") {
            const initialStudyHtml =
              !masterTrimmed.startsWith("<") && looksLikeMarkdownOrMath(masterRaw)
                ? markdownAndLatexToHtml(masterRaw, resolvePasteImage, {
                    parseQaCards: isQuestionsSec,
                  })
                : hydrateHtmlImages(masterRaw) || "<p></p>";
            await api.saveNote(targetTopicId, targetStorageSection, initialStudyHtml, false);
            if (activeKeyRef.current !== key) return;
            hasUnflushedVaultRef.current = true;
            raw = initialStudyHtml;
          }
        }

        const isQuestionsSec = masterBaseSection === "QUESTIONS";
        suppressSaveRef.current = true;
        suppressRawSyncRef.current = true;
        const contentToLoad =
          raw && !raw.trim().startsWith("<") && (looksLikeMarkdownOrMath(raw) || (isQuestionsSec && looksLikeQaPaste(raw)))
            ? markdownAndLatexToHtml(raw, resolvePasteImage, {
                parseQaCards: isQuestionsSec,
              })
            : hydrateHtmlImages(raw) || "<p></p>";
        try {
          editor.commands.setContent(contentToLoad, false);
        } finally {
          suppressSaveRef.current = false;
          suppressRawSyncRef.current = false;
        }
        noteCacheRef.current.set(key, contentToLoad);
        isNoteLoadedRef.current = true;
        if (viewModeRef.current === "canvas") {
          markdownStaleRef.current = true;
        } else {
          syncMarkdownFromEditor(editor);
        }

        const plain = editor.getText();
        const wc = plain.trim() ? plain.trim().split(/\s+/).length : 0;
        setWordCount(wc);
        extractOutline(editor.state.doc);
        updateQaStats(editor.state.doc);
        setSaveStatus("Saved");
        setLoadedKey(key);
        if (onLiveDocHashChange) {
          const mdNow = tiptapJsonToMarkdownWithLineMap(editor.getJSON()).markdown;
          onLiveDocHashChange(targetTopicId, computeSha256HexSync(mdNow));
        }
      } catch (err) {
        console.error("Failed to load note:", err);
        setSaveStatus("Error loading");
      }
    });
  }, [
    activeTopicId,
    effectiveSection,
    isReadOnlyModuleSubtopics,
    editor,
    extractOutline,
    updateQaStats,
    onOutlineChange,
    flushPendingSave,
    syncMarkdownFromEditor,
  ]);

  const handleResetStudyFromMaster = useCallback(async () => {
    if (!activeTopicId || !supportsStudyCopy) return;
    const baseSec = section as StudyCapableSection;
    const studySec: StorageSectionType = `${baseSec}_STUDY`;
    const isQuestionsSec = baseSec === "QUESTIONS";

    await flushPendingSave();
    try {
      const master = await api.getNote(activeTopicId, baseSec);
      const raw = master?.content ?? "";
      const masterHtml =
        raw && !raw.trim().startsWith("<") && (looksLikeMarkdownOrMath(raw) || (isQuestionsSec && looksLikeQaPaste(raw)))
          ? markdownAndLatexToHtml(raw, resolvePasteImage, {
              parseQaCards: isQuestionsSec,
            })
          : hydrateHtmlImages(raw) || "<p></p>";

      await api.saveNote(activeTopicId, studySec, masterHtml, true);
      noteCacheRef.current.set(`${activeTopicId}:${studySec}`, masterHtml);
      hasUnflushedVaultRef.current = false;

      const ed = editorRef.current;
      if (ed && !ed.isDestroyed && activeKeyRef.current === `${activeTopicId}:${studySec}`) {
        suppressSaveRef.current = true;
        ed.commands.setContent(masterHtml, false);
        suppressSaveRef.current = false;
        if (viewModeRef.current === "canvas") {
          markdownStaleRef.current = true;
        } else {
          syncMarkdownFromEditor(ed);
        }
        const plain = ed.getText();
        const wc = plain.trim() ? plain.trim().split(/\s+/).length : 0;
        setWordCount(wc);
        extractOutline(ed.state.doc);
        updateQaStats(ed.state.doc);
        setSaveStatus("Reset from Master");
      }
    } catch (err) {
      console.error("Failed to reset Study Copy from Master:", err);
      setSaveStatus("Error resetting");
    }
  }, [
    activeTopicId,
    supportsStudyCopy,
    section,
    flushPendingSave,
    syncMarkdownFromEditor,
    extractOutline,
    updateQaStats,
  ]);

  const handleAddQuestionCard = useCallback(() => {
    if (!editor || !editor.isEditable) return;
    editor.chain().focus().insertQaCard().run();
  }, [editor]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isReadOnlyModuleSubtopicsRef.current) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
        if (!activeTopicId) return;
        e.preventDefault();
        setShowFind(true);
        window.setTimeout(() => {
          const inp = document.getElementById("note-find-input") as HTMLInputElement | null;
          inp?.focus();
          inp?.select();
        }, 30);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "m") {
        if (!activeTopicId) return;
        e.preventDefault();
        setViewMode((prev) => {
          const next = prev === "split" ? "canvas" : "split";
          if (editor && next !== "canvas") syncMarkdownFromEditor(editor);
          return next;
        });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        if (!activeTopicId || !editor) return;
        e.preventDefault();
        if (pendingRawRef.current) {
          const r = pendingRawRef.current;
          const html = applyRawToEditor(r.topicId, r.section, r.md, true);
          if (html !== null) persistEditor(r.topicId, r.section, html, true);
        } else {
          persistEditor(activeTopicId, effectiveSection, editor.getHTML(), true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTopicId, editor, effectiveSection, persistEditor, applyRawToEditor, syncMarkdownFromEditor]);

  const breadcrumbNodes = useMemo(() => {
    const parts: TopicNode[] = [];
    let curr: TopicNode | undefined = activeTopic ?? undefined;
    const seen = new Set<number>();
    while (curr && !seen.has(curr.id)) {
      seen.add(curr.id);
      parts.unshift(curr);
      curr = curr.parent_id !== null ? topicsById.get(curr.parent_id) : undefined;
    }
    return parts;
  }, [activeTopic, topicsById]);

  const handlePasteFromClipboard = async () => {
    if (!editor || !editor.isEditable) return;
    try {
      if (navigator.clipboard.read) {
        const clipItems = await navigator.clipboard.read();
        const imgBlobs: Blob[] = [];
        let htmlContent = "";
        let plainContent = "";

        for (const item of clipItems) {
          const imgType = item.types.find((t) => t.startsWith("image/"));
          if (imgType) {
            imgBlobs.push(await item.getType(imgType));
          }
          if (!htmlContent && item.types.includes("text/html")) {
            htmlContent = await (await item.getType("text/html")).text();
          }
          if (!plainContent && item.types.includes("text/plain")) {
            plainContent = await (await item.getType("text/plain")).text();
          }
        }

        if (imgBlobs.length > 0 && (!plainContent.trim() || !looksLikeMarkdownOrMath(plainContent))) {
          const tId = activeTopicIdRef.current;
          const nodes = await Promise.all(
            imgBlobs.map(async (blob) => {
              const { base64, ext } = await blobToBase64(blob);
              const stored = await api.saveUploadedImageBytes(base64, ext, tId ?? undefined);
              return {
                type: "image",
                attrs: {
                  src: api.toAssetUrl(stored),
                  alt: "image",
                  "data-local-path": stored,
                },
              };
            }),
          );
          if (nodes.length > 0) {
            insertImagesSmart(editor, nodes);
            return;
          }
        }

        if (shouldPreferHtmlImages(plainContent, htmlContent)) {
          const processed = await hydrateClipboardHtmlImages(htmlContent, activeTopicIdRef.current);
          editor.chain().focus().insertContent(processed).run();
          return;
        }

        if (plainContent && insertSmartPastedText(editor, plainContent)) {
          return;
        }

        if (htmlContent && /<img\b/i.test(htmlContent)) {
          const processed = await hydrateClipboardHtmlImages(htmlContent, activeTopicIdRef.current);
          editor.chain().focus().insertContent(processed).run();
          return;
        }

        if (plainContent) {
          editor.chain().focus().insertContent(markdownAndLatexToHtml(plainContent, resolvePasteImage)).run();
          return;
        }
      }
    } catch {
      // Fallback to readText below
    }
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) {
        if (!insertSmartPastedText(editor, clip)) {
          editor.chain().focus().insertContent(markdownAndLatexToHtml(clip, resolvePasteImage)).run();
        }
        return;
      }
    } catch {
      // Clipboard API empty or unavailable
    }
  };

  const handleInsertMath = (displayMode: boolean) => {
    if (!editor || !editor.isEditable) return;
    openDarkPrompt(
      displayMode ? "Insert Display LaTeX Block" : "Insert Inline LaTeX",
      "",
      displayMode,
      (tex) => {
        if (!tex.trim()) return;
        if (displayMode) {
          editor
            .chain()
            .focus()
            .insertContent({ type: "mathBlock", attrs: { tex: tex.trim() } })
            .run();
        } else {
          editor
            .chain()
            .focus()
            .insertContent({ type: "mathInline", attrs: { tex: tex.trim() } })
            .run();
        }
      },
      displayMode ? "\\frac{1}{N}\\sum_{i=1}^N x_i" : "q_0 \\xrightarrow{\\text{plural}} q_1",
    );
  };

  const handleInsertImage = async () => {
    if (!editor || !editor.isEditable) return;
    const path = await api.pickImageFile();
    if (!path) return;
    const storedPath = await api.saveUploadedImage(path, activeTopicIdRef.current ?? undefined);
    const assetUrl = api.toAssetUrl(storedPath);
    insertImagesSmart(editor, [
      {
        type: "image",
        attrs: {
          src: assetUrl,
          alt: "image",
          "data-local-path": storedPath,
        },
      },
    ]);
  };

  const handleInsertLink = () => {
    if (!editor || !editor.isEditable) return;
    const prev = editor.getAttributes("link").href ?? "";
    openDarkPrompt(
      "Insert Link URL",
      prev || "https://",
      false,
      (url) => {
        if (url.trim() === "") {
          editor.chain().focus().unsetLink().run();
        } else {
          editor.chain().focus().setLink({ href: url.trim() }).run();
        }
      },
      "https://example.com",
    );
  };

  const handleToggleCodeBlock = () => {
    if (!editor || !editor.isEditable) return;
    if (editor.isActive("codeBlock")) {
      editor.chain().focus().toggleCodeBlock().run();
      return;
    }
    openDarkPrompt(
      "Code Block Language (optional)",
      "",
      false,
      (lang) => {
        editor.chain().focus().setCodeBlock({ language: lang.trim() }).run();
      },
      "python, rust, sql...",
    );
  };

  useEffect(() => {
    if (!showColumnMenu) return;
    const onDown = (e: MouseEvent) => {
      if (columnMenuRef.current && !columnMenuRef.current.contains(e.target as Node)) {
        setShowColumnMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowColumnMenu(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [showColumnMenu]);

  useEffect(() => {
    const onPickColImg = async (e: Event) => {
      const detail = (e as CustomEvent<{ cellPos?: number }>).detail;
      if (!editor || !editor.isEditable || typeof detail?.cellPos !== "number") return;
      const cellPos = detail.cellPos;
      const path = await api.pickImageFile();
      if (!path) return;
      const storedPath = await api.saveUploadedImage(path, activeTopicIdRef.current ?? undefined);
      const assetUrl = api.toAssetUrl(storedPath);
      const cellNode = editor.state.doc.nodeAt(cellPos);
      if (!cellNode || cellNode.type.name !== "columnCell") return;
      const imgType = editor.state.schema.nodes.image;
      if (!imgType) return;
      const imgNode = imgType.create({
        src: assetUrl,
        alt: "image",
        "data-local-path": storedPath,
      });
      const tr = editor.state.tr;
      tr.setNodeMarkup(cellPos, undefined, { ...cellNode.attrs, mode: "image" });
      tr.replaceWith(cellPos + 1, cellPos + cellNode.nodeSize - 1, imgNode);
      editor.view.dispatch(tr);
      editor.view.focus();
    };
    window.addEventListener("folium:pick-column-image", onPickColImg);
    return () => window.removeEventListener("folium:pick-column-image", onPickColImg);
  }, [editor]);

  useEffect(() => {
    const onOpenLightbox = (ev: Event) => {
      const detail = (ev as CustomEvent<{ src?: string; alt?: string }>).detail;
      if (detail?.src) {
        setLightboxImage({ src: detail.src, alt: detail.alt || "image" });
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setLightboxImage(null);
      }
    };
    window.addEventListener("folium-open-image-lightbox", onOpenLightbox);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("folium-open-image-lightbox", onOpenLightbox);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const handleExportMarkdown = async (targetTopicId: number) => {
    await flushPendingSave();
    const topic = topicsById.get(targetTopicId);
    const title = topic?.name ?? "note";
    const targetExportSec: StorageSectionType = topic?.is_module ? "OVERVIEW" : effectiveSection;
    const defaultName = `${title.replace(/[<>:"/\\|?*]/g, "_")}_${targetExportSec.toLowerCase()}.md`;
    const dest = await api.pickSavePath(defaultName, "Markdown", ["md"]);
    if (!dest) return;

    const jsonDoc = editor?.getJSON();
    if (
      targetTopicId !== activeTopicId ||
      isReadOnlyModuleSubtopics ||
      (Boolean(topic?.is_module) && effectiveSection !== "OVERVIEW") ||
      !jsonDoc
    ) {
      const otherNote = await api.getNote(targetTopicId, targetExportSec);
      const html = otherNote?.content ?? "";
      await api.exportTextFile(dest, `# ${title}\n\n${html}`, []);
      setSaveStatus("Exported MD");
      return;
    }
    const markdown = tiptapJsonToMarkdown(jsonDoc);
    await api.exportTextFile(dest, `# ${title}\n\n${markdown}`, []);
    setSaveStatus("Exported MD");
  };

  const handleExportFolium = async (targetTopicId: number) => {
    await flushPendingSave();
    const topic = topicsById.get(targetTopicId);
    const title = topic?.name ?? "note";
    let hasChildren = false;
    for (const t of topicsById.values()) {
      if (t.parent_id === targetTopicId) {
        hasChildren = true;
        break;
      }
    }
    const asModule = Boolean(topic?.is_module) || hasChildren;
    const defaultName = `${title.replace(/[<>:"/\\|?*]/g, "_")}.folium`;
    const dest = await api.pickSavePath(
      defaultName,
      asModule ? "Folium Module Package" : "Folium Note Package",
      ["folium"],
    );
    if (!dest) return;
    if (asModule) {
      await api.exportFoliumModule(targetTopicId, dest);
    } else {
      await api.exportFoliumPackage(targetTopicId, dest);
    }
    setSaveStatus("Exported");
  };

  if (exportActionsRef) {
    exportActionsRef.current = activeTopicId
      ? {
          exportMarkdown: () => {
            handleExportMarkdown(activeTopicId);
          },
          exportFolium: () => {
            handleExportFolium(activeTopicId);
          },
        }
      : null;
  }

  useEffect(() => {
    return () => {
      if (exportActionsRef) exportActionsRef.current = null;
    };
  }, [exportActionsRef]);

  const handleExportHtml = async (targetTopicId: number) => {
    const topic = topicsById.get(targetTopicId);
    const title = topic?.name ?? "note";
    const defaultName = `${title.replace(/[<>:"/\\|?*]/g, "_")}_${effectiveSection.toLowerCase()}.html`;
    const dest = await api.pickSavePath(defaultName, "HTML", ["html"]);
    if (!dest) return;
    const body =
      targetTopicId === activeTopicId && editor
        ? editor.getHTML()
        : (await api.getNote(targetTopicId, effectiveSection))?.content ?? "";
    const fullHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  body { background:#121212; color:#fff; font-family:Inter,Segoe UI,sans-serif; max-width:860px; margin:40px auto; padding:0 24px; line-height:1.65; }
  code { background:#242424; color:#b48ead; padding:2px 5px; border-radius:4px; }
  pre { background:#181818; padding:12px 14px; border-radius:8px; overflow:auto; }
  blockquote { border-left:3px solid #b48ead; margin:12px 0; padding:6px 14px; background:#1a1820; }
  table { border-collapse:collapse; width:100%; }
  th, td { border:1px solid #4d305a; padding:8px; }
  th { background:#2d2036; }
</style>
</head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>`;
    await api.exportTextFile(dest, fullHtml, []);
    setSaveStatus("Exported HTML");
  };

  const findNextInEditor = () => {
    if (!editor || !findText) return;
    const needle = findText.toLowerCase();
    const doc = editor.state.doc;
    const fromPos = editor.state.selection.to;
    let matchFrom: number | null = null;
    let matchTo: number | null = null;
    let firstFrom: number | null = null;
    let firstTo: number | null = null;

    doc.descendants((node, pos) => {
      if (matchFrom !== null) return false;
      if (node.isText && node.text) {
        const lower = node.text.toLowerCase();
        const firstIdx = lower.indexOf(needle);
        if (firstIdx !== -1 && firstFrom === null) {
          firstFrom = pos + firstIdx;
          firstTo = pos + firstIdx + findText.length;
        }
        const localStart = Math.max(0, fromPos - pos);
        if (localStart < lower.length) {
          const idx = lower.indexOf(needle, localStart);
          if (idx !== -1) {
            matchFrom = pos + idx;
            matchTo = pos + idx + findText.length;
            return false;
          }
        }
      }
      return true;
    });

    const f = matchFrom ?? firstFrom;
    const t = matchTo ?? firstTo;
    if (f !== null && t !== null) {
      editor.chain().focus().setTextSelection({ from: f, to: t }).run();
    }
  };

  const replaceCurrentInEditor = () => {
    if (!editor || !findText) return;
    const { from, to } = editor.state.selection;
    const sel = editor.state.doc.textBetween(from, to);
    if (sel.toLowerCase() === findText.toLowerCase()) {
      editor.chain().focus().insertContentAt({ from, to }, replaceText).run();
    } else {
      findNextInEditor();
    }
  };

  const replaceAllInEditor = () => {
    if (!editor || !findText) return;
    const needle = findText.toLowerCase();
    const ranges: { from: number; to: number }[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text) {
        const lower = node.text.toLowerCase();
        let idx = lower.indexOf(needle);
        while (idx !== -1) {
          ranges.push({ from: pos + idx, to: pos + idx + findText.length });
          idx = lower.indexOf(needle, idx + findText.length);
        }
      }
    });
    if (ranges.length === 0) return;
    const tr = editor.state.tr;
    for (let i = ranges.length - 1; i >= 0; i--) {
      tr.insertText(replaceText, ranges[i].from, ranges[i].to);
    }
    editor.view.dispatch(tr);
  };

  const handleCanvasEmptySpaceMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !editor || !editor.isEditable) return;

    const targetEl = e.target as HTMLElement | null;
    const delTableBtn = targetEl?.closest?.(".folium-table-del-btn");
    if (delTableBtn) {
      const wrapper = delTableBtn.closest(".tableWrapper");
      const tableEl = wrapper?.querySelector("table") ?? wrapper;
      if (tableEl) {
        e.preventDefault();
        e.stopPropagation();
        try {
          const rawPos = editor.view.posAtDOM(tableEl, 0);
          const $p = editor.state.doc.resolve(rawPos);
          for (let d = $p.depth; d >= 1; d--) {
            if ($p.node(d).type.name === "table") {
              editor.view.dispatch(editor.state.tr.delete($p.before(d), $p.after(d)));
              return;
            }
          }
          const nodeAfter = $p.nodeAfter;
          if (nodeAfter?.type.name === "table") {
            editor.view.dispatch(editor.state.tr.delete(rawPos, rawPos + nodeAfter.nodeSize));
          }
        } catch {
          // Ignore unmapped DOM position
        }
        return;
      }
    }

    if (e.shiftKey) return;
    // Ignore clicks on the vertical scrollbar
    const containerRect = e.currentTarget.getBoundingClientRect();
    if (e.clientX > containerRect.left + e.currentTarget.clientWidth) return;

    const children = Array.from(editor.view.dom.children) as HTMLElement[];
    const lastVisible = [...children].reverse().find((el) => el.getBoundingClientRect().height > 0);
    if (!lastVisible) return;
    const lastRect = lastVisible.getBoundingClientRect();
    if (e.clientY <= lastRect.bottom) return;

    e.preventDefault();
    e.stopPropagation();

    const lastNode = editor.state.doc.lastChild;
    if (!lastNode || lastNode.type.name !== "paragraph") {
      editor
        .chain()
        .focus()
        .command(({ tr, state }) => {
          const pType = state.schema.nodes.paragraph;
          if (!pType) return false;
          const endPos = state.doc.content.size;
          tr.insert(endPos, pType.create());
          tr.setSelection(TextSelection.create(tr.doc, endPos + 1));
          return true;
        })
        .run();
    } else {
      editor.chain().focus("end").run();
    }
  };

  const toolbarState = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (!ed) {
        return {
          headingLevel: 0,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          code: false,
          codeBlock: false,
          bulletList: false,
          orderedList: false,
          taskList: false,
          blockquote: false,
          link: false,
          inTable: false,
          inColumns: false,
          activeColumnMode: null as ColumnMode | null,
        };
      }
      let headingLevel = 0;
      for (const lvl of [1, 2, 3, 4, 5, 6] as const) {
        if (ed.isActive("heading", { level: lvl })) {
          headingLevel = lvl;
          break;
        }
      }
      const inCols = ed.isActive("columnLayout");
      let colMode: ColumnMode | null = null;
      if (inCols) {
        const { $from } = ed.state.selection;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === "columnCell") {
            const node = $from.node(d);
            const hasImg = node.childCount === 1 && node.firstChild?.type.name === "image";
            const modeAttr = node.attrs?.mode as ColumnMode | undefined;
            colMode = hasImg ? "image" : modeAttr || "text";
            break;
          }
        }
      }
      return {
        headingLevel,
        bold: ed.isActive("bold"),
        italic: ed.isActive("italic"),
        underline: ed.isActive("underline"),
        strike: ed.isActive("strike"),
        code: ed.isActive("code"),
        codeBlock: ed.isActive("codeBlock"),
        bulletList: ed.isActive("bulletList"),
        orderedList: ed.isActive("orderedList"),
        taskList: ed.isActive("taskList"),
        blockquote: ed.isActive("blockquote"),
        link: ed.isActive("link"),
        inTable: ed.isActive("table"),
        inColumns: inCols,
        activeColumnMode: colMode,
      };
    },
    equalityFn: (a, b) =>
      Boolean(b) &&
      a.headingLevel === b!.headingLevel &&
      a.bold === b!.bold &&
      a.italic === b!.italic &&
      a.underline === b!.underline &&
      a.strike === b!.strike &&
      a.code === b!.code &&
      a.codeBlock === b!.codeBlock &&
      a.bulletList === b!.bulletList &&
      a.orderedList === b!.orderedList &&
      a.taskList === b!.taskList &&
      a.blockquote === b!.blockquote &&
      a.link === b!.link &&
      a.inTable === b!.inTable &&
      a.inColumns === b!.inColumns &&
      a.activeColumnMode === b!.activeColumnMode,
  });

  const inTable = Boolean(toolbarState?.inTable);
  const inColumns = Boolean(toolbarState?.inColumns);
  const activeColumnMode = toolbarState?.activeColumnMode ?? null;

  const openTabContextMenu = (e: React.MouseEvent, id: number) => {
    e.preventDefault();
    e.stopPropagation();
    const pinned = pinnedIds.includes(id);
    const locked = lockedIds.includes(id);
    const items: ContextMenuEntry[] = [
      {
        key: "pin",
        label: pinned ? "Unpin Tab" : "Pin Tab",
        icon: <Pin size={13} />,
        onClick: () => onTogglePin(id),
      },
      {
        key: "lock",
        label: locked ? "Unlock Editing" : "Lock Note",
        icon: locked ? <Unlock size={13} /> : <Lock size={13} />,
        onClick: () => onToggleLock(id),
      },
      { type: "divider", key: "d1" },
      {
        key: "export-md",
        label: "Export Markdown (.md)",
        icon: <FileOutput size={13} />,
        onClick: () => handleExportMarkdown(id),
      },
      {
        key: "export-folium",
        label: topicsById.get(id)?.is_module ? "Export Module" : "Export Note",
        icon: <Package size={13} />,
        onClick: () => handleExportFolium(id),
      },
      {
        key: "export-html",
        label: "Export HTML (.html)",
        icon: <FileText size={13} />,
        onClick: () => handleExportHtml(id),
      },
      { type: "divider", key: "d2" },
      {
        key: "close",
        label: "Close Tab",
        icon: <X size={13} />,
        disabled: pinned,
        onClick: () => onCloseTab(id),
      },
      {
        key: "close-others",
        label: "Close Other Tabs",
        icon: <X size={13} />,
        disabled: openTabIds.filter((x) => x !== id && !pinnedIds.includes(x)).length === 0,
        onClick: () => {
          openTabIds
            .filter((x) => x !== id && !pinnedIds.includes(x))
            .forEach((x) => onCloseTab(x));
          onSelectTopic(id);
        },
      },
    ];
    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openCanvasContextMenu = (e: React.MouseEvent) => {
    if (isReadOnlyModuleSubtopicsRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (!editor) return;
    const targetEl = e.target as HTMLElement | null;

    // Ensure right-clicking inside a chooser / empty image column selects that column cleanly
    const colCellEl = targetEl?.closest?.(".folium-col-cell") as HTMLElement | null;
    if (colCellEl && !editor.isActive("columnLayout")) {
      try {
        const pos = editor.view.posAtDOM(colCellEl, 0);
        const $pos = editor.state.doc.resolve(Math.min(pos + 1, editor.state.doc.content.size));
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near($pos)));
      } catch {
        // Ignore unmapped DOM
      }
    }

    const hasSel = !editor.state.selection.empty;
    const selText = hasSel
      ? sliceToMarkdown(
          editor.state.doc.slice(editor.state.selection.from, editor.state.selection.to),
        )
      : "";
    const editable = editor.isEditable;
    const ctxInColumns = editor.isActive("columnLayout") || Boolean(colCellEl);
    const ctxInsideTable = !ctxInColumns && (editor.isActive("table") || Boolean(targetEl?.closest?.(".tableWrapper")));
    const onHr = editor.isActive("horizontalRule");
    const onImage = editor.isActive("image");
    const imgAttrs = onImage ? editor.getAttributes("image") : null;

    const resolveColMode = (): ColumnMode => {
      const { $from } = editor.state.selection;
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === "columnCell") {
          const n = $from.node(d);
          const hasImg = n.childCount === 1 && n.firstChild?.type.name === "image";
          const m = n.attrs?.mode as ColumnMode | undefined;
          return hasImg ? "image" : m || "text";
        }
      }
      return "text";
    };

    const items: ContextMenuEntry[] = [];

    if (ctxInColumns) {
      if (onImage) {
        items.push({
          key: "copy-img",
          label: "Copy Image",
          icon: <Copy size={13} />,
          onClick: () => copyImageToClipboard(String(imgAttrs?.src ?? ""), selText),
        });
        if (editable && (imgAttrs?.width || imgAttrs?.height)) {
          items.push({
            key: "reset-img-size",
            label: "Reset Image Size",
            icon: <ImageIcon size={13} />,
            onClick: () =>
              editor.chain().focus().updateAttributes("image", { width: null, height: null }).run(),
          });
        }
        if (editable) {
          items.push({
            key: "del-img",
            label: "Delete Image",
            icon: <Trash2 size={13} />,
            shortcut: "Del",
            danger: true,
            onClick: () => editor.chain().focus().deleteSelection().run(),
          });
        }
        if (editable) items.push({ type: "divider", key: "d-col-img" });
      }
      if (editable) {
        const colMode = resolveColMode();
        items.push(
          {
            key: "col-add",
            label: "Add Column",
            icon: <Columns size={13} />,
            onClick: () => editor.chain().focus().addColumnInLayout().run(),
          },
          {
            key: "col-rem",
            label: "Remove Current Column",
            icon: <Minus size={13} />,
            onClick: () => editor.chain().focus().removeColumnInLayout().run(),
          },
          colMode === "image"
            ? {
                key: "col-conv-text",
                label: "Convert Column to Text",
                icon: <FileText size={13} />,
                onClick: () => editor.chain().focus().setColumnMode("text").run(),
              }
            : {
                key: "col-conv-img",
                label: "Convert Column to Image",
                icon: <ImageIcon size={13} />,
                onClick: () => editor.chain().focus().setColumnMode("image").run(),
              },
          {
            key: "col-wider",
            label: "Make Column Wider",
            icon: <Columns size={13} />,
            onClick: () => editor.chain().focus().adjustColumnWeight(0.5).run(),
          },
          {
            key: "col-narrower",
            label: "Make Column Narrower",
            icon: <Columns size={13} />,
            onClick: () => editor.chain().focus().adjustColumnWeight(-0.5).run(),
          },
          { type: "divider", key: "d-col-del" },
          {
            key: "col-del",
            label: "Delete Column Layout",
            icon: <Trash2 size={13} />,
            danger: true,
            onClick: () => editor.chain().focus().deleteColumnLayout().run(),
          },
        );
      }
      if (items.length > 0) setCtxMenu({ x: e.clientX, y: e.clientY, items });
      return;
    }

    if (ctxInsideTable) {
      if (onImage) {
        items.push({
          key: "copy-img",
          label: "Copy Image",
          icon: <Copy size={13} />,
          onClick: () => copyImageToClipboard(String(imgAttrs?.src ?? ""), selText),
        });
        if (editable && (imgAttrs?.width || imgAttrs?.height)) {
          items.push({
            key: "reset-img-size",
            label: "Reset Image Size",
            icon: <ImageIcon size={13} />,
            onClick: () =>
              editor.chain().focus().updateAttributes("image", { width: null, height: null }).run(),
          });
        }
        if (editable) {
          items.push({
            key: "del-img",
            label: "Delete Image",
            icon: <Trash2 size={13} />,
            shortcut: "Del",
            danger: true,
            onClick: () => editor.chain().focus().deleteSelection().run(),
          });
        }
        if (editable) items.push({ type: "divider", key: "d-tbl-img" });
      }
      if (editable) {
        items.push(
          {
            key: "add-row-after",
            label: "Add Row Below",
            icon: <Rows size={13} />,
            onClick: () => editor.chain().focus().addRowAfter().run(),
          },
          {
            key: "add-col-after",
            label: "Add Column Right",
            icon: <Columns size={13} />,
            onClick: () => editor.chain().focus().addColumnAfter().run(),
          },
          {
            key: "del-row",
            label: "Delete Row",
            icon: <Minus size={13} />,
            onClick: () => editor.chain().focus().deleteRow().run(),
          },
          {
            key: "del-col",
            label: "Delete Column",
            icon: <Minus size={13} />,
            onClick: () => editor.chain().focus().deleteColumn().run(),
          },
          {
            key: "hdr-row",
            label: "Toggle Header Row",
            icon: <TableIcon size={13} />,
            onClick: () => editor.chain().focus().toggleHeaderRow().run(),
          },
          {
            key: "align-left",
            label: "Align Cell Left",
            icon: <AlignLeft size={13} />,
            onClick: () => editor.chain().focus().setCellAttribute("textAlign", "left").run(),
          },
          {
            key: "align-center",
            label: "Align Cell Center",
            icon: <AlignCenter size={13} />,
            onClick: () => editor.chain().focus().setCellAttribute("textAlign", "center").run(),
          },
          {
            key: "align-right",
            label: "Align Cell Right",
            icon: <AlignRight size={13} />,
            onClick: () => editor.chain().focus().setCellAttribute("textAlign", "right").run(),
          },
          { type: "divider", key: "d-tbl-del" },
          {
            key: "del-tbl",
            label: "Delete Table",
            icon: <Trash2 size={13} />,
            danger: true,
            onClick: () => editor.chain().focus().deleteTable().run(),
          },
        );
      }
      if (items.length > 0) setCtxMenu({ x: e.clientX, y: e.clientY, items });
      return;
    }

    items.push(
      {
        key: "cut",
        label: "Cut",
        icon: <Scissors size={13} />,
        shortcut: "Ctrl+X",
        disabled: !hasSel || !editable,
        onClick: async () => {
          await navigator.clipboard.writeText(selText).catch(() => {});
          editor.chain().focus().deleteSelection().run();
        },
      },
      {
        key: "copy",
        label: "Copy",
        icon: <Copy size={13} />,
        shortcut: "Ctrl+C",
        disabled: !hasSel,
        onClick: async () => {
          await navigator.clipboard.writeText(selText).catch(() => {});
        },
      },
      {
        key: "paste",
        label: "Paste",
        icon: <ClipboardPaste size={13} />,
        shortcut: "Ctrl+V",
        disabled: !editable,
        onClick: () => handlePasteFromClipboard(),
      },
      { type: "divider", key: "d-ins" },
      {
        key: "math-inline",
        label: "Insert Inline Math ($...$)",
        icon: <span style={{ fontSize: 11, fontWeight: 700 }}>$</span>,
        disabled: !editable,
        onClick: () => handleInsertMath(false),
      },
      {
        key: "math-block",
        label: "Insert Display Equation ($$)",
        icon: <Sigma size={13} />,
        disabled: !editable,
        onClick: () => handleInsertMath(true),
      },
      {
        key: "code-block",
        label: "Insert Code Block",
        icon: <FileCode2 size={13} />,
        disabled: !editable,
        onClick: () => handleToggleCodeBlock(),
      },
      {
        key: "table",
        label: "Insert 3×3 Table",
        icon: <TableIcon size={13} />,
        disabled: !editable,
        onClick: () =>
          editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      },
      {
        key: "columns-2",
        label: "Insert Column Split",
        icon: <Columns3 size={13} />,
        disabled: !editable,
        onClick: () => editor.chain().focus().insertColumnLayout("choose").run(),
      },
      ...(section === "QUESTIONS"
        ? [
            {
              key: "ins-qa-card",
              label: "Insert Q&A Card",
              icon: <HelpCircle size={13} />,
              disabled: !editable,
              onClick: () => handleAddQuestionCard(),
            } as ContextMenuEntry,
          ]
        : []),
      ...(editor.isActive("qaCard") && editable
        ? [
            {
              key: "del-qa-card",
              label: "Delete Q&A Card",
              icon: <Trash2 size={13} />,
              danger: true,
              onClick: () => editor.chain().focus().deleteCurrentQaCard().run(),
            } as ContextMenuEntry,
          ]
        : []),
    );

    if (onImage) {
      const imgSrc = String(imgAttrs?.src ?? "");
      const imgAlt = String(imgAttrs?.alt ?? "image");
      const { $from: imgFrom } = editor.state.selection;
      let imageRowDepth = -1;
      for (let d = imgFrom.depth; d > 0; d--) {
        if (imgFrom.node(d).type.name === "imageRow") {
          imageRowDepth = d;
          break;
        }
      }
      const imageRowNode = imageRowDepth >= 0 ? imgFrom.node(imageRowDepth) : null;
      const inMultiImageRow = Boolean(imageRowNode && imageRowNode.childCount >= 2);

      items.push(
        { type: "divider", key: "d-img" },
        {
          key: "view-img-full",
          label: "View Full Image",
          icon: <Eye size={13} />,
          onClick: () => {
            if (imgSrc) setLightboxImage({ src: imgSrc, alt: imgAlt });
          },
        },
        {
          key: "copy-img",
          label: "Copy Image",
          icon: <Copy size={13} />,
          onClick: () => copyImageToClipboard(imgSrc, selText || imgSrc),
        },
      );
      if (/^https?:\/\//i.test(imgSrc)) {
        items.push({
          key: "copy-img-link",
          label: "Copy Image Link",
          icon: <LinkIcon size={13} />,
          onClick: () => {
            navigator.clipboard.writeText(imgSrc).catch(() => {});
          },
        });
      }
      if (editable && inMultiImageRow && imageRowDepth >= 0 && imageRowNode) {
        const rowPos = imgFrom.before(imageRowDepth);
        const curFit = imageRowNode.attrs.fit === "contain" ? "contain" : "cover";
        items.push(
          {
            key: "toggle-gallery-fit",
            label: curFit === "contain" ? "Gallery Fit: Crop (Fill Cards)" : "Gallery Fit: Full (Uncropped)",
            icon: <LayoutDashboard size={13} />,
            onClick: () => {
              editor
                .chain()
                .focus()
                .command(({ tr, state }) => {
                  const row = state.doc.nodeAt(rowPos);
                  if (!row || row.type.name !== "imageRow") return false;
                  tr.setNodeMarkup(rowPos, undefined, {
                    ...row.attrs,
                    fit: curFit === "contain" ? "cover" : "contain",
                  });
                  return true;
                })
                .run();
            },
          },
          {
            key: "unstack-gallery",
            label: "Unstack Gallery to Separate Images",
            icon: <Rows size={13} />,
            onClick: () => {
              editor
                .chain()
                .focus()
                .command(({ tr, state }) => {
                  const row = state.doc.nodeAt(rowPos);
                  if (!row || row.type.name !== "imageRow") return false;
                  const children: any[] = [];
                  row.forEach((child) => children.push(child));
                  if (children.length === 0) return false;
                  tr.replaceWith(rowPos, rowPos + row.nodeSize, children);
                  return true;
                })
                .run();
            },
          },
        );
      }
      if (editable && !inMultiImageRow) {
        items.push({
          key: "img-beside-text",
          label: "Split: Add Text Column Beside Image",
          icon: <Columns3 size={13} />,
          onClick: () => {
            const { from, to } = editor.state.selection;
            const selNode = editor.state.doc.nodeAt(from);
            if (!selNode || selNode.type.name !== "image") return;
            const imgJson = selNode.toJSON();
            const $from = editor.state.doc.resolve(from);
            const targetRange =
              $from.parent.type.name === "imageRow" && $from.parent.childCount <= 1
                ? { from: $from.before(), to: $from.after() }
                : { from, to };
            editor
              .chain()
              .focus()
              .insertContentAt(targetRange, {
                type: "columnLayout",
                content: [
                  {
                    type: "columnCell",
                    attrs: { weight: 1, mode: "image" },
                    content: [imgJson],
                  },
                  {
                    type: "columnCell",
                    attrs: { weight: 1, mode: "text" },
                    content: [{ type: "paragraph" }],
                  },
                ],
              })
              .run();
          },
        });
      }
      if (editable && !inMultiImageRow && (imgAttrs?.width || imgAttrs?.height)) {
        items.push({
          key: "reset-img-size",
          label: "Reset Image Size",
          icon: <ImageIcon size={13} />,
          onClick: () =>
            editor.chain().focus().updateAttributes("image", { width: null, height: null }).run(),
        });
      }
      if (editable) {
        items.push({
          key: "del-img",
          label: "Delete Image",
          icon: <Trash2 size={13} />,
          shortcut: "Del",
          danger: true,
          onClick: () => editor.chain().focus().deleteSelection().run(),
        });
      }
    }

    if (onHr && editable) {
      items.push(
        { type: "divider", key: "d-hr" },
        {
          key: "del-hr",
          label: "Delete Horizontal Divider",
          icon: <Trash2 size={13} />,
          shortcut: "Del",
          danger: true,
          onClick: () => editor.chain().focus().deleteSelection().run(),
        },
      );
    }

    items.push(
      { type: "divider", key: "d-find" },
      {
        key: "find",
        label: "Find & Replace",
        icon: <Search size={13} />,
        shortcut: "Ctrl+F",
        onClick: () => {
          setShowFind(true);
          window.setTimeout(() => {
            const inp = document.getElementById("note-find-input") as HTMLInputElement | null;
            inp?.focus();
            inp?.select();
          }, 30);
        },
      },
    );

    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const RAW_LINE_HEIGHT = 22;
  const displayedRawMarkdown = useMemo(() => {
    if (isReadOnlyModuleSubtopics && activeTopic) {
      return buildSubtopicsTreeMarkdown(activeTopic, topicsById);
    }
    return isContentReady ? rawMarkdown : "";
  }, [isReadOnlyModuleSubtopics, activeTopic, topicsById, isContentReady, rawMarkdown]);
  const rawLines = useMemo(() => displayedRawMarkdown.split("\n"), [displayedRawMarkdown]);
  const highlightedLines = useMemo(
    () => (viewMode === "canvas" ? [] : tokenizeMarkdownLines(displayedRawMarkdown)),
    [displayedRawMarkdown, viewMode],
  );

  const syncRawMetrics = useCallback(() => {
    const mirror = rawMirrorRef.current;
    if (!mirror || viewMode === "canvas") return;
    const children = Array.from(mirror.children) as HTMLElement[];
    const tops: number[] = [];
    const heights: number[] = [];
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      tops.push(Math.max(0, el.offsetTop - 16));
      heights.push(Math.max(RAW_LINE_HEIGHT, el.getBoundingClientRect().height));
    }
    rawLineMetricsRef.current = { tops, heights };
    setGutterHeights((prev) => {
      if (prev.length === heights.length && prev.every((v, idx) => v === heights[idx])) {
        return prev;
      }
      return heights;
    });
  }, [rawLines, viewMode]);

  syncRawMetricsRef.current = syncRawMetrics;

  useLayoutEffect(() => {
    syncRawMetrics();
  }, [syncRawMetrics, rawWordWrap]);

  const acquireScrollLock = useCallback((src: "raw" | "canvas") => {
    scrollLockRef.current.source = src;
    if (scrollLockRef.current.timer) {
      window.clearTimeout(scrollLockRef.current.timer);
    }
    scrollLockRef.current.timer = window.setTimeout(() => {
      scrollLockRef.current.source = null;
      scrollLockRef.current.timer = null;
    }, 60);
  }, []);

  const buildScrollAnchors = useCallback(() => {
    const rawEl = rawTextareaRef.current ?? rawDiffPaneRef.current;
    const canvas = canvasScrollRef.current;
    if (!rawEl || !canvas) return null;
    const maxRaw = Math.max(0, rawEl.scrollHeight - rawEl.clientHeight);
    const maxCanvas = Math.max(0, canvas.scrollHeight - canvas.clientHeight);

    const pm = canvas.querySelector(".ProseMirror");
    const pmChildren = pm
      ? (Array.from(pm.children) as HTMLElement[]).filter(
          (el) =>
            !el.classList.contains("ProseMirror-gapcursor") &&
            !el.classList.contains("ProseMirror-widget"),
        )
      : [];
    const canvasRect = canvas.getBoundingClientRect();
    const blockRects = pmChildren.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        top: r.top - canvasRect.top + canvas.scrollTop - 16,
        bottom: r.bottom - canvasRect.top + canvas.scrollTop - 16,
      };
    });

    let topPxByLine = rawLineMetricsRef.current.tops;
    let heightPxByLine = rawLineMetricsRef.current.heights;
    if (!rawTextareaRef.current && rawDiffPaneRef.current) {
      const diffEl = rawDiffPaneRef.current;
      const diffRect = diffEl.getBoundingClientRect();
      const lineNodes = diffEl.querySelectorAll<HTMLElement>("[data-diff-new-line]");
      const tops: number[] = [];
      const heights: number[] = [];
      lineNodes.forEach((row) => {
        const ln = Number(row.getAttribute("data-diff-new-line"));
        if (!Number.isFinite(ln) || ln < 1) return;
        const r = row.getBoundingClientRect();
        const idx0 = ln - 1;
        tops[idx0] = r.top - diffRect.top + diffEl.scrollTop;
        heights[idx0] = r.height || 20;
      });
      topPxByLine = tops;
      heightPxByLine = heights;
    }

    return computeScrollAnchors({
      maxRaw,
      maxCanvas,
      ranges: blockLineRangesRef.current,
      topPxByLine,
      heightPxByLine,
      blockRects,
      defaultLineHeight: RAW_LINE_HEIGHT,
    });
  }, []);

  const handleRawScroll = useCallback(() => {
    const ta = rawTextareaRef.current;
    if (!ta) return;
    if (rawHighlightRef.current) {
      rawHighlightRef.current.scrollTop = ta.scrollTop;
      rawHighlightRef.current.scrollLeft = ta.scrollLeft;
    }
    if (rawGutterRef.current) {
      rawGutterRef.current.scrollTop = ta.scrollTop;
    }
    if (viewModeRef.current !== "split" || scrollLockRef.current.source === "canvas") return;
    const canvas = canvasScrollRef.current;
    const info = buildScrollAnchors();
    if (!canvas || !info || info.maxRaw <= 0 || info.maxCanvas <= 0) return;

    acquireScrollLock("raw");
    canvas.scrollTop = mapScrollPosition(
      ta.scrollTop,
      info.anchors,
      "rawToCanvas",
      info.maxRaw,
      info.maxCanvas,
    );
  }, [acquireScrollLock, buildScrollAnchors]);

  const handleRawDiffScroll = useCallback(() => {
    const diffPane = rawDiffPaneRef.current;
    if (!diffPane) return;
    if (viewModeRef.current !== "split" || scrollLockRef.current.source === "canvas") return;
    const canvas = canvasScrollRef.current;
    const info = buildScrollAnchors();
    if (!canvas || !info || info.maxRaw <= 0 || info.maxCanvas <= 0) return;

    acquireScrollLock("raw");
    canvas.scrollTop = mapScrollPosition(
      diffPane.scrollTop,
      info.anchors,
      "rawToCanvas",
      info.maxRaw,
      info.maxCanvas,
    );
  }, [acquireScrollLock, buildScrollAnchors]);

  const handleCanvasScroll = useCallback(() => {
    if (viewModeRef.current !== "split" || scrollLockRef.current.source === "raw") return;
    const rawEl = rawTextareaRef.current ?? rawDiffPaneRef.current;
    const canvas = canvasScrollRef.current;
    const info = buildScrollAnchors();
    if (!rawEl || !canvas || !info || info.maxRaw <= 0 || info.maxCanvas <= 0) return;

    acquireScrollLock("canvas");
    rawEl.scrollTop = mapScrollPosition(
      canvas.scrollTop,
      info.anchors,
      "canvasToRaw",
      info.maxRaw,
      info.maxCanvas,
    );
    if (rawTextareaRef.current) {
      if (rawHighlightRef.current) {
        rawHighlightRef.current.scrollTop = rawEl.scrollTop;
        rawHighlightRef.current.scrollLeft = rawEl.scrollLeft;
      }
      if (rawGutterRef.current) {
        rawGutterRef.current.scrollTop = rawEl.scrollTop;
      }
    }
  }, [acquireScrollLock, buildScrollAnchors]);

  useLayoutEffect(() => {
    const ta = rawTextareaRef.current;
    if (!ta || viewMode === "canvas") return;
    if (ta.clientWidth > 40) {
      const w = ta.clientWidth;
      if (rawMirrorRef.current) rawMirrorRef.current.style.width = `${w}px`;
      if (rawHighlightInnerRef.current) {
        rawHighlightInnerRef.current.style.minWidth = `${w}px`;
        if (rawWordWrap) rawHighlightInnerRef.current.style.width = `${w}px`;
      }
    }
    if (rawHighlightRef.current) {
      rawHighlightRef.current.scrollTop = ta.scrollTop;
      rawHighlightRef.current.scrollLeft = ta.scrollLeft;
    }
    if (rawGutterRef.current) {
      rawGutterRef.current.scrollTop = ta.scrollTop;
    }
  }, [viewMode, isContentReady, loadedKey, displayedRawMarkdown, splitRatio, rawWordWrap]);

  useEffect(() => {
    if (viewMode !== "split" || !isContentReady) return;
    const raf = window.requestAnimationFrame(() => {
      handleCanvasScroll();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [viewMode, isContentReady, loadedKey, handleCanvasScroll]);

  const handleRawMarkdownChange = useCallback(
    (nextMd: string) => {
      if (isReadOnlyModuleSubtopicsRef.current) return;
      setRawMarkdown(nextMd);
      const tId = activeTopicIdRef.current;
      const sec = effectiveSectionRef.current;
      if (!tId || !isNoteLoadedRef.current || isLocked) return;
      setSaveStatus("Typing...");
      pendingRawRef.current = { topicId: tId, section: sec, md: nextMd };
      if (rawApplyTimerRef.current) window.clearTimeout(rawApplyTimerRef.current);
      rawApplyTimerRef.current = window.setTimeout(() => {
        applyRawToEditor(tId, sec, nextMd, false);
      }, 180);
    },
    [applyRawToEditor, isLocked],
  );

  const handleSetViewMode = useCallback(
    (mode: "canvas" | "raw" | "split") => {
      if (isReadOnlyModuleSubtopicsRef.current) {
        setViewMode(mode);
        return;
      }
      if (pendingRawRef.current) {
        const r = pendingRawRef.current;
        applyRawToEditor(r.topicId, r.section, r.md, false);
      } else if (editor && mode !== "canvas" && (markdownStaleRef.current || !rawMarkdown)) {
        syncMarkdownFromEditor(editor);
      }
      setViewMode(mode);
    },
    [applyRawToEditor, editor, rawMarkdown, syncMarkdownFromEditor],
  );

  const handleSplitDragStart = useCallback(
    (clientX: number) => {
      const totalW = splitContainerRef.current?.getBoundingClientRect().width || 900;
      splitDragRef.current = { startX: clientX, startRatio: splitRatio, totalW };
    },
    [splitRatio],
  );
  const handleSplitDragMove = useCallback((clientX: number) => {
    const drag = splitDragRef.current;
    if (!drag || drag.totalW <= 0) return;
    const next = Math.max(0.25, Math.min(0.75, drag.startRatio + (clientX - drag.startX) / drag.totalW));
    setSplitRatio(next);
  }, []);
  const handleSplitDragEnd = useCallback(
    (clientX?: number) => {
      const drag = splitDragRef.current;
      splitDragRef.current = null;
      if (drag && drag.totalW > 0 && typeof clientX === "number") {
        const finalR = Math.max(
          0.25,
          Math.min(0.75, drag.startRatio + (clientX - drag.startX) / drag.totalW),
        );
        setSplitRatio(finalR);
        onPersistState({ note_split_ratio: String(finalR.toFixed(3)) });
      }
    },
    [onPersistState],
  );

  return (
    <div
      style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", backgroundColor: "#121212", contain: "layout style" }}
    >
      {/* Breadcrumb Bar (matching EditorTabs top bar) */}
      <div
        style={{
          height: 44,
          minHeight: 44,
          padding: "0 15px",
          backgroundColor: "#121212",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          fontSize: 12.5,
          color: "#888888",
          flexShrink: 0,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            minWidth: 0,
            flex: 1,
            overflow: "hidden",
          }}
        >
          <span style={{ color: "#666666" }}>Home</span>
          {breadcrumbNodes.map((node, idx) => (
            <React.Fragment key={node.id}>
              <span style={{ color: "#555555" }}>/</span>
              <button
                className="folium-text-hover"
                onClick={() => onSelectTopic(node.id)}
                style={{
                  border: "none",
                  background: "transparent",
                  padding: 0,
                  cursor: "pointer",
                  fontSize: 12.5,
                  color: idx === breadcrumbNodes.length - 1 ? "#FFFFFF" : "#999999",
                  fontWeight: idx === breadcrumbNodes.length - 1 ? 600 : 400,
                  whiteSpace: "nowrap",
                }}
              >
                {node.name}
              </button>
            </React.Fragment>
          ))}
          {isLocked && (
            <span
              style={{
                marginLeft: 8,
                fontSize: 10,
                backgroundColor: "#332b1a",
                color: "#ebcb8b",
                padding: "2px 6px",
                borderRadius: 4,
                fontWeight: 600,
              }}
            >
              LOCKED
            </span>
          )}
        </div>

        {activeTopic && supportsStudyCopy && (
          <div
            role="tablist"
            aria-label={`${section} Copy Mode`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              backgroundColor: "#18181b",
              border: "1px solid #2b2b30",
              borderRadius: 6,
              padding: 2,
              gap: 2,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeCopyMode === "master"}
              data-testid="copy-mode-master"
              className={`icon-hover-btn${activeCopyMode === "master" ? " icon-hover-btn--active" : ""}`}
              onClick={() =>
                setCopyModeBySection((prev) => ({
                  ...prev,
                  [section as StudyCapableSection]: "master",
                }))
              }
              title="Master copy (permanent note backup)"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "3px 10px",
                borderRadius: 4,
                border: "none",
                cursor: "pointer",
                fontSize: 11.5,
                fontWeight: activeCopyMode === "master" ? 600 : 500,
                backgroundColor: activeCopyMode === "master" ? "#2D2036" : "transparent",
                color: activeCopyMode === "master" ? "#E2C8E0" : "#8E8E93",
                transition: "background-color 120ms ease, color 120ms ease",
              }}
            >
              <FileText size={12} />
              Master
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeCopyMode === "study"}
              data-testid="copy-mode-study"
              className={`icon-hover-btn${activeCopyMode === "study" ? " icon-hover-btn--active" : ""}`}
              onClick={() =>
                setCopyModeBySection((prev) => ({
                  ...prev,
                  [section as StudyCapableSection]: "study",
                }))
              }
              title="Disposable study copy — delete memorized parts freely without changing Master"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "3px 10px",
                borderRadius: 4,
                border: "none",
                cursor: "pointer",
                fontSize: 11.5,
                fontWeight: activeCopyMode === "study" ? 600 : 500,
                backgroundColor: activeCopyMode === "study" ? "#2D2036" : "transparent",
                color: activeCopyMode === "study" ? "#B48EAD" : "#8E8E93",
                transition: "background-color 120ms ease, color 120ms ease",
              }}
            >
              <Scissors size={12} />
              Study Copy
            </button>
          </div>
        )}
      </div>

      {/* Multi-Tab Bar (VS Code style matching EditorTabs) */}
      <div
        style={{
          height: 36,
          backgroundColor: "#121212",
          display: "flex",
          alignItems: "center",
          padding: 0,
          flexShrink: 0,
        }}
      >
        <div
          data-folium-tab-strip="true"
          style={{
            flex: 1,
            minWidth: 0,
            height: 36,
            display: "flex",
            alignItems: "stretch",
            overflowX: "auto",
            overflowY: "hidden",
          }}
        >
          {openTabIds.map((id) => {
            const t = topicsById.get(id);
            if (!t) return null;
            const active = id === activeTopicId && !reviewActive;
            const pinned = pinnedIds.includes(id);
            const locked = lockedIds.includes(id);
            return (
              <div
                key={id}
                onClick={() => onSelectTopic(id)}
                onContextMenu={(e) => openTabContextMenu(e, id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "0 8px 0 12px",
                  backgroundColor: active ? "#2D2036" : "#121212",
                  borderRight: "1px solid #2a2a2a",
                  color: active ? "#B48EAD" : "#FFFFFF",
                  cursor: "pointer",
                  fontSize: 13,
                  fontWeight: active ? 600 : 400,
                  minWidth: 100,
                  maxWidth: 200,
                  flexShrink: 0,
                  position: "relative",
                }}
              >
                {t.is_module && (
                  <Folder size={12} style={{ color: "#B48EAD", flexShrink: 0 }} />
                )}
                {pinned && <Pin size={11} style={{ color: "#b48ead", flexShrink: 0 }} />}
                {locked && <Lock size={11} style={{ color: "#ebcb8b", flexShrink: 0 }} />}
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {t.name}
                </span>
                {!pinned && (
                  <button
                    className="icon-hover-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(id);
                    }}
                    style={{
                      width: 18,
                      height: 18,
                      border: "none",
                      background: "transparent",
                      color: "#777777",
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
            );
          })}
        </div>

        {/* VS Code-style Editor Mode Buttons (Canvas Preview / Raw Markdown / Split View) */}
        {activeTopic && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 3,
              padding: "0 10px",
              height: 36,
              borderLeft: "1px solid #222222",
              flexShrink: 0,
              backgroundColor: "#121212",
            }}
          >
            <button
              type="button"
              className={`icon-hover-btn${viewMode === "canvas" ? " icon-hover-btn--active" : ""}`}
              title="Canvas Preview"
              aria-pressed={viewMode === "canvas"}
              onClick={() => handleSetViewMode("canvas")}
              style={{
                width: 26,
                height: 24,
                borderRadius: 4,
                border: viewMode === "canvas" ? "1px solid rgba(180,142,173,0.45)" : "1px solid transparent",
                backgroundColor: viewMode === "canvas" ? "#2D2036" : "transparent",
                color: viewMode === "canvas" ? "#B48EAD" : "#8E8E93",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <BookOpen size={14} />
            </button>
            <button
              type="button"
              className={`icon-hover-btn${viewMode === "raw" ? " icon-hover-btn--active" : ""}`}
              title="Raw Markdown Code"
              aria-pressed={viewMode === "raw"}
              onClick={() => handleSetViewMode("raw")}
              style={{
                width: 26,
                height: 24,
                borderRadius: 4,
                border: viewMode === "raw" ? "1px solid rgba(180,142,173,0.45)" : "1px solid transparent",
                backgroundColor: viewMode === "raw" ? "#2D2036" : "transparent",
                color: viewMode === "raw" ? "#B48EAD" : "#8E8E93",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Code2 size={14} />
            </button>
            <button
              type="button"
              className={`icon-hover-btn${viewMode === "split" ? " icon-hover-btn--active" : ""}`}
              title="Split Screen: Canvas Preview + Raw Markdown (Ctrl+Shift+M)"
              aria-pressed={viewMode === "split"}
              onClick={() => handleSetViewMode("split")}
              style={{
                width: 26,
                height: 24,
                borderRadius: 4,
                border: viewMode === "split" ? "1px solid rgba(180,142,173,0.45)" : "1px solid transparent",
                backgroundColor: viewMode === "split" ? "#2D2036" : "transparent",
                color: viewMode === "split" ? "#B48EAD" : "#8E8E93",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Columns2 size={14} />
            </button>
          </div>
        )}
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
      {!activeTopic ? (
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            color: "#666666",
            gap: 10,
            padding: 32,
            textAlign: "center",
          }}
        >
          <Sparkles size={32} style={{ color: "#4d305a" }} />
          <div style={{ fontSize: 16, fontWeight: 600, color: "#cccccc" }}>
            Select or create a topic in Explorer
          </div>
          <div style={{ fontSize: 12.5, color: "#777777", maxWidth: 420 }}>
            LaTeX equations, code blocks, headings, tables, and task checklists render cleanly offline.
          </div>
        </div>
      ) : (
        <>
          {/* Single Compact Formatting Toolbar (hidden in raw-only mode) */}
          {viewMode !== "raw" && (
          <div
            style={{
              padding: "10px 10px 10px 58px",
              backgroundColor: "#121212",
              display: "flex",
              alignItems: "center",
              gap: 4,
              flexWrap: "wrap",
              flexShrink: 0,
              opacity: isReadOnlyModuleSubtopics ? 0.45 : 1,
              pointerEvents: isReadOnlyModuleSubtopics ? "none" : "auto",
            }}
          >
            {([1, 2, 3, 4, 5, 6] as const).map((lvl) => (
              <ToolBtn
                key={lvl}
                title={`Heading ${lvl}`}
                active={toolbarState?.headingLevel === lvl}
                onClick={() => editor?.chain().focus().toggleHeading({ level: lvl }).run()}
              >
                <span style={{ fontSize: 11, fontWeight: 700 }}>H{lvl}</span>
              </ToolBtn>
            ))}

            <Divider />

            <ToolBtn
              title="Bold (Ctrl+B)"
              active={Boolean(toolbarState?.bold)}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <Bold size={14} />
            </ToolBtn>
            <ToolBtn
              title="Italic (Ctrl+I)"
              active={Boolean(toolbarState?.italic)}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              <Italic size={14} />
            </ToolBtn>
            <ToolBtn
              title="Underline (Ctrl+U)"
              active={Boolean(toolbarState?.underline)}
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
            >
              <UnderlineIcon size={14} />
            </ToolBtn>
            <ToolBtn
              title="Strikethrough"
              active={Boolean(toolbarState?.strike)}
              onClick={() => editor?.chain().focus().toggleStrike().run()}
            >
              <Strikethrough size={14} />
            </ToolBtn>
            <ToolBtn
              title="Inline Code"
              active={Boolean(toolbarState?.code)}
              onClick={() => editor?.chain().focus().toggleCode().run()}
            >
              <Code size={14} />
            </ToolBtn>
            <ToolBtn
              title="Fenced Code Block"
              active={Boolean(toolbarState?.codeBlock)}
              onClick={handleToggleCodeBlock}
            >
              <FileCode2 size={14} />
            </ToolBtn>

            <Divider />

            <ToolBtn
              title="Bullet List"
              active={Boolean(toolbarState?.bulletList)}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              <List size={14} />
            </ToolBtn>
            <ToolBtn
              title="Ordered List"
              active={Boolean(toolbarState?.orderedList)}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered size={14} />
            </ToolBtn>
            <ToolBtn
              title="Task List (- [ ])"
              active={Boolean(toolbarState?.taskList)}
              onClick={() => editor?.chain().focus().toggleTaskList().run()}
            >
              <CheckSquare size={14} />
            </ToolBtn>
            <ToolBtn
              title="Blockquote (>)"
              active={Boolean(toolbarState?.blockquote)}
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            >
              <Quote size={14} />
            </ToolBtn>
            <ToolBtn
              title="Horizontal Divider (---)"
              active={false}
              onClick={() => editor?.chain().focus().setHorizontalRule().run()}
            >
              <Minus size={14} />
            </ToolBtn>

            <Divider />

            <ToolBtn
              title="Insert Inline LaTeX Math ($...$)"
              active={false}
              onClick={() => handleInsertMath(false)}
            >
              <span style={{ fontSize: 11.5, fontWeight: 700 }}>$x$</span>
            </ToolBtn>
            <ToolBtn
              title="Insert Display Math Block ($$...$$)"
              active={false}
              onClick={() => handleInsertMath(true)}
            >
              <Sigma size={14} />
            </ToolBtn>
            <ToolBtn
              title="Insert Table"
              active={inTable}
              onClick={() =>
                editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
              }
            >
              <TableIcon size={14} />
            </ToolBtn>
            <div ref={columnMenuRef} style={{ position: "relative" }}>
              <ToolBtn
                title="Insert Column Split"
                active={inColumns || showColumnMenu}
                onClick={() => setShowColumnMenu((v) => !v)}
              >
                <Columns3 size={14} />
              </ToolBtn>

              {showColumnMenu && (
                <div
                  style={{
                    position: "absolute",
                    top: "calc(100% + 6px)",
                    left: 0,
                    width: 230,
                    backgroundColor: "#1b1b1b",
                    border: "1px solid #303030",
                    borderRadius: 8,
                    padding: 5,
                    boxShadow: "0 14px 34px rgba(0, 0, 0, 0.72)",
                    zIndex: 120,
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                  }}
                >
                  <div
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: "#888888",
                      padding: "4px 8px 3px 8px",
                    }}
                  >
                    Insert Column Split
                  </div>
                  {(
                    [
                      {
                        preset: "choose",
                        label: "Default (Choose per Column)",
                        sub: "Column / Image buttons inside each",
                      },
                      {
                        preset: "img-text",
                        label: "Image + Text",
                        sub: "Left image, right text",
                      },
                      {
                        preset: "text-img",
                        label: "Text + Image",
                        sub: "Left text, right image",
                      },
                      {
                        preset: "text-text",
                        label: "Text + Text",
                        sub: "Two text columns",
                      },
                      {
                        preset: "img-img",
                        label: "Image + Image",
                        sub: "Two image columns",
                      },
                    ] as { preset: ColumnLayoutPreset; label: string; sub: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.preset}
                      type="button"
                      onClick={() => {
                        setShowColumnMenu(false);
                        editor?.chain().focus().insertColumnLayout(opt.preset).run();
                      }}
                      style={exportMenuItemStyle}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.backgroundColor = "#2d2036";
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.backgroundColor = "transparent";
                      }}
                    >
                      <Columns3 size={14} color="#b48ead" style={{ flexShrink: 0 }} />
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: "#ffffff" }}>
                          {opt.label}
                        </span>
                        <span style={{ fontSize: 10, color: "#888888" }}>{opt.sub}</span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <ToolBtn title="Insert Link" active={Boolean(toolbarState?.link)} onClick={handleInsertLink}>
              <LinkIcon size={14} />
            </ToolBtn>
            <ToolBtn title="Insert Image" active={false} onClick={handleInsertImage}>
              <ImageIcon size={14} />
            </ToolBtn>
          </div>
          )}

          {/* Lower Horizontal Area: Left SectionMenu Rail (50px) + Editor Canvas */}
          <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
            <div
              style={{
                width: 50,
                paddingTop: 16,
                display: "flex",
                flexDirection: "column",
                gap: 5,
                flexShrink: 0,
                backgroundColor: "#121212",
              }}
            >
              {isActiveModule
                ? MODULE_SECTION_ITEMS.map((item) => {
                    const active = moduleSection === item.key;
                    return (
                      <button
                        className="section-rail-btn"
                        key={item.key}
                        title={item.label}
                        onClick={() => setModuleSection(item.key)}
                        style={{
                          width: 50,
                          height: 50,
                          border: "none",
                          borderLeft: active ? "3px solid #B48EAD" : "3px solid transparent",
                          backgroundColor: active ? "#2D2036" : "transparent",
                          color: active ? "#B48EAD" : "#FFFFFF",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                          padding: 0,
                        }}
                      >
                        {item.icon}
                      </button>
                    );
                  })
                : SECTION_ITEMS.map((item) => {
                    const active = section === item.key;
                    return (
                      <button
                        className="section-rail-btn"
                        key={item.key}
                        title={item.label}
                        onClick={() => setSection(item.key)}
                        style={{
                          width: 50,
                          height: 50,
                          border: "none",
                          borderLeft: active ? "3px solid #B48EAD" : "3px solid transparent",
                          backgroundColor: active ? "#2D2036" : "transparent",
                          color: active ? "#B48EAD" : "#FFFFFF",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                          padding: 0,
                        }}
                      >
                        {item.icon}
                      </button>
                    );
                  })}
            </div>

            {/* Canvas Stack */}
            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>

          {/* Study Copy banner on Notes / Questions */}
          {supportsStudyCopy && activeCopyMode === "study" && (
            <div
              data-testid="study-copy-banner"
              style={{
                padding: "5px 16px",
                backgroundColor: "#1b1620",
                borderBottom: "1px solid #352541",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
                fontSize: 11.5,
                flexShrink: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    color: "#B48EAD",
                    fontWeight: 600,
                    backgroundColor: "#2D2036",
                    border: "1px solid #443055",
                    borderRadius: 4,
                    padding: "2px 8px",
                    fontSize: 11,
                  }}
                >
                  <Scissors size={11} />
                  {section === "NOTES" ? "Notes · Study Copy" : "Questions · Study Copy"}
                </span>
                <span style={{ color: "#9c93a3", fontSize: 11.5 }}>
                  Delete anything you&apos;ve memorized freely — your Master backup stays untouched.
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  data-testid="reset-study-copy-btn"
                  className="icon-hover-box"
                  onClick={handleResetStudyFromMaster}
                  style={{
                    ...tblBtnStyle,
                    borderColor: "#443055",
                    color: "#e5d5ea",
                    backgroundColor: "#261c2e",
                  }}
                  title="Restore fresh copy from Master (replaces remaining content in Study Copy)"
                >
                  <RotateCcw size={12} />
                  Reset from Master
                </button>
              </div>
            </div>
          )}

          {/* Questions Q&A Deck Controls Bar */}
          {!isActiveModule && section === "QUESTIONS" && (
            <div
              data-testid="questions-deck-bar"
              style={{
                padding: "6px 16px",
                backgroundColor: "#161419",
                borderBottom: "1px solid #2b2333",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
                fontSize: 11.5,
                flexShrink: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  data-testid="qa-quiz-mode-btn"
                  aria-pressed={quizMode}
                  className={`icon-hover-box${quizMode ? " icon-hover-box--active" : ""}`}
                  onClick={() =>
                    setQuizMode((q) => {
                      const next = !q;
                      if (next) {
                        window.dispatchEvent(new CustomEvent("folium:qa-reset-reveal"));
                      }
                      return next;
                    })
                  }
                  title="Hide & blur answers for active recall self-testing"
                  style={{
                    ...tblBtnStyle,
                    backgroundColor: quizMode ? "#2d2036" : "#1d1d20",
                    borderColor: quizMode ? "#69467e" : "#333338",
                    color: quizMode ? "#e7c5eb" : "#9c9ca3",
                    fontWeight: 600,
                  }}
                >
                  {quizMode ? <EyeOff size={12} /> : <Eye size={12} />}
                  Quiz Mode: {quizMode ? "ON" : "OFF"}
                </button>

                {quizMode && qaCardCount > 0 && (
                  <button
                    type="button"
                    data-testid="qa-hide-all-btn"
                    className="icon-hover-box"
                    onClick={() => window.dispatchEvent(new CustomEvent("folium:qa-reset-reveal"))}
                    title="Blur all filled answers again"
                    style={tblBtnStyle}
                  >
                    <EyeOff size={12} />
                    Hide All Answers
                  </button>
                )}

                <span
                  data-testid="qa-card-count"
                  style={{
                    fontSize: 11,
                    color: "#8e8896",
                    fontWeight: 500,
                  }}
                >
                  {qaCardCount} {qaCardCount === 1 ? "Question" : "Questions"}
                </span>
              </div>

              <button
                type="button"
                data-testid="qa-add-btn"
                className="icon-hover-box icon-hover-box--active"
                disabled={!editor || isLocked}
                onClick={handleAddQuestionCard}
                title="Insert a new Q&A Card (Ctrl+Enter switches Q → A)"
                style={{
                  ...tblBtnStyle,
                  backgroundColor: "#2d2036",
                  borderColor: "#69467e",
                  color: "#f2dcf5",
                  fontWeight: 600,
                  opacity: !editor || isLocked ? 0.5 : 1,
                }}
              >
                <Plus size={12} />
                Add Question
              </button>
            </div>
          )}

          {/* Contextual Column Layout Bar when cursor is inside a multi-column layout */}
          {!isReadOnlyModuleSubtopics && viewMode !== "raw" && inColumns && editor && (
            <div
              style={{
                padding: "4px 16px",
                backgroundColor: "#1d1822",
                borderBottom: "1px solid #352541",
                display: "flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
                fontSize: 11.5,
              }}
            >
              <span style={{ color: "#b48ead", fontWeight: 600, marginRight: 2 }}>Columns:</span>
              <span
                style={{
                  fontSize: 10.5,
                  color: "#d4bfd9",
                  backgroundColor: "#2a1f33",
                  border: "1px solid #443055",
                  borderRadius: 4,
                  padding: "2px 7px",
                  marginRight: 4,
                }}
              >
                Rule: 1 Image OR Text per column
              </span>
              <button
                type="button"
                className="icon-hover-box"
                onClick={() => editor.chain().focus().addColumnInLayout().run()}
                style={tblBtnStyle}
              >
                <Plus size={12} /> Add Column
              </button>
              <button
                type="button"
                className="icon-hover-box"
                onClick={() => editor.chain().focus().removeColumnInLayout().run()}
                style={tblBtnStyle}
              >
                -Col
              </button>
              {activeColumnMode === "image" ? (
                <button
                  type="button"
                  className="icon-hover-box"
                  onClick={() => editor.chain().focus().setColumnMode("text").run()}
                  style={tblBtnStyle}
                >
                  <FileText size={12} /> Convert to Text
                </button>
              ) : (
                <button
                  type="button"
                  className="icon-hover-box"
                  onClick={() => editor.chain().focus().setColumnMode("image").run()}
                  style={tblBtnStyle}
                >
                  <ImageIcon size={12} /> Convert to Image
                </button>
              )}
              <button
                type="button"
                className="icon-hover-box"
                title="Make Current Column Wider"
                onClick={() => editor.chain().focus().adjustColumnWeight(0.5).run()}
                style={tblBtnStyle}
              >
                Wider
              </button>
              <button
                type="button"
                className="icon-hover-box"
                title="Make Current Column Narrower"
                onClick={() => editor.chain().focus().adjustColumnWeight(-0.5).run()}
                style={tblBtnStyle}
              >
                Narrower
              </button>
              <button
                type="button"
                className="icon-hover-box icon-hover-box--danger"
                onClick={() => editor.chain().focus().deleteColumnLayout().run()}
                style={{ ...tblBtnStyle, color: "#bf616a" }}
              >
                <Trash2 size={12} /> Delete Layout
              </button>
            </div>
          )}

          {/* Contextual Table Controls Bar when cursor is inside a table */}
          {!isReadOnlyModuleSubtopics && viewMode !== "raw" && inTable && editor && (
            <div
              style={{
                padding: "4px 16px",
                backgroundColor: "#1d1822",
                borderBottom: "1px solid #352541",
                display: "flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
                fontSize: 11.5,
              }}
            >
              <span style={{ color: "#b48ead", fontWeight: 600, marginRight: 4 }}>Table:</span>
              <button type="button" className="icon-hover-box" onClick={() => editor.chain().focus().addRowAfter().run()} style={tblBtnStyle}>
                <Rows size={12} /> +Row
              </button>
              <button type="button" className="icon-hover-box" onClick={() => editor.chain().focus().deleteRow().run()} style={tblBtnStyle}>
                -Row
              </button>
              <button type="button" className="icon-hover-box" onClick={() => editor.chain().focus().addColumnAfter().run()} style={tblBtnStyle}>
                <Columns size={12} /> +Col
              </button>
              <button type="button" className="icon-hover-box" onClick={() => editor.chain().focus().deleteColumn().run()} style={tblBtnStyle}>
                -Col
              </button>
              <button type="button" className="icon-hover-box" onClick={() => editor.chain().focus().toggleHeaderRow().run()} style={tblBtnStyle}>
                Header Row
              </button>
              <button
                type="button"
                className="icon-hover-box"
                title="Align Left"
                onClick={() => editor.chain().focus().setCellAttribute("textAlign", "left").run()}
                style={tblBtnStyle}
              >
                <AlignLeft size={12} />
              </button>
              <button
                type="button"
                className="icon-hover-box"
                title="Align Center"
                onClick={() => editor.chain().focus().setCellAttribute("textAlign", "center").run()}
                style={tblBtnStyle}
              >
                <AlignCenter size={12} />
              </button>
              <button
                type="button"
                className="icon-hover-box"
                title="Align Right"
                onClick={() => editor.chain().focus().setCellAttribute("textAlign", "right").run()}
                style={tblBtnStyle}
              >
                <AlignRight size={12} />
              </button>
              <button
                type="button"
                className="icon-hover-box icon-hover-box--danger"
                onClick={() => editor.chain().focus().deleteTable().run()}
                style={{ ...tblBtnStyle, color: "#bf616a" }}
              >
                <Trash2 size={12} /> Delete Table
              </button>
            </div>
          )}

          {/* Find & Replace Bar */}
          {showFind && !isReadOnlyModuleSubtopics && (
            <div
              style={{
                padding: "6px 16px",
                backgroundColor: "#1a1a1a",
                borderBottom: "1px solid #2b2b2b",
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <input
                id="note-find-input"
                placeholder="Find in note..."
                value={findText}
                onChange={(e) => setFindText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") findNextInEditor();
                  if (e.key === "Escape") setShowFind(false);
                }}
                style={findInputStyle}
              />
              <button type="button" className="icon-hover-box" onClick={findNextInEditor} style={tblBtnStyle}>
                Next
              </button>
              <input
                placeholder="Replace with..."
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                style={findInputStyle}
              />
              <button type="button" className="icon-hover-box" onClick={replaceCurrentInEditor} style={tblBtnStyle}>
                Replace
              </button>
              <button type="button" className="icon-hover-box" onClick={replaceAllInEditor} style={tblBtnStyle}>
                All
              </button>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                className="icon-hover-btn"
                title="Close Find"
                aria-label="Close Find"
                onClick={() => setShowFind(false)}
                style={{ width: 24, height: 24, border: "none", background: "transparent", color: "#888888", cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" }}
              >
                <X size={15} />
              </button>
            </div>
          )}

          {/* In-Tab Review Changes Banner (preserves H1-H6 toolbar + Canvas / Raw / Split switcher) */}
          {reviewSession && reviewSession.items.length > 0 && (
            <div
              data-testid="review-changes-banner"
              style={{
                padding: "5px 14px",
                backgroundColor: "#17141C",
                borderBottom: "1px solid #30263D",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
                fontSize: 11.5,
                flexShrink: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    color: "#D8C2DE",
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                  }}
                >
                  <FileDiff size={13} color="#B48EAD" />
                  <span>Review Changes</span>
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
                  {reviewSession.items.map((it) => {
                    const isHere = it.topicId === activeTopicId && it.section === effectiveSection;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        className={`icon-hover-box${isHere ? " icon-hover-box--active" : ""}`}
                        onClick={() => onOpenReviewNote?.(it.topicId, it.section)}
                        title={`${it.notePath} (${it.section})`}
                        style={{
                          height: 22,
                          padding: "0 7px",
                          borderRadius: 4,
                          border: isHere ? "1px solid #6E4A84" : "1px solid #2D2634",
                          backgroundColor: isHere ? "#2D2036" : "#1C1921",
                          color: isHere ? "#F3ECFA" : "#C5BED0",
                          fontSize: 11,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          cursor: "pointer",
                        }}
                      >
                        <span style={{ fontWeight: isHere ? 600 : 500 }}>{it.noteTitle}</span>
                        <span style={{ fontSize: 10, color: "#9C92AA" }}>{it.section}</span>
                        <span style={{ fontSize: 10.5, color: "#88c070" }}>+{it.additions}</span>
                        <span style={{ fontSize: 10.5, color: "#e8929a" }}>-{it.deletions}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                {activePendingDiffItem && onAcceptProposal && onRejectProposal && (
                  <>
                    <button
                      type="button"
                      className="folium-ai-inline-accept"
                      onClick={() => onAcceptProposal(activePendingDiffItem.proposalId)}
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
                      Accept
                    </button>
                    <button
                      type="button"
                      className="icon-hover-box"
                      onClick={() => onRejectProposal(activePendingDiffItem.proposalId)}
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
                      Reject
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="icon-hover-btn"
                  title="Close Review Changes"
                  aria-label="Close Review Changes"
                  onClick={() => onCloseReviewTab?.()}
                  style={{
                    width: 24,
                    height: 22,
                    border: "none",
                    borderRadius: 4,
                    background: "transparent",
                    color: "#9E98A8",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}

          {/* Editor / Split Area: Canvas Preview (Left) + Raw Markdown (Right) */}
          <div
            ref={splitContainerRef}
            style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "row", overflow: "hidden" }}
          >
            {/* Left/Full Pane: Scrollable Document Canvas */}
            <div
              style={{
                width: viewMode === "split" ? `${Math.round(splitRatio * 1000) / 10}%` : undefined,
                flex: viewMode === "split" ? undefined : 1,
                flexShrink: viewMode === "split" ? 0 : undefined,
                minWidth: 0,
                minHeight: 0,
                display: viewMode === "raw" ? "none" : "flex",
                flexDirection: "column",
                borderRight: viewMode === "split" ? "1px solid #222222" : "none",
                overflow: "hidden",
              }}
            >
              {viewMode === "split" && (
                <div
                  style={{
                    height: 28,
                    padding: "0 14px",
                    backgroundColor: "#171717",
                    borderBottom: "1px solid #242424",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexShrink: 0,
                    fontSize: 10.5,
                  }}
                >
                  <span style={{ color: "#B48EAD", fontWeight: 700, letterSpacing: 0.6 }}>
                    CANVAS PREVIEW
                  </span>
                  <span style={{ color: "#666666" }}>
                    {isReadOnlyModuleSubtopics ? "Read-only" : "Synchronized"}
                  </span>
                </div>
              )}
              <div
                ref={canvasScrollRef}
                data-folium-canvas-scroll="true"
                onScroll={handleCanvasScroll}
                onMouseDownCapture={isReadOnlyModuleSubtopics ? undefined : handleCanvasEmptySpaceMouseDown}
                onContextMenu={openCanvasContextMenu}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 0,
                  overflowY: "auto",
                  overflowX: "hidden",
                  contain: "strict",
                  padding: viewMode === "split" ? "12px 24px 24px 28px" : "12px 36px 24px 36px",
                }}
              >
                <div style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}>
                  {/* Topic Title */}
                  <div style={{ marginTop: 10, marginBottom: 8 }}>
                    <h1
                      style={{
                        margin: 0,
                        fontSize: 28,
                        fontWeight: 700,
                        color: "#ffffff",
                      }}
                    >
                      {activeTopic.name}
                    </h1>
                  </div>

                  {isReadOnlyModuleSubtopics ? (
                    <ModuleSubtopicsView
                      rootTopic={activeTopic}
                      topicsById={topicsById}
                      onSelectTopic={onSelectTopic}
                    />
                  ) : (
                    <div
                      className={
                        [
                          section === "QUESTIONS" ? "folium-questions-host" : "",
                          viewMode === "split" ? "folium-editor--split" : "",
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                      data-quiz-mode={section === "QUESTIONS" && quizMode ? "true" : "false"}
                      style={{ display: isContentReady ? "block" : "none" }}
                    >
                      <EditorContent editor={editor} />
                    </div>
                  )}
                </div>
              </div>
            </div>

            {viewMode === "split" && (
              <SidebarResizer
                onDragStart={handleSplitDragStart}
                onDragMove={handleSplitDragMove}
                onDragEnd={handleSplitDragEnd}
                title="Drag to resize Canvas / Markdown split"
              />
            )}

            {/* Right/Full Pane: Raw Markdown Editor */}
            {viewMode !== "canvas" && (
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: "100%",
                  display: "flex",
                  flexDirection: "column",
                  backgroundColor: "#141414",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: 28,
                    padding: "0 12px",
                    backgroundColor: "#171717",
                    borderBottom: "1px solid #242424",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexShrink: 0,
                    fontSize: 10.5,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, whiteSpace: "nowrap" }}>
                    <span style={{ color: "#B48EAD", fontWeight: 700, letterSpacing: 0.6 }}>
                      {showRawDiffView ? "RAW MARKDOWN DIFF" : "RAW MARKDOWN"}
                    </span>
                    <span style={{ color: "#666666" }}>
                      {showRawDiffView
                        ? "Unified +/-"
                        : isReadOnlyModuleSubtopics
                          ? "Read-only (Auto-generated)"
                          : isLocked
                            ? "Read-only (Locked)"
                            : "Live 2-way sync"}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, whiteSpace: "nowrap" }}>
                    {showRawDiffView && rawDiffSource ? (
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 10.5, fontWeight: 600 }}>
                        <span style={{ color: "#88c070" }}>+{rawDiffSource.additions}</span>
                        <span style={{ color: "#e8929a" }}>-{rawDiffSource.deletions}</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="icon-hover-btn"
                        title="Copy Raw Markdown"
                        onClick={() => navigator.clipboard.writeText(displayedRawMarkdown).catch(() => {})}
                        style={{
                          height: 20,
                          padding: "0 7px",
                          borderRadius: 4,
                          border: "1px solid #2c2c2c",
                          background: "#1f1f1f",
                          color: "#cccccc",
                          fontSize: 10.5,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          cursor: "pointer",
                        }}
                      >
                        <Copy size={11} /> Copy
                      </button>
                    )}
                  </div>
                </div>

                {showRawDiffView && rawDiffSource ? (
                  <div
                    ref={rawDiffPaneRef}
                    data-testid="raw-markdown-diff-pane"
                    onScroll={handleRawDiffScroll}
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflowY: "auto",
                      backgroundColor: "#141414",
                      paddingBottom: viewMode === "split" ? 120 : 24,
                    }}
                  >
                    <RawMarkdownDiffBody
                      item={rawDiffSource}
                      sideBySide={false}
                      fullDocument
                    />
                  </div>
                ) : (
                <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden", backgroundColor: "#141414", position: "relative" }}>
                  <div
                    ref={rawGutterRef}
                    aria-hidden="true"
                    style={{
                      width: 44,
                      flexShrink: 0,
                      overflow: "hidden",
                      backgroundColor: "#141414",
                      borderRight: "1px solid #202020",
                      paddingTop: 16,
                      paddingBottom: viewMode === "split" ? 120 : 24,
                      textAlign: "right",
                      fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
                      fontSize: 12,
                      lineHeight: `${RAW_LINE_HEIGHT}px`,
                      color: "#525252",
                      userSelect: "none",
                    }}
                  >
                    {rawLines.map((_, idx) => (
                      <div
                        key={idx}
                        style={{
                          height: gutterHeights[idx] ?? RAW_LINE_HEIGHT,
                          paddingRight: 10,
                          boxSizing: "border-box",
                        }}
                      >
                        {idx + 1}
                      </div>
                    ))}
                  </div>

                  <div style={{ flex: 1, minWidth: 0, height: "100%", position: "relative", overflow: "hidden", backgroundColor: "#141414" }}>
                    <div
                      ref={rawMirrorRef}
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: rawWordWrap ? "100%" : "max-content",
                        minWidth: "100%",
                        visibility: "hidden",
                        pointerEvents: "none",
                        zIndex: -1,
                        padding: viewMode === "split" ? "16px 18px 120px 12px" : "16px 18px 24px 12px",
                        fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
                        fontSize: 13,
                        fontWeight: 400,
                        lineHeight: `${RAW_LINE_HEIGHT}px`,
                        fontVariantLigatures: "none",
                        tabSize: 2,
                        whiteSpace: rawWordWrap ? "pre-wrap" : "pre",
                        overflowWrap: rawWordWrap ? "break-word" : "normal",
                        boxSizing: "border-box",
                      }}
                    >
                      {rawLines.map((ln, idx) => (
                        <div key={idx}>{ln || "\u200b"}</div>
                      ))}
                    </div>

                    <div
                      ref={rawHighlightRef}
                      aria-hidden="true"
                      className="folium-raw-highlight"
                    >
                      <div
                        ref={rawHighlightInnerRef}
                        data-wrap={rawWordWrap ? "true" : "false"}
                        style={{
                          width: rawWordWrap ? "100%" : "max-content",
                          minWidth: "100%",
                          padding: viewMode === "split" ? "16px 18px 120px 12px" : "16px 18px 24px 12px",
                          fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
                          fontSize: 13,
                          fontWeight: 400,
                          lineHeight: `${RAW_LINE_HEIGHT}px`,
                          fontVariantLigatures: "none",
                          tabSize: 2,
                          whiteSpace: rawWordWrap ? "pre-wrap" : "pre",
                          overflowWrap: rawWordWrap ? "break-word" : "normal",
                          boxSizing: "border-box",
                        }}
                      >
                        {highlightedLines.map((line, idx) => (
                          <div
                            key={idx}
                            className={
                              line.blockKind === "fence"
                                ? "folium-raw-line--fence"
                                : line.blockKind === "math"
                                  ? "folium-raw-line--math"
                                  : undefined
                            }
                          >
                            {line.spans.length === 0
                              ? "\u200b"
                              : line.spans.map((span, sIdx) => (
                                  <span key={sIdx} className={`folium-md-${span.role}`}>
                                    {span.text}
                                  </span>
                                ))}
                          </div>
                        ))}
                      </div>
                    </div>

                    <textarea
                      ref={rawTextareaRef}
                      className="folium-raw-textarea"
                      value={displayedRawMarkdown}
                      readOnly={isLocked || isReadOnlyModuleSubtopics}
                      spellCheck={false}
                      aria-label="Raw Markdown Editor"
                      onChange={(e) => handleRawMarkdownChange(e.target.value)}
                      onScroll={handleRawScroll}
                      onKeyDown={(e) => {
                        if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "z") {
                          e.preventDefault();
                          setRawWordWrap((v) => !v);
                          return;
                        }
                        if (e.key === "Tab" && !isLocked && !isReadOnlyModuleSubtopics) {
                          e.preventDefault();
                          const ta = e.currentTarget;
                          const start = ta.selectionStart;
                          const end = ta.selectionEnd;
                          const next = rawMarkdown.slice(0, start) + "  " + rawMarkdown.slice(end);
                          handleRawMarkdownChange(next);
                          window.requestAnimationFrame(() => {
                            ta.selectionStart = start + 2;
                            ta.selectionEnd = start + 2;
                          });
                        }
                      }}
                      placeholder="Write Markdown & LaTeX ($...$ / $$...$$)..."
                      style={{
                        position: "relative",
                        zIndex: 1,
                        width: "100%",
                        height: "100%",
                        border: "none",
                        outline: "none",
                        resize: "none",
                        padding: viewMode === "split" ? "16px 18px 120px 12px" : "16px 18px 24px 12px",
                        fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
                        fontSize: 13,
                        fontWeight: 400,
                        lineHeight: `${RAW_LINE_HEIGHT}px`,
                        fontVariantLigatures: "none",
                        tabSize: 2,
                        whiteSpace: rawWordWrap ? "pre-wrap" : "pre",
                        overflowWrap: rawWordWrap ? "break-word" : "normal",
                        overflowX: rawWordWrap ? "hidden" : "auto",
                        overflowY: "auto",
                        boxSizing: "border-box",
                      }}
                    />
                  </div>
                </div>
                )}
              </div>
            )}
          </div>

          {/* Bottom Status Row (matching original editor.py) */}
          <div
            style={{
              height: 24,
              padding: "0 40px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              color: "#666666",
              fontSize: 11,
              flexShrink: 0,
            }}
          >
            <span>
              {isActiveModule
                ? `MODULE · ${moduleSection === "SUBTOPICS" ? "SUBTOPICS (Read-only)" : "OVERVIEW"}`
                : supportsStudyCopy
                  ? `${section} · ${activeCopyMode === "study" ? "Study Copy" : "Master"}`
                  : section}
            </span>
            <span>
              {isReadOnlyModuleSubtopics ? "Automatic tree view" : `${wordCount} words · ${saveStatus}`}
            </span>
          </div>
            </div>
          </div>
        </>
      )}
      </div>

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxMenu.items}
          onClose={() => setCtxMenu(null)}
        />
      )}

      {lightboxImage && (
        <div
          className="folium-lightbox-backdrop"
          onClick={() => setLightboxImage(null)}
          role="dialog"
          aria-modal="true"
        >
          <button
            type="button"
            className="folium-lightbox-close"
            title="Close (Esc)"
            aria-label="Close full image preview"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxImage(null);
            }}
          >
            <X size={16} />
          </button>
          <img
            src={lightboxImage.src}
            alt={lightboxImage.alt}
            className="folium-lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
          {lightboxImage.alt && lightboxImage.alt !== "image" && (
            <div className="folium-lightbox-caption" onClick={(e) => e.stopPropagation()}>
              {lightboxImage.alt}
            </div>
          )}
        </div>
      )}

    </div>
  );
});

const ToolBtn: React.FC<{
  title: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ title, active, onClick, children }) => (
  <button
    className={`icon-hover-btn ${active ? "icon-hover-btn--active" : ""}`}
    title={title}
    onClick={onClick}
    style={{
      minWidth: 26,
      height: 26,
      padding: "0 5px",
      borderRadius: 5,
      border: "none",
      backgroundColor: active ? "#2d2036" : "transparent",
      color: active ? "#b48ead" : "#bbbbbb",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      cursor: "pointer",
    }}
  >
    {children}
  </button>
);

const Divider = () => (
  <div style={{ width: 1, height: 16, backgroundColor: "#2f2f2f", margin: "0 4px" }} />
);

const MenuBtn: React.FC<{ icon: React.ReactNode; label: string; onClick: () => void }> = ({
  icon,
  label,
  onClick,
}) => (
  <button
    type="button"
    className="icon-hover-btn"
    onClick={onClick}
    style={{
      width: "100%",
      display: "flex",
      alignItems: "center",
      gap: 8,
      padding: "6px 10px",
      border: "none",
      borderRadius: 4,
      background: "transparent",
      color: "#dddddd",
      fontSize: 12,
      cursor: "pointer",
      textAlign: "left",
    }}
  >
    {icon}
    <span>{label}</span>
  </button>
);

const tblBtnStyle: React.CSSProperties = {
  border: "none",
  backgroundColor: "#2a2430",
  color: "#e0e0e0",
  borderRadius: 4,
  padding: "3px 8px",
  fontSize: 11.5,
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  cursor: "pointer",
};

const findInputStyle: React.CSSProperties = {
  backgroundColor: "#252525",
  border: "1px solid #3a3a3a",
  borderRadius: 5,
  padding: "4px 8px",
  color: "#ffffff",
  fontSize: 12,
  width: 170,
};

const exportMenuItemStyle: React.CSSProperties = {
  width: "100%",
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "8px 10px",
  borderRadius: 6,
  border: "none",
  backgroundColor: "transparent",
  cursor: "pointer",
  textAlign: "left",
  transition: "background-color 120ms ease",
};
