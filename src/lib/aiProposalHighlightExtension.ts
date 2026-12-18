import { Extension } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { parseMarkdownToFragmentWithSchema } from "./aiBlockEdit";
import { renderKatexToHtml } from "./katexExtension";

export interface HighlightRange {
  from: number;
  to: number;
}

export interface InlineReviewHunk {
  proposalId: string;
  insertPos: number;
  isEmptyReplace: boolean;
  removedRanges: HighlightRange[];
  replacementMarkdown: string;
  section: string;
  diffAddedCount: number;
  diffRemovedCount: number;
  summary: string;
  stale: boolean;
}

export interface AiInlineReviewCallbacks {
  onAccept?: (proposalId: string) => void;
  onReject?: (proposalId: string) => void;
}

export interface AppliedRemovedChunk {
  pos: number;
  markdown: string;
  section: string;
  key: string;
}

export interface AiHighlightMetaPayload {
  hunks: InlineReviewHunk[];
  callbacks?: AiInlineReviewCallbacks;
  appliedAddedRanges?: HighlightRange[];
  appliedRemovedChunks?: AppliedRemovedChunk[];
}

interface AiHighlightPluginState {
  decorations: DecorationSet;
  callbacks: AiInlineReviewCallbacks;
}

export const AI_PROPOSAL_HIGHLIGHT_KEY = new PluginKey<AiHighlightPluginState>(
  "foliumAiProposalHighlight",
);

function renderInlineMathInElement(container: HTMLElement): void {
  const mathEls = container.querySelectorAll<HTMLElement>("[data-tex]");
  mathEls.forEach((el) => {
    const tex = el.getAttribute("data-tex");
    if (!tex) return;
    const displayMode =
      el.hasAttribute("data-math-block") ||
      el.getAttribute("data-type") === "mathBlock" ||
      el.tagName === "DIV";
    try {
      el.innerHTML = renderKatexToHtml(tex, displayMode);
    } catch {
      el.textContent = tex;
    }
  });
}

function buildInlineReviewWidgetDom(view: EditorView, hunk: InlineReviewHunk): HTMLElement {
  const root = document.createElement("div");
  root.className = hunk.isEmptyReplace
    ? "folium-ai-inline-review folium-ai-inline-review--empty-replace folium-ai-pending-block"
    : "folium-ai-inline-review folium-ai-pending-block";
  root.setAttribute("contenteditable", "false");
  root.setAttribute("data-proposal-id", hunk.proposalId);
  root.setAttribute("data-ai-inline-review", "true");

  // Antigravity qor-style compact floating hunk action pill (no header box around document)
  const pill = document.createElement("div");
  pill.className = "folium-ai-inline-pill";

  if (hunk.stale) {
    const staleEl = document.createElement("span");
    staleEl.className = "folium-ai-inline-stale";
    staleEl.textContent = "Note changed";
    pill.appendChild(staleEl);
  }

  const acceptBtn = document.createElement("button");
  acceptBtn.type = "button";
  acceptBtn.className = "folium-ai-inline-btn folium-ai-inline-accept";
  acceptBtn.setAttribute("data-ai-inline-accept", hunk.proposalId);
  acceptBtn.disabled = hunk.stale;
  acceptBtn.title = hunk.summary || "Accept changes";
  acceptBtn.textContent = "Accept";
  acceptBtn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  acceptBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const st = AI_PROPOSAL_HIGHLIGHT_KEY.getState(view.state);
    st?.callbacks.onAccept?.(hunk.proposalId);
  });

  const rejectBtn = document.createElement("button");
  rejectBtn.type = "button";
  rejectBtn.className = "folium-ai-inline-btn folium-ai-inline-reject";
  rejectBtn.setAttribute("data-ai-inline-reject", hunk.proposalId);
  rejectBtn.title = "Reject changes";
  rejectBtn.textContent = "Reject";
  rejectBtn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  rejectBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const st = AI_PROPOSAL_HIGHLIGHT_KEY.getState(view.state);
    st?.callbacks.onReject?.(hunk.proposalId);
  });

  pill.appendChild(acceptBtn);
  pill.appendChild(rejectBtn);
  root.appendChild(pill);

  const body = document.createElement("div");
  body.className = "folium-ai-inline-body";
  if (hunk.replacementMarkdown.trim().length > 0) {
    try {
      const frag = parseMarkdownToFragmentWithSchema(
        view.state.schema,
        hunk.replacementMarkdown,
        hunk.section,
      );
      const domFrag = DOMSerializer.fromSchema(view.state.schema).serializeFragment(frag);
      body.appendChild(domFrag);
      renderInlineMathInElement(body);
    } catch {
      const pre = document.createElement("pre");
      pre.style.margin = "0";
      pre.style.whiteSpace = "pre-wrap";
      pre.textContent = hunk.replacementMarkdown;
      body.appendChild(pre);
    }
  } else {
    const removedOnly = document.createElement("div");
    removedOnly.className = "folium-ai-inline-empty-del";
    removedOnly.textContent = "(Marked blocks will be removed)";
    body.appendChild(removedOnly);
  }
  root.appendChild(body);
  return root;
}

