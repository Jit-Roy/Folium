import {
  DOMParser as PMDOMParser,
  DOMSerializer,
  Fragment,
  type Node as PMNode,
  type Schema,
} from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import type { Editor, JSONContent } from "@tiptap/react";
import {
  markdownAndLatexToHtml,
  tiptapJsonToMarkdownWithLineMap,
  type BlockLineRange,
} from "./markdown";

// Pure synchronous FIPS 180-4 SHA-256 (works identically in WebView2 and Node tests)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function computeSha256HexSync(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(utf8);
  buf[utf8.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(i + t * 4, false);
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  return Array.from(h)
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

export function findLossyRoundTripReason(
  node: JSONContent | undefined,
  section: string,
): string | null {
  if (!node) return null;
  if (node.type === "columnLayout" || node.type === "columnCell") {
    return "multi-column layout (columnLayout) stores column weights and presets that do not survive Markdown round-trip";
  }
  if (node.type === "imageRow") {
    const fit = node.attrs?.fit;
    if (fit && fit !== "cover") {
      return `image gallery fit ('${fit}') is not serialized to Markdown`;
    }
    if ((node.content ?? []).some((img) => Boolean(img.attrs?.["data-local-path"]))) {
      return "image gallery contains local Folium image assets whose paths cannot be edited directly via Markdown";
    }
    return "image gallery layout (imageRow) has formatting attributes that do not survive Markdown round-trip";
  }
  if (node.type === "image") {
    if (node.attrs?.["data-local-path"] || node.attrs?.width || node.attrs?.height) {
      return "image block has local asset or custom dimensions that cannot be safely rewritten via Markdown";
    }
  }
  if (node.type === "table") {
    for (const row of node.content ?? []) {
      for (const cell of row.content ?? []) {
        const colwidth = cell.attrs?.colwidth;
        if (
          Array.isArray(colwidth) &&
          colwidth.some((w: unknown) => typeof w === "number" && w > 0)
        ) {
          return "table has custom resized column widths (colwidth) that reset on Markdown round-trip";
        }
        for (const child of cell.content ?? []) {
          const nested = findLossyRoundTripReason(child, section);
          if (nested) return nested;
        }
      }
    }
    return null;
  }
  if (node.type === "qaCard") {
    const isQuestionsSec = section === "QUESTIONS" || section === "QUESTIONS_STUDY";
    if (!isQuestionsSec) {
      return "Q&A card outside the Questions section would lose card structure on Markdown round-trip";
    }
  }
  for (const child of node.content ?? []) {
    const nested = findLossyRoundTripReason(child, section);
    if (nested) return nested;
  }
  return null;
}

export function stripDangerousRawHtmlAndRemoteImages(raw: string): string {
  // Strip raw HTML tags while preserving plain comparison expressions like "a < b"
  // and inline math $...$ / fenced code.
  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let inFence = false;
  const cleanedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (/^```/.test(trimmed) || /^~~~/.test(trimmed)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;

    // Strip remote Markdown images ![alt](https://...) -> [blocked external image: alt]
    let out = line.replace(
      /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi,
      (_m, alt) => `[blocked remote image: ${String(alt || "image")}]`,
    );
    // Strip remote <img src="https://..."> and any raw HTML tags <tag ...> / </tag>
    out = out.replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g, "");
    return out;
  });
  return cleanedLines.join("\n");
}

function canonicalLines(md: string): string[] {
  if (!md) return [];
  const trimmedTrailing = md.endsWith("\n") ? md.slice(0, -1) : md;
  return trimmedTrailing === "" ? [] : trimmedTrailing.split("\n");
}

export interface BlockEditPlan {
  topicId: number;
  section: string;
  baseHash: string;
  oldStr: string;
  newStr: string;
  summary: string;
  isEmptyNoteReplace: boolean;
  isInsertion: boolean;
  startBlockIndex: number;
  endBlockIndex: number;
  blocksChanged: number;
  replacementMarkdown: string;
  diffRemoved: string[];
  diffAdded: string[];
  beforeMarkdown?: string;
  afterMarkdown?: string;
}

export function planBlockEdit(params: {
  topicId: number;
  docJson: JSONContent;
  section: string;
  oldStr: string;
  newStr: string;
  baseHash: string;
  summary?: string;
}): { ok: true; plan: BlockEditPlan } | { ok: false; error: string } {
  const { topicId, docJson, section, baseHash } = params;
  const oldStr = params.oldStr.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawNewStr = params.newStr.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  const { markdown, blockLineRanges } = tiptapJsonToMarkdownWithLineMap(docJson);
  const currentHash = computeSha256HexSync(markdown);

  if (baseHash.trim() !== currentHash) {
    return { ok: false, error: "note changed, re-read" };
  }

  const sanitizedNewStr = stripDangerousRawHtmlAndRemoteImages(rawNewStr);

  const docNodes = docJson.content ?? [];
  const isEmptyDoc =
    markdown.trim() === "" &&
    (docNodes.length === 0 ||
      (docNodes.length === 1 &&
        docNodes[0]?.type === "paragraph" &&
        (!docNodes[0]?.content || docNodes[0].content.length === 0)));

  if (oldStr === "") {
    if (!isEmptyDoc) {
      return {
        ok: false,
        error: "old_str cannot be empty on a non-empty note. Include the exact text you want to replace.",
      };
    }
    const cleanNew = sanitizedNewStr.trim();
    if (!cleanNew) {
      return { ok: false, error: "new_str cannot be empty." };
    }
    const added = canonicalLines(cleanNew);
    return {
      ok: true,
      plan: {
        topicId,
        section,
        baseHash,
        oldStr,
        newStr: cleanNew,
        summary: params.summary?.trim() || "Add content to empty note",
        isEmptyNoteReplace: true,
        isInsertion: false,
        startBlockIndex: 0,
        endBlockIndex: Math.max(0, docNodes.length - 1),
        blocksChanged: Math.max(1, added.filter((l) => l.trim().length > 0).length),
        replacementMarkdown: cleanNew,
        diffRemoved: [],
        diffAdded: added,
        beforeMarkdown: "",
        afterMarkdown: cleanNew,
      },
    };
  }

  // Require unique exact occurrence
  let count = 0;
  let searchPos = 0;
  let matchIdx = -1;
  while (searchPos <= markdown.length) {
    const idx = markdown.indexOf(oldStr, searchPos);
    if (idx === -1) break;
    if (count === 0) matchIdx = idx;
    count += 1;
    if (count > 1) break;
    searchPos = idx + oldStr.length;
  }

  if (count === 0) {
    return {
      ok: false,
      error: "old_str not found in the note. Call read_note and copy the exact Markdown substring.",
    };
  }
  if (count > 1) {
    return {
      ok: false,
      error: "old_str matched multiple locations in the note. Include more surrounding lines so it matches uniquely.",
    };
  }

  const newMarkdown =
    markdown.slice(0, matchIdx) + sanitizedNewStr + markdown.slice(matchIdx + oldStr.length);
  if (newMarkdown === markdown) {
    return { ok: false, error: "Proposed edit makes no changes to the note." };
  }

  const oldLines = canonicalLines(markdown);
  const newLines = canonicalLines(newMarkdown);

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    prefix + suffix < oldLines.length &&
    prefix + suffix < newLines.length &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const changedOldStart = prefix;
  const changedOldEnd = oldLines.length - 1 - suffix;
  const changedNewStart = prefix;
  const changedNewEnd = newLines.length - 1 - suffix;

  const diffRemoved =
    changedOldEnd >= changedOldStart ? oldLines.slice(changedOldStart, changedOldEnd + 1) : [];
  const diffAdded =
    changedNewEnd >= changedNewStart ? newLines.slice(changedNewStart, changedNewEnd + 1) : [];

  const overlapped: BlockLineRange[] =
    changedOldEnd >= changedOldStart
      ? blockLineRanges.filter(
          (r) => r.endLine >= changedOldStart && r.startLine <= changedOldEnd,
        )
      : [];

  if (overlapped.length > 0) {
    const startBlockIndex = overlapped[0].blockIndex;
    const endBlockIndex = overlapped[overlapped.length - 1].blockIndex;

    for (let bi = startBlockIndex; bi <= endBlockIndex; bi++) {
      const reason = findLossyRoundTripReason(docNodes[bi], section);
      if (reason) {
        return {
          ok: false,
          error: `Cannot edit block #${bi + 1} (${docNodes[bi]?.type ?? "unknown"}): ${reason}. Please avoid modifying this block.`,
        };
      }
    }

    const lineDelta = newLines.length - oldLines.length;
    const sliceStart = blockLineRanges[startBlockIndex].startLine;
    const sliceEnd = blockLineRanges[endBlockIndex].endLine + lineDelta;
    const replacementMarkdown =
      sliceEnd >= sliceStart ? newLines.slice(sliceStart, sliceEnd + 1).join("\n") : "";

    return {
      ok: true,
      plan: {
        topicId,
        section,
        baseHash,
        oldStr,
        newStr: sanitizedNewStr,
        summary: params.summary?.trim() || `Update ${overlapped.length} block(s)`,
        isEmptyNoteReplace: false,
        isInsertion: false,
        startBlockIndex,
        endBlockIndex,
        blocksChanged: overlapped.length,
        replacementMarkdown,
        diffRemoved,
        diffAdded,
        beforeMarkdown: markdown,
        afterMarkdown: newMarkdown,
      },
    };
  }

  // Pure insertion or blank-line adjustment between blocks / at end
  const firstAfter = blockLineRanges.find((r) => r.startLine > changedOldEnd);
  const insertAtBlock = firstAfter ? firstAfter.blockIndex : docNodes.length;
  const replacementMarkdown =
    changedNewEnd >= changedNewStart
      ? newLines.slice(changedNewStart, changedNewEnd + 1).join("\n")
      : "";

  return {
    ok: true,
    plan: {
      topicId,
      section,
      baseHash,
      oldStr,
      newStr: sanitizedNewStr,
      summary: params.summary?.trim() || "Insert block(s)",
      isEmptyNoteReplace: false,
      isInsertion: true,
      startBlockIndex: insertAtBlock,
      endBlockIndex: insertAtBlock - 1,
      blocksChanged: Math.max(1, diffAdded.filter((l) => l.trim().length > 0).length > 0 ? 1 : 0),
      replacementMarkdown,
      diffRemoved,
      diffAdded,
      beforeMarkdown: markdown,
      afterMarkdown: newMarkdown,
    },
  };
}

