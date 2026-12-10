import { Node, mergeAttributes } from "@tiptap/core";
import katex from "katex";
import { openDarkPrompt } from "./darkPrompt";

function normalizeKatexSource(rawTex: string): string {
  return (rawTex || "\\square")
    .replace(/\\\\([%#$&])/g, "\\$1")
    .replace(/\\(_\{)/g, "$1")
    .replace(/\\(\^\{)/g, "$1");
}

const KATEX_HTML_CACHE = new Map<string, string>();
const MAX_KATEX_CACHE = 1500;

export function renderKatexToHtml(rawTex: string, displayMode = false): string {
  const tex = normalizeKatexSource(rawTex);
  const cacheKey = `${displayMode ? "1" : "0"}:${tex}`;
  const cached = KATEX_HTML_CACHE.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  let html: string;
  try {
    html = katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: true,
    });
  } catch {
    html = rawTex
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }
  if (KATEX_HTML_CACHE.size >= MAX_KATEX_CACHE) {
    const firstKey = KATEX_HTML_CACHE.keys().next().value;
    if (firstKey !== undefined) KATEX_HTML_CACHE.delete(firstKey);
  }
  KATEX_HTML_CACHE.set(cacheKey, html);
  return html;
}

function renderKatexToElement(el: HTMLElement, rawTex: string, displayMode: boolean) {
  el.innerHTML = renderKatexToHtml(rawTex, displayMode);
}

export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      tex: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-tex") || el.textContent || "",
        renderHTML: (attrs) => ({ "data-tex": attrs.tex }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-math-inline="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-math-inline": "true",
        class: "math-inline",
      }),
    ];
  },

  renderText({ node }) {
    return `$${node.attrs.tex ?? ""}$`;
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("span");
      dom.className = "math-inline";
      dom.setAttribute("data-math-inline", "true");
      dom.setAttribute("data-tex", node.attrs.tex);
      dom.contentEditable = "false";
      dom.title = "Click to edit LaTeX";
      renderKatexToElement(dom, node.attrs.tex, false);

      dom.addEventListener("click", (e) => {
        if (!editor.isEditable) return;
        e.preventDefault();
        e.stopPropagation();
        const nextFn = (next: string) => {
          if (typeof getPos === "function") {
            const pos = getPos();
            if (typeof pos === "number") {
              editor
                .chain()
                .focus()
                .command(({ tr }) => {
                  tr.setNodeMarkup(pos, undefined, { tex: next });
                  return true;
                })
                .run();
            }
          }
        };
        openDarkPrompt("Edit Inline LaTeX", node.attrs.tex, false, nextFn);
      });

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== "mathInline") return false;
          if (dom.getAttribute("data-tex") !== updatedNode.attrs.tex) {
            dom.setAttribute("data-tex", updatedNode.attrs.tex);
            renderKatexToElement(dom, updatedNode.attrs.tex, false);
          }
          return true;
        },
      };
    };
  },
});

export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,

  addAttributes() {
    return {
      tex: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-tex") || el.textContent || "",
        renderHTML: (attrs) => ({ "data-tex": attrs.tex }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-math-block="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-math-block": "true",
        class: "math-block",
      }),
    ];
  },

  renderText({ node }) {
    return `\n$$\n${node.attrs.tex ?? ""}\n$$\n`;
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("div");
      dom.className = "math-block";
      dom.setAttribute("data-math-block", "true");
      dom.setAttribute("data-tex", node.attrs.tex);
      dom.contentEditable = "false";
      dom.title = "Click to edit display LaTeX";
      renderKatexToElement(dom, node.attrs.tex, true);

      dom.addEventListener("click", (e) => {
        if (!editor.isEditable) return;
        e.preventDefault();
        e.stopPropagation();
        openDarkPrompt(
          "Edit Display LaTeX",
          node.attrs.tex,
          true,
          (next) => {
            if (typeof getPos === "function") {
              const pos = getPos();
              if (typeof pos === "number") {
                editor
                  .chain()
                  .focus()
                  .command(({ tr }) => {
                    tr.setNodeMarkup(pos, undefined, { tex: next });
                    return true;
                  })
                  .run();
              }
            }
          },
        );
      });

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== "mathBlock") return false;
          if (dom.getAttribute("data-tex") !== updatedNode.attrs.tex) {
            dom.setAttribute("data-tex", updatedNode.attrs.tex);
            renderKatexToElement(dom, updatedNode.attrs.tex, true);
          }
          return true;
        },
      };
    };
  },
});
