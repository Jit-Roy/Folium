import React from "react";
import { api } from "../api";
import { renderKatexToHtml } from "../lib/katexExtension";

interface SafeAgentMarkdownProps {
  markdown: string;
}

/**
 * Safely renders agent Markdown + KaTeX as React JSX elements:
 * - No raw HTML execution or arbitrary dangerouslySetInnerHTML
 * - No remote http(s) images fetched/rendered
 * - External http(s) links open via Tauri shell
 */
export const SafeAgentMarkdown: React.FC<SafeAgentMarkdownProps> = React.memo(({ markdown }) => {
  if (!markdown.trim()) return null;
  const blocks = parseBlocks(markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
  return (
    <div
      style={{
        color: "#E4E2E7",
        fontSize: 12.5,
        lineHeight: 1.55,
        wordBreak: "break-word",
        overflowWrap: "anywhere",
      }}
    >
      {blocks.map((b, idx) => renderBlock(b, idx))}
    </div>
  );
});

type MdBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "math"; tex: string }
  | { type: "blockquote"; lines: string[] }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[]; start: number }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "hr" }
  | { type: "paragraph"; text: string };

function parseBlocks(text: string): MdBlock[] {
  const lines = text.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Strip pure HTML comment lines
    if (/^<!--[\s\S]*?-->$/.test(trimmed)) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^(```|~~~)(.*)$/);
    if (fenceMatch) {
      const delim = fenceMatch[1];
      const lang = fenceMatch[2].trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(delim)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Block math $$...$$
    if (trimmed.startsWith("$$")) {
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        blocks.push({ type: "math", tex: trimmed.slice(2, -2).trim() });
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length && !lines[i].trim().endsWith("$$")) {
        mathLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        const last = lines[i].trim();
        const before = last.slice(0, -2).trim();
        if (before) mathLines.push(before);
        i++;
      }
      blocks.push({ type: "math", tex: mathLines.join("\n").trim() });
      continue;
    }

    // Horizontal rule
    if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Heading
    const hMatch = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
    if (hMatch) {
      blocks.push({ type: "heading", level: hMatch[1].length, text: hMatch[2].trim() });
      i++;
      continue;
    }

    // GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)+\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", lines: qLines });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (olMatch) {
      const start = parseInt(olMatch[1], 10) || 1;
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*\d+\.\s+(.*)$/);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      blocks.push({ type: "ol", items, start });
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const pLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const t = cur.trim();
      if (
        !t ||
        /^```|^~~~|^\$\$|^\s{0,3}#{1,6}\s+|^\s*>\s?|^\s*[-*+]\s+|^\s*\d+\.\s+|^([-*_])\1{2,}\s*$/.test(
          cur,
        )
      ) {
        break;
      }
      pLines.push(cur);
      i++;
    }
    blocks.push({ type: "paragraph", text: pLines.join("\n") });
  }

  return blocks;
}

