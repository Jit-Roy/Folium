import { spawn, execSync } from "node:child_process";

try { execSync("taskkill /IM folium.exe /F", { stdio: "ignore" }); } catch {}

const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9245" };
const proc = spawn("d:\\Personal Projects\\New folder\\Folium\\src-tauri\\target\\debug\\folium.exe", [], {
  cwd: "d:\\Personal Projects\\New folder\\Folium",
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

  await sleep(1400);

  // 1. Check initial MyNote state & footer & tabs
  const init = await evalJs(`(() => {
    const wcText = document.body.innerText.match(/\\d+\\s+words\\s+·\\s+[^\\n]+/)?.[0] || "";
    const editorText = document.querySelector(".ProseMirror")?.innerText?.slice(0, 120) || "";
    const nlpSpan = Array.from(document.querySelectorAll("span")).find(s => s.textContent === "NLP" && s.parentElement?.querySelector("button[title='Close tab']"));
    const tabRect = nlpSpan?.parentElement?.getBoundingClientRect();
    const spanRect = nlpSpan?.getBoundingClientRect();
    const closeRect = nlpSpan?.parentElement?.querySelector("button[title='Close tab']")?.getBoundingClientRect();
    return JSON.stringify({ wcText, editorText, nlpTab: { tabRect, spanRect, closeRect } });
  })()`);
  console.log("1. INITIAL STATE:", init);

  // 2. Test Section Rail: QUESTIONS -> RESOURCES -> SUB TOPICS -> NOTES
  for (const title of ["QUESTIONS", "RESOURCES", "SUB TOPICS", "NOTES"]) {
    const pt = await evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll("button")).find(b => (b.getAttribute("title") || "").toUpperCase().startsWith(${JSON.stringify(title)}));
      const r = btn?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    })()`);
    if (pt) {
      await clickAt(pt.x, pt.y);
      await sleep(350);
    }
    const secState = await evalJs(`(() => {
      const wc = document.body.innerText.match(/\\d+\\s+words\\s+·\\s+[^\\n]+/)?.[0] || "";
      const hasFooter = document.body.innerText.includes(${JSON.stringify(title)});
      const edLen = (document.querySelector(".ProseMirror")?.innerText || "").trim().length;
      return JSON.stringify({ section: ${JSON.stringify(title)}, hasFooter, wc, edLen });
    })()`);
    console.log("2. SECTION:", secState);
  }

  // 3. Test Reference Viewer: click YouTube and check bounds & URL without deadlock
  const ytPt = await evalJs(`(() => {
    const b = Array.from(document.querySelectorAll("button")).find(x => x.textContent.trim() === "YouTube");
    const slot = b?.parentElement?.parentElement?.lastElementChild;
    const slotR = slot?.getBoundingClientRect();
    const r = b?.getBoundingClientRect();
    return JSON.stringify({ pt: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null, slotR });
  })()`);
  console.log("3. YOUTUBE SLOT:", ytPt);
  const parsedYt = JSON.parse(ytPt);
  await clickAt(parsedYt.pt.x, parsedYt.pt.y);
  await sleep(3500);

  const list1 = await (await fetch("http://127.0.0.1:9245/json/list")).json();
  console.log("4. CDP TARGETS WITH REF OPEN:", list1.map(x => ({ t: x.title, u: x.url })));
  for (const t of list1.filter(x => !x.url.includes("tauri.localhost"))) {
    const tws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise(r => tws.addEventListener("open", r));
    tws.send(JSON.stringify({
      id: 1,
      method: "Runtime.evaluate",
      params: { expression: "JSON.stringify({ href: location.href, screenX, screenY, innerWidth, innerHeight, outerWidth, outerHeight })", returnByValue: true }
    }));
    const info = await new Promise(resolve => {
      const timer = setTimeout(() => resolve("TIMEOUT"), 3000);
      tws.addEventListener("message", ev => {
        const m = JSON.parse(ev.data);
        if (m.id === 1) { clearTimeout(timer); resolve(m.result?.result?.value); }
      });
    });
    console.log("5. REF_VIEWER GEOMETRY & URL:", info);
    tws.close();
  }

  // 4. CRITICAL: While ref_viewer is visible on the right, test real mouse clicks on Left Sidebar, Center Canvas Toolbar, Section Rail, and TitleBar!
  const clickTargets = await evalJs(`(() => {
    const settingsBtn = Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("title") === "Settings" || b.textContent.includes("Settings"));
    const allNotesBtn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("All Notes"));
    const boldBtn = Array.from(document.querySelectorAll("button")).find(b => (b.getAttribute("title") || "").startsWith("Bold"));
    const qBtn = Array.from(document.querySelectorAll("button")).find(b => (b.getAttribute("title") || "").toUpperCase().startsWith("QUESTIONS"));
    const homeBtn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Home");
    const pt = el => { const r = el?.getBoundingClientRect(); return r ? { x: r.left + r.width/2, y: r.top + r.height/2 } : null; };
    return JSON.stringify({
      settings: pt(settingsBtn),
      allNotes: pt(allNotesBtn),
      bold: pt(boldBtn),
      questions: pt(qBtn),
      home: pt(homeBtn),
    });
  })()`);
  const pts = JSON.parse(clickTargets);

  // Test Settings open & close while ref_viewer active
  await clickAt(pts.settings.x, pts.settings.y);
  await sleep(250);
  const settingsOpened = await evalJs(`!!Array.from(document.querySelectorAll("h2,h3,div")).find(e => e.textContent?.trim() === "Settings")`);
  const closeSettingsPt = await evalJs(`(() => {
    const b = document.querySelector("button[title='Close Settings']");
    const r = b?.getBoundingClientRect();
    return r ? { x: r.left + r.width/2, y: r.top + r.height/2 } : null;
  })()`);
  if (closeSettingsPt) await clickAt(closeSettingsPt.x, closeSettingsPt.y);
  await sleep(200);

  // Test All Notes dropdown while ref_viewer active
  await clickAt(pts.allNotes.x, pts.allNotes.y);
  await sleep(200);
  const dropdownOpen = await evalJs(`document.body.innerText.includes("All Notes") && !!Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "NLP")`);
  await clickAt(pts.allNotes.x, pts.allNotes.y);
  await sleep(200);

  // Test QUESTIONS click & return to NOTES while ref_viewer active
  await clickAt(pts.questions.x, pts.questions.y);
  await sleep(300);
  const qActive = await evalJs(`document.body.innerText.includes("QUESTIONS")`);
  const notesPt = JSON.parse(await evalJs(`(() => { const b = Array.from(document.querySelectorAll("button")).find(b => (b.getAttribute("title") || "").toUpperCase().startsWith("NOTES")); const r = b?.getBoundingClientRect(); return JSON.stringify(r ? { x: r.left + r.width/2, y: r.top + r.height/2 } : null); })()`));
  await clickAt(notesPt.x, notesPt.y);
  await sleep(300);

  // Test Bold button hit-test
  const boldHitOk = await evalJs(`(() => {
    const el = document.elementFromPoint(${pts.bold.x}, ${pts.bold.y});
    return !!el?.closest("button")?.getAttribute("title")?.startsWith("Bold");
  })()`);

  // Go back Home on Reference Viewer so app_state resets cleanly
  await clickAt(pts.home.x, pts.home.y);
  await sleep(300);

  console.log("6. CLICKS WHILE REF ACTIVE:", JSON.stringify({ settingsOpened, dropdownOpen, qActive, boldHitOk }));

  ws.close();
} finally {
  try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore" }); } catch {}
  try { execSync("taskkill /IM folium.exe /F", { stdio: "ignore" }); } catch {}
  process.exit(0);
}
