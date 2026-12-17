export type HighlightRole =
  | "plain"
  | "heading"
  | "heading-marker"
  | "bold"
  | "italic"
  | "code"
  | "code-block"
  | "fence"
  | "math"
  | "math-delim"
  | "list-marker"
  | "quote-marker"
  | "quote-text"
  | "link-text"
  | "link-url"
  | "table-sep"
  | "hr"
  | "comment"
  | "punct";

export interface HighlightSpan {
  text: string;
  role: HighlightRole;
}

export interface HighlightLine {
  spans: HighlightSpan[];
  blockKind?: "fence" | "math";
}

function pushSpan(spans: HighlightSpan[], text: string, role: HighlightRole) {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && last.role === role) {
    last.text += text;
  } else {
    spans.push({ text, role });
  }
}

/**
 * Tokenizes inline Markdown + LaTeX syntax on a single line while preserving
 * exact character-for-character text so it overlays a transparent <textarea>.
 */
function tokenizeInline(
  text: string,
  baseRole: HighlightRole = "plain",
): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Escaped character
    if (ch === "\\" && i + 1 < text.length) {
      // Inline LaTeX \( ... \) or \\[ ... \\]
      if (text[i + 1] === "(") {
        const closeIdx = text.indexOf("\\)", i + 2);
        if (closeIdx >= 0) {
          pushSpan(spans, "\\(", "math-delim");
          pushSpan(spans, text.slice(i + 2, closeIdx), "math");
          pushSpan(spans, "\\)", "math-delim");
          i = closeIdx + 2;
          continue;
        }
      }
      if (text[i + 1] === "\\") {
        if (text[i + 2] === "(") {
          const closeIdx = text.indexOf("\\\\)", i + 3);
          if (closeIdx >= 0) {
            pushSpan(spans, "\\\\(", "math-delim");
            pushSpan(spans, text.slice(i + 3, closeIdx), "math");
            pushSpan(spans, "\\\\)", "math-delim");
            i = closeIdx + 3;
            continue;
          }
        }
      }
      pushSpan(spans, text.slice(i, i + 2), "punct");
      i += 2;
      continue;
    }

    // Pipe delimiter inside tables
    if (ch === "|") {
      pushSpan(spans, "|", "punct");
      i += 1;
      continue;
    }

    // Inline code (`...` or ``...``)
    if (ch === "`") {
      let openEnd = i;
      while (openEnd < text.length && text[openEnd] === "`") openEnd += 1;
      const tickLen = openEnd - i;
      let scan = openEnd;
      let closeStart = -1;
      let closeEnd = -1;
      while (scan < text.length) {
        if (text[scan] !== "`") {
          scan += 1;
          continue;
        }
        let runEnd = scan;
        while (runEnd < text.length && text[runEnd] === "`") runEnd += 1;
        if (runEnd - scan === tickLen) {
          closeStart = scan;
          closeEnd = runEnd;
          break;
        }
        scan = runEnd;
      }
      if (closeStart >= 0) {
        pushSpan(spans, text.slice(i, openEnd), "punct");
        pushSpan(spans, text.slice(openEnd, closeStart), "code");
        pushSpan(spans, text.slice(closeStart, closeEnd), "punct");
        i = closeEnd;
        continue;
      }
      pushSpan(spans, text.slice(i, openEnd), baseRole);
      i = openEnd;
      continue;
    }

    // Inline math $...$ or $$...$$
    if (ch === "$") {
      const isDouble = text[i + 1] === "$";
      const delim = isDouble ? "$$" : "$";
      const startContent = i + delim.length;
      if (isDouble || (startContent < text.length && !/\s/.test(text[startContent]))) {
        let closeIdx = text.indexOf(delim, startContent);
        while (closeIdx > startContent && text[closeIdx - 1] === "\\") {
          closeIdx = text.indexOf(delim, closeIdx + delim.length);
        }
        if (
          closeIdx > startContent &&
          (isDouble || !/\s/.test(text[closeIdx - 1]))
        ) {
          pushSpan(spans, delim, "math-delim");
          pushSpan(spans, text.slice(startContent, closeIdx), "math");
          pushSpan(spans, delim, "math-delim");
          i = closeIdx + delim.length;
          continue;
        }
      }
      pushSpan(spans, "$", baseRole);
      i += 1;
      continue;
    }

    // Images ![alt](url) and links [text](url)
    if ((ch === "!" && text[i + 1] === "[") || ch === "[") {
      const isImg = ch === "!";
      const bracketOpen = isImg ? i + 1 : i;
      const bracketClose = text.indexOf("]", bracketOpen + 1);
      if (bracketClose >= 0 && text[bracketClose + 1] === "(") {
        const parenClose = text.indexOf(")", bracketClose + 2);
        if (parenClose >= 0) {
          if (isImg) pushSpan(spans, "!", "punct");
          pushSpan(spans, "[", "punct");
          pushSpan(spans, text.slice(bracketOpen + 1, bracketClose), "link-text");
          pushSpan(spans, "](", "punct");
          pushSpan(spans, text.slice(bracketClose + 2, parenClose), "link-url");
          pushSpan(spans, ")", "punct");
          i = parenClose + 1;
          continue;
        }
      }
    }

    // Bold **...** or __...__
    if (
      (ch === "*" && text[i + 1] === "*") ||
      (ch === "_" && text[i + 1] === "_")
    ) {
      const delim = ch + ch;
      const closeIdx = text.indexOf(delim, i + 2);
      if (closeIdx > i + 2) {
        pushSpan(spans, delim, "punct");
        const inner = tokenizeInline(text.slice(i + 2, closeIdx), "bold");
        for (const s of inner) pushSpan(spans, s.text, s.role);
        pushSpan(spans, delim, "punct");
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic *...* or _..._ (word-boundary safe for underscores)
    if (ch === "*" || (ch === "_" && (i === 0 || !/[A-Za-z0-9]/.test(text[i - 1])))) {
      const after = text[i + 1];
      if (after && !/\s/.test(after) && after !== ch) {
        let closeIdx = text.indexOf(ch, i + 1);
        while (closeIdx > i + 1) {
          const validBoundary =
            !/\s/.test(text[closeIdx - 1]) &&
            text[closeIdx + 1] !== ch &&
            (ch === "*" || closeIdx + 1 >= text.length || !/[A-Za-z0-9]/.test(text[closeIdx + 1]));
          if (validBoundary) break;
          closeIdx = text.indexOf(ch, closeIdx + 1);
        }
        if (closeIdx > i + 1) {
          pushSpan(spans, ch, "punct");
          const inner = tokenizeInline(text.slice(i + 1, closeIdx), "italic");
          for (const s of inner) pushSpan(spans, s.text, s.role);
          pushSpan(spans, ch, "punct");
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // Strikethrough ~~...~~
    if (ch === "~" && text[i + 1] === "~") {
      const closeIdx = text.indexOf("~~", i + 2);
      if (closeIdx > i + 2) {
        pushSpan(spans, "~~", "punct");
        pushSpan(spans, text.slice(i + 2, closeIdx), "quote-text");
        pushSpan(spans, "~~", "punct");
        i = closeIdx + 2;
        continue;
      }
    }

    // HTML comments <!-- ... -->
    if (text.startsWith("<!--", i)) {
      const closeIdx = text.indexOf("-->", i + 4);
      if (closeIdx >= 0) {
        pushSpan(spans, text.slice(i, closeIdx + 3), "comment");
        i = closeIdx + 3;
        continue;
      }
    }

    // Simple HTML inline tags like <u>...</u> or <br>
    if (ch === "<") {
      const closeIdx = text.indexOf(">", i + 1);
      if (closeIdx > i + 1 && closeIdx - i <= 24 && /^<\/?[a-zA-Z][a-zA-Z0-9\s="'/-]*>$/.test(text.slice(i, closeIdx + 1))) {
        pushSpan(spans, text.slice(i, closeIdx + 1), "punct");
        i = closeIdx + 1;
        continue;
      }
    }

    pushSpan(spans, ch, baseRole);
    i += 1;
  }

  return spans;
}

export function tokenizeMarkdownLines(markdown: string): HighlightLine[] {
  const lines = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const result: HighlightLine[] = [];

  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let mathBlockDelim: "$$" | "\\]" | "\\\\]" | null = null;

  for (const line of lines) {
    // 1. Inside fenced code block
    if (fenceChar !== null) {
      const closeMatch = line.match(/^([ \t]{0,3})(`{3,}|~{3,})([ \t]*)$/);
      if (closeMatch && closeMatch[2][0] === fenceChar && closeMatch[2].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
        result.push({
          spans: [
            ...(closeMatch[1] ? [{ text: closeMatch[1], role: "plain" as HighlightRole }] : []),
            { text: closeMatch[2], role: "fence" },
            ...(closeMatch[3] ? [{ text: closeMatch[3], role: "plain" as HighlightRole }] : []),
          ],
          blockKind: "fence",
        });
      } else {
        result.push({
          spans: [{ text: line, role: "code-block" }],
          blockKind: "fence",
        });
      }
      continue;
    }

    // 2. Inside multi-line math block
    if (mathBlockDelim !== null) {
      const trimmed = line.trim();
      if (trimmed === mathBlockDelim) {
        mathBlockDelim = null;
        result.push({
          spans: [{ text: line, role: "math-delim" }],
          blockKind: "math",
        });
      } else {
        result.push({
          spans: [{ text: line, role: "math" }],
          blockKind: "math",
        });
      }
      continue;
    }

    // 3. Opening fenced code block
    const openFence = line.match(/^([ \t]{0,3})(`{3,}|~{3,})(.*)$/);
    if (openFence && !(openFence[2][0] === "`" && openFence[3].includes("`"))) {
      fenceChar = openFence[2][0] as "`" | "~";
      fenceLen = openFence[2].length;
      const spans: HighlightSpan[] = [];
      if (openFence[1]) pushSpan(spans, openFence[1], "plain");
      pushSpan(spans, openFence[2], "fence");
      if (openFence[3]) pushSpan(spans, openFence[3], "link-text");
      result.push({ spans, blockKind: "fence" });
      continue;
    }

    // 4. Multi-line math block start (or single-line $$ ... $$)
    const trimmed = line.trim();
    if (trimmed === "$$" || trimmed === "\\[" || trimmed === "\\\\[") {
      mathBlockDelim = trimmed === "$$" ? "$$" : trimmed === "\\[" ? "\\]" : "\\\\]";
      result.push({
        spans: [{ text: line, role: "math-delim" }],
        blockKind: "math",
      });
      continue;
    }

    // 5. HTML comment line (e.g. <!-- /qa -->)
    if (/^\s*<!--.*-->\s*$/.test(line)) {
      result.push({ spans: [{ text: line, role: "comment" }] });
      continue;
    }

    // 6. Horizontal rule
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      result.push({ spans: [{ text: line, role: "hr" }] });
      continue;
    }

    // 7. Table separator row (| :--- | :---: |)
    if (/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line) && line.includes("|")) {
      const spans: HighlightSpan[] = [];
      for (const ch of line) {
        pushSpan(spans, ch, ch === "|" ? "punct" : "table-sep");
      }
      result.push({ spans });
      continue;
    }

    // 8. Headings (# .. ######)
    const headingMatch = line.match(/^([ \t]{0,3})(#{1,6})([ \t]+)(.*)$/);
    if (headingMatch) {
      const spans: HighlightSpan[] = [];
      if (headingMatch[1]) pushSpan(spans, headingMatch[1], "plain");
      pushSpan(spans, headingMatch[2], "heading-marker");
      pushSpan(spans, headingMatch[3], "plain");
      for (const s of tokenizeInline(headingMatch[4], "heading")) {
        pushSpan(spans, s.text, s.role);
      }
      result.push({ spans });
      continue;
    }

    // 9. Blockquotes (> ...)
    const quoteMatch = line.match(/^([ \t]{0,3}(?:>\s?)+)(.*)$/);
    if (quoteMatch) {
      const spans: HighlightSpan[] = [];
      pushSpan(spans, quoteMatch[1], "quote-marker");
      for (const s of tokenizeInline(quoteMatch[2], "quote-text")) {
        pushSpan(spans, s.text, s.role);
      }
      result.push({ spans });
      continue;
    }

    // 10. List / task list markers (- , * , + , 1. , - [ ] , - [x] )
    const listMatch = line.match(/^([ \t]*)((?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?)(.*)$/);
    if (listMatch) {
      const spans: HighlightSpan[] = [];
      if (listMatch[1]) pushSpan(spans, listMatch[1], "plain");
      pushSpan(spans, listMatch[2], "list-marker");
      for (const s of tokenizeInline(listMatch[3], "plain")) {
        pushSpan(spans, s.text, s.role);
      }
      result.push({ spans });
      continue;
    }

    // 11. Normal inline Markdown line
    result.push({ spans: tokenizeInline(line, "plain") });
  }

  return result;
}
