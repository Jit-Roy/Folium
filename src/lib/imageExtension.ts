import { Node as TiptapNode, mergeAttributes } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { NodeSelection, Plugin } from "@tiptap/pm/state";

type ResizeMode = "right" | "bottom" | "corner";

function parsePxAttr(el: HTMLElement, attrName: "width" | "height"): number | null {
  const raw = el.getAttribute(attrName);
  if (raw) {
    const parsed = parseInt(raw, 10);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  const styleVal = el.style?.[attrName];
  if (styleVal && styleVal.endsWith("px")) {
    const parsed = parseInt(styleVal, 10);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export const ImageRow = TiptapNode.create({
  name: "imageRow",
  group: "block",
  content: "image+",
  isolating: true,

  addAttributes() {
    return {
      fit: {
        default: "cover",
        parseHTML: (el) => (el.getAttribute("data-fit") === "contain" ? "contain" : "cover"),
        renderHTML: (attrs) => ({
          "data-fit": attrs.fit === "contain" ? "contain" : "cover",
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-folium-image-row="true"]' }];
  },

  renderHTML({ HTMLAttributes, node }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-folium-image-row": "true",
        "data-count": String(node.childCount),
        "data-fit": node.attrs.fit === "contain" ? "contain" : "cover",
        class: "folium-image-row",
      }),
      0,
    ];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;

      const dom = document.createElement("div");
      dom.className = "folium-image-row-wrap";

      const toolbar = document.createElement("div");
      toolbar.className = "folium-image-row-toolbar";
      toolbar.contentEditable = "false";

      const fitBtn = document.createElement("button");
      fitBtn.type = "button";
      fitBtn.className = "folium-image-row-btn";
      fitBtn.title = "Switch between cropped collage and full uncropped fit";

      const unstackBtn = document.createElement("button");
      unstackBtn.type = "button";
      unstackBtn.className = "folium-image-row-btn";
      unstackBtn.title = "Split gallery into separate single images";
      unstackBtn.textContent = "Unstack";

      const stopMouse = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
      };
      fitBtn.addEventListener("mousedown", stopMouse);
      unstackBtn.addEventListener("mousedown", stopMouse);

      fitBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.isEditable || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        const nextFit = currentNode.attrs.fit === "contain" ? "cover" : "contain";
        editor
          .chain()
          .focus()
          .command(({ tr }) => {
            tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, fit: nextFit });
            return true;
          })
          .run();
      });

      unstackBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.isEditable || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        editor
          .chain()
          .focus()
          .command(({ tr, state }) => {
            const rowNode = state.doc.nodeAt(pos);
            if (!rowNode || rowNode.type.name !== "imageRow") return false;
            const children: any[] = [];
            rowNode.forEach((child) => children.push(child));
            if (children.length === 0) return false;
            tr.replaceWith(pos, pos + rowNode.nodeSize, children);
            return true;
          })
          .run();
      });

      toolbar.appendChild(fitBtn);
      toolbar.appendChild(unstackBtn);

      const contentDOM = document.createElement("div");
      contentDOM.className = "folium-image-row";
      contentDOM.setAttribute("data-folium-image-row", "true");

      const sync = (n: typeof node) => {
        const count = String(n.childCount);
        const fit = n.attrs.fit === "contain" ? "contain" : "cover";
        dom.setAttribute("data-count", count);
        dom.setAttribute("data-fit", fit);
        contentDOM.setAttribute("data-count", count);
        contentDOM.setAttribute("data-fit", fit);
        fitBtn.textContent = fit === "contain" ? "Fit: Full" : "Fit: Crop";
        toolbar.style.display = editor.isEditable && n.childCount >= 2 ? "" : "none";
      };

      sync(currentNode);
      dom.appendChild(toolbar);
      dom.appendChild(contentDOM);

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type.name !== currentNode.type.name) return false;
          currentNode = updatedNode;
          sync(updatedNode);
          return true;
        },
        stopEvent(event) {
          const t = event.target as Node | null;
          return Boolean(t && toolbar.contains(t));
        },
      };
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const singles: { from: number; to: number; child: any }[] = [];
          newState.doc.descendants((node, pos) => {
            if (node.type.name === "imageRow") {
              if (node.childCount === 1 && node.firstChild) {
                singles.push({ from: pos, to: pos + node.nodeSize, child: node.firstChild });
              }
              return false;
            }
            return true;
          });
          if (singles.length === 0) return null;
          const tr = newState.tr;
          for (let i = singles.length - 1; i >= 0; i--) {
            const s = singles[i];
            tr.replaceWith(s.from, s.to, s.child);
          }
          return tr;
        },
      }),
    ];
  },
});

