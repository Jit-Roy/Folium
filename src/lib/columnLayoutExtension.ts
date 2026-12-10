import { Node, mergeAttributes } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";

export type ColumnMode = "choose" | "text" | "image";
export type ColumnLayoutPreset = "choose" | "img-text" | "text-img" | "text-text" | "img-img";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    columnLayout: {
      insertColumnLayout: (preset?: ColumnLayoutPreset) => ReturnType;
      addColumnInLayout: () => ReturnType;
      removeColumnInLayout: () => ReturnType;
      deleteColumnLayout: () => ReturnType;
      adjustColumnWeight: (delta: number) => ReturnType;
      setColumnMode: (mode: ColumnMode) => ReturnType;
    };
  }
}

function setSelectionAtCellStart(tr: any, cellStartPos: number) {
  const node = tr.doc.nodeAt(cellStartPos);
  if (node && node.type.name === "columnCell") {
    const first = node.firstChild;
    if (first && first.isAtom) {
      tr.setSelection(NodeSelection.create(tr.doc, cellStartPos + 1));
      return;
    }
    tr.setSelection(TextSelection.create(tr.doc, cellStartPos + 2));
    return;
  }
  tr.setSelection(TextSelection.create(tr.doc, cellStartPos));
}

export const ColumnCell = Node.create({
  name: "columnCell",
  // Text blocks listed first so empty/fallback creation never spawns a broken empty <img>
  content:
    "(paragraph | heading | bulletList | orderedList | taskList | blockquote | codeBlock | mathBlock | horizontalRule)+ | image",
  isolating: true,

  addAttributes() {
    return {
      weight: {
        default: 1,
        parseHTML: (el) => {
          const raw = el.getAttribute("data-weight");
          const n = raw ? parseFloat(raw) : NaN;
          return !Number.isNaN(n) && n > 0 ? n : 1;
        },
        renderHTML: (attrs) => {
          const w = typeof attrs.weight === "number" && attrs.weight > 0 ? attrs.weight : 1;
          return {
            "data-weight": String(w),
            style: `flex: ${w} 1 0%;`,
          };
        },
      },
      mode: {
        default: "text",
        parseHTML: (el) => {
          const m = el.getAttribute("data-mode");
          if (m === "choose" || m === "text" || m === "image") return m;
          return el.querySelector("img") ? "image" : "text";
        },
        renderHTML: (attrs) => ({
          "data-mode": attrs.mode || "text",
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-folium-column="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-folium-column": "true",
        class: "folium-col-cell",
      }),
      0,
    ];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;

      const dom = document.createElement("div");
      dom.className = "folium-col-cell";
      dom.setAttribute("data-folium-column", "true");

      const contentDOM = document.createElement("div");
      contentDOM.className = "folium-col-content";

      // 1. Two-button Chooser ("Text" vs "Image") shown when mode === "choose"
      const chooserOverlay = document.createElement("div");
      chooserOverlay.className = "folium-col-chooser";
      chooserOverlay.contentEditable = "false";

      const textChoiceBtn = document.createElement("button");
      textChoiceBtn.type = "button";
      textChoiceBtn.className = "folium-col-choice-btn";
      textChoiceBtn.title = "Text Column";
      textChoiceBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 6H3"/><path d="M21 12H8"/><path d="M21 18H8"/><path d="M3 12h.01"/></svg><span>Text</span>';

      const imgChoiceBtn = document.createElement("button");
      imgChoiceBtn.type = "button";
      imgChoiceBtn.className = "folium-col-choice-btn";
      imgChoiceBtn.title = "Choose Image Column";
      imgChoiceBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg><span>Image</span>';

      chooserOverlay.appendChild(textChoiceBtn);
      chooserOverlay.appendChild(imgChoiceBtn);

      // 2. Empty Image Column (+) Picker shown when mode === "image" and no image yet
      const imageAddOverlay = document.createElement("div");
      imageAddOverlay.className = "folium-col-img-empty";
      imageAddOverlay.contentEditable = "false";

      const plusBtn = document.createElement("button");
      plusBtn.type = "button";
      plusBtn.className = "folium-col-add-img-btn";
      plusBtn.title = "Select Image File";
      plusBtn.setAttribute("aria-label", "Select Image File");
      plusBtn.innerHTML =
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>';

      imageAddOverlay.appendChild(plusBtn);

      const syncCellState = (n: typeof node) => {
        const w = typeof n.attrs.weight === "number" && n.attrs.weight > 0 ? n.attrs.weight : 1;
        const hasImgChild = n.firstChild?.type.name === "image";
        const mode: ColumnMode = hasImgChild ? "image" : (n.attrs.mode as ColumnMode) || "text";
        const hasRealText =
          !hasImgChild &&
          (n.childCount > 1 || (n.firstChild?.content.size ?? 0) > 0);

        dom.setAttribute("data-weight", String(w));
        dom.setAttribute("data-mode", mode);
        dom.style.flex = `${w} 1 0%`;

        if (mode === "choose" && !hasRealText && !hasImgChild) {
          chooserOverlay.style.display = "flex";
          imageAddOverlay.style.display = "none";
          contentDOM.style.display = "none";
        } else if (mode === "image" && !hasImgChild) {
          chooserOverlay.style.display = "none";
          imageAddOverlay.style.display = "flex";
          contentDOM.style.display = "none";
        } else {
          chooserOverlay.style.display = "none";
          imageAddOverlay.style.display = "none";
          contentDOM.style.display = "block";
        }
      };

      const selectCellForContext = () => {
        if (typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        editor.commands.command(({ tr, dispatch }) => {
          if (dispatch) setSelectionAtCellStart(tr, pos);
          return true;
        });
      };

      textChoiceBtn.addEventListener("mousedown", (e) => {
        if (e.button === 2) {
          selectCellForContext();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
      });

      textChoiceBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.isEditable || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        editor
          .chain()
          .focus()
          .command(({ tr }) => {
            tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, mode: "text" });
            tr.setSelection(TextSelection.create(tr.doc, pos + 2));
            return true;
          })
          .run();
      });

      imgChoiceBtn.addEventListener("mousedown", (e) => {
        if (e.button === 2) {
          selectCellForContext();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
      });

      imgChoiceBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.isEditable || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        editor
          .chain()
          .focus()
          .command(({ tr }) => {
            tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, mode: "image" });
            return true;
          })
          .run();
      });

      plusBtn.addEventListener("mousedown", (e) => {
        if (e.button === 2) {
          selectCellForContext();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
      });

      plusBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.isEditable || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        dom.dispatchEvent(
          new CustomEvent("folium:pick-column-image", {
            bubbles: true,
            detail: { cellPos: pos },
          }),
        );
      });

      // Right-clicking overlay area selects the cell first so ContextMenu knows exact column mode
      dom.addEventListener("mousedown", (e) => {
        if (e.button === 2) {
          const mode = (dom.getAttribute("data-mode") as ColumnMode) || "text";
          const hasImg = currentNode.firstChild?.type.name === "image";
          if (!hasImg && (mode === "choose" || mode === "image")) {
            selectCellForContext();
          }
        }
      });

      syncCellState(currentNode);
      dom.appendChild(contentDOM);
      dom.appendChild(chooserOverlay);
      dom.appendChild(imageAddOverlay);

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type.name !== currentNode.type.name) return false;
          currentNode = updatedNode;
          syncCellState(updatedNode);
          return true;
        },
        stopEvent(event) {
          if (event.type === "contextmenu") return false;
          const t = event.target as globalThis.Node | null;
          if (t && (chooserOverlay.contains(t) || imageAddOverlay.contains(t))) {
            return true;
          }
          return false;
        },
      };
    };
  },
});

