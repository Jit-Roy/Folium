import assert from "node:assert/strict";
import { createServer } from "vite";

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
  logLevel: "error",
});

try {
  const { tokenizeMarkdownLines } = await vite.ssrLoadModule("/src/lib/markdownHighlight.ts");
  const {
    markdownAndLatexToHtml,
    tiptapJsonToMarkdownWithLineMap,
    tiptapJsonToMarkdown,
    looksLikeMarkdownOrMath,
    looksLikeQaPaste,
  } = await vite.ssrLoadModule("/src/lib/markdown.ts");
  const { computeScrollAnchors, mapScrollPosition } = await vite.ssrLoadModule("/src/lib/scrollSync.ts");
  const {
    computeSha256HexSync,
    planBlockEdit,
    stripDangerousRawHtmlAndRemoteImages,
  } = await vite.ssrLoadModule("/src/lib/aiBlockEdit.ts");
  const { createDefaultAiStatus, transitionAiTabState } = await vite.ssrLoadModule("/src/lib/aiStateMachine.ts");

  test("markdownHighlight: lossless 1:1 reconstruction & all 19 roles covered", () => {
    const sample = [
      "# Main Heading",
      "## Conecpt Of Gerund:",
      "Text with **bold**, *italic*, ~~strike~~, `inline()`, ``double ` tick``, $to + V_1$, \\(a+b\\), \\[c+d\\], [Link](https://example.com), ![Alt](https://example.com/a.png), <!-- cmt -->",
      "- [x] Task item",
      "1. Numbered item",
      "> Quoted **text**",
      "| Col A | Col B |",
      "| :--- | :--- |",
      "| **Swim** | plain |",
      "---",
      "```ts",
      "const x = 1;",
      "",
      "```",
      "$$",
      "\\frac{a}{b} = c",
      "",
      "$$",
      "Final line",
    ].join("\n");

    const rawLines = sample.split("\n");
    const highlighted = tokenizeMarkdownLines(sample);
    assert.equal(highlighted.length, rawLines.length, "line count must match raw textarea lines");

    for (let i = 0; i < rawLines.length; i++) {
      const reconstructed = highlighted[i].spans.map((s) => s.text).join("");
      assert.equal(reconstructed, rawLines[i], `line ${i} drifted`);
    }

    const roles = new Set(highlighted.flatMap((l) => l.spans.map((s) => s.role)));
    for (const expectedRole of [
      "heading-marker",
      "heading",
      "bold",
      "italic",
      "code",
      "math-delim",
      "math",
      "link-text",
      "link-url",
      "list-marker",
      "quote-marker",
      "quote-text",
      "table-sep",
      "hr",
      "fence",
      "code-block",
      "comment",
      "punct",
      "plain",
    ]) {
      assert.ok(roles.has(expectedRole), `missing highlight role: ${expectedRole}`);
    }

    assert.equal(highlighted[10].blockKind, "fence");
    assert.equal(highlighted[11].blockKind, "fence");
    assert.equal(highlighted[12].blockKind, "fence", "blank line inside fence keeps fence blockKind");
    assert.equal(highlighted[13].blockKind, "fence");
    assert.equal(highlighted[14].blockKind, "math");
    assert.equal(highlighted[15].blockKind, "math");
    assert.equal(highlighted[16].blockKind, "math", "blank line inside $$ math keeps math blockKind");
    assert.equal(highlighted[17].blockKind, "math");
  });

  test("markdownHighlight: handles CRLF inputs and unclosed blocks gracefully", () => {
    const crlf = "### Subheading\r\n```python\r\nprint('$not_math$')\r\n";
    const lines = tokenizeMarkdownLines(crlf);
    assert.equal(lines.length, 4);
    assert.equal(lines[0].spans.map((s) => s.text).join(""), "### Subheading");
    assert.equal(lines[2].blockKind, "fence");
    assert.ok(
      lines[2].spans.every((s) => s.role === "code-block"),
      "inside fenced code, $...$ stays code-block rather than math",
    );
  });

  test("markdown: LaTeX subscripts inside prose/lists survive without underscore emphasis or leaked tokens", () => {
    const md = [
      "- (b) The sinking of inanimate objects is called `sink`. Use `sank` ($V_2$) in place of `drowned`.",
      "- (a) Remove `to`. Structure: `need not + V_1` with $V_1 + V_3$.",
      "",
      "$$",
      "E = mc^2 + \\alpha_1 + \\beta_2",
      "$$",
    ].join("\n");

    const html = markdownAndLatexToHtml(md);
    assert.ok(!html.includes("FOLIUMCODE"), "must not leak FOLIUMCODE sentinel");
    assert.ok(!html.includes("FOLIUMMATH"), "must not leak FOLIUMMATH sentinel");
    assert.ok(html.includes('data-tex="V_2"'), "must preserve V_2 LaTeX node");
    assert.ok(html.includes('data-tex="V_1 + V_3"'), "must preserve V_1 + V_3 LaTeX node");
    assert.ok(html.includes('data-math-block="true"'), "must render display math block");
  });

  test("markdown: ChatGPT image links parse to remote imgs, group consecutively, and drop orphan count", () => {
    const imgUrls = [1, 2, 3, 4, 5].map(
      (n) => `[Apple ${n}](https://images.openai.com/static-rsc-4/sample-${n}?purpose=inline)`,
    );

    const single = markdownAndLatexToHtml(`Intro.\n${imgUrls[0]}`);
    assert.ok(single.includes('src="https://images.openai.com/static-rsc-4/sample-1?purpose=inline"'));

    for (const count of [2, 3, 4, 5]) {
      const md = [
        "Definition line.",
        ...imgUrls.slice(0, count),
        "4",
        "Basic facts:",
        "1. First item.",
      ].join("\n");
      const html = markdownAndLatexToHtml(md);
      const imgTagCount = (html.match(/<img\b/g) || []).length;
      assert.equal(imgTagCount, count, `expected ${count} <img> tags for count=${count}`);
      assert.ok(!html.includes("<p>4</p>"), `orphan ChatGPT badge '4' should be stripped for count=${count}`);
      assert.ok(html.includes("Basic facts:"), "following prose must remain intact");
      assert.ok(html.includes("First item."), "following ordered list must remain intact");
    }
  });

  test("markdown: tiptapJsonToMarkdownWithLineMap builds accurate 1-to-1 line ranges", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Section One" }] },
        { type: "paragraph", content: [{ type: "text", text: "Body line A" }] },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const a = 1;\nconst b = 2;" }],
        },
        { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Section Two" }] },
      ],
    };

    const { markdown, blockLineRanges } = tiptapJsonToMarkdownWithLineMap(doc);
    assert.equal(markdown, tiptapJsonToMarkdown(doc));
    const lines = markdown.split("\n");
    assert.equal(blockLineRanges.length, 4);
    assert.equal(lines[blockLineRanges[0].startLine], "## Section One");
    assert.equal(lines[blockLineRanges[1].startLine], "Body line A");
    assert.equal(lines[blockLineRanges[2].startLine], "```ts");
    assert.ok(
      blockLineRanges[2].endLine > blockLineRanges[2].startLine,
      "multi-line codeBlock range must span >1 line",
    );
    assert.equal(lines[blockLineRanges[3].startLine], "### Section Two");
  });

  test("markdown: detectors identify Markdown/Math and QA paste accurately", () => {
    assert.equal(looksLikeMarkdownOrMath("## Title\n- item"), true);
    assert.equal(looksLikeMarkdownOrMath("Solve $x^2 + 1 = 0$"), true);
    assert.equal(looksLikeMarkdownOrMath("Just plain prose sentence."), false);
    assert.equal(looksLikeQaPaste("Q: What is HTTP?\nA: Hypertext Transfer Protocol."), true);
  });

  test("scrollSync: monotonic anchors and accurate bidirectional mapping", () => {
    const empty = computeScrollAnchors({
      maxRaw: 0,
      maxCanvas: 500,
      ranges: [],
      topPxByLine: [],
      heightPxByLine: [],
      blockRects: [],
    });
    assert.deepEqual(empty.anchors, [{ rawY: 0, canvasY: 0 }]);

    const { anchors, maxRaw, maxCanvas } = computeScrollAnchors({
      maxRaw: 800,
      maxCanvas: 1200,
      ranges: [
        { blockIndex: 0, startLine: 0, endLine: 0 },
        { blockIndex: 1, startLine: 2, endLine: 8 },
        { blockIndex: 2, startLine: 10, endLine: 10 },
      ],
      topPxByLine: Array.from({ length: 12 }, (_, i) => i * 22),
      heightPxByLine: Array.from({ length: 12 }, () => 22),
      blockRects: [
        { top: 0, bottom: 40 },
        { top: 50, bottom: 450 },
        { top: 470, bottom: 520 },
      ],
    });

    for (let i = 1; i < anchors.length; i++) {
      assert.ok(anchors[i].rawY > anchors[i - 1].rawY, "rawY anchors must strictly increase");
      assert.ok(anchors[i].canvasY > anchors[i - 1].canvasY, "canvasY anchors must strictly increase");
    }

    assert.equal(mapScrollPosition(0, anchors, "rawToCanvas", maxRaw, maxCanvas), 0);
    assert.equal(mapScrollPosition(maxRaw, anchors, "rawToCanvas", maxRaw, maxCanvas), maxCanvas);

    // Midpoint on block 1 should map strictly inside [50, 450] and round-trip back accurately
    const midRaw = (2 * 22 + (8 * 22 + 22)) / 2;
    const mappedCanvas = mapScrollPosition(midRaw, anchors, "rawToCanvas", maxRaw, maxCanvas);
    assert.ok(mappedCanvas > 200 && mappedCanvas < 300, `expected mid canvas ~250, got ${mappedCanvas}`);
    const backRaw = mapScrollPosition(mappedCanvas, anchors, "canvasToRaw", maxRaw, maxCanvas);
    assert.ok(Math.abs(backRaw - midRaw) < 1, `round-trip drift too high: ${backRaw} vs ${midRaw}`);
  });

  test("aiBlockEdit: maps targeted block ranges, rejects lossy/stale/duplicate edits, and sanitizes HTML/images", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Physics Notes" }] },
        { type: "paragraph", content: [{ type: "text", text: "Force equals mass times acceleration." }] },
        {
          type: "columnLayout",
          attrs: { preset: "text-text" },
          content: [
            { type: "columnCell", attrs: { weight: 1.5, mode: "text" }, content: [{ type: "paragraph", content: [{ type: "text", text: "Left col" }] }] },
            { type: "columnCell", attrs: { weight: 1, mode: "text" }, content: [{ type: "paragraph", content: [{ type: "text", text: "Right col" }] }] },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", attrs: { colwidth: [240] }, content: [{ type: "paragraph", content: [{ type: "text", text: "Symbol" }] }] },
                { type: "tableHeader", attrs: { colwidth: [180] }, content: [{ type: "paragraph", content: [{ type: "text", text: "Meaning" }] }] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", attrs: { colwidth: [240] }, content: [{ type: "paragraph", content: [{ type: "text", text: "F" }] }] },
                { type: "tableCell", attrs: { colwidth: [180] }, content: [{ type: "paragraph", content: [{ type: "text", text: "Force" }] }] },
              ],
            },
          ],
        },
        {
          type: "imageRow",
          attrs: { fit: "contain" },
          content: [
            { type: "image", attrs: { src: "asset://img1.png", alt: "Diagram 1" } },
            { type: "image", attrs: { src: "asset://img2.png", alt: "Diagram 2" } },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "Duplicate line." }] },
        { type: "paragraph", content: [{ type: "text", text: "Duplicate line." }] },
      ],
    };

    const { markdown } = tiptapJsonToMarkdownWithLineMap(doc);
    const validHash = computeSha256HexSync(markdown);

    // 1. Targeted edit on paragraph block #1 leaves columnLayout/table/imageRow untouched
    const editOk = planBlockEdit({
      topicId: 1,
      docJson: doc,
      section: "NOTES",
      oldStr: "Force equals mass times acceleration.",
      newStr: "Force ($F = ma$) equals mass times acceleration.",
      baseHash: validHash,
    });
    assert.equal(editOk.ok, true);
    if (editOk.ok) {
      assert.equal(editOk.plan.startBlockIndex, 1);
      assert.equal(editOk.plan.endBlockIndex, 1);
      assert.equal(editOk.plan.blocksChanged, 1);
    }

    // 2. Stale base_hash rejected
    const stale = planBlockEdit({
      topicId: 1,
      docJson: doc,
      section: "NOTES",
      oldStr: "Force equals mass times acceleration.",
      newStr: "Updated",
      baseHash: "0".repeat(64),
    });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.error, "note changed, re-read");

    // 3. Duplicate match rejected
    const dup = planBlockEdit({
      topicId: 1,
      docJson: doc,
      section: "NOTES",
      oldStr: "Duplicate line.",
      newStr: "Single line.",
      baseHash: validHash,
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.ok(dup.error.includes("multiple"));

    // 4. Lossy node rejection: columnLayout, resized table (colwidth), and imageRow (fit=contain)
    const hitCol = planBlockEdit({
      topicId: 1,
      docJson: doc,
      section: "NOTES",
      oldStr: "Left col",
      newStr: "Modified col",
      baseHash: validHash,
    });
    assert.equal(hitCol.ok, false);
    if (!hitCol.ok) assert.ok(hitCol.error.includes("columnLayout"));

    const hitTable = planBlockEdit({
      topicId: 1,
      docJson: doc,
      section: "NOTES",
      oldStr: "| F | Force |",
      newStr: "| F | Net Force |",
      baseHash: validHash,
    });
    assert.equal(hitTable.ok, false);
    if (!hitTable.ok) assert.ok(hitTable.error.includes("colwidth"));

    const hitImgRow = planBlockEdit({
      topicId: 1,
      docJson: doc,
      section: "NOTES",
      oldStr: "![Diagram 1](asset://img1.png)",
      newStr: "![Diagram 1 edited](asset://img1.png)",
      baseHash: validHash,
    });
    assert.equal(hitImgRow.ok, false);
    if (!hitImgRow.ok) assert.ok(hitImgRow.error.includes("fit"));

    // 5. Sanitization strips raw HTML and blocks remote images while keeping math comparison
    const cleaned = stripDangerousRawHtmlAndRemoteImages(
      'Compare $a < b$ <script>alert(1)</script> ![bad](https://evil.example/x.png) <img src="https://evil.example/y.png">',
    );
    assert.ok(!cleaned.includes("<script>"));
    assert.ok(!cleaned.includes("<img"));
    assert.ok(!cleaned.includes("https://evil.example/"));
    assert.ok(cleaned.includes("$a < b$"));
  });

  test("aiStateMachine: transitions not_installed -> downloading -> needs_sign_in -> ready cleanly", () => {
    let s = "not_installed";
    s = transitionAiTabState(s, { type: "START_DOWNLOAD" });
    assert.equal(s, "downloading");
    s = transitionAiTabState(s, { type: "DOWNLOAD_CANCELLED" });
    assert.equal(s, "not_installed");

    s = transitionAiTabState(s, { type: "START_DOWNLOAD" });
    s = transitionAiTabState(s, { type: "DOWNLOAD_SUCCEEDED", authenticated: false });
    assert.equal(s, "needs_sign_in");
    s = transitionAiTabState(s, { type: "AUTH_SUCCEEDED" });
    assert.equal(s, "ready");
    s = transitionAiTabState(s, { type: "SIGNED_OUT" });
    assert.equal(s, "needs_sign_in");
    s = transitionAiTabState(s, { type: "FAILED", error: "network", hasBinary: true });
    assert.equal(s, "error");
    s = transitionAiTabState(s, { type: "RETRY", hasBinary: true, authenticated: true });
    assert.equal(s, "ready");
    s = transitionAiTabState(s, { type: "REMOVED" });
    assert.equal(s, "not_installed");

    const def = createDefaultAiStatus();
    assert.equal(def.authUrl, null);
    assert.equal(def.authAwaitingCode, false);
    assert.equal(def.accountEmail, null);
  });

  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`PASS | ${t.name}`);
    } catch (err) {
      console.error(`FAIL | ${t.name}\n${err?.stack || err}`);
      process.exitCode = 1;
    }
  }
  console.log(`\nUNIT SUMMARY: ${passed}/${tests.length} passed`);
} finally {
  await vite.close();
}