function renderBlock(block: MdBlock, key: number): React.ReactNode {
  switch (block.type) {
    case "heading": {
      const sizes = [16, 14.5, 13.5, 13, 12.5, 12];
      return (
        <div
          key={key}
          style={{
            fontSize: sizes[block.level - 1] ?? 13,
            fontWeight: 700,
            color: block.level === 6 ? "#B48EAD" : "#FFFFFF",
            margin: key === 0 ? "0 0 6px 0" : "10px 0 5px 0",
          }}
        >
          {renderInline(block.text)}
        </div>
      );
    }
    case "code":
      return (
        <pre
          key={key}
          style={{
            margin: "6px 0",
            padding: "8px 10px",
            borderRadius: 6,
            backgroundColor: "#161616",
            border: "1px solid #2A2A2A",
            fontFamily: "'Cascadia Code', Consolas, monospace",
            fontSize: 11.5,
            lineHeight: 1.5,
            color: "#CBD5E1",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          <code>{block.code}</code>
        </pre>
      );
    case "math":
      return (
        <div
          key={key}
          style={{ margin: "8px 0", overflowX: "auto" }}
          dangerouslySetInnerHTML={{ __html: renderKatexToHtml(block.tex, true) }}
        />
      );
    case "hr":
      return (
        <hr
          key={key}
          style={{ border: "none", borderTop: "1px solid #2D2D2D", margin: "10px 0" }}
        />
      );
    case "blockquote":
      return (
        <blockquote
          key={key}
          style={{
            margin: "6px 0",
            padding: "4px 10px",
            borderLeft: "3px solid #B48EAD",
            color: "#B5B0BD",
            backgroundColor: "rgba(180,142,173,0.06)",
            borderRadius: "0 4px 4px 0",
          }}
        >
          {block.lines.map((l, idx) => (
            <div key={idx}>{renderInline(l)}</div>
          ))}
        </blockquote>
      );
    case "ul":
      return (
        <ul key={key} style={{ margin: "5px 0", paddingLeft: 18 }}>
          {block.items.map((it, idx) => (
            <li key={idx} style={{ margin: "2px 0" }}>
              {renderInline(it)}
            </li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol key={key} start={block.start} style={{ margin: "5px 0", paddingLeft: 20 }}>
          {block.items.map((it, idx) => (
            <li key={idx} style={{ margin: "2px 0" }}>
              {renderInline(it)}
            </li>
          ))}
        </ol>
      );
    case "table":
      return (
        <div key={key} style={{ overflowX: "auto", margin: "6px 0" }}>
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              fontSize: 11.5,
              border: "1px solid #2C2C2C",
            }}
          >
            <thead>
              <tr style={{ backgroundColor: "#1B1B1B" }}>
                {block.headers.map((h, idx) => (
                  <th
                    key={idx}
                    style={{
                      padding: "5px 8px",
                      textAlign: "left",
                      border: "1px solid #2C2C2C",
                      color: "#FFFFFF",
                      fontWeight: 600,
                    }}
                  >
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {r.map((c, cIdx) => (
                    <td
                      key={cIdx}
                      style={{
                        padding: "5px 8px",
                        border: "1px solid #2C2C2C",
                        color: "#D8D4DE",
                      }}
                    >
                      {renderInline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "paragraph":
      return (
        <p key={key} style={{ margin: key === 0 ? "0 0 6px 0" : "5px 0" }}>
          {renderInline(block.text)}
        </p>
      );
  }
}

function renderInline(text: string): React.ReactNode[] {
  // Strip raw HTML tags cleanly while rendering Markdown formatting & KaTeX math as React nodes
  const safeText = text.replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g, "");
  const nodes: React.ReactNode[] = [];
  const tokenRe =
    /(!\[([^\]]*)\]\(([^)\s]+)\)|`([^`\n]+)`|\$([^$\n]+)\$|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;

  let lastIdx = 0;
  let k = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(safeText)) !== null) {
    if (m.index > lastIdx) {
      nodes.push(safeText.slice(lastIdx, m.index));
    }
    if (m[2] !== undefined && m[3] !== undefined) {
      // Blocked remote image — never fetch external image URL from agent output
      nodes.push(
        <span
          key={k++}
          style={{
            display: "inline-block",
            padding: "1px 6px",
            borderRadius: 4,
            backgroundColor: "#1E1E1E",
            border: "1px solid #333333",
            color: "#888888",
            fontSize: 11,
          }}
        >
          [blocked image: {m[2] || "external"}]
        </span>,
      );
    } else if (m[4] !== undefined) {
      nodes.push(
        <code
          key={k++}
          style={{
            padding: "1px 4px",
            borderRadius: 3,
            backgroundColor: "rgba(226, 199, 146, 0.1)",
            color: "#E2C792",
            fontFamily: "'Cascadia Code', Consolas, monospace",
            fontSize: "0.92em",
          }}
        >
          {m[4]}
        </code>,
      );
    } else if (m[5] !== undefined) {
      nodes.push(
        <span
          key={k++}
          dangerouslySetInnerHTML={{ __html: renderKatexToHtml(m[5], false) }}
        />,
      );
    } else if (m[6] !== undefined) {
      nodes.push(
        <strong key={k++} style={{ color: "#FFFFFF", fontWeight: 700 }}>
          {m[6]}
        </strong>,
      );
    } else if (m[7] !== undefined) {
      nodes.push(
        <em key={k++} style={{ color: "#D8C2DE" }}>
          {m[7]}
        </em>,
      );
    } else if (m[8] !== undefined) {
      nodes.push(<s key={k++}>{m[8]}</s>);
    } else if (m[9] !== undefined && m[10] !== undefined) {
      const href = m[10];
      nodes.push(
        <button
          key={k++}
          type="button"
          className="folium-text-hover"
          onClick={() => api.refBrowserOpenExternal(href).catch(() => {})}
          style={{
            border: "none",
            background: "transparent",
            padding: 0,
            color: "#B48EAD",
            textDecoration: "underline",
            cursor: "pointer",
            fontSize: "inherit",
            fontFamily: "inherit",
          }}
        >
          {m[9]}
        </button>,
      );
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < safeText.length) {
    nodes.push(safeText.slice(lastIdx));
  }
  return nodes;
}