export function getTopLevelBlockRanges(doc: PMNode): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  doc.forEach((child, offset) => {
    ranges.push({ from: offset, to: offset + child.nodeSize });
  });
  return ranges;
}

export function computeHighlightRangesForPlan(
  doc: PMNode,
  plan: BlockEditPlan,
): { from: number; to: number }[] {
  const blockRanges = getTopLevelBlockRanges(doc);
  if (blockRanges.length === 0) return [];
  if (plan.isEmptyNoteReplace) {
    return [blockRanges[0]];
  }
  if (plan.isInsertion) {
    const targetIdx = Math.min(plan.startBlockIndex, blockRanges.length - 1);
    return [blockRanges[targetIdx]];
  }
  return blockRanges.slice(plan.startBlockIndex, plan.endBlockIndex + 1);
}

export function parseMarkdownToFragmentWithSchema(
  schema: Schema,
  markdown: string,
  section: string,
): Fragment {
  if (!markdown.trim()) {
    return Fragment.empty;
  }
  const isQuestionsSec = section === "QUESTIONS" || section === "QUESTIONS_STUDY";
  const html = markdownAndLatexToHtml(markdown, undefined, { parseQaCards: isQuestionsSec });
  const container = document.createElement("div");
  container.innerHTML = html;
  const parsedDoc = PMDOMParser.fromSchema(schema).parse(container);
  return parsedDoc.content;
}