export const ColumnLayout = Node.create({
  name: "columnLayout",
  group: "block",
  content: "columnCell{2,6}",
  isolating: true,

  parseHTML() {
    return [{ tag: 'div[data-folium-columns="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-folium-columns": "true",
        class: "folium-col-layout",
      }),
      0,
    ];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;

      const dom = document.createElement("div");
      dom.className = "folium-col-wrap";

      const contentDOM = document.createElement("div");
      contentDOM.className = "folium-col-layout";
      contentDOM.setAttribute("data-folium-columns", "true");

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "folium-block-del-btn";
      delBtn.contentEditable = "false";
      delBtn.title = "Delete Column Layout";
      delBtn.setAttribute("aria-label", "Delete Column Layout");
      delBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';

      delBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      delBtn.addEventListener("click", (e) => {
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

      dom.appendChild(contentDOM);
      dom.appendChild(delBtn);

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type.name !== currentNode.type.name) return false;
          currentNode = updatedNode;
          return true;
        },
        stopEvent(event) {
          if (event.type === "contextmenu") return false;
          const t = event.target as globalThis.Node | null;
          return Boolean(t && (t === delBtn || delBtn.contains(t)));
        },
      };
    };
  },

  addCommands() {
    const findLayoutDepth = ($from: any, targetName: string): number => {
      for (let d = $from.depth; d >= 0; d--) {
        if ($from.node(d).type.name === targetName) return d;
      }
      return -1;
    };

    return {
      insertColumnLayout:
        (preset: ColumnLayoutPreset = "choose") =>
        ({ commands }) => {
          const modes: [ColumnMode, ColumnMode] =
            preset === "img-text"
              ? ["image", "text"]
              : preset === "text-img"
                ? ["text", "image"]
                : preset === "text-text"
                  ? ["text", "text"]
                  : preset === "img-img"
                    ? ["image", "image"]
                    : ["choose", "choose"];

          const cells = modes.map((mode) => ({
            type: "columnCell",
            attrs: { weight: 1, mode },
            content: [{ type: "paragraph" }],
          }));

          return commands.insertContent({
            type: this.name,
            content: cells,
          });
        },

      addColumnInLayout:
        () =>
        ({ state, tr, dispatch }) => {
          const depth = findLayoutDepth(state.selection.$from, this.name);
          if (depth < 0) return false;
          const layoutNode = state.selection.$from.node(depth);
          if (layoutNode.childCount >= 6) return false;
          const cellType = state.schema.nodes.columnCell;
          const pType = state.schema.nodes.paragraph;
          if (!cellType || !pType) return false;

          const insertPos = state.selection.$from.end(depth);
          const newCell = cellType.create({ weight: 1, mode: "choose" }, pType.create());
          if (dispatch) {
            tr.insert(insertPos, newCell);
            setSelectionAtCellStart(tr, insertPos);
          }
          return true;
        },

      removeColumnInLayout:
        () =>
        ({ state, tr, dispatch }) => {
          const layoutDepth = findLayoutDepth(state.selection.$from, this.name);
          const cellDepth = findLayoutDepth(state.selection.$from, "columnCell");
          if (layoutDepth < 0 || cellDepth < 0) return false;
          const layoutNode = state.selection.$from.node(layoutDepth);

          if (layoutNode.childCount <= 2) {
            const from = state.selection.$from.before(layoutDepth);
            const to = state.selection.$from.after(layoutDepth);
            const fragments: any[] = [];
            layoutNode.forEach((cell) => {
              cell.forEach((child) => {
                if (child.type.name === "image" || child.content.size > 0) {
                  fragments.push(child);
                }
              });
            });
            if (dispatch) {
              if (fragments.length > 0) {
                tr.replaceWith(from, to, fragments);
              } else {
                const pType = state.schema.nodes.paragraph;
                if (pType) tr.replaceWith(from, to, pType.create());
                else tr.delete(from, to);
              }
            }
            return true;
          }

          const cellFrom = state.selection.$from.before(cellDepth);
          const cellTo = state.selection.$from.after(cellDepth);
          if (dispatch) {
            tr.delete(cellFrom, cellTo);
          }
          return true;
        },

      deleteColumnLayout:
        () =>
        ({ state, tr, dispatch }) => {
          const depth = findLayoutDepth(state.selection.$from, this.name);
          if (depth < 0) return false;
          const from = state.selection.$from.before(depth);
          const to = state.selection.$from.after(depth);
          if (dispatch) {
            tr.delete(from, to);
          }
          return true;
        },

      adjustColumnWeight:
        (delta: number) =>
        ({ state, tr, dispatch }) => {
          const cellDepth = findLayoutDepth(state.selection.$from, "columnCell");
          if (cellDepth < 0) return false;
          const cellNode = state.selection.$from.node(cellDepth);
          const cellPos = state.selection.$from.before(cellDepth);
          const cur = typeof cellNode.attrs?.weight === "number" ? cellNode.attrs.weight : 1;
          const next = Math.max(0.5, Math.min(4, Math.round((cur + delta) * 4) / 4));
          if (next === cur) return false;
          if (dispatch) {
            tr.setNodeMarkup(cellPos, undefined, { ...cellNode.attrs, weight: next });
          }
          return true;
        },

      setColumnMode:
        (mode: ColumnMode) =>
        ({ state, tr, dispatch }) => {
          const cellDepth = findLayoutDepth(state.selection.$from, "columnCell");
          if (cellDepth < 0) return false;
          const cellNode = state.selection.$from.node(cellDepth);
          const cellPos = state.selection.$from.before(cellDepth);
          const cellStart = state.selection.$from.start(cellDepth);
          const cellEnd = state.selection.$from.end(cellDepth);
          const pType = state.schema.nodes.paragraph;
          if (!pType) return false;

          if (dispatch) {
            tr.setNodeMarkup(cellPos, undefined, { ...cellNode.attrs, mode });
            if (mode === "image" || mode === "choose") {
              tr.replaceWith(cellStart, cellEnd, pType.create());
            } else if (cellNode.firstChild?.type.name === "image") {
              tr.replaceWith(cellStart, cellEnd, pType.create());
            }
            setSelectionAtCellStart(tr, cellPos);
          }
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (
          this.editor.isActive("bulletList") ||
          this.editor.isActive("orderedList") ||
          this.editor.isActive("taskList")
        ) {
          return false;
        }
        const { $from } = this.editor.state.selection;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === "columnCell" && $from.node(d - 1)?.type.name === "columnLayout") {
            const layout = $from.node(d - 1);
            const idx = $from.index(d - 1);
            if (idx + 1 < layout.childCount) {
              const nextCellPos = $from.after(d);
              this.editor
                .chain()
                .focus()
                .command(({ tr }) => {
                  setSelectionAtCellStart(tr, nextCellPos);
                  return true;
                })
                .run();
              return true;
            }
          }
        }
        return false;
      },
      "Shift-Tab": () => {
        if (
          this.editor.isActive("bulletList") ||
          this.editor.isActive("orderedList") ||
          this.editor.isActive("taskList")
        ) {
          return false;
        }
        const { $from } = this.editor.state.selection;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === "columnCell" && $from.node(d - 1)?.type.name === "columnLayout") {
            const idx = $from.index(d - 1);
            if (idx > 0) {
              let offset = $from.start(d - 1);
              const layout = $from.node(d - 1);
              for (let k = 0; k < idx - 1; k++) {
                offset += layout.child(k).nodeSize;
              }
              const prevCellPos = offset;
              this.editor
                .chain()
                .focus()
                .command(({ tr }) => {
                  setSelectionAtCellStart(tr, prevCellPos);
                  return true;
                })
                .run();
              return true;
            }
          }
        }
        return false;
      },
    };
  },
});
