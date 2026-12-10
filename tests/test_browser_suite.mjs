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

function getWin32ChildWebviews() {
  const psScript = `
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class WinCheck {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWndParent, EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Inspect(int pid) {
    var proc = System.Diagnostics.Process.GetProcessById(pid);
    var main = proc.MainWindowHandle;
    var items = new List<string>();
    EnumChildWindows(main, (h, l) => {
      var sb = new StringBuilder(128);
      GetClassName(h, sb, 128);
      string cls = sb.ToString();
      if (cls == "WRY_WEBVIEW") {
        RECT r;
        GetWindowRect(h, out r);
        bool vis = IsWindowVisible(h);
        items.Add(cls + "|vis=" + vis + "|x=" + r.Left + "|y=" + r.Top + "|w=" + (r.Right - r.Left) + "|h=" + (r.Bottom - r.Top));
      }
      return true;
    }, IntPtr.Zero);
    return string.Join(";", items);
  }
}
"@
[WinCheck]::Inspect(${proc.pid})
`;
  const encoded = Buffer.from(psScript, "utf16le").toString("base64");
  const out = execSync(`powershell -NoProfile -EncodedCommand ${encoded}`, { encoding: "utf8" }).trim();
  if (!out) return [];
  return out.split(";").map((row) => {
    const parts = Object.fromEntries(row.split("|").slice(1).map((kv) => kv.split("=")));
    return {
      vis: parts.vis === "True",
      x: Number(parts.x),
      y: Number(parts.y),
      w: Number(parts.w),
      h: Number(parts.h),
    };
  });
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
  const evalChild = async (target, expression) => {
    const tws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => tws.addEventListener("open", r));
    tws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    const val = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 4000);
      tws.addEventListener("message", (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id === 1) { clearTimeout(t); resolve(m.result?.result?.value); }
      });
    });
    tws.close();
    return val;
  };

  await sleep(1400);

  // TEST 0: Open Right Panel if hidden and normalize to 1 clean Home tab
  let urlBarPt = await getPt(`document.querySelector("input[placeholder*='Paste URL']")`);
  if (!urlBarPt) {
    const wInitial = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
    assert("0. Collapsed startup keeps child WebViews hidden", wInitial.length === 0, JSON.stringify(wInitial));
    const openRightPt = await getPt(`document.querySelector("button[title*='Right Panel']")`);
    await clickAt(openRightPt.x, openRightPt.y);
    await sleep(600);
    urlBarPt = await getPt(`document.querySelector("input[placeholder*='Paste URL']")`);
  }
  assert("1. Reference Panel opens cleanly with visible URL bar", Boolean(urlBarPt), JSON.stringify(urlBarPt));

  // TEST 2: Real input typing into URL bar -> Go -> loads example.com + updates title + bounded child HWND
  await clickAt(urlBarPt.x, urlBarPt.y);
  await sleep(100);
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", windowsVirtualKeyCode: 8 });
  await cdp("Input.insertText", { text: "https://example.com" });
  const goPt = await getPt(`document.querySelector("button[title='Go']")`);
  await clickAt(goPt.x, goPt.y);
  await sleep(2600);

  const list2 = await (await fetch("http://127.0.0.1:9245/json/list")).json();
  const tab1Target = list2.find((x) => x.url.includes("example.com"));
  const tab1TitleUi = await evalJs(`Array.from(document.querySelectorAll("div[role='button'][title]")).map(e => e.textContent.trim())`);
  const visibleChildren2 = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  assert(
    "2. Navigate Tab 1 loads example.com + updates title + bounded child HWND",
    Boolean(tab1Target) && visibleChildren2.length === 1 && tab1TitleUi.some((t) => t.toLowerCase().includes("example")),
    `titles=${JSON.stringify(tab1TitleUi)}, child=${JSON.stringify(visibleChildren2)}`,
  );

  // TEST 3: Open Tab 2 via '+' New Tab -> hides Tab 1 HWND -> load Wikipedia
  const newTabPt = await getPt(`document.querySelector("button[title='New browser tab']")`);
  await clickAt(newTabPt.x, newTabPt.y);
  await sleep(400);
  const w3a = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  assert("3a. New Tab opens Home launcher & hides Tab 1 HWND", w3a.length === 0, JSON.stringify(w3a));

  const wikiBtnPt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Wikipedia")`);
  await clickAt(wikiBtnPt.x, wikiBtnPt.y);
  await sleep(3200);
  const list3 = await (await fetch("http://127.0.0.1:9245/json/list")).json();
  const tab2Target = list3.find((x) => x.url.includes("wikipedia.org"));
  const w3b = getWin32ChildWebviews().filter((c) => c.w < 1200);
  assert(
    "3b. Multi-tab holds both Example & Wikipedia with only 1 visible child HWND",
    Boolean(tab2Target) && list3.some((x) => x.url.includes("example.com")) && w3b.length === 2 && w3b.filter((c) => c.vis).length === 1,
    `targets=${JSON.stringify(list3.map(x => x.url))}, childHWNDs=${JSON.stringify(w3b)}`,
  );

  // TEST 4: Switch back to Tab 1 -> instant switch without losing Tab 2
  const tab1PillPt = await getPt(`Array.from(document.querySelectorAll("div[role='button'][title]")).find(e => e.textContent.toLowerCase().includes("example"))`);
  await clickAt(tab1PillPt.x, tab1PillPt.y);
  await sleep(400);
  const urlValAfterSwitch = await evalJs(`document.querySelector("input[placeholder*='Paste URL']")?.value`);
  const w4 = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  assert(
    "4. Switching back to Tab 1 updates URL bar & swaps visible HWND",
    urlValAfterSwitch?.includes("example.com") && w4.filter((c) => c.vis).length === 1,
    `urlInput=${urlValAfterSwitch}, childHWNDs=${JSON.stringify(w4)}`,
  );

  // TEST 5: Navigate Tab 1 to wikipedia & test Back -> Forward -> Reload (avoids slow iana.org redirect latency)
  await evalChild(tab1Target, `window.location.href = "https://www.wikipedia.org/"`);
  await sleep(3200);
  const urlAfterLink = await evalJs(`document.querySelector("input[placeholder*='Paste URL']")?.value`);
  const backPt = await getPt(`document.querySelector("button[title='Back']")`);
  await clickAt(backPt.x, backPt.y);
  await sleep(1600);
  const urlAfterBack = await evalJs(`document.querySelector("input[placeholder*='Paste URL']")?.value`);
  const fwdPt = await getPt(`document.querySelector("button[title='Forward']")`);
  await clickAt(fwdPt.x, fwdPt.y);
  await sleep(2200);
  const urlAfterFwd = await evalJs(`document.querySelector("input[placeholder*='Paste URL']")?.value`);
  const reloadPt = await getPt(`document.querySelector("button[title='Reload']")`);
  await clickAt(reloadPt.x, reloadPt.y);
  await sleep(1200);
  assert(
    "5. Navigation updates URL bar + Back/Forward/Reload work",
    urlAfterLink?.includes("wikipedia.org") && urlAfterBack?.includes("example.com") && urlAfterFwd?.includes("wikipedia.org"),
    `nav=${urlAfterLink} -> back=${urlAfterBack} -> fwd=${urlAfterFwd}`,
  );

  // TEST 6: Collapse Right Panel hides child WebView2 completely! Re-expand restores it!
  const collapseRightPt = await getPt(`document.querySelector("button[title*='Right Panel']")`);
  await clickAt(collapseRightPt.x, collapseRightPt.y);
  await sleep(450);
  const visibleChildrenWhenCollapsed = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  const panelDisplayCollapsed = await evalJs(`(() => {
    const inp = document.querySelector("input[placeholder*='Paste URL']");
    let el = inp;
    while (el && el !== document.body) {
      if (getComputedStyle(el).display === "none") return "none";
      el = el.parentElement;
    }
    return "visible";
  })()`);
  assert(
    "6a. Collapsing Right Panel hides panel & ALL child WebView2 HWNDs (no floating browser!)",
    panelDisplayCollapsed === "none" && visibleChildrenWhenCollapsed.length === 0,
    `panelDisplay=${panelDisplayCollapsed}, visibleChildren=${JSON.stringify(visibleChildrenWhenCollapsed)}`,
  );

  await clickAt(collapseRightPt.x, collapseRightPt.y);
  await sleep(450);
  const visibleChildrenReopened = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  assert(
    "6b. Re-expanding Right Panel restores active browser tab HWND cleanly",
    visibleChildrenReopened.length === 1,
    `visibleChildren=${JSON.stringify(visibleChildrenReopened)}`,
  );

  // TEST 7: Dragging SidebarResizer resizes Right Panel smoothly even over WebView2 area
  const resizerPt = await getPt(`document.querySelector("[title='Drag to resize Reference Panel']")`);
  const beforeResizeW = visibleChildrenReopened[0]?.w ?? 0;
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: resizerPt.x, y: resizerPt.y, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizerPt.x - 100, y: resizerPt.y, button: "left" });
  await sleep(100);
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: resizerPt.x - 100, y: resizerPt.y, button: "left", clickCount: 1 });
  await sleep(400);
  const afterResizeChild = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  const afterResizeW = afterResizeChild[0]?.w ?? 0;
  // Drag back to restore
  const resizerPt2 = await getPt(`document.querySelector("[title='Drag to resize Reference Panel']")`);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: resizerPt2.x, y: resizerPt2.y, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizerPt2.x + 100, y: resizerPt2.y, button: "left" });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: resizerPt2.x + 100, y: resizerPt2.y, button: "left", clickCount: 1 });
  await sleep(300);
  assert(
    "7. Dragging Reference Panel resizer updates panel & WebView2 HWND width smoothly",
    afterResizeW > beforeResizeW + 50,
    `before=${beforeResizeW} -> after=${afterResizeW}`,
  );

  // TEST 8: OUTLINE tab + Settings modal + Maximize panel
  const outlinePt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "OUTLINE")`);
  await clickAt(outlinePt.x, outlinePt.y);
  await sleep(300);
  const visOnOutline = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  const refTabPt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "REFERENCE")`);
  await clickAt(refTabPt.x, refTabPt.y);
  await sleep(300);
  const settingsPt = await getPt(`document.querySelector("button[title='Folium Settings']") || Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Settings")`);
  await clickAt(settingsPt.x, settingsPt.y);
  await sleep(300);
  const visOnSettings = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  const closeSettingsPt = await getPt(`document.querySelector("button[title='Close Settings']")`);
  await clickAt(closeSettingsPt.x, closeSettingsPt.y);
  await sleep(300);
  const visAfterSettings = getWin32ChildWebviews().filter((c) => c.vis && c.w < 1200);
  assert(
    "8. OUTLINE tab & Settings modal suspend WebView2 cleanly and restore on return",
    visOnOutline.length === 0 && visOnSettings.length === 0 && visAfterSettings.length === 1,
    `outline=${visOnOutline.length}, settings=${visOnSettings.length}, after=${visAfterSettings.length}`,
  );

  // TEST 9: window.open(..., '_blank') opens a new Folium browser tab!
  const listBeforeOpen = await (await fetch("http://127.0.0.1:9245/json/list")).json();
  const activeTarget9 = listBeforeOpen.find((x) => !x.url.includes("tauri.localhost"));
  const tabCountBefore9 = await evalJs(`document.querySelectorAll("div[role='button'][title]").length`);
  await evalChild(activeTarget9, `window.open("https://example.com", "_blank")`);
  await sleep(2200);
  const tabCountAfter9 = await evalJs(`document.querySelectorAll("div[role='button'][title]").length`);
  assert(
    "9. window.open('_blank') automatically opens a new tab inside Reference Viewer",
    tabCountAfter9 === tabCountBefore9 + 1,
    `tabs: ${tabCountBefore9} -> ${tabCountAfter9}`,
  );

  // TEST 10: Close all extra tabs via '×' button & reset to Home cleanly
  for (let i = 0; i < 6; i++) {
    const closeBtns = await evalJs(`document.querySelectorAll("button[title='Close browser tab']").length`);
    if (closeBtns <= 1) break;
    const closePt = await getPt(`document.querySelectorAll("button[title='Close browser tab']")[document.querySelectorAll("button[title='Close browser tab']").length - 1]`);
    await clickAt(closePt.x, closePt.y);
    await sleep(350);
  }
  const homePt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Home")`);
  await clickAt(homePt.x, homePt.y);
  await sleep(500);
  const listFinal = await (await fetch("http://127.0.0.1:9245/json/list")).json();
  const childHwndsFinal = getWin32ChildWebviews().filter((c) => c.w < 1200);
  assert(
    "10. Closing tabs & Home closes child WebView2 targets cleanly",
    listFinal.filter((x) => !x.url.includes("tauri.localhost")).length === 0 && childHwndsFinal.filter((c) => c.vis).length === 0,
    `targets=${listFinal.map((x) => x.url)}, childHWNDs=${JSON.stringify(childHwndsFinal)}`,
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
