import { spawn, execSync } from "node:child_process";
import { REPO_ROOT, resolveFoliumExe } from "./_cdp_helper.mjs";

try { execSync("taskkill /IM folium.exe /F", { stdio: "ignore" }); } catch {}

const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9245" };
const proc = spawn(resolveFoliumExe({ preferDebug: true }), [], {
  cwd: REPO_ROOT,
  env,
  stdio: "pipe",
});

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
    const res = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result?.value;
  };
  const clickAt = async (x, y) => {
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const getPt = async (selectorJs) =>
    JSON.parse(
      await evalJs(`(() => {
        const el = (${selectorJs});
        const r = el?.getBoundingClientRect();
        return JSON.stringify(r && r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: r } : null);
      })()`),
    );

  await sleep(1600);

  // Ensure MyNote is open & active (if tab wasn't open, click it in Explorer sidebar)
  const myTabPt = await getPt(`Array.from(document.querySelectorAll("span")).find(s => s.textContent?.trim() === "MyNote" && s.parentElement?.querySelector("button"))?.parentElement`);
  if (myTabPt) {
    await clickAt(myTabPt.rect.left + 20, myTabPt.y);
    await sleep(350);
  } else {
    const sideMy = await getPt(`Array.from(document.querySelectorAll("span")).find(s => s.textContent?.trim() === "MyNote")`);
    if (sideMy) {
      await clickAt(sideMy.x, sideMy.y);
      await sleep(450);
    }
  }
  const notesRailPt = await getPt(`document.querySelector("button[title='NOTES']")`);
  if (notesRailPt) {
    await clickAt(notesRailPt.x, notesRailPt.y);
    await sleep(450);
  }

  // Save initial word count & ensure mode buttons are present
  const canvasBtnPt = await getPt(`document.querySelector("button[title='Canvas Preview']")`);
  const rawBtnPt = await getPt(`document.querySelector("button[title='Raw Markdown Code']")`);
  const splitBtnPt = await getPt(`document.querySelector("button[title*='Split Screen']")`);
  assert(
    "1. All 3 mode buttons exist in Tab Bar",
    Boolean(canvasBtnPt && rawBtnPt && splitBtnPt),
    JSON.stringify({ c: Boolean(canvasBtnPt), r: Boolean(rawBtnPt), s: Boolean(splitBtnPt), bodyLen: await evalJs("document.body.innerText.length") }),
  );

  const initWc = await evalJs(`document.body.innerText.match(/\\d+\\s+words/)?.[0] || ""`);

  // 2. Switch to Raw Markdown view
  await clickAt(rawBtnPt.x, rawBtnPt.y);
  await sleep(250);
  const rawOnlyState = JSON.parse(await evalJs(`(() => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    const pm = document.querySelector(".ProseMirror");
    const pmRect = pm?.getBoundingClientRect();
    return JSON.stringify({
      hasTa: Boolean(ta && ta.getBoundingClientRect().width > 200),
      taLen: ta?.value?.length || 0,
      canvasHidden: !pmRect || pmRect.width === 0,
    });
  })()`));
  assert(
    "2. Raw Markdown view shows code editor and hides Canvas",
    rawOnlyState.hasTa && rawOnlyState.taLen > 100 && rawOnlyState.canvasHidden,
    JSON.stringify(rawOnlyState),
  );

  // 3. Switch to Split Screen view
  await clickAt(splitBtnPt.x, splitBtnPt.y);
  await sleep(300);
  const splitState = JSON.parse(await evalJs(`(() => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    const pm = document.querySelector(".ProseMirror");
    const splitter = document.querySelector("[title='Drag to resize Canvas / Markdown split']");
    const taR = ta?.getBoundingClientRect();
    const pmR = pm?.getBoundingClientRect();
    return JSON.stringify({
      taW: taR?.width || 0,
      pmW: pmR?.width || 0,
      hasSplitter: Boolean(splitter && splitter.getBoundingClientRect().height > 100),
      sideBySide: Boolean(taR && pmR && pmR.right <= taR.left + 20),
    });
  })()`));
  assert(
    "3. Split view renders Canvas (Left) + Splitter + Raw Markdown (Right)",
    splitState.taW > 150 && splitState.pmW > 150 && splitState.hasSplitter && splitState.sideBySide,
    JSON.stringify(splitState),
  );

  // 4. Bidirectional Scroll Sync: Raw -> Canvas, then Canvas -> Raw
  const scrollRawResult = await evalJs(`(async () => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    const canvas = document.querySelector(".ProseMirror").closest("[data-folium-canvas-scroll='true']") || document.querySelector(".ProseMirror").closest("div[style*='overflow-y']") || document.querySelector(".ProseMirror").parentElement.parentElement.parentElement;
    ta.scrollTop = 0;
    canvas.scrollTop = 0;
    await new Promise(r => setTimeout(r, 150));
    const mirror = ta.parentElement.firstElementChild;
    const mirrorLines = Array.from(mirror.children);
    const posLineEl = mirrorLines.find(d => d.textContent.includes("4. Positional Encoding"));
    const canvasH = Array.from(document.querySelectorAll(".ProseMirror h1, .ProseMirror h2, .ProseMirror h3")).find(h => h.textContent.includes("4. Positional Encoding"));
    const taTop = ta.getBoundingClientRect().top;
    const cTop = canvas.getBoundingClientRect().top;
    ta.scrollTop = posLineEl.offsetTop - 100;
    ta.dispatchEvent(new Event("scroll"));
    await new Promise(r => setTimeout(r, 120));
    const rawHeadingY = (taTop + posLineEl.offsetTop - ta.scrollTop);
    const canvasHeadingY = canvasH.getBoundingClientRect().top;
    const diffRawToCanvas = Math.abs(rawHeadingY - canvasHeadingY);

    await new Promise(r => setTimeout(r, 160));
    const saH = Array.from(document.querySelectorAll(".ProseMirror h1, .ProseMirror h2, .ProseMirror h3")).find(h => h.textContent.includes("5. Self-Attention"));
    const saLineEl = mirrorLines.find(d => d.textContent.includes("5. Self-Attention"));
    canvas.scrollTop = canvas.scrollTop + (saH.getBoundingClientRect().top - cTop) - 100;
    canvas.dispatchEvent(new Event("scroll"));
    await new Promise(r => setTimeout(r, 120));
    const rawSaY = (taTop + saLineEl.offsetTop - ta.scrollTop);
    const canvasSaY = saH.getBoundingClientRect().top;
    const diffCanvasToRaw = Math.abs(rawSaY - canvasSaY);

    return JSON.stringify({
      beforeC: 0,
      afterC: canvas.scrollTop,
      afterR: ta.scrollTop,
      rawHeadingY,
      canvasHeadingY,
      diffRawToCanvas,
      rawSaY,
      canvasSaY,
      diffCanvasToRaw,
      rawMax: ta.scrollHeight - ta.clientHeight,
      canvasMax: canvas.scrollHeight - canvas.clientHeight,
    });
  })()`);
  const sc = JSON.parse(scrollRawResult);
  assert(
    "4. Bidirectional Scroll Sync aligns headings side-by-side within <35px",
    sc.diffRawToCanvas < 35 && sc.diffCanvasToRaw < 35 && sc.afterC > 100 && sc.afterR > 100,
    scrollRawResult,
  );

  // 5. Two-way Live Edit: Edit Raw Markdown -> verify Canvas updates -> revert -> edit Canvas -> verify Raw updates -> revert
  const originalRaw = await evalJs(`document.querySelector("textarea[aria-label='Raw Markdown Editor']").value`);
  const taPt = await getPt(`document.querySelector("textarea[aria-label='Raw Markdown Editor']")`);
  await clickAt(taPt.x, taPt.y);
  await evalJs(`(() => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    ta.setSelectionRange(ta.value.length, ta.value.length);
  })()`);
  await cdp("Input.insertText", { text: "\n### Live Split Check Heading\n" });
  await sleep(400);
  const headingAppeared = await evalJs(`Array.from(document.querySelectorAll(".ProseMirror h3")).some(h => h.textContent.includes("Live Split Check Heading"))`);

  // Revert back to originalRaw via textarea React change
  await evalJs(`(() => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, ${JSON.stringify(originalRaw)});
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(600);
  const headingReverted = await evalJs(`!Array.from(document.querySelectorAll(".ProseMirror h3")).some(h => h.textContent.includes("Live Split Check Heading"))`);
  assert(
    "5. Editing Raw Markdown updates Canvas live & reverting restores cleanly",
    headingAppeared && headingReverted,
    `appeared=${headingAppeared}, reverted=${headingReverted}`,
  );

  // 6. Switch back to Canvas Preview and confirm persisted word count intact
  await clickAt(canvasBtnPt.x, canvasBtnPt.y);
  await sleep(400);
  const finalWc = await evalJs(`document.body.innerText.match(/\\d+\\s+words/)?.[0] || ""`);
  const rawStillGone = await evalJs(`!document.querySelector("textarea[aria-label='Raw Markdown Editor']")`);
  assert(
    "6. Returning to Canvas Preview closes split pane and keeps exact MyNote word count",
    rawStillGone && finalWc === initWc,
    `initWc=${initWc}, finalWc=${finalWc}`,
  );

  const failed = results.filter((r) => !r.pass);
  console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exitCode = 1;

  ws.close();
} finally {
  try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore" }); } catch {}
  try { execSync("taskkill /IM folium.exe /F", { stdio: "ignore" }); } catch {}
  process.exit(process.exitCode ?? 0);
}
