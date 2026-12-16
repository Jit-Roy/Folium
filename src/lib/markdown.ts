import { marked } from "marked";
import type { JSONContent } from "@tiptap/react";

const MD_DETECT_RE =
  /(\\\[[\s\S]+?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]+?\$\$|(?<!\d)\$(?!\s)[^$\n]+?(?<!\s)\$|^\s{0,3}#{1,6}\s+\S|```|~~~|(?<!`)`[^`\n]+`(?!`)|^\s*[-*+]\s+\S|^\s*\d+\.\s+\S|^\s*>\s+\S|^\s*[-*_]{3,}\s*$|\*\*[^*\n]+\*\*|^\|.+\|\s*$|!?\[[^\]]*\]\(https?:\/\/[^\s)]+\)|!\[[^\]]*\]\([^)]+\)|<img\b[^>]*\bsrc=)/m;

const IMAGE_EXT_PATH_RE = /\.(?:png|jpe?g|webp|gif|bmp|svg|avif|ico)(?:$|[?#])/i;
const IMAGE_CDN_HINT_RE =
  /^https?:\/\/(?:images\.openai\.com\/|[^/]*oaiusercontent\.com\/.*(?:[?&](?:purpose=inline|rs=)|\.(?:png|jpe?g|webp|gif|avif))|i\.imgur\.com\/|i\.redd\.it\/|pbs\.twimg\.com\/media\/|images\.unsplash\.com\/photo-|upload\.wikimedia\.org\/.*\.(?:png|jpe?g|webp|gif|svg))/i;
const IMAGE_QUERY_HINT_RE =
  /[?&](?:purpose=inline|format=(?:png|jpe?g|webp|gif|avif)|fm=(?:png|jpe?g|webp|gif|avif))(?:&|#|$)/i;
const STANDALONE_IMG_LINK_LINE_RE = /^\s*(?:\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)\s*)+$/;
const LINK_TOKEN_RE = /\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g;

export function isLikelyRemoteImageUrl(rawUrl: string): boolean {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) return false;
  if (IMAGE_EXT_PATH_RE.test(url)) return true;
  if (IMAGE_CDN_HINT_RE.test(url)) return true;
  if (IMAGE_QUERY_HINT_RE.test(url)) return true;
  return false;
}

export function plainContainsImageRef(raw: string): boolean {
  if (!raw) return false;
  if (/!\[[^\]]*\]\([^)]+\)|<img\b[^>]*\bsrc=/i.test(raw)) return true;
  for (const line of raw.split(/\r?\n/)) {
    if (!STANDALONE_IMG_LINK_LINE_RE.test(line)) continue;
    const links = Array.from(line.matchAll(LINK_TOKEN_RE));
    if (links.length > 0 && links.every((m) => isLikelyRemoteImageUrl(m[2]))) {
      return true;
    }
  }
  return false;
}

function normalizeRemoteImageLinkLines(text: string): string {
  const rawLines = text.split("\n");
  interface TaggedLine {
    text: string;
    convertedImage: boolean;
    openAiStyle: boolean;
  }

  const tagged: TaggedLine[] = rawLines.map((line) => {
    if (STANDALONE_IMG_LINK_LINE_RE.test(line)) {
      const links = Array.from(line.matchAll(LINK_TOKEN_RE));
      if (links.length > 0 && links.every((m) => isLikelyRemoteImageUrl(m[2]))) {
        const mdImages = links
          .map((m) => `![${m[1] || "image"}](${m[2]})`)
          .join(" ");
        const openAiStyle = links.some((m) =>
          /^https?:\/\/images\.openai\.com\/|[?&]purpose=inline/i.test(m[2]),
        );
        return { text: mdImages, convertedImage: true, openAiStyle };
      }
    }
    return { text: line, convertedImage: false, openAiStyle: false };
  });

  const result: string[] = [];
  let inConvertedGroup = false;
  let lastGroupOpenAi = false;

  for (let i = 0; i < tagged.length; i++) {
    const cur = tagged[i];
    const trimmed = cur.text.trim();

    if (cur.convertedImage) {
      if (!inConvertedGroup) {
        if (result.length > 0 && result[result.length - 1].trim() !== "") {
          result.push("");
        }
        inConvertedGroup = true;
        lastGroupOpenAi = cur.openAiStyle;
      } else {
        lastGroupOpenAi = lastGroupOpenAi || cur.openAiStyle;
      }
      result.push(cur.text);
      continue;
    }

    if (inConvertedGroup) {
      // Collapse blank lines strictly between consecutive converted image links or before a stray OpenAI count badge
      if (trimmed === "") {
        let nextIdx = i + 1;
        while (nextIdx < tagged.length && tagged[nextIdx].text.trim() === "") {
          nextIdx += 1;
        }
        if (
          nextIdx < tagged.length &&
          (tagged[nextIdx].convertedImage ||
            (lastGroupOpenAi && /^[+@]?\d{1,2}$/.test(tagged[nextIdx].text.trim())))
        ) {
          continue;
        }
      }

      // Drop stray ChatGPT collage counter badge (e.g. "4" or "+4") directly after OpenAI image links
      if (lastGroupOpenAi && /^[+@]?\d{1,2}$/.test(trimmed)) {
        continue;
      }

      if (trimmed !== "" && result.length > 0 && result[result.length - 1].trim() !== "") {
        result.push("");
      }
      inConvertedGroup = false;
      lastGroupOpenAi = false;
    }

    result.push(cur.text);
  }

  return result.join("\n");
}

