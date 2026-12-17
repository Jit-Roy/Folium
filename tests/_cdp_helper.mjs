import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, "..");

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function resolveFoliumExe({ preferDebug = false } = {}) {
  if (process.env.FOLIUM_TEST_EXE && fs.existsSync(process.env.FOLIUM_TEST_EXE)) {
    return process.env.FOLIUM_TEST_EXE;
  }
  const releaseExe = path.join(REPO_ROOT, "src-tauri", "target", "release", "folium.exe");
  const debugExe = path.join(REPO_ROOT, "src-tauri", "target", "debug", "folium.exe");
  const ordered = preferDebug ? [debugExe, releaseExe] : [releaseExe, debugExe];
  const found = ordered.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(
      `Could not find folium.exe in ${releaseExe} or ${debugExe}. Build the app or set FOLIUM_TEST_EXE.`,
    );
  }
  return found;
}

export async function launchFoliumCdp({
  port = Number(process.env.FOLIUM_CDP_PORT || 9247),
  isolated = process.env.FOLIUM_LIVE_PROFILE !== "1",
  preferDebug = process.argv.includes("--debug"),
  timeoutMs = 20000,
} = {}) {
  const exePath = resolveFoliumExe({ preferDebug });
  const tempRoot = isolated
    ? fs.mkdtempSync(path.join(os.tmpdir(), "folium-e2e-"))
    : null;

  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  if (tempRoot) {
    env.FOLIUM_DATA_DIR = path.join(tempRoot, "appdata");
    env.WEBVIEW2_USER_DATA_FOLDER = path.join(tempRoot, "webview2");
    fs.mkdirSync(env.FOLIUM_DATA_DIR, { recursive: true });
    fs.mkdirSync(env.WEBVIEW2_USER_DATA_FOLDER, { recursive: true });
  } else {
    try {
      execSync("taskkill /IM folium.exe /F", { stdio: "ignore" });
    } catch {}
  }

  const proc = spawn(exePath, [], {
    cwd: REPO_ROOT,
    env,
    stdio: "pipe",
  });

  let stdoutTail = "";
  let stderrTail = "";
  proc.stdout?.on("data", (d) => {
    stdoutTail = (stdoutTail + d.toString()).slice(-4000);
  });
  proc.stderr?.on("data", (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-4000);
  });

  const baseUrl = `http://127.0.0.1:${port}/json/list`;
  const start = Date.now();
  let mainTarget = null;
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null) {
      throw new Error(
        `folium.exe exited early with code ${proc.exitCode}\nstdout: ${stdoutTail}\nstderr: ${stderrTail}`,
      );
    }
    try {
      const res = await fetch(baseUrl);
      if (res.ok) {
        const list = await res.json();
        mainTarget = list.find((x) => x.url.includes("tauri.localhost"));
        if (mainTarget) break;
      }
    } catch {}
    await sleep(300);
  }
  if (!mainTarget) {
    try {
      execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore" });
    } catch {}
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
    throw new Error(`Timeout waiting for tauri.localhost on port ${port}`);
  }

  const ws = new WebSocket(mainTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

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

  try {
    await cdp("Page.bringToFront");
  } catch {}

  const evalJs = async (expression) => {
    const res = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Runtime.evaluate exception: ${JSON.stringify(res.exceptionDetails)}`,
      );
    }
    return res.result?.value;
  };

  const clickAt = async (x, y, button = "left", clickCount = 1, modifiers = 0) => {
    await cdp("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button,
      clickCount,
      modifiers,
    });
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button,
      clickCount,
      modifiers,
    });
  };

  const rightClickAt = (x, y) => clickAt(x, y, "right", 1, 0);

  const pressKey = async (key, code, vk, modifiers = 0) => {
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode: vk,
      modifiers,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: vk,
      modifiers,
    });
  };

  const getPt = async (selectorJs) =>
    JSON.parse(
      await evalJs(`(() => {
        const el = (${selectorJs});
        const r = el?.getBoundingClientRect();
        return JSON.stringify(
          r && r.width > 0 && r.height > 0
            ? { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: r }
            : null,
        );
      })()`),
    );

  const close = async () => {
    try {
      ws.close();
    } catch {}
    try {
      execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore" });
    } catch {}
    await sleep(300);
    if (tempRoot) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true });
      } catch {}
    }
  };

  return {
    exePath,
    port,
    tempRoot,
    proc,
    ws,
    cdp,
    evalJs,
    clickAt,
    rightClickAt,
    pressKey,
    getPt,
    close,
  };
}
