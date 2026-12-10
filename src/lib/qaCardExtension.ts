import { Node, mergeAttributes } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    qaCard: {
      insertQaCard: () => ReturnType;
      deleteCurrentQaCard: () => ReturnType;
    };
  }
}

export const FoliumDocument = Node.create({
  name: "doc",
  topNode: true,
  content: "(block | qaCard)+",
});

export const QaQuestion = Node.create({
  name: "qaQuestion",
  content: "block+",
  isolating: true,
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-qa-question="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-qa-question": "true",
        class: "folium-qa-question",
      }),
      0,
    ];
  },

  addNodeView() {
    return () => {
      const dom = document.createElement("div");
      dom.className = "folium-qa-question";
      dom.setAttribute("data-qa-question", "true");

      const badge = document.createElement("div");
      badge.className = "folium-qa-q-badge";
      badge.contentEditable = "false";
      badge.textContent = "Q";

      const contentDOM = document.createElement("div");
      contentDOM.className = "folium-qa-q-content";

      dom.appendChild(badge);
      dom.appendChild(contentDOM);

      return {
        dom,
        contentDOM,
        ignoreMutation(mutation) {
          const t = mutation.target;
          return Boolean(t && badge.contains(t));
        },
        stopEvent(event) {
          if (event.type === "contextmenu") return false;
          const t = event.target as globalThis.Node | null;
          return Boolean(t && badge.contains(t));
        },
      };
    };
  },
});

export const QaAnswer = Node.create({
  name: "qaAnswer",
  content: "block+",
  isolating: true,
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-qa-answer="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-qa-answer": "true",
        class: "folium-qa-answer",
      }),
      0,
    ];
  },

  addNodeView() {
    return () => {
      const dom = document.createElement("div");
      dom.className = "folium-qa-answer";
      dom.setAttribute("data-qa-answer", "true");

      const badge = document.createElement("div");
      badge.className = "folium-qa-a-badge";
      badge.contentEditable = "false";
      badge.textContent = "A";

      const bodyWrap = document.createElement("div");
      bodyWrap.className = "folium-qa-a-body";

      const contentDOM = document.createElement("div");
      contentDOM.className = "folium-qa-a-content";

      const revealOverlay = document.createElement("button");
      revealOverlay.type = "button";
      revealOverlay.className = "folium-qa-reveal-overlay";
      revealOverlay.contentEditable = "false";
      revealOverlay.setAttribute("data-testid", "qa-reveal-overlay");
      revealOverlay.innerHTML =
        '<span class="folium-qa-reveal-pill"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>Click to Reveal Answer</span>';

      const setCardRevealed = (revealed: boolean) => {
        const card = dom.closest(".folium-qa-card") as HTMLElement | null;
        if (!card) return;
        card.setAttribute("data-revealed", revealed ? "true" : "false");
        card.dispatchEvent(new CustomEvent("folium:qa-reveal-change", { detail: { revealed } }));
      };

      revealOverlay.addEventListener("mousedown", (e) => {
        if (e.button === 2) return;
        e.preventDefault();
        e.stopPropagation();
      });

      revealOverlay.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        setCardRevealed(true);
      });

      bodyWrap.appendChild(contentDOM);
      bodyWrap.appendChild(revealOverlay);
      dom.appendChild(badge);
      dom.appendChild(bodyWrap);

      return {
        dom,
        contentDOM,
        ignoreMutation(mutation) {
          const t = mutation.target;
          if (t && (revealOverlay.contains(t) || badge.contains(t))) return true;
          return mutation.type === "attributes" && t === dom;
        },
        stopEvent(event) {
          if (event.type === "contextmenu") return false;
          const t = event.target as globalThis.Node | null;
          return Boolean(t && (revealOverlay.contains(t) || badge.contains(t)));
        },
      };
    };
  },
});

