import { Node, mergeAttributes, canInsertNode, isNodeSelection, nodeInputRule } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";

export const FoliumHorizontalRule = Node.create({
  name: "horizontalRule",
  group: "block",
  selectable: true,
  atom: true,

  addOptions() {
    return {
      HTMLAttributes: {},
    };
  },

  parseHTML() {
    return [{ tag: "hr" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["hr", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)];
  },

  addCommands() {
    return {
      setHorizontalRule:
        () =>
        ({ chain, state }) => {
          if (!canInsertNode(state, state.schema.nodes[this.name])) {
            return false;
          }

          const { selection } = state;
          const { $from: $originFrom, $to: $originTo } = selection;
          const currentChain = chain();

          if ($originFrom.parentOffset === 0) {
            currentChain.insertContentAt(
              {
                from: Math.max($originFrom.pos - 1, 0),
                to: $originTo.pos,
              },
              { type: this.name },
            );
          } else if (isNodeSelection(selection)) {
            currentChain.insertContentAt($originTo.pos, { type: this.name });
          } else {
            currentChain.insertContent({ type: this.name });
          }

          return currentChain
            .command(({ tr, dispatch }) => {
              if (dispatch) {
                const { $to } = tr.selection;
                const posAfter = $to.end();
                if ($to.nodeAfter) {
                  if ($to.nodeAfter.isTextblock) {
                    tr.setSelection(TextSelection.create(tr.doc, $to.pos + 1));
                  } else if ($to.nodeAfter.isBlock) {
                    tr.setSelection(NodeSelection.create(tr.doc, $to.pos));
                  } else {
                    tr.setSelection(TextSelection.create(tr.doc, $to.pos));
                  }
                } else {
                  const defaultNode = $to.parent.type.contentMatch.defaultType?.create();
                  if (defaultNode) {
                    tr.insert(posAfter, defaultNode);
                    tr.setSelection(TextSelection.create(tr.doc, posAfter + 1));
                  }
                }
                tr.scrollIntoView();
              }
              return true;
            })
            .run();
        },
    };
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: /^(?:---|—-|___\s|\*\*\*\s)$/,
        type: this.type,
      }),
    ];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("div");
      dom.className = "folium-hr-wrap";
      dom.contentEditable = "false";

      const hr = document.createElement("hr");
      dom.appendChild(hr);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "folium-hr-del-btn";
      delBtn.title = "Delete Horizontal Divider";
      delBtn.setAttribute("aria-label", "Delete Horizontal Divider");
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
              tr.delete(pos, pos + node.nodeSize);
              return true;
            })
            .run();
        }
      });

      dom.addEventListener("mousedown", (e) => {
        if (e.target === delBtn || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        // Select on both left and right click so Delete/Backspace or ContextMenu acts on the divider
        if (e.button === 0 || e.button === 2) {
          if (e.button === 0) e.preventDefault();
          editor
            .chain()
            .focus()
            .command(({ tr }) => {
              tr.setSelection(NodeSelection.create(tr.doc, pos));
              return true;
            })
            .run();
        }
      });

      dom.appendChild(delBtn);

      return {
        dom,
        selectNode() {
          dom.classList.add("ProseMirror-selectednode");
        },
        deselectNode() {
          dom.classList.remove("ProseMirror-selectednode");
        },
        stopEvent(event) {
          return event.target === delBtn;
        },
      };
    };
  },
});