export const FoliumImage = Image.extend({
  inline: false,
  group: "block",
  selectable: true,
  draggable: false,

  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (el) => {
          const domEl = el as HTMLElement;
          const src = domEl.getAttribute("src")?.trim() ?? "";
          const lp = domEl.getAttribute("data-local-path")?.trim() ?? "";
          const fa = domEl.getAttribute("data-folium-asset")?.trim() ?? "";
          if (!src && !lp && !fa) return false;
          return {};
        },
      },
    ];
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => parsePxAttr(el, "width"),
        renderHTML: (attrs) => {
          const w = attrs.width;
          const h = attrs.height;
          if (!w && !h) return {};
          const parts: string[] = [];
          if (w) parts.push(`width: ${w}px`);
          else parts.push("width: auto");
          if (h) parts.push(`height: ${h}px`);
          else parts.push("height: auto");
          const out: Record<string, string> = { style: `${parts.join("; ")};` };
          if (w) out.width = String(w);
          return out;
        },
      },
      height: {
        default: null,
        parseHTML: (el) => parsePxAttr(el, "height"),
        renderHTML: (attrs) => (attrs.height ? { height: String(attrs.height) } : {}),
      },
      "data-local-path": {
        default: null,
        parseHTML: (el) => el.getAttribute("data-local-path"),
        renderHTML: (attrs) =>
          attrs["data-local-path"] ? { "data-local-path": attrs["data-local-path"] } : {},
      },
      "data-folium-asset": {
        default: null,
        parseHTML: (el) => el.getAttribute("data-folium-asset"),
        renderHTML: (attrs) =>
          attrs["data-folium-asset"] ? { "data-folium-asset": attrs["data-folium-asset"] } : {},
      },
    };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      let isResizing = false;

      const dom = document.createElement("div");
      dom.className = "folium-img-wrap";
      dom.contentEditable = "false";

      const img = document.createElement("img");
      img.draggable = false;

      const brokenFallback = document.createElement("div");
      brokenFallback.className = "folium-img-broken-badge";
      brokenFallback.style.display = "none";

      const updateBrokenState = (broken: boolean) => {
        dom.classList.toggle("is-broken", broken);
        brokenFallback.style.display = broken ? "flex" : "none";
        if (broken) {
          const src = currentNode.attrs.src || "";
          const alt = currentNode.attrs.alt || "Image unavailable";
          brokenFallback.textContent = "";
          const label = document.createElement("span");
          label.className = "folium-img-broken-text";
          label.textContent = alt;
          brokenFallback.appendChild(label);
          if (/^https?:\/\//i.test(src)) {
            const hint = document.createElement("span");
            hint.className = "folium-img-broken-sub";
            hint.textContent = "Remote image failed to load";
            brokenFallback.appendChild(hint);
          }
        }
      };

      img.addEventListener("load", () => updateBrokenState(false));
      img.addEventListener("error", () => updateBrokenState(true));

      const syncAttrs = (n: typeof node) => {
        if (n.attrs.src && img.getAttribute("src") !== n.attrs.src) {
          updateBrokenState(false);
          img.setAttribute("src", n.attrs.src);
        }
        img.setAttribute("alt", n.attrs.alt ?? "image");
        if (n.attrs.title) img.setAttribute("title", n.attrs.title);
        else img.removeAttribute("title");

        if (n.attrs["data-local-path"]) {
          img.setAttribute("data-local-path", n.attrs["data-local-path"]);
          dom.setAttribute("data-local-path", n.attrs["data-local-path"]);
        } else {
          img.removeAttribute("data-local-path");
          dom.removeAttribute("data-local-path");
        }

        if (n.attrs["data-folium-asset"]) {
          img.setAttribute("data-folium-asset", n.attrs["data-folium-asset"]);
        } else {
          img.removeAttribute("data-folium-asset");
        }

        img.style.width = n.attrs.width ? `${n.attrs.width}px` : "";
        img.style.height = n.attrs.height ? `${n.attrs.height}px` : n.attrs.width ? "auto" : "";
      };

      syncAttrs(currentNode);
      dom.appendChild(img);
      dom.appendChild(brokenFallback);

      // Top-right close (X) button visible on hover or selection
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "folium-img-close-btn";
      closeBtn.title = "Delete Image";
      closeBtn.setAttribute("aria-label", "Delete Image");
      closeBtn.innerHTML =
        '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

      closeBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      closeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.isEditable || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos === "number") {
          editor
            .chain()
            .focus()
            .command(({ tr, state }) => {
              const $p = state.doc.resolve(pos);
              if ($p.parent.type.name === "imageRow") {
                if ($p.parent.childCount <= 1) {
                  tr.delete($p.before(), $p.after());
                } else if ($p.parent.childCount === 2) {
                  const row = $p.parent;
                  const rowFrom = $p.before();
                  const rowTo = $p.after();
                  let survivor: typeof currentNode | null = null;
                  let offset = $p.start();
                  for (let i = 0; i < row.childCount; i++) {
                    const ch = row.child(i);
                    if (offset !== pos) {
                      survivor = ch;
                      break;
                    }
                    offset += ch.nodeSize;
                  }
                  if (survivor) {
                    tr.replaceWith(rowFrom, rowTo, survivor);
                  } else {
                    tr.delete(pos, pos + currentNode.nodeSize);
                  }
                } else {
                  tr.delete(pos, pos + currentNode.nodeSize);
                }
              } else if ($p.parent.type.name === "columnCell") {
                const pType = state.schema.nodes.paragraph;
                if (pType) {
                  tr.replaceWith(pos, pos + currentNode.nodeSize, pType.create());
                } else {
                  tr.delete(pos, pos + currentNode.nodeSize);
                }
              } else {
                tr.delete(pos, pos + currentNode.nodeSize);
              }
              return true;
            })
            .run();
        }
      });

      const createResizeHandle = (mode: ResizeMode, className: string, title: string) => {
        const handle = document.createElement("span");
        handle.className = `folium-img-resize-handle ${className}`;
        handle.title = title;

        handle.addEventListener("mousedown", (e) => {
          if (e.button !== 0 || !editor.isEditable || typeof getPos !== "function") return;
          e.preventDefault();
          e.stopPropagation();

          const pos = getPos();
          if (typeof pos !== "number") return;

          editor.commands.command(({ tr, dispatch }) => {
            if (dispatch) {
              tr.setSelection(NodeSelection.create(tr.doc, pos));
            }
            return true;
          });

          isResizing = true;
          dom.classList.add("is-resizing");

          const rect = img.getBoundingClientRect();
          const startX = e.clientX;
          const startY = e.clientY;
          const startW = Math.max(40, Math.round(rect.width));
          const startH = Math.max(40, Math.round(rect.height));
          const aspect = startW > 0 ? startH / startW : 1;
          const containerEl =
            dom.parentElement?.classList.contains("folium-image-row")
              ? dom.parentElement.parentElement
              : dom.parentElement;
          const parentW = containerEl?.clientWidth || 1200;
          const maxW = Math.max(80, parentW - 12);
          const maxH = 1600;

          let curW = startW;
          let curH = startH;

          const onMove = (mv: MouseEvent) => {
            const dx = mv.clientX - startX;
            const dy = mv.clientY - startY;
            if (mode === "right") {
              curW = Math.max(40, Math.min(maxW, Math.round(startW + dx)));
              curH = startH;
            } else if (mode === "bottom") {
              curW = startW;
              curH = Math.max(40, Math.min(maxH, Math.round(startH + dy)));
            } else {
              const delta = Math.abs(dx) >= Math.abs(dy) ? dx : Math.round(dy / (aspect || 1));
              curW = Math.max(40, Math.min(maxW, Math.round(startW + delta)));
              curH = Math.max(40, Math.min(maxH, Math.round(curW * aspect)));
            }
            img.style.width = `${curW}px`;
            img.style.height = `${curH}px`;
          };

          const cleanup = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            window.removeEventListener("blur", onUp);
            isResizing = false;
            dom.classList.remove("is-resizing");
          };

          const onUp = () => {
            cleanup();
            const currentPos = typeof getPos === "function" ? getPos() : undefined;
            if (typeof currentPos !== "number") return;
            if (curW !== currentNode.attrs.width || curH !== currentNode.attrs.height) {
              editor
                .chain()
                .focus()
                .command(({ tr }) => {
                  tr.setNodeMarkup(currentPos, undefined, {
                    ...currentNode.attrs,
                    width: curW,
                    height: curH,
                  });
                  tr.setSelection(NodeSelection.create(tr.doc, currentPos));
                  return true;
                })
                .run();
            }
          };

          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
          window.addEventListener("blur", onUp);
        });

        return handle;
      };

      const rightHandle = createResizeHandle("right", "folium-img-resize-r", "Drag to resize width");
      const bottomHandle = createResizeHandle("bottom", "folium-img-resize-b", "Drag to resize height");
      const cornerHandle = createResizeHandle(
        "corner",
        "folium-img-resize-br",
        "Drag corner to scale",
      );

      // Left-click or right-click selects the image cleanly
      dom.addEventListener("mousedown", (e) => {
        const target = e.target as Node | null;
        if (
          target === closeBtn ||
          (target && closeBtn.contains(target)) ||
          target === rightHandle ||
          target === bottomHandle ||
          target === cornerHandle
        ) {
          return;
        }
        if (typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;

        if (e.button === 0 || e.button === 2) {
          if (e.button === 0) e.preventDefault();
          editor.commands.command(({ tr, dispatch }) => {
            if (dispatch) {
              tr.setSelection(NodeSelection.create(tr.doc, pos));
            }
            return true;
          });
          if (!editor.view.hasFocus()) {
            editor.view.focus();
          }
        }
      });

      dom.addEventListener("dblclick", (e) => {
        const target = e.target as Node | null;
        if (
          target === closeBtn ||
          (target && closeBtn.contains(target)) ||
          target === rightHandle ||
          target === bottomHandle ||
          target === cornerHandle
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        dom.dispatchEvent(
          new CustomEvent("folium-open-image-lightbox", {
            bubbles: true,
            detail: {
              src: img.getAttribute("src") || currentNode.attrs.src || "",
              alt: currentNode.attrs.alt || "image",
            },
          }),
        );
      });

      dom.appendChild(closeBtn);
      dom.appendChild(rightHandle);
      dom.appendChild(bottomHandle);
      dom.appendChild(cornerHandle);

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== currentNode.type.name) return false;
          currentNode = updatedNode;
          if (!isResizing) {
            syncAttrs(updatedNode);
          }
          return true;
        },
        selectNode() {
          dom.classList.add("ProseMirror-selectednode");
        },
        deselectNode() {
          dom.classList.remove("ProseMirror-selectednode");
        },
        stopEvent(event) {
          const t = event.target as Node | null;
          if (
            t &&
            (t === closeBtn ||
              closeBtn.contains(t) ||
              t === rightHandle ||
              t === bottomHandle ||
              t === cornerHandle ||
              isResizing)
          ) {
            return true;
          }
          return false;
        },
      };
    };
  },
});