export function parseMarkdownToFragment(
  editor: Editor,
  markdown: string,
  section: string,
): Fragment {
  return parseMarkdownToFragmentWithSchema(editor.schema, markdown, section);
}

export function applyBlockEditToHtmlDoc(
  schema: Schema,
  currentHtml: string,
  plan: BlockEditPlan,
): { ok: true; nextHtml: string; nextHash: string } | { ok: false; error: string } {
  const container = document.createElement("div");
  container.innerHTML = currentHtml && currentHtml.trim() ? currentHtml : "<p></p>";
  const parsedDoc = PMDOMParser.fromSchema(schema).parse(container);
  const currentMd = tiptapJsonToMarkdownWithLineMap(parsedDoc.toJSON()).markdown;
  const currentHash = computeSha256HexSync(currentMd);

  if (currentHash !== plan.baseHash) {
    return { ok: false, error: "note changed, re-read" };
  }

  const blockRanges = getTopLevelBlockRanges(parsedDoc);
  let fromPos: number;
  let toPos: number;

  if (plan.isEmptyNoteReplace) {
    fromPos = 0;
    toPos = parsedDoc.content.size;
  } else if (plan.isInsertion) {
    if (plan.startBlockIndex >= blockRanges.length) {
      fromPos = parsedDoc.content.size;
      toPos = parsedDoc.content.size;
    } else {
      fromPos = blockRanges[plan.startBlockIndex].from;
      toPos = fromPos;
    }
  } else {
    if (
      plan.startBlockIndex < 0 ||
      plan.endBlockIndex >= blockRanges.length ||
      plan.startBlockIndex > plan.endBlockIndex
    ) {
      return { ok: false, error: "note changed, re-read" };
    }
    fromPos = blockRanges[plan.startBlockIndex].from;
    toPos = blockRanges[plan.endBlockIndex].to;
  }

  let frag = parseMarkdownToFragmentWithSchema(schema, plan.replacementMarkdown, plan.section);
  if (frag.childCount === 0 && fromPos === 0 && toPos === parsedDoc.content.size) {
    const emptyPara = schema.nodes.paragraph?.createAndFill();
    frag = emptyPara ? Fragment.from(emptyPara) : Fragment.empty;
  }

  const st = EditorState.create({ schema, doc: parsedDoc });
  const nextTr = st.tr.replaceWith(fromPos, toPos, frag);
  const nextDoc = nextTr.doc;

  const outEl = document.createElement("div");
  outEl.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(nextDoc.content));
  const nextHtml = outEl.innerHTML;
  const nextMd = tiptapJsonToMarkdownWithLineMap(nextDoc.toJSON()).markdown;
  return {
    ok: true,
    nextHtml,
    nextHash: computeSha256HexSync(nextMd),
  };
}