function isAnswerEmpty(cardNode: any): boolean {
  const ans = cardNode && cardNode.childCount >= 2 ? cardNode.child(1) : null;
  if (!ans) return true;
  if (ans.textContent && ans.textContent.trim().length > 0) return false;
  let hasMediaOrBlock = false;
  ans.descendants((child: any) => {
    const n = child.type?.name;
    if (
      child.isAtom ||
      n === "image" ||
      n === "mathBlock" ||
      n === "codeBlock" ||
      n === "table" ||
      n === "horizontalRule"
    ) {
      hasMediaOrBlock = true;
      return false;
    }
    return true;
  });
  return !hasMediaOrBlock;
}

export const QaCard = Node.create({
  name: "qaCard",
  // Intentionally NOT in group "block" so qaCard can only live at top-level FoliumDocument
  content: "qaQuestion qaAnswer",
  isolating: true,
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-qa-card="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-qa-card": "true",
        class: "folium-qa-card",
      }),
      0,
    ];
  },

  addCommands() {
    return {
      insertQaCard:
        () =>
        ({ state, tr, dispatch }) => {
          const { schema, selection } = state;
          const cardNode = schema.nodes.qaCard?.create(
            null,
            [
              schema.nodes.qaQuestion.create(null, [schema.nodes.paragraph.create()]),
              schema.nodes.qaAnswer.create(null, [schema.nodes.paragraph.create()]),
            ],
          );
          if (!cardNode) return false;

          const $from = selection.$from;
          let insertPos: number;
          let replaceEmptyPara = false;

          if ($from.depth === 1 && $from.parent.type.name === "paragraph" && $from.parent.content.size === 0) {
            insertPos = $from.before(1);
            replaceEmptyPara = true;
          } else if ($from.depth >= 1) {
            insertPos = $from.after(1);
          } else {
            insertPos = state.doc.content.size;
          }

          if (dispatch) {
            if (replaceEmptyPara) {
              tr.replaceWith(insertPos, insertPos + $from.parent.nodeSize, cardNode);
            } else {
              tr.insert(insertPos, cardNode);
            }
            // Place cursor inside the new card's qaQuestion -> first paragraph (+2: qaCard start + qaQuestion start)
            const focusPos = Math.min(insertPos + 3, tr.doc.content.size);
            tr.setSelection(TextSelection.near(tr.doc.resolve(focusPos)));
            tr.scrollIntoView();
          }
          return true;
        },

      deleteCurrentQaCard:
        () =>
        ({ state, tr, dispatch }) => {
          const { $from } = state.selection;
          for (let d = $from.depth; d >= 1; d--) {
            if ($from.node(d).type.name === "qaCard") {
              if (dispatch) {
                tr.delete($from.before(d), $from.after(d));
              }
              return true;
            }
          }
          return false;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Enter": ({ editor }) => {
        const { $from } = editor.state.selection;
        let cardDepth = -1;
        let partDepth = -1;
        let partName = "";
        for (let d = $from.depth; d >= 1; d--) {
          const name = $from.node(d).type.name;
          if (!partName && (name === "qaQuestion" || name === "qaAnswer")) {
            partName = name;
            partDepth = d;
          }
          if (name === "qaCard") {
            cardDepth = d;
            break;
          }
        }
        if (cardDepth === -1) return false;

        if (partName === "qaQuestion" && partDepth > 0) {
          // Move cursor into sibling qaAnswer
          const answerStart = $from.after(partDepth) + 1;
          return editor
            .chain()
            .command(({ tr }) => {
              const target = Math.min(answerStart + 1, tr.doc.content.size);
              tr.setSelection(TextSelection.near(tr.doc.resolve(target)));
              return true;
            })
            .run();
        }

        if (partName === "qaAnswer") {
          const afterCard = $from.after(cardDepth);
          const nextNode = editor.state.doc.nodeAt(afterCard);
          return editor
            .chain()
            .command(({ tr, state }) => {
              if (!nextNode || nextNode.type.name !== "paragraph") {
                const p = state.schema.nodes.paragraph.create();
                tr.insert(afterCard, p);
              }
              tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(afterCard + 1, tr.doc.content.size))));
              return true;
            })
            .run();
        }
        return false;
      },
    };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;

      const dom = document.createElement("div");
      dom.className = "folium-qa-card";
      dom.setAttribute("data-qa-card", "true");
      const initEmpty = isAnswerEmpty(currentNode);
      dom.setAttribute("data-empty-answer", initEmpty ? "true" : "false");
      dom.setAttribute("data-revealed", initEmpty ? "true" : "false");

      const header = document.createElement("div");
      header.className = "folium-qa-header";
      header.contentEditable = "false";

      const leftGroup = document.createElement("div");
      leftGroup.className = "folium-qa-header-left";

      const numBadge = document.createElement("span");
      numBadge.className = "folium-qa-num-badge";
      numBadge.textContent = "Q";

      leftGroup.appendChild(numBadge);

      const actions = document.createElement("div");
      actions.className = "folium-qa-actions";

      const revealBtn = document.createElement("button");
      revealBtn.type = "button";
      revealBtn.className = "folium-qa-action-btn folium-qa-reveal-btn";
      revealBtn.setAttribute("data-testid", "qa-card-reveal-btn");
      revealBtn.textContent = "Show Answer";

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "folium-qa-del-btn";
      delBtn.setAttribute("data-testid", "qa-card-del-btn");
      delBtn.title = "Delete Q&A Card";
      delBtn.setAttribute("aria-label", "Delete Q&A Card");
      delBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

      actions.appendChild(revealBtn);
      actions.appendChild(delBtn);

      header.appendChild(leftGroup);
      header.appendChild(actions);

      const contentDOM = document.createElement("div");
      contentDOM.className = "folium-qa-body";

      const syncRevealBtnText = () => {
        const rev = dom.getAttribute("data-revealed") === "true";
        revealBtn.textContent = rev ? "Hide Answer" : "Show Answer";
      };

      const syncCardState = (n: typeof node) => {
        const emptyAns = isAnswerEmpty(n);
        dom.setAttribute("data-empty-answer", emptyAns ? "true" : "false");
        if (emptyAns) {
          dom.setAttribute("data-revealed", "true");
        }
        syncRevealBtnText();
      };

      dom.addEventListener("folium:qa-reveal-change", syncRevealBtnText);

      const onGlobalResetReveal = () => {
        const emptyAns = isAnswerEmpty(currentNode);
        dom.setAttribute("data-revealed", emptyAns ? "true" : "false");
        syncRevealBtnText();
      };
      window.addEventListener("folium:qa-reset-reveal", onGlobalResetReveal);

      const stopBtnMouseDown = (e: MouseEvent) => {
        if (e.button === 2) return;
        e.preventDefault();
        e.stopPropagation();
      };

      [revealBtn, delBtn].forEach((btn) =>
        btn.addEventListener("mousedown", stopBtnMouseDown),
      );

      revealBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const next = dom.getAttribute("data-revealed") !== "true";
        dom.setAttribute("data-revealed", next ? "true" : "false");
        syncRevealBtnText();
      });

      delBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!editor.isEditable || typeof getPos !== "function") return;
        const pos = getPos();
        if (typeof pos !== "number") return;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + currentNode.nodeSize));
      });

      syncCardState(currentNode);
      dom.appendChild(header);
      dom.appendChild(contentDOM);

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type.name !== currentNode.type.name) return false;
          currentNode = updatedNode;
          syncCardState(updatedNode);
          return true;
        },
        ignoreMutation(mutation) {
          if (mutation.type === "attributes" && mutation.target === dom) {
            return true;
          }
          const t = mutation.target;
          return Boolean(t && header.contains(t));
        },
        destroy() {
          window.removeEventListener("folium:qa-reset-reveal", onGlobalResetReveal);
        },
        stopEvent(event) {
          if (event.type === "contextmenu") return false;
          const t = event.target as globalThis.Node | null;
          return Boolean(t && header.contains(t));
        },
      };
    };
  },
});