function buildAppliedRemovedWidgetDom(view: EditorView, chunk: AppliedRemovedChunk): HTMLElement {
  const root = document.createElement("div");
  root.className = "folium-ai-applied-removed";
  root.setAttribute("contenteditable", "false");
  root.setAttribute("data-ai-applied-removed", "true");

  const badge = document.createElement("div");
  badge.className = "folium-ai-applied-removed-badge";
  badge.textContent = "Removed";
  root.appendChild(badge);

  const body = document.createElement("div");
  body.className = "folium-ai-applied-removed-body";
  try {
    const frag = parseMarkdownToFragmentWithSchema(view.state.schema, chunk.markdown, chunk.section);
    const domFrag = DOMSerializer.fromSchema(view.state.schema).serializeFragment(frag);
    body.appendChild(domFrag);
    renderInlineMathInElement(body);
  } catch {
    const pre = document.createElement("pre");
    pre.style.margin = "0";
    pre.style.whiteSpace = "pre-wrap";
    pre.textContent = chunk.markdown;
    body.appendChild(pre);
  }
  root.appendChild(body);
  return root;
}

export const AiProposalHighlight = Extension.create({
  name: "aiProposalHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<AiHighlightPluginState>({
        key: AI_PROPOSAL_HIGHLIGHT_KEY,
        state: {
          init: () => ({
            decorations: DecorationSet.empty,
            callbacks: {},
          }),
          apply(tr, prev) {
            const meta = tr.getMeta(AI_PROPOSAL_HIGHLIGHT_KEY) as
              | HighlightRange[]
              | AiHighlightMetaPayload
              | undefined;

            if (Array.isArray(meta)) {
              const decos: Decoration[] = [];
              for (const r of meta) {
                if (r.from >= 0 && r.to > r.from && r.to <= tr.doc.content.size) {
                  decos.push(
                    Decoration.node(r.from, r.to, {
                      class: "folium-ai-pending-block",
                    }),
                  );
                }
              }
              return {
                decorations: DecorationSet.create(tr.doc, decos),
                callbacks: prev.callbacks,
              };
            }

            if (meta && typeof meta === "object" && Array.isArray(meta.hunks)) {
              const decos: Decoration[] = [];
              const docSize = tr.doc.content.size;
              for (const hunk of meta.hunks) {
                for (const r of hunk.removedRanges) {
                  if (r.from >= 0 && r.to > r.from && r.to <= docSize) {
                    decos.push(
                      Decoration.node(r.from, r.to, {
                        class: "folium-ai-pending-block folium-ai-diff-removed-block",
                      }),
                    );
                  }
                }
                const safePos = Math.max(0, Math.min(hunk.insertPos, docSize));
                decos.push(
                  Decoration.widget(safePos, (view) => buildInlineReviewWidgetDom(view, hunk), {
                    side: 1,
                    key: `ai-hunk-${hunk.proposalId}-${hunk.stale ? "s" : "o"}-${hunk.diffAddedCount}`,
                    ignoreSelection: true,
                    stopEvent: () => true,
                  }),
                );
              }
              for (const r of meta.appliedAddedRanges ?? []) {
                if (r.from >= 0 && r.to > r.from && r.to <= docSize) {
                  decos.push(
                    Decoration.node(r.from, r.to, {
                      class: "folium-ai-pending-block",
                    }),
                  );
                }
              }
              for (const rc of meta.appliedRemovedChunks ?? []) {
                const safePos = Math.max(0, Math.min(rc.pos, docSize));
                decos.push(
                  Decoration.widget(safePos, (view) => buildAppliedRemovedWidgetDom(view, rc), {
                    side: -1,
                    key: rc.key,
                    ignoreSelection: true,
                    stopEvent: () => true,
                  }),
                );
              }
              return {
                decorations: DecorationSet.create(tr.doc, decos),
                callbacks: meta.callbacks ?? prev.callbacks,
              };
            }

            if (tr.docChanged) {
              return {
                decorations: prev.decorations.map(tr.mapping, tr.doc),
                callbacks: prev.callbacks,
              };
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            return this.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

export function setEditorAiHighlightRanges(
  editor: { state: any; view: { dispatch: (tr: any) => void } } | null | undefined,
  payload: HighlightRange[] | AiHighlightMetaPayload,
) {
  if (!editor) return;
  try {
    const tr = editor.state.tr.setMeta(AI_PROPOSAL_HIGHLIGHT_KEY, payload);
    editor.view.dispatch(tr);
  } catch {
    // Editor may be tearing down
  }
}