export function applyBlockEditTransaction(
  editor: Editor,
  plan: BlockEditPlan,
): { ok: true } | { ok: false; error: string } {
  const docJson = editor.getJSON();
  const currentMd = tiptapJsonToMarkdownWithLineMap(docJson).markdown;
  const currentHash = computeSha256HexSync(currentMd);

  if (currentHash !== plan.baseHash) {
    return { ok: false, error: "note changed, re-read" };
  }

  const blockRanges = getTopLevelBlockRanges(editor.state.doc);
  let fromPos: number;
  let toPos: number;

  if (plan.isEmptyNoteReplace) {
    fromPos = 0;
    toPos = editor.state.doc.content.size;
  } else if (plan.isInsertion) {
    if (plan.startBlockIndex >= blockRanges.length) {
      fromPos = editor.state.doc.content.size;
      toPos = editor.state.doc.content.size;
    } else {
      fromPos = blockRanges[plan.startBlockIndex].from;
      toPos = fromPos;
    }
  } else {
    if (
      plan.startBlockIndex < 0 ||
      plan.endBlockIndex >= blockRanges.length ||
      plan.startBlockIndex > plan.endBlockIndex
    ) {
      return { ok: false, error: "note changed, re-read" };
    }
    fromPos = blockRanges[plan.startBlockIndex].from;
    toPos = blockRanges[plan.endBlockIndex].to;
  }

  let frag = parseMarkdownToFragment(editor, plan.replacementMarkdown, plan.section);
  // Ensure doc remains schema-valid ((block | qaCard)+) if all blocks were removed
  if (
    frag.childCount === 0 &&
    fromPos === 0 &&
    toPos === editor.state.doc.content.size
  ) {
    const emptyPara = editor.schema.nodes.paragraph.createAndFill();
    frag = emptyPara ? Fragment.from(emptyPara) : Fragment.empty;
  }

  const tr = editor.state.tr.replaceWith(fromPos, toPos, frag);
  editor.view.dispatch(tr);
  return { ok: true };
}
