import { execSync, spawn } from "node:child_process";

try {
  execSync("taskkill /IM folium.exe /F", { stdio: "ignore" });
} catch {}

const env = {
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9245",
};
const proc = spawn(
  "d:\\Personal Projects\\New folder\\Folium\\src-tauri\\target\\debug\\folium.exe",
  [],
  {
    cwd: "d:\\Personal Projects\\New folder\\Folium",
    env,
    stdio: "pipe",
  },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForMain(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch("http://127.0.0.1:9245/json/list");
      if (res.ok) {
        const list = await res.json();
        const t = list.find((x) => x.url.includes("tauri.localhost"));
        if (t) return t;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error("Timeout waiting for tauri.localhost");
}

const results = [];
function assert(name, cond, detail = "") {
  results.push({ name, pass: Boolean(cond), detail });
  console.log(`${cond ? "PASS" : "FAIL"} | ${name}${detail ? " | " + detail : ""}`);
}

let tempTopicId = null;

try {
  const mainTarget = await waitForMain();
  const ws = new WebSocket(mainTarget.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let idSeq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++idSeq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJs = async (expression) => {
    const res = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result?.value;
  };

  const clickAt = async (x, y) => {
    await cdp("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  };

  const clickTestId = async (testId) => {
    const pt = JSON.parse(
      await evalJs(`(() => {
        const el = document.querySelector('[data-testid="${testId}"]');
        const r = el?.getBoundingClientRect();
        return JSON.stringify(r && r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
      })()`),
    );
    if (!pt) throw new Error(`Missing [data-testid="${testId}"]`);
    await clickAt(pt.x, pt.y);
  };

  const clickSection = async (sec) => {
    const pt = JSON.parse(
      await evalJs(`(() => {
        const el = document.querySelector('button[title="${sec}"]');
        const r = el?.getBoundingClientRect();
        return JSON.stringify(r && r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
      })()`),
    );
    if (!pt) throw new Error(`Missing section button ${sec}`);
    await clickAt(pt.x, pt.y);
    await sleep(400);
  };

  const pressCtrlA = async () => {
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "a",
      code: "KeyA",
      windowsVirtualKeyCode: 65,
      modifiers: 2,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "a",
      code: "KeyA",
      windowsVirtualKeyCode: 65,
      modifiers: 2,
    });
  };

  const pressKey = async (key, code, vk) => {
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode: vk,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: vk,
    });
  };

  const typeLines = async (lines) => {
    const pm = JSON.parse(
      await evalJs(`(() => {
        const el = document.querySelector(".ProseMirror");
        const r = el?.getBoundingClientRect();
        return JSON.stringify(r ? { x: r.left + 40, y: r.top + 20 } : null);
      })()`),
    );
    await clickAt(pm.x, pm.y);
    await sleep(80);
    await pressCtrlA();
    await pressKey("Backspace", "Backspace", 8);
    await sleep(80);
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) await pressKey("Enter", "Enter", 13);
      await cdp("Input.insertText", { text: lines[i] });
    }
    await sleep(750);
  };

  const getEditorText = () =>
    evalJs(`document.querySelector(".ProseMirror")?.innerText || ""`);

  await sleep(1600);

  // 1. Create an isolated temp topic so user's real notes are untouched
  tempTopicId = await evalJs(`(async () => {
    const id = await window.__TAURI_INTERNALS__.invoke("create_topic", {
      name: "__TestMasterStudy__",
      parentId: null,
    });
    return id;
  })()`);
  assert("Created isolated test topic", Number(tempTopicId) > 0, `id=${tempTopicId}`);

  await evalJs(`location.reload()`);
  await sleep(1800);

  // Select __TestMasterStudy__ from sidebar
  const sidePt = JSON.parse(
    await evalJs(`(() => {
      const el = Array.from(document.querySelectorAll("span")).find(s => s.textContent?.trim() === "__TestMasterStudy__");
      const r = el?.getBoundingClientRect();
      return JSON.stringify(r ? { x: r.left + 20, y: r.top + r.height / 2 } : null);
    })()`),
  );
  if (!sidePt) throw new Error("Could not find __TestMasterStudy__ in Explorer sidebar");
  await clickAt(sidePt.x, sidePt.y);
  await sleep(500);

  // Ensure Canvas mode + NOTES + Master
  const canvasBtnPt = JSON.parse(
    await evalJs(`(() => {
      const r = document.querySelector('button[title="Canvas Preview"]')?.getBoundingClientRect();
      return JSON.stringify(r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
    })()`),
  );
  if (canvasBtnPt) await clickAt(canvasBtnPt.x, canvasBtnPt.y);
  await clickSection("NOTES");
  await clickTestId("copy-mode-master");
  await sleep(300);

  // 2. Verify visibility on RESOURCES / SUB TOPICS vs NOTES / QUESTIONS
  const hasOnNotes = await evalJs(`Boolean(document.querySelector('[data-testid="copy-mode-master"]') && document.querySelector('[data-testid="copy-mode-study"]'))`);
  await clickSection("RESOURCES");
  const hiddenOnResources = await evalJs(`!document.querySelector('[data-testid="copy-mode-master"]') && !document.querySelector('[data-testid="copy-mode-study"]')`);
  await clickSection("SUB TOPICS");
  const hiddenOnSubTopics = await evalJs(`!document.querySelector('[data-testid="copy-mode-master"]') && !document.querySelector('[data-testid="copy-mode-study"]')`);
  await clickSection("QUESTIONS");
  const hasOnQuestions = await evalJs(`Boolean(document.querySelector('[data-testid="copy-mode-master"]') && document.querySelector('[data-testid="copy-mode-study"]'))`);
  assert("Master/Study switcher shown ONLY on NOTES & QUESTIONS", hasOnNotes && hiddenOnResources && hiddenOnSubTopics && hasOnQuestions);

  // 3. NOTES Master -> Study Copy first-time auto-clone & partial deletion
  await clickSection("NOTES");
  await clickTestId("copy-mode-master");
  await sleep(300);
  await typeLines(["EquationKeepCheck: E = mc2", "DefinitionToKeep: Transformer uses self-attention."]);
  const masterWritten = await getEditorText();
  assert(
    "NOTES Master saved both lines",
    masterWritten.includes("EquationKeepCheck") && masterWritten.includes("DefinitionToKeep"),
    masterWritten.replace(/\s+/g, " "),
  );

  // Flip to Study Copy -> auto-clones Master
  await clickTestId("copy-mode-study");
  await sleep(550);
  const bannerShownNotes = await evalJs(`document.querySelector('[data-testid="study-copy-banner"]')?.innerText || ""`);
  const studyCloned = await getEditorText();
  assert(
    "NOTES Study Copy auto-cloned Master and shows banner",
    bannerShownNotes.includes("Notes · Study Copy") &&
      studyCloned.includes("EquationKeepCheck") &&
      studyCloned.includes("DefinitionToKeep"),
  );

  // Delete ONLY the first line inside Study Copy (keeping DefinitionToKeep)
  await evalJs(`(() => {
    const p = Array.from(document.querySelectorAll(".ProseMirror p")).find(el => el.innerText.includes("EquationKeepCheck"));
    if (p) {
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  })()`);
  await pressKey("Backspace", "Backspace", 8);
  await pressKey("Backspace", "Backspace", 8);
  await sleep(750);

  const studyAfterPartialDelete = await getEditorText();
  assert(
    "Deleted memorized equation inside NOTES Study Copy while keeping definition",
    !studyAfterPartialDelete.includes("EquationKeepCheck") &&
      studyAfterPartialDelete.includes("DefinitionToKeep"),
    studyAfterPartialDelete.replace(/\s+/g, " "),
  );

  // Verify Master stays completely untouched
  await clickTestId("copy-mode-master");
  await sleep(450);
  const masterStillIntact = await getEditorText();
  assert(
    "NOTES Master remains untouched after Study Copy deletion",
    masterStillIntact.includes("EquationKeepCheck") &&
      masterStillIntact.includes("DefinitionToKeep"),
  );

  // Switch back to Study Copy -> remembered partial state!
  await clickTestId("copy-mode-study");
  await sleep(450);
  const studyRemembered = await getEditorText();
  assert(
    "NOTES Study Copy remembers partial deletion across switches",
    !studyRemembered.includes("EquationKeepCheck") &&
      studyRemembered.includes("DefinitionToKeep"),
  );

  // 4. Test 1-click Reset from Master (NO confirmation even when non-empty)
  await clickTestId("reset-study-copy-btn");
  await sleep(450);
  const afterResetNotes = await getEditorText();
  assert(
    "1-click Reset from Master immediately restores full NOTES content (no confirmation)",
    afterResetNotes.includes("EquationKeepCheck") &&
      afterResetNotes.includes("DefinitionToKeep"),
  );

  // 5. Empty Study Copy completely -> must NOT auto-reclone on revisit, and 1-click Reset works when empty
  await typeLines([]);
  await sleep(250);
  await clickTestId("copy-mode-master");
  await sleep(400);
  await clickTestId("copy-mode-study");
  await sleep(450);
  const stayedEmpty = (await getEditorText()).trim();
  assert("Fully cleared NOTES Study Copy stays empty on revisit", stayedEmpty.length === 0, JSON.stringify(stayedEmpty));
  await clickTestId("reset-study-copy-btn"); // 1-click reset when wordCount === 0
  await sleep(450);
  const restoredFromEmpty = await getEditorText();
  assert(
    "1-click Reset restores cleared NOTES Study Copy from Master",
    restoredFromEmpty.includes("EquationKeepCheck") && restoredFromEmpty.includes("DefinitionToKeep"),
  );

  // 6. Test QUESTIONS Master + Study Copy + Split Markdown sync
  await clickSection("QUESTIONS");
  await clickTestId("copy-mode-master");
  await sleep(300);
  await typeLines(["Q1: Explain FSA acceptance", "Q2: Explain Positional Encoding"]);
  await clickTestId("copy-mode-study");
  await sleep(550);
  const qBanner = await evalJs(`document.querySelector('[data-testid="study-copy-banner"]')?.innerText || ""`);
  const qCloned = await getEditorText();
  assert(
    "QUESTIONS Study Copy auto-cloned Master and shows Questions banner",
    qBanner.includes("Questions · Study Copy") &&
      qCloned.includes("Q1: Explain FSA acceptance") &&
      qCloned.includes("Q2: Explain Positional Encoding"),
  );

  // Delete Q1 in Questions Study Copy
  await evalJs(`(() => {
    const p = Array.from(document.querySelectorAll(".ProseMirror p")).find(el => el.innerText.includes("Q1:"));
    if (p) {
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  })()`);
  await pressKey("Backspace", "Backspace", 8);
  await pressKey("Backspace", "Backspace", 8);
  await sleep(750);

  const splitBtnPt = JSON.parse(
    await evalJs(`(() => {
      const r = document.querySelector('button[title*="Split Screen"]')?.getBoundingClientRect();
      return JSON.stringify(r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
    })()`),
  );
  if (splitBtnPt) {
    await clickAt(splitBtnPt.x, splitBtnPt.y);
    await sleep(400);
  }
  const rawSplitVal = await evalJs(`document.querySelector("textarea")?.value || ""`);
  assert(
    "Split View Raw Markdown syncs with QUESTIONS Study Copy (Q1 deleted, Q2 kept)",
    !rawSplitVal.includes("Q1:") && rawSplitVal.includes("Q2: Explain Positional Encoding"),
  );

  // Restore Canvas View & confirm QUESTIONS Master is untouched
  if (canvasBtnPt) {
    await clickAt(canvasBtnPt.x, canvasBtnPt.y);
    await sleep(300);
  }
  await clickTestId("copy-mode-master");
  await sleep(450);
  const qMasterIntact = await getEditorText();
  assert(
    "QUESTIONS Master stays untouched after Study Copy deletion",
    qMasterIntact.includes("Q1: Explain FSA acceptance") &&
      qMasterIntact.includes("Q2: Explain Positional Encoding"),
  );

  // 7. Fill RESOURCES & SUB TOPICS, pack/export .folium, and verify .folium contents
  await clickSection("RESOURCES");
  await typeLines(["Resource Link: https://arxiv.org/abs/1706.03762"]);
  await clickSection("SUB TOPICS");
  await typeLines(["SubTopic 1: Multi-Head Attention"]);

  const exportPath = "d:\\Personal Projects\\New folder\\Folium\\tests\\_tmp_verify_export.folium";
  await evalJs(`(async () => {
    await window.__TAURI_INTERNALS__.invoke("flush_vault", { topicId: ${tempTopicId} });
    await window.__TAURI_INTERNALS__.invoke("export_folium_package", {
      topicId: ${tempTopicId},
      destPath: ${JSON.stringify(exportPath)},
    });
  })()`);

  const contentJsonStr = execSync(
    `powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[System.IO.Compression.ZipFile]::OpenRead('${exportPath}'); $e=$z.GetEntry('content.json'); $sr=New-Object System.IO.StreamReader($e.Open()); $t=$sr.ReadToEnd(); $sr.Close(); $z.Dispose(); Write-Output $t"`,
    { encoding: "utf8" },
  );
  execSync(`del /F /Q "${exportPath}"`, { stdio: "ignore" });
  const packedContent = JSON.parse(contentJsonStr);
  const packedNotes = packedContent.notes || {};
  const hasAll4 =
    Boolean(packedNotes["NOTES"]?.includes("EquationKeepCheck")) &&
    Boolean(packedNotes["QUESTIONS"]?.includes("Q1: Explain FSA acceptance")) &&
    Boolean(packedNotes["RESOURCES"]?.includes("1706.03762")) &&
    Boolean(packedNotes["SUB TOPICS"]?.includes("Multi-Head Attention"));
  const excludesStudy =
    !("NOTES_STUDY" in packedNotes) && !("QUESTIONS_STUDY" in packedNotes);
  assert(
    ".folium saves NOTES, QUESTIONS, RESOURCES, SUB TOPICS and excludes _STUDY copies",
    hasAll4 && excludesStudy,
    `keys=${Object.keys(packedNotes).join(",")}`,
  );

  // Verify Study Copy still persists cleanly after flush_vault (when draft.json was cleared)
  await clickSection("QUESTIONS");
  await clickTestId("copy-mode-study");
  await sleep(450);
  const qStudyAfterFlush = await getEditorText();
  assert(
    "QUESTIONS Study Copy persists after flush_vault even though .folium excludes _STUDY",
    !qStudyAfterFlush.includes("Q1:") &&
      qStudyAfterFlush.includes("Q2: Explain Positional Encoding"),
  );

  // 8. Verify Search (Ctrl+Shift+F) excludes *_STUDY duplicates
  const searchHits = await evalJs(`(async () => {
    return await window.__TAURI_INTERNALS__.invoke("search_notes", {
      query: "Positional Encoding",
      sectionFilter: "All Sections",
    });
  })()`);
  const studySearchHits = (searchHits || []).filter(
    (h) => String(h.section_type).endsWith("_STUDY"),
  );
  assert("Global Search excludes _STUDY duplicates", studySearchHits.length === 0);

  // Reset modes back to NOTES + Master cleanly and delete temporary topic
  await clickTestId("copy-mode-master");
  await clickSection("NOTES");
  await clickTestId("copy-mode-master");
  await sleep(300);

  if (tempTopicId) {
    await evalJs(`(async () => {
      await window.__TAURI_INTERNALS__.invoke("delete_topic", { id: ${tempTopicId} });
      await window.__TAURI_INTERNALS__.invoke("set_app_state_batch", {
        entries: {
          active_note_section: "NOTES",
          study_mode_NOTES: "master",
          study_mode_QUESTIONS: "master",
        },
      });
    })()`);
    tempTopicId = null;
  }

  ws.close();
} finally {
  try {
    proc.kill();
  } catch {}
  try {
    execSync("taskkill /IM folium.exe /F", { stdio: "ignore" });
  } catch {}
}

const failed = results.filter((r) => !r.pass);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
