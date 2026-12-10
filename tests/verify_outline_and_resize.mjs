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
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);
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
      if (sb.ToString() == "WRY_WEBVIEW") {
        RECT r;
        GetWindowRect(h, out r);
        items.Add("vis=" + IsWindowVisible(h) + "|en=" + IsWindowEnabled(h) + "|w=" + (r.Right - r.Left) + "|h=" + (r.Bottom - r.Top));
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
    const p = Object.fromEntries(row.split("|").map((kv) => kv.split("=")));
    return { vis: p.vis === "True", en: p.en === "True", w: Number(p.w), h: Number(p.h) };
  });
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

  await evalJs(`new Promise(res => {
    const start = Date.now();
    const check = () => (document.body.innerText.includes("Saved") && document.querySelectorAll(".ProseMirror > *").length > 0) || Date.now() - start > 6000 ? res() : setTimeout(check, 50);
    check();
  })`);
  await sleep(150);

  // 1. Check OUTLINE KaTeX rendering on MyNote
  const outlinePt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "OUTLINE")`);
  await clickAt(outlinePt.x, outlinePt.y);
  await sleep(300);

  const outlineCheck = JSON.parse(await evalJs(`(() => {
    const rows = document.querySelectorAll(".folium-outline-row");
    const katexEls = document.querySelectorAll(".folium-outline-math .katex");
    const katexErrors = document.querySelectorAll(".folium-outline-math .katex-error").length;
    const rawMathLeak = Array.from(document.querySelectorAll(".folium-outline-math .katex-html")).some(el => el.textContent.includes("\\\\frac") || el.textContent.includes("\\\\begin"));
    return JSON.stringify({ rows: rows.length, katexCount: katexEls.length, katexErrors, rawMathLeak });
  })()`));
  console.log("OUTLINE CHECK:", outlineCheck);

  // 2. Switch to REFERENCE, load example.com, test LIVE NON-BLANK resize BOTH left and right!
  const refPt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "REFERENCE")`);
  await clickAt(refPt.x, refPt.y);
  await sleep(250);

  const exBtn = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Wikipedia")`);
  await clickAt(exBtn.x, exBtn.y);
  await sleep(2600);

  const resizer0 = await getPt(`document.querySelector("[title='Drag to resize Reference Panel']")`);
  const before = getWin32ChildWebviews().filter((c) => c.w < 1200);

  // Start drag (mousePressed) -> move LEFT (-100px: widens right panel!) -> inspect MID-DRAG BEFORE release -> move RIGHT (+80px over WebView2: narrows right panel!) -> inspect MID-DRAG -> release
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: resizer0.x, y: resizer0.y, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizer0.x - 100, y: resizer0.y, button: "left" });
  await sleep(150);
  const midLeft = getWin32ChildWebviews().filter((c) => c.w < 1200);
  const midLeftDom = await evalJs(`(() => { const inp = document.querySelector("input[placeholder*='Paste URL']"); return inp?.closest("div")?.parentElement?.getBoundingClientRect()?.width; })()`);

  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizer0.x + 80, y: resizer0.y, button: "left" });
  await sleep(150);
  const midRight = getWin32ChildWebviews().filter((c) => c.w < 1200);
  const midRightDom = await evalJs(`(() => { const inp = document.querySelector("input[placeholder*='Paste URL']"); return inp?.closest("div")?.parentElement?.getBoundingClientRect()?.width; })()`);

  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizer0.x, y: resizer0.y, button: "left" });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: resizer0.x, y: resizer0.y, button: "left", clickCount: 1 });
  await sleep(200);
  const after = getWin32ChildWebviews().filter((c) => c.w < 1200);

  console.log("RESIZE CHECK:", { resizer0, before, midLeft, midLeftDom, midRight, midRightDom, after });

  // Reset to Home cleanly
  const homePt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Home")`);
  await clickAt(homePt.x, homePt.y);
  await sleep(350);

  const pass =
    outlineCheck.rows > 0 &&
    outlineCheck.katexCount >= 5 &&
    outlineCheck.katexErrors === 0 &&
    !outlineCheck.rawMathLeak &&
    midLeft[0]?.vis === true &&
    midLeft[0]?.en === false &&
    midLeft[0]?.w > before[0]?.w + 50 &&
    midRight[0]?.vis === true &&
    midRight[0]?.en === false &&
    midRight[0]?.w < before[0]?.w - 40 &&
    after[0]?.vis === true &&
    after[0]?.en === true;

  console.log("OVERALL:", pass ? "PASS" : "FAIL");
  if (!pass) process.exitCode = 1;

  ws.close();
} finally {
  try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore" }); } catch {}
  try { execSync("taskkill /IM folium.exe /F", { stdio: "ignore" }); } catch {}
  process.exit(process.exitCode ?? 0);
}