export function looksLikeMarkdownOrMath(text: string): boolean {
  if (!text || text.trim().length < 2) return false;
  return MD_DETECT_RE.test(text);
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtml(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizeLatex(rawTex: string, unescapeMarkdown: boolean): string {
  let tex = rawTex.trim();
  // Fix double-backslash before LaTeX escaped symbols (\\% -> \%, \\& -> \&, \\# -> \#)
  tex = tex.replace(/\\\\([%#$&])/g, "\\$1");
  // Always fix markdown-escaped subscripts/superscripts like \_{i=1} or \^{N}
  tex = tex.replace(/\\(_\{)/g, "$1").replace(/\\(\^\{)/g, "$1");
  if (unescapeMarkdown) {
    // Unescape markdown punctuation that LLMs/converters escape inside \\[...\\] and \\(...\\)
    tex = tex.replace(/\\([_*~])/g, "$1");
  }
  return tex;
}

export interface ResolvedLocalImage {
  src: string;
  localPath: string;
}

function isLocalFileRef(src: string): string | null {
  if (/^file:\/\//i.test(src)) {
    const decoded = decodeURI(src.replace(/^file:\/+/i, ""));
    return decoded.replace(/\//g, "\\");
  }
  if (/^[a-zA-Z]:[\\/]/.test(src)) {
    return decodeURI(src).replace(/\//g, "\\");
  }
  return null;
}

export interface MarkdownParseOptions {
  parseQaCards?: boolean;
}

const EXPLICIT_Q_LINE_RE =
  /^\s*(?:#{1,6}\s*)?(?:[-*+]\s*)?(?:\*\*|__)?(?:\d{1,3}\s*[.)]\s*)?(?:\*\*|__)?(?:Q(?:\s*\d+)?|Question(?:\s*\d+)?)(?:\*\*|__)?\s*[:.\-—]\s*(.*)$/i;
const NUMBERED_Q_LINE_RE = /^\s*(?:#{1,6}\s*)?(?:\d{1,3})\s*[.)]\s+(.+)$/;
const EXPLICIT_A_LINE_RE =
  /^\s*(?:#{1,6}\s*)?(?:[-*+]\s*)?(?:\*\*|__)?(?:(?:Answer|Ans)(?:\*\*|__)?\s*[:.\-—]|A(?:\*\*|__)?\s*[:\-—])\s*(.*)$/i;
const QA_END_COMMENT_RE = /^\s*<!--\s*\/qa\s*-->\s*$/i;

function stripEdgeBold(s: string): string {
  let t = s.trim();
  // Handle **Q1. Foo?** or **Answer:** trailing/leading bold markers
  if (t.startsWith("**") && t.endsWith("**") && t.length >= 4) {
    t = t.slice(2, -2).trim();
  } else if (t.startsWith("__") && t.endsWith("__") && t.length >= 4) {
    t = t.slice(2, -2).trim();
  }
  // Remove stray closing bold left over after "**Q1:** Question text" or "**Answer:** text"
  if (!t.includes("**")) return t;
  if (/^\*\*\s*$/.test(t)) return "";
  if (t.startsWith("**") && (t.match(/\*\*/g)?.length ?? 0) === 1) {
    t = t.slice(2).trim();
  }
  return t;
}

function matchExplicitQuestionLine(line: string): string | null {
  const m = line.match(EXPLICIT_Q_LINE_RE);
  if (!m) return null;
  let body = (m[1] ?? "").trim();
  body = stripEdgeBold(body);
  // Also handle "**1. Q: foo?**" or "**Q1:** foo" where bold opened before prefix and closed at end
  body = body.replace(/^\*{1,2}\s*/, "").replace(/\s*\*{1,2}$/, (end) => {
    const count = body.match(/\*\*/g)?.length ?? 0;
    return count % 2 === 1 ? "" : end;
  });
  return body;
}

function matchAnswerLine(line: string): { rest: string } | null {
  const m = line.match(EXPLICIT_A_LINE_RE);
  if (!m) return null;
  let rest = (m[1] ?? "").trim();
  if (rest.startsWith("**") && !rest.slice(2).includes("**")) {
    rest = rest.slice(2).trim();
  }
  if (/^\*\*$/.test(rest)) rest = "";
  return { rest };
}

function analyzeQaStructure(text: string): { explicitQCount: number; explicitACount: number } {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let inFence = false;
  let inMath = false;
  let explicitQCount = 0;
  let explicitACount = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (trimmed === "$$" || trimmed === "\\[" || trimmed === "\\\\[" || trimmed === "\\]" || trimmed === "\\\\]") {
      if (trimmed === "$$") inMath = !inMath;
      else inMath = trimmed === "\\[" || trimmed === "\\\\[";
      continue;
    }
    if (inMath) continue;

    if (matchExplicitQuestionLine(rawLine) !== null) explicitQCount += 1;
    else if (matchAnswerLine(rawLine) !== null) explicitACount += 1;
  }
  return { explicitQCount, explicitACount };
}

export function looksLikeQaPaste(raw: string): boolean {
  if (!raw || raw.trim().length < 3) return false;
  if (/data-qa-card\s*=\s*["']true["']/i.test(raw)) return true;
  const { explicitQCount, explicitACount } = analyzeQaStructure(raw);
  if (explicitQCount >= 2) return true;
  if (explicitACount >= 1) {
    if (explicitQCount >= 1) return true;
    // Also detect numbered / heading question + Answer:
    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    for (const line of lines) {
      if (NUMBERED_Q_LINE_RE.test(line) || /^\s*#{1,6}\s+\S/.test(line)) {
        return true;
      }
      if (matchAnswerLine(line)) break;
    }
  }
  return false;
}

interface FencedToken {
  token: string;
  lang: string;
  code: string;
  raw: string;
}

interface InlineCodeToken {
  token: string;
  code: string;
  raw: string;
}

function makeSafeTokenPrefix(text: string): string {
  let prefix = "FLMTK";
  let n = 0;
  while (text.includes(prefix)) {
    n += 1;
    prefix = `FLMTK${n}X`;
  }
  return prefix;
}

function replaceTokenAll(input: string, token: string, replacement: string): string {
  if (!input.includes(token)) return input;
  return input.split(token).join(replacement);
}

function extractFencedCodeBlocks(
  text: string,
  prefix: string,
): { text: string; tokens: FencedToken[] } {
  const lines = text.split("\n");
  const out: string[] = [];
  const tokens: FencedToken[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const openMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
    if (openMatch) {
      const fenceSeq = openMatch[1];
      const fenceChar = fenceSeq[0];
      const fenceLen = fenceSeq.length;
      const info = openMatch[2] ?? "";
      // CommonMark: backtick fence info strings cannot contain backticks (prevents ```inline``` false fence)
      if (fenceChar === "`" && info.includes("`")) {
        out.push(line);
        i += 1;
        continue;
      }

      const lang = info.trim().split(/\s+/)[0] ?? "";
      const codeLines: string[] = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const cand = lines[j];
        const closeMatch = cand.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
          closed = true;
          break;
        }
        codeLines.push(cand);
        j += 1;
      }

      // If unclosed and only 1 line left or empty? Still treat as fenced block up to EOF so partial pastes stay safe
      const rawBlock = lines.slice(i, closed ? j + 1 : lines.length).join("\n");
      const token = `${prefix}FENCE${tokens.length}END`;
      tokens.push({ token, lang, code: codeLines.join("\n"), raw: rawBlock });
      out.push("", token, "");
      i = closed ? j + 1 : lines.length;
      continue;
    }

    out.push(line);
    i += 1;
  }

  return { text: out.join("\n"), tokens };
}

function extractInlineCodeSpans(
  text: string,
  prefix: string,
): { text: string; tokens: InlineCodeToken[] } {
  const tokens: InlineCodeToken[] = [];
  const lines = text.split("\n");

  const processedLines = lines.map((line) => {
    if (!line.includes("`")) return line;
    let out = "";
    let i = 0;
    while (i < line.length) {
      if (line[i] !== "`") {
        out += line[i];
        i += 1;
        continue;
      }

      // Count opening backtick run
      let openEnd = i;
      while (openEnd < line.length && line[openEnd] === "`") {
        openEnd += 1;
      }
      const tickLen = openEnd - i;

      // Find matching closing backtick run of exact same length on this line
      let scan = openEnd;
      let matchStart = -1;
      let matchEnd = -1;
      while (scan < line.length) {
        if (line[scan] !== "`") {
          scan += 1;
          continue;
        }
        let runEnd = scan;
        while (runEnd < line.length && line[runEnd] === "`") {
          runEnd += 1;
        }
        if (runEnd - scan === tickLen) {
          matchStart = scan;
          matchEnd = runEnd;
          break;
        }
        scan = runEnd;
      }

      if (matchStart >= 0) {
        let code = line.slice(openEnd, matchStart);
        // CommonMark space trimming when both sides have spaces and content isn't all spaces
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) {
          code = code.slice(1, -1);
        }
        const rawSlice = line.slice(i, matchEnd);
        const token = `${prefix}ICODE${tokens.length}END`;
        tokens.push({ token, code, raw: rawSlice });
        out += token;
        i = matchEnd;
      } else {
        // Unclosed backtick run: keep literal characters so it never bleeds across lines
        out += line.slice(i, openEnd);
        i = openEnd;
      }
    }
    return out;
  });

  return { text: processedLines.join("\n"), tokens };
}

function isSimpleMarkdownBody(
  raw: string,
  resolveLocalImage?: (fsPath: string) => ResolvedLocalImage | null,
): string {
  let text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const tokenPrefix = makeSafeTokenPrefix(text);

  // 1. Protect fenced code blocks (``` and ~~~) and inline code spans (`...`, ``...``)
  const fenceRes = extractFencedCodeBlocks(text, tokenPrefix);
  text = fenceRes.text;
  const fencedTokens = fenceRes.tokens;

  const icodeRes = extractInlineCodeSpans(text, tokenPrefix);
  text = icodeRes.text;
  const inlineCodeTokens = icodeRes.tokens;

  const mathTokens: { token: string; display: boolean; tex: string }[] = [];
  const tokenPattern = new RegExp(`${tokenPrefix}(?:FENCE|ICODE)\\d+END`);
  const restoreRawTokensInTex = (s: string): string => {
    let res = s;
    for (const f of fencedTokens) res = replaceTokenAll(res, f.token, f.raw);
    for (const c of inlineCodeTokens) res = replaceTokenAll(res, c.token, c.raw);
    return res;
  };

  // 2a. Extract double-escaped Markdown LaTeX blocks \\[...\\] and single-line \\(...\\) first
  text = text.replace(/\\\\\[([\s\S]*?)\\\\\]/g, (_m, g1) => {
    const tex = normalizeLatex(restoreRawTokensInTex(g1 ?? ""), true);
    const token = `${tokenPrefix}MATH${mathTokens.length}END`;
    mathTokens.push({ token, display: true, tex });
    return `\n\n${token}\n\n`;
  });

  text = text.replace(/\\\\\(([^\n]*?)\\\\\)/g, (full, g1) => {
    if (tokenPattern.test(g1 ?? "")) return full;
    const tex = normalizeLatex(g1 ?? "", true);
    const token = `${tokenPrefix}MATH${mathTokens.length}END`;
    mathTokens.push({ token, display: false, tex });
    return token;
  });

  // 2b. Extract standard ChatGPT \[...\] / $$...$$ and single-line \(...\) / $...$
  text = text.replace(/\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g, (_m, g1, g2) => {
    const tex = normalizeLatex(restoreRawTokensInTex(g1 ?? g2 ?? ""), false);
    const token = `${tokenPrefix}MATH${mathTokens.length}END`;
    mathTokens.push({ token, display: true, tex });
    return `\n\n${token}\n\n`;
  });

  text = text.replace(
    /\\\(([^\n]*?)\\\)|(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)(?<!\\)\$/g,
    (full, g1, g2) => {
      const inner = g1 ?? g2 ?? "";
      // Never swallow inline-code or fenced-code tokens across an unclosed $ or \(
      if (tokenPattern.test(inner)) return full;
      const tex = normalizeLatex(inner, false);
      const token = `${tokenPrefix}MATH${mathTokens.length}END`;
      mathTokens.push({ token, display: false, tex });
      return token;
    },
  );

  // Convert standalone remote image links (e.g. ChatGPT [alt](https://images.openai.com/...)) into image syntax
  text = normalizeRemoteImageLinkLines(text);

  // Ensure blank line before list items if ChatGPT omitted one (e.g. after "Where:")
  text = text.replace(/([^\n])\n(\s*(?:[-*+]|\d+\.)\s+)/g, "$1\n\n$2");

  // Task items marker normalization before marked
  const taskUnchecked = `${tokenPrefix}TASKUNCHECKED`;
  const taskChecked = `${tokenPrefix}TASKCHECKED`;
  text = text.replace(/^(\s*[-*+]\s+)\[ \]\s+/gm, `$1${taskUnchecked} `);
  text = text.replace(/^(\s*[-*+]\s+)\[[xX]\]\s+/gm, `$1${taskChecked} `);

  let html = marked.parse(text, { gfm: true, breaks: true, async: false }) as string;

  // Convert task lists to TipTap taskList / taskItem markup
  html = html.replace(
    /<ul>([\s\S]*?)<\/ul>/g,
    (full, inner) => {
      if (inner.includes(taskUnchecked) || inner.includes(taskChecked)) {
        const converted = inner
          .replace(new RegExp(`<li>${taskUnchecked} `, "g"), '<li data-type="taskItem" data-checked="false"><p>')
          .replace(new RegExp(`<li>${taskChecked} `, "g"), '<li data-type="taskItem" data-checked="true"><p>')
          .replace(/<\/li>/g, "</p></li>");
        return `<ul data-type="taskList">${converted}</ul>`;
      }
      return full;
    },
  );

  // Restore inline code, fenced code blocks, and KaTeX math using $-safe string splits
  for (const { token, code } of inlineCodeTokens) {
    html = replaceTokenAll(html, token, `<code>${escapeHtml(code)}</code>`);
  }

  for (const { token, lang, code } of fencedTokens) {
    const cls = lang ? ` class="language-${escapeAttr(lang)}"` : "";
    const pre = `<pre><code${cls}>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`;
    html = replaceTokenAll(html, `<p>${token}</p>`, pre);
    html = html.replace(new RegExp(`<p>\\s*${token}\\s*</p>`, "g"), () => pre);
    html = replaceTokenAll(html, token, pre);
  }

  for (const { token, display, tex } of mathTokens) {
    if (display) {
      const tag = `<div data-math-block="true" data-tex="${escapeAttr(tex)}"></div>`;
      html = replaceTokenAll(html, `<p>${token}</p>`, tag);
      html = html.replace(new RegExp(`<p>\\s*${token}\\s*</p>`, "g"), () => tag);
      html = replaceTokenAll(html, token, tag);
    } else {
      const tag = `<span data-math-inline="true" data-tex="${escapeAttr(tex)}"></span>`;
      html = replaceTokenAll(html, token, tag);
    }
  }

  // Convert local file / AppData image paths into asset:// URLs with data-local-path
  if (resolveLocalImage) {
    html = html.replace(
      /<img\b([^>]*?)\ssrc=["']([^"']+)["']([^>]*)>/gi,
      (full, before, src, after) => {
        const fsPath = isLocalFileRef(src);
        if (!fsPath) return full;
        const resolved = resolveLocalImage(fsPath);
        if (!resolved) return full;
        return `<img${before} src="${escapeAttr(resolved.src)}" data-local-path="${escapeAttr(resolved.localPath)}"${after}>`;
      },
    );
  }

  // Normalize pasted HTML:
  // 1) Convert empty-header GFM pipe tables back into Bento columnLayout blocks
  // 2) Wrap multi-image lines into ImageRow containers so side-by-side images stay horizontal
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");

    const wrapSideBySideImages = (container: Element) => {
      container.querySelectorAll("p").forEach((p) => {
        const imgs = Array.from(p.children).filter((c) => c.tagName === "IMG");
        if (imgs.length >= 2) {
          const nonEmptyText = Array.from(p.childNodes).some(
            (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0,
          );
          if (!nonEmptyText) {
            const row = doc.createElement("div");
            row.setAttribute("data-folium-image-row", "true");
            imgs.forEach((img) => row.appendChild(img));
            p.replaceWith(row);
          }
        }
      });
    };

    wrapSideBySideImages(doc.body);

    doc.querySelectorAll("table").forEach((tbl) => {
      const ths = Array.from(tbl.querySelectorAll("thead tr th"));
      if (ths.length < 2) return;
      const allHeadersEmpty = ths.every(
        (th) => (th.textContent ?? "").trim() === "" && th.children.length === 0,
      );
      if (!allHeadersEmpty) return;
      const bodyRows = Array.from(tbl.querySelectorAll("tbody tr"));
      if (bodyRows.length === 0) return;

      const wrapper = doc.createElement("div");
      wrapper.setAttribute("data-folium-columns", "true");
      const firstRowTds = Array.from(bodyRows[0].querySelectorAll("td"));
      firstRowTds.forEach((td, colIdx) => {
        const col = doc.createElement("div");
        col.setAttribute("data-folium-column", "true");
        col.setAttribute("data-weight", "1");
        // Combine corresponding cells across rows if table had multiple body rows
        const colHtmlParts = bodyRows
          .map((r) => r.querySelectorAll("td")[colIdx]?.innerHTML ?? "")
          .filter(Boolean);
        const rawCellHtml = colHtmlParts.join("<br>");
        const segments = rawCellHtml.split(/<br\s*\/?>/i);
        const imgsInCol: Element[] = [];
        for (const seg of segments) {
          const trimmedSeg = seg.trim();
          if (!trimmedSeg) continue;
          const p = doc.createElement("p");
          p.innerHTML = trimmedSeg;
          const pImgs = Array.from(p.children).filter((c) => c.tagName === "IMG");
          const nonImgText = Array.from(p.childNodes).some(
            (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0,
          );
          if (pImgs.length === 1 && !nonImgText && p.children.length === 1) {
            imgsInCol.push(pImgs[0]);
          } else {
            col.appendChild(p);
          }
        }
        // Strict column rule: either 1 complete image OR text blocks
        if (imgsInCol.length > 0 && col.children.length === 0) {
          col.appendChild(imgsInCol[0]);
        } else if (col.children.length === 0) {
          col.appendChild(doc.createElement("p"));
        }
        wrapper.appendChild(col);
      });
      tbl.replaceWith(wrapper);
    });

    html = doc.body.innerHTML;
  }

  return html;
}

function tryConvertRawToQaHtml(
  raw: string,
  resolveLocalImage?: (fsPath: string) => ResolvedLocalImage | null,
): string | null {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!looksLikeQaPaste(normalized)) return null;
  if (/data-qa-card\s*=\s*["']true["']/i.test(normalized)) return null;

  const lines = normalized.split("\n");
  const { explicitQCount, explicitACount } = analyzeQaStructure(normalized);
  const allowNumberedAsQ = explicitACount >= 1 && explicitQCount === 0;

  interface ParsedQaEntry {
    kind: "qa";
    qLines: string[];
    aLines: string[];
    explicitAnswer: boolean;
  }
  interface NormalEntry {
    kind: "normal";
    lines: string[];
  }
  const entries: (ParsedQaEntry | NormalEntry)[] = [];
  let normalBuf: string[] = [];
  let currentQa: ParsedQaEntry | null = null;
  let inAnswer = false;
  let inFence = false;
  let inMath = false;

  const flushNormal = () => {
    const joined = normalBuf.join("\n").trim();
    if (joined) entries.push({ kind: "normal", lines: [...normalBuf] });
    normalBuf = [];
  };

  const flushQa = () => {
    if (!currentQa) return;
    // Remove decorative trailing --- divider at end of answer
    while (currentQa.aLines.length > 0 && /^\s*$/.test(currentQa.aLines[currentQa.aLines.length - 1])) {
      currentQa.aLines.pop();
    }
    if (currentQa.aLines.length > 0 && /^\s*[-*_]{3,}\s*$/.test(currentQa.aLines[currentQa.aLines.length - 1])) {
      currentQa.aLines.pop();
    }
    while (currentQa.aLines.length > 0 && /^\s*$/.test(currentQa.aLines[currentQa.aLines.length - 1])) {
      currentQa.aLines.pop();
    }
    // If no explicit Answer: marker was used (e.g. "Q1. Title\n\nAnswer paragraph..."),
    // split first paragraph/heading as Question and remaining blocks as Answer.
    if (!currentQa.explicitAnswer && currentQa.qLines.length > 1) {
      let splitIdx = 1;
      // Keep first line (+ contiguous non-empty lines before first blank line) in Question
      while (splitIdx < currentQa.qLines.length && currentQa.qLines[splitIdx].trim() !== "") {
        splitIdx += 1;
      }
      currentQa.aLines = currentQa.qLines.slice(splitIdx).concat(currentQa.aLines);
      currentQa.qLines = currentQa.qLines.slice(0, splitIdx);
    }
    entries.push(currentQa);
    currentQa = null;
    inAnswer = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      if (currentQa) {
        (inAnswer ? currentQa.aLines : currentQa.qLines).push(rawLine);
      } else {
        normalBuf.push(rawLine);
      }
      continue;
    }

    if (!inFence && (trimmed === "$$" || trimmed === "\\[" || trimmed === "\\\\[" || trimmed === "\\]" || trimmed === "\\\\]")) {
      if (trimmed === "$$") inMath = !inMath;
      else inMath = trimmed === "\\[" || trimmed === "\\\\[";
      if (currentQa) {
        (inAnswer ? currentQa.aLines : currentQa.qLines).push(rawLine);
      } else {
        normalBuf.push(rawLine);
      }
      continue;
    }

    if (inFence || inMath) {
      if (currentQa) {
        (inAnswer ? currentQa.aLines : currentQa.qLines).push(rawLine);
      } else {
        normalBuf.push(rawLine);
      }
      continue;
    }

    if (currentQa && QA_END_COMMENT_RE.test(rawLine)) {
      flushQa();
      continue;
    }

    const explicitQ = matchExplicitQuestionLine(rawLine);
    if (explicitQ !== null) {
      flushNormal();
      flushQa();
      currentQa = {
        kind: "qa",
        qLines: explicitQ ? [explicitQ] : [],
        aLines: [],
        explicitAnswer: false,
      };
      inAnswer = false;
      continue;
    }

    if (allowNumberedAsQ) {
      const numMatch = rawLine.match(NUMBERED_Q_LINE_RE);
      if (numMatch) {
        flushNormal();
        flushQa();
        currentQa = {
          kind: "qa",
          qLines: [stripEdgeBold(numMatch[1])],
          aLines: [],
          explicitAnswer: false,
        };
        inAnswer = false;
        continue;
      }
    }

    if (currentQa && !inAnswer) {
      const ansMatch = matchAnswerLine(rawLine);
      if (ansMatch) {
        currentQa.explicitAnswer = true;
        inAnswer = true;
        if (ansMatch.rest) currentQa.aLines.push(ansMatch.rest);
        continue;
      }
    }

    if (currentQa) {
      (inAnswer ? currentQa.aLines : currentQa.qLines).push(rawLine);
    } else {
      normalBuf.push(rawLine);
    }
  }

  flushNormal();
  flushQa();

  const qaCount = entries.filter((e) => e.kind === "qa").length;
  if (qaCount === 0) return null;

  const htmlParts: string[] = [];
  for (const entry of entries) {
    if (entry.kind === "normal") {
      htmlParts.push(isSimpleMarkdownBody(entry.lines.join("\n"), resolveLocalImage));
    } else {
      const qMd = entry.qLines.join("\n").trim();
      const aMd = entry.aLines.join("\n").trim();
      const qHtml = qMd ? isSimpleMarkdownBody(qMd, resolveLocalImage) : "<p></p>";
      const aHtml = aMd ? isSimpleMarkdownBody(aMd, resolveLocalImage) : "<p></p>";
      htmlParts.push(
        `<div data-qa-card="true">` +
          `<div data-qa-question="true">${qHtml || "<p></p>"}</div>` +
          `<div data-qa-answer="true">${aHtml || "<p></p>"}</div>` +
          `</div>`,
      );
    }
  }
  return htmlParts.join("");
}

export function markdownAndLatexToHtml(
  raw: string,
  resolveLocalImage?: (fsPath: string) => ResolvedLocalImage | null,
  options?: MarkdownParseOptions,
): string {
  if (options?.parseQaCards) {
    const qaHtml = tryConvertRawToQaHtml(raw, resolveLocalImage);
    if (qaHtml !== null) return qaHtml;
  }
  return isSimpleMarkdownBody(raw, resolveLocalImage);
}

function cleanTexForExport(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/\\\\([%#$&])/g, "\\$1")
    .replace(/\\(_\{)/g, "$1")
    .replace(/\\(\^\{)/g, "$1");
}

function formatImageMarkdown(node: JSONContent): string {
  const src: string = node.attrs?.src ?? "";
  const localPath: string = node.attrs?.["data-local-path"] ?? "";
  const alt = node.attrs?.alt || "image";
  const rawW = node.attrs?.width;
  const rawH = node.attrs?.height;
  const width =
    typeof rawW === "number" ? rawW : rawW ? parseInt(String(rawW), 10) : NaN;
  const height =
    typeof rawH === "number" ? rawH : rawH ? parseInt(String(rawH), 10) : NaN;

  let target = src;
  if (localPath) {
    const normalized = localPath.replace(/\\/g, "/");
    target = /\s/.test(normalized) ? encodeURI(normalized) : normalized;
  }

  const hasW = !Number.isNaN(width) && width > 0;
  const hasH = !Number.isNaN(height) && height > 0;
  if (hasW || hasH) {
    const dims = [
      hasW ? `width="${Math.round(width)}"` : "",
      hasH ? `height="${Math.round(height)}"` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `<img src="${escapeAttr(target)}" alt="${escapeAttr(alt)}" ${dims} />`;
  }
  return `![${alt}](${target})`;
}

function serializeInline(nodes: JSONContent[] | undefined): string {
  if (!nodes) return "";
  const parts: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const prev = i > 0 ? nodes[i - 1] : null;
    if (node.type === "hardBreak") {
      parts.push("\n");
    } else if (node.type === "mathInline") {
      parts.push(`$${cleanTexForExport(node.attrs?.tex)}$`);
    } else if (node.type === "image") {
      if (prev?.type === "image") parts.push(" ");
      parts.push(formatImageMarkdown(node));
    } else if (node.type === "text") {
      let txt = node.text ?? "";
      const marks = node.marks ?? [];
      const hasCode = marks.some((m) => m.type === "code");
      if (hasCode) {
        let maxRun = 0;
        for (const m of txt.matchAll(/`+/g)) {
          if (m[0].length > maxRun) maxRun = m[0].length;
        }
        const fence = "`".repeat(maxRun + 1);
        const needsPad = maxRun > 0 && (txt.startsWith("`") || txt.endsWith("`"));
        txt = needsPad ? `${fence} ${txt} ${fence}` : `${fence}${txt}${fence}`;
      } else {
        const link = marks.find((m) => m.type === "link");
        if (link) txt = `[${txt}](${link.attrs?.href ?? ""})`;
        if (marks.some((m) => m.type === "strike")) txt = `~~${txt}~~`;
        if (marks.some((m) => m.type === "bold")) txt = `**${txt}**`;
        if (marks.some((m) => m.type === "italic")) txt = `*${txt}*`;
        if (marks.some((m) => m.type === "underline") && !link) txt = `<u>${txt}</u>`;
      }
      parts.push(txt);
    } else {
      parts.push(serializeInline(node.content));
    }
  }
  return parts.join("");
}

function serializeTableCellBlocks(blocks: JSONContent[] | undefined): string[] {
  if (!blocks || blocks.length === 0) return [];
  const parts: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case "paragraph": {
        const text = serializeInline(b.content).trim();
        if (text) parts.push(text.replace(/\n+/g, "<br>"));
        break;
      }
      case "heading": {
        const text = serializeInline(b.content).trim();
        if (text) {
          const single = text.replace(/\n+/g, "<br>");
          parts.push(single.startsWith("**") ? single : `**${single}**`);
        }
        break;
      }
      case "image": {
        parts.push(formatImageMarkdown(b));
        break;
      }
      case "imageRow": {
        const rowImgs = (b.content ?? []).map((img) => formatImageMarkdown(img)).filter(Boolean);
        if (rowImgs.length > 0) parts.push(rowImgs.join(" "));
        break;
      }
      case "columnLayout": {
        // Nested layouts linearize cleanly inside an outer GFM table cell without breaking row syntax
        const subParts = (b.content ?? [])
          .flatMap((col) => serializeTableCellBlocks(col.content))
          .filter(Boolean);
        parts.push(...subParts);
        break;
      }
      case "mathInline": {
        parts.push(`$${cleanTexForExport(b.attrs?.tex)}$`);
        break;
      }
      case "mathBlock": {
        const tex = cleanTexForExport(b.attrs?.tex).replace(/\s*\n+\s*/g, " ");
        if (tex) parts.push(`$$${tex}$$`);
        break;
      }
      case "codeBlock": {
        const code = (b.content ?? []).map((c) => c.text ?? "").join("").trim().replace(/\n+/g, " ");
        if (code) parts.push(`\`${code}\``);
        break;
      }
      case "blockquote": {
        const inner = serializeTableCellBlocks(b.content);
        if (inner.length > 0) parts.push(`> ${inner.join("<br>")}`);
        break;
      }
      case "horizontalRule": {
        parts.push("---");
        break;
      }
      case "bulletList": {
        for (const item of b.content ?? []) {
          const inner = serializeTableCellBlocks(item.content).join("<br>");
          if (inner) parts.push(`- ${inner}`);
        }
        break;
      }
      case "orderedList": {
        let num = Number(b.attrs?.start ?? 1);
        for (const item of b.content ?? []) {
          const inner = serializeTableCellBlocks(item.content).join("<br>");
          if (inner) parts.push(`${num}. ${inner}`);
          num += 1;
        }
        break;
      }
      case "taskList": {
        for (const item of b.content ?? []) {
          const mark = item.attrs?.checked ? "[x]" : "[ ]";
          const inner = serializeTableCellBlocks(item.content).join("<br>");
          if (inner) parts.push(`- ${mark} ${inner}`);
        }
        break;
      }
      default: {
        if (b.content) {
          const inner = serializeInline(b.content).trim();
          if (inner) parts.push(inner);
        }
        break;
      }
    }
  }
  return parts;
}

function serializeBlocks(nodes: JSONContent[] | undefined, listDepth = 0): string[] {
  if (!nodes) return [];
  const out: string[] = [];
  let inlineBuf: JSONContent[] = [];
  const flushInline = () => {
    if (inlineBuf.length > 0) {
      out.push(serializeInline(inlineBuf));
      inlineBuf = [];
    }
  };

  for (const node of nodes) {
    if (
      node.type === "text" ||
      node.type === "mathInline" ||
      node.type === "hardBreak"
    ) {
      inlineBuf.push(node);
      continue;
    }
    flushInline();
    switch (node.type) {
      case "image": {
        out.push(formatImageMarkdown(node), "");
        break;
      }
      case "imageRow": {
        const rowImgs = (node.content ?? []).map((img) => formatImageMarkdown(img)).filter(Boolean);
        if (rowImgs.length > 0) out.push(rowImgs.join(" "), "");
        break;
      }
      case "heading": {
        const lvl = node.attrs?.level ?? 1;
        const text = serializeInline(node.content).trim();
        out.push(`${"#".repeat(lvl)} ${text}`, "");
        break;
      }
      case "paragraph": {
        const text = serializeInline(node.content);
        if (listDepth > 0) {
          out.push(text);
        } else {
          out.push(text, "");
        }
        break;
      }
      case "mathBlock": {
        out.push("$$", cleanTexForExport(node.attrs?.tex), "$$", "");
        break;
      }
      case "codeBlock": {
        const lang = node.attrs?.language ?? "";
        const code = (node.content ?? []).map((c) => c.text ?? "").join("");
        out.push(`\`\`\`${lang}`, code, "```", "");
        break;
      }
      case "blockquote": {
        const innerLines = serializeBlocks(node.content, 0)
          .filter((l, i, arr) => !(l === "" && i === arr.length - 1));
        for (const l of innerLines) {
          out.push(l ? `> ${l}` : ">");
        }
        out.push("");
        break;
      }
      case "horizontalRule": {
        out.push("---", "");
        break;
      }
      case "bulletList": {
        for (const item of node.content ?? []) {
          const parts = serializeBlocks(item.content, listDepth + 1);
          const indent = "  ".repeat(listDepth);
          if (parts.length > 0) {
            out.push(`${indent}- ${parts[0]}`);
            for (const extra of parts.slice(1)) {
              out.push(extra.startsWith("  ") || extra.startsWith("- ") || /^\d+\./.test(extra) ? extra : `${indent}  ${extra}`);
            }
          }
        }
        if (listDepth === 0) out.push("");
        break;
      }
      case "orderedList": {
        let num = Number(node.attrs?.start ?? 1);
        for (const item of node.content ?? []) {
          const parts = serializeBlocks(item.content, listDepth + 1);
          const indent = "  ".repeat(listDepth);
          if (parts.length > 0) {
            out.push(`${indent}${num}. ${parts[0]}`);
            for (const extra of parts.slice(1)) {
              out.push(extra.startsWith("  ") || extra.startsWith("- ") || /^\d+\./.test(extra) ? extra : `${indent}  ${extra}`);
            }
          }
          num += 1;
        }
        if (listDepth === 0) out.push("");
        break;
      }
      case "taskList": {
        for (const item of node.content ?? []) {
          const checked = Boolean(item.attrs?.checked);
          const parts = serializeBlocks(item.content, listDepth + 1);
          const indent = "  ".repeat(listDepth);
          const mark = checked ? "[x]" : "[ ]";
          if (parts.length > 0) {
            out.push(`${indent}- ${mark} ${parts[0]}`);
            for (const extra of parts.slice(1)) {
              out.push(`${indent}  ${extra}`);
            }
          }
        }
        if (listDepth === 0) out.push("");
        break;
      }
      case "table": {
        const rows = node.content ?? [];
        if (rows.length === 0) break;
        const alignments: string[] = [];
        const firstRowCells = rows[0].content ?? [];
        for (const cell of firstRowCells) {
          const p = cell.content?.[0];
          const align = p?.attrs?.textAlign || cell.attrs?.textAlign || "left";
          if (align === "center") alignments.push(":---:");
          else if (align === "right") alignments.push("---:");
          else alignments.push(":---");
        }
        rows.forEach((row, rIdx) => {
          const cells = (row.content ?? []).map((cell) => {
            const cellText = serializeTableCellBlocks(cell.content)
              .filter(Boolean)
              .join("<br>")
              .replace(/(?<!\\)\|/g, "\\|");
            return cellText || " ";
          });
          out.push(`| ${cells.join(" | ")} |`);
          if (rIdx === 0) {
            out.push(`| ${alignments.join(" | ")} |`);
          }
        });
        out.push("");
        break;
      }
      case "columnLayout": {
        const cols = node.content ?? [];
        if (cols.length === 0) break;
        const headers = cols.map(() => " ").join(" | ");
        const aligns = cols.map(() => ":---").join(" | ");
        const cells = cols.map((col) => {
          const txt = serializeTableCellBlocks(col.content)
            .filter(Boolean)
            .join("<br>")
            .replace(/\\?\|/g, "\\|");
          return txt || " ";
        });
        out.push(`| ${headers} |`);
        out.push(`| ${aligns} |`);
        out.push(`| ${cells.join(" | ")} |`);
        out.push("");
        break;
      }
      case "qaCard": {
        const qNode = (node.content ?? []).find((c) => c.type === "qaQuestion");
        const aNode = (node.content ?? []).find((c) => c.type === "qaAnswer");

        const qLines = serializeBlocks(qNode?.content, 0);
        while (qLines.length > 0 && qLines[qLines.length - 1] === "") qLines.pop();

        if (qLines.length > 0) {
          const first = qLines[0];
          const headingMatch = first.match(/^#{1,6}\s+(.*)$/);
          const rawFirst = (headingMatch ? headingMatch[1] : first)
            .replace(/^(?:Q\s*:\s*)+/i, "")
            .trim();
          const isComplexFirst =
            first.startsWith("```") ||
            first.startsWith("$$") ||
            first.startsWith("|") ||
            first.startsWith("![");
          if (!isComplexFirst && rawFirst) {
            out.push(`### Q: ${rawFirst}`);
            if (qLines.length > 1) {
              out.push("");
              out.push(...qLines.slice(1));
            }
          } else {
            out.push("### Q:", "", ...qLines);
          }
        } else {
          out.push("### Q:");
        }

        out.push("", "**Answer:**", "");

        const aLines = serializeBlocks(aNode?.content, 0);
        while (aLines.length > 0 && aLines[aLines.length - 1] === "") aLines.pop();
        if (aLines.length > 0) {
          out.push(...aLines);
        }
        out.push("");
        break;
      }
      default:
        break;
    }
  }
  flushInline();

  return out;
}

export interface BlockLineRange {
  blockIndex: number;
  startLine: number;
  endLine: number;
}

export function tiptapJsonToMarkdownWithLineMap(doc: JSONContent): {
  markdown: string;
  blockLineRanges: BlockLineRange[];
} {
  const nodes = doc.content ?? [];
  const allLines: string[] = [];
  const blockLineRanges: BlockLineRange[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const startLine = allLines.length;
    const rawBlockLines = serializeBlocks([nodes[i]], 0);
    if (nodes[i]?.type === "qaCard") {
      const nextNode = nodes[i + 1];
      if (nextNode && nextNode.type !== "qaCard") {
        while (rawBlockLines.length > 0 && rawBlockLines[rawBlockLines.length - 1] === "") {
          rawBlockLines.pop();
        }
        rawBlockLines.push("<!-- /qa -->", "");
      }
    }
    // Flatten any embedded newlines (e.g. multi-line codeBlock, mathBlock, hardBreak)
    // so line indices match `markdown.split("\n")` 1-to-1.
    const flatBlockLines = rawBlockLines.flatMap((entry) => entry.split("\n"));
    allLines.push(...flatBlockLines);

    // Measure endLine at the last non-trailing-blank line of this block
    let lastContentOffset = flatBlockLines.length - 1;
    while (lastContentOffset > 0 && flatBlockLines[lastContentOffset] === "") {
      lastContentOffset -= 1;
    }
    const endLine = startLine + Math.max(0, lastContentOffset);
    blockLineRanges.push({ blockIndex: i, startLine, endLine });
  }

  while (allLines.length > 0 && allLines[allLines.length - 1] === "") {
    allLines.pop();
  }
  const markdown = allLines.length ? allLines.join("\n") + "\n" : "";
  return { markdown, blockLineRanges };
}

export function tiptapJsonToMarkdown(doc: JSONContent): string {
  return tiptapJsonToMarkdownWithLineMap(doc).markdown;
}

export function sliceToMarkdown(slice: {
  content: { toJSON(): JSONContent[] | null };
}): string {
  const jsonNodes = (slice.content.toJSON() as JSONContent[] | null) ?? [];
  if (jsonNodes.length === 0) return "";
  const markdown = tiptapJsonToMarkdown({ type: "doc", content: jsonNodes });
  return markdown.replace(/\n+$/, "");
}
