import Image from "@tiptap/extension-image";
import { NodeSelection } from "@tiptap/pm/state";

export const FoliumImage = Image.extend({
  inline: true,
  group: "inline",
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => {
          const wAttr = el.getAttribute("width");
          if (wAttr) {
            const parsed = parseInt(wAttr, 10);
            if (!Number.isNaN(parsed) && parsed > 0) return parsed;
          }
          const wStyle = el.style?.width;
          if (wStyle && wStyle.endsWith("px")) {
            const parsed = parseInt(wStyle, 10);
            if (!Number.isNaN(parsed) && parsed > 0) return parsed;
          }
          return null;
        },
        renderHTML: (attrs) => {
          if (!attrs.width) return {};
          return {
            width: String(attrs.width),
            style: `width: ${attrs.width}px; height: auto;`,
          };
        },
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

      const dom = document.createElement("span");
      dom.className = "folium-img-wrap";
      dom.contentEditable = "false";

      const img = document.createElement("img");
      img.draggable = false;

      const syncAttrs = (n: typeof node) => {
        if (n.attrs.src) img.setAttribute("src", n.attrs.src);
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

        if (n.attrs.width) {
          img.style.width = `${n.attrs.width}px`;
          img.style.height = "auto";
        } else {
          img.style.width = "";
          img.style.height = "";
        }
      };

      syncAttrs(currentNode);
      dom.appendChild(img);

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
            .command(({ tr }) => {
              tr.delete(pos, pos + currentNode.nodeSize);
              return true;
            })
            .run();
        }
      });

      // Corner resize handle (bottom-right)
      const resizeHandle = document.createElement("span");
      resizeHandle.className = "folium-img-resize-handle";
      resizeHandle.title = "Drag to resize image";

      resizeHandle.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || !editor.isEditable || typeof getPos !== "function") return;
        e.preventDefault();
        e.stopPropagation();

        const pos = getPos();
        if (typeof pos !== "number") return;

        // Ensure node is selected while resizing
        editor.commands.command(({ tr, dispatch }) => {
          if (dispatch) {
            tr.setSelection(NodeSelection.create(tr.doc, pos));
          }
          return true;
        });

        isResizing = true;
        dom.classList.add("is-resizing");

        const startX = e.clientX;
        const startWidth = img.getBoundingClientRect().width;
        const parentWidth = dom.parentElement?.clientWidth || 1200;
        const maxWidth = Math.max(80, parentWidth - 8);
        let latestWidth = Math.max(48, Math.min(maxWidth, Math.round(startWidth)));

        const onMove = (mv: MouseEvent) => {
          const delta = mv.clientX - startX;
          latestWidth = Math.max(48, Math.min(maxWidth, Math.round(startWidth + delta)));
          img.style.width = `${latestWidth}px`;
          img.style.height = "auto";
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
          if (latestWidth !== currentNode.attrs.width) {
            // Single atomic attribute commit -> reverts cleanly in one Ctrl+Z
            editor
              .chain()
              .focus()
              .command(({ tr }) => {
                tr.setNodeMarkup(currentPos, undefined, {
                  ...currentNode.attrs,
                  width: latestWidth,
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

      // Left-click or right-click selects the image cleanly so Delete / Copy / ContextMenu work anywhere
      dom.addEventListener("mousedown", (e) => {
        if (
          e.target === closeBtn ||
          closeBtn.contains(e.target as Node) ||
          e.target === resizeHandle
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

      dom.appendChild(closeBtn);
      dom.appendChild(resizeHandle);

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
            (t === closeBtn || closeBtn.contains(t) || t === resizeHandle || isResizing)
          ) {
            return true;
          }
          return false;
        },
      };
    };
  },
});
