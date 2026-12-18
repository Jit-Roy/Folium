import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { launchFoliumCdp, sleep } from "./_cdp_helper.mjs";

const results = [];
function record(name, cond, detail = "") {
  results.push({ name, pass: Boolean(cond), detail });
  console.log(`${cond ? "PASS" : "FAIL"} | ${name}${detail ? " | " + detail : ""}`);
}

const session = await launchFoliumCdp({ isolated: true, port: 9247 });
const { evalJs, clickAt, rightClickAt, pressKey, getPt, cdp, close } = session;

async function waitForAppReady() {
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(
      `Boolean(document.querySelector("button[title='New Note']") && document.querySelector("button[title='New Module']"))`,
    );
    if (ready) return;
    await sleep(250);
  }
  throw new Error("Timed out waiting for Folium workspace UI to load");
}

async function createExplorerItem(kind, name) {
  const btnTitle = kind === "module" ? "New Module" : "New Note";
  const placeholder = kind === "module" ? "New module name..." : "New note name...";
  await evalJs(`document.querySelector("button[title='${btnTitle}']")?.click()`);
  await sleep(150);
  const inpPt = await getPt(`document.querySelector("input[placeholder='${placeholder}']")`);
  if (!inpPt) {
    const diag = await evalJs(`JSON.stringify({ inputs: Array.from(document.querySelectorAll("input")).map(i => ({ ph: i.placeholder, val: i.value })), btns: Array.from(document.querySelectorAll("button[title]")).map(b => b.title) })`);
    throw new Error(`Expected input placeholder="${placeholder}". Diag: ${diag}`);
  }
  await evalJs(`(() => {
    const inp = document.querySelector("input[placeholder='${placeholder}']");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(inp, ${JSON.stringify(name)});
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
  })()`);
  await sleep(300);
}

async function findExplorerRowPt(label, kind = "any") {
  return JSON.parse(
    await evalJs(`(() => {
      const target = ${JSON.stringify(label)};
      const kind = ${JSON.stringify(kind)};
      const spans = Array.from(document.querySelectorAll("span"));
      for (const s of spans) {
        if ((s.textContent || "").trim() !== target) continue;
        const row = s.closest("[draggable]") || s.parentElement?.parentElement;
        if (!row) continue;
        const inSidebar = row.closest("aside") || row.closest("[style*='border-right']") || row.getBoundingClientRect().left < 360;
        if (!inSidebar) continue;
        const isMod = Boolean(row.querySelector("svg.lucide-folder, svg.lucide-folder-open"));
        if (kind === "module" && !isMod) continue;
        if (kind === "note" && isMod) continue;
        const r = row.getBoundingClientRect();
        if (r.width > 20 && r.height > 14) {
          const sr = s.getBoundingClientRect();
          return JSON.stringify({ x: r.left + Math.min(80, r.width / 2), y: r.top + r.height / 2, rect: r, spanLeft: sr.left, isMod });
        }
      }
      return "null";
    })()`),
  );
}

try {
  await waitForAppReady();
  await sleep(350);

  // 1. Per-kind uniqueness: Module "Physics" and Note "Physics" can coexist; duplicate Note is rejected
  await createExplorerItem("module", "Physics");
  await createExplorerItem("note", "Physics");
  await createExplorerItem("note", "Optics");
  await createExplorerItem("note", "Waves");

  const modPhysics = await findExplorerRowPt("Physics", "module");
  const notePhysics = await findExplorerRowPt("Physics", "note");
  const noteOptics = await findExplorerRowPt("Optics", "note");
  const noteWaves = await findExplorerRowPt("Waves", "note");
  record(
    "1. Module and Note share same name ('Physics') while separate Notes coexist",
    Boolean(modPhysics && notePhysics && noteOptics && noteWaves),
    JSON.stringify({ modPhysics: Boolean(modPhysics), notePhysics: Boolean(notePhysics) }),
  );

  // Attempt duplicate Note "Optics" -> must dismiss cleanly / keep only 1 "Optics" note
  await createExplorerItem("note", "Optics");
  await pressKey("Escape", "Escape", 27);
  await sleep(200);
  const opticsCount = await evalJs(`(() => {
    return Array.from(document.querySelectorAll("[draggable] span")).filter(s => s.textContent?.trim() === "Optics" && s.getBoundingClientRect().left < 360).length;
  })()`);
  record("2. Duplicate Note name is prevented", opticsCount === 1, `opticsCount=${opticsCount}`);

  // 2. Context menus on Module vs Note (re-query fresh coords after error banner dismiss)
  const freshModPhysics = await findExplorerRowPt("Physics", "module");
  await rightClickAt(freshModPhysics.x, freshModPhysics.y);
  await sleep(250);
  const modMenuText = await evalJs(`(() => {
    const btns = Array.from(document.querySelectorAll("button")).filter(b => b.closest("div[style*='z-index']") && b.getBoundingClientRect().width > 80);
    return btns.map(b => b.textContent.trim()).join(" | ");
  })()`);
  await pressKey("Escape", "Escape", 27);
  await sleep(150);
  record(
    "3a. Module right-click menu has Import Note / Import Module & omits .folium / Move Up / Mark as Note",
    modMenuText.includes("Import Note / Import Module") &&
      modMenuText.includes("Export Module") &&
      modMenuText.includes("New Sub-Module") &&
      !modMenuText.includes(".folium") &&
      !modMenuText.includes("Move Up") &&
      !modMenuText.includes("Move Down") &&
      !modMenuText.includes("Mark as Note"),
    modMenuText,
  );

  const opticsRow = await findExplorerRowPt("Optics", "note");
  await rightClickAt(opticsRow.x, opticsRow.y);
  await sleep(220);
  const noteMenuText = await evalJs(`(() => {
    const btns = Array.from(document.querySelectorAll("button")).filter(b => b.closest("div[style*='z-index']") && b.getBoundingClientRect().width > 80);
    return btns.map(b => b.textContent.trim()).join(" | ");
  })()`);
  await pressKey("Escape", "Escape", 27);
  await sleep(150);
  record(
    "3b. Note right-click menu omits Import, New Sub-Module, Mark as Module, Move Up/Down, and .folium",
    noteMenuText.includes("Export Note") &&
      noteMenuText.includes("Cut") &&
      noteMenuText.includes("Rename") &&
      !noteMenuText.includes("Import Note") &&
      !noteMenuText.includes("New Sub-Module") &&
      !noteMenuText.includes("Mark as Module") &&
      !noteMenuText.includes("Move Up") &&
      !noteMenuText.includes(".folium"),
    noteMenuText,
  );

  // 3. Multi-select Ctrl+Click -> Ctrl+X Cut -> Click Module -> Ctrl+V Paste -> Ctrl+Z Undo -> Ctrl+Y Redo
  const opticsPt1 = await findExplorerRowPt("Optics", "note");
  await clickAt(opticsPt1.x, opticsPt1.y);
  await sleep(150);
  const wavesPt1 = await findExplorerRowPt("Waves", "note");
  await clickAt(wavesPt1.x, wavesPt1.y, "left", 1, 2); // Ctrl modifier = 2
  await sleep(200);

  // Check context menu shows Cut (2 items)
  await rightClickAt(wavesPt1.x, wavesPt1.y);
  await sleep(180);
  const multiCutVisible = await evalJs(`document.body.innerText.includes("Cut (2 items)")`);
  const cutBtnPt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Cut (2 items)"))`);
  if (cutBtnPt) await clickAt(cutBtnPt.x, cutBtnPt.y);
  else await pressKey("Escape", "Escape", 27);
  await sleep(200);

  // Click Module "Physics" and press Ctrl+V (or paste via context menu)
  const modPt2 = await findExplorerRowPt("Physics", "module");
  await clickAt(modPt2.x, modPt2.y);
  await sleep(200);
  await pressKey("v", "KeyV", 86, 2); // Ctrl+V
  await sleep(450);

  // Ensure module is expanded to verify Optics & Waves indented inside Physics
  const opticsInside = await findExplorerRowPt("Optics", "note");
  const modPtAfterMove = await findExplorerRowPt("Physics", "module");
  const movedIntoModule = Boolean(
    opticsInside && modPtAfterMove && opticsInside.spanLeft > modPtAfterMove.spanLeft + 10,
  );

  // Ctrl+Z inside Explorer should undo move
  await clickAt(modPtAfterMove.x, modPtAfterMove.y);
  await sleep(150);
  await pressKey("z", "KeyZ", 90, 2);
  await sleep(450);
  const opticsAfterUndo = await findExplorerRowPt("Optics", "note");
  const undoneOut = Boolean(
    opticsAfterUndo && modPtAfterMove && Math.abs(opticsAfterUndo.spanLeft - modPtAfterMove.spanLeft) <= 8,
  );

  // Ctrl+Y should redo move
  await pressKey("y", "KeyY", 89, 2);
  await sleep(450);
  const opticsAfterRedo = await findExplorerRowPt("Optics", "note");
  const redoneIn = Boolean(
    opticsAfterRedo && modPtAfterMove && opticsAfterRedo.spanLeft > modPtAfterMove.spanLeft + 10,
  );

  record(
    "4. Multi-select Ctrl+Click, Cut (2 items), Paste into Module, Ctrl+Z Undo & Ctrl+Y Redo",
    multiCutVisible && movedIntoModule && undoneOut && redoneIn,
    JSON.stringify({ multiCutVisible, movedIntoModule, undoneOut, redoneIn }),
  );

  // 4. Module View: Overview & Read-only Subtopics
  await clickAt(modPtAfterMove.x, modPtAfterMove.y);
  await sleep(300);
  const openBtnPt = await findExplorerRowPt("Physics", "module");
  const directOpenBtn = await getPt(`(() => {
    const spans = Array.from(document.querySelectorAll("span")).filter(s => s.textContent?.trim() === "Physics" && s.getBoundingClientRect().left < 360);
    const s = spans.find(el => el.closest("[draggable]")?.querySelector("svg.lucide-folder, svg.lucide-folder-open"));
    return s?.closest("[draggable]")?.querySelector("button[title*='Open'], button[title*='View']");
  })()`);
  if (directOpenBtn) {
    await clickAt(directOpenBtn.x, directOpenBtn.y);
  } else if (openBtnPt) {
    await rightClickAt(openBtnPt.x, openBtnPt.y);
    await sleep(150);
    const openMenuPt = await getPt(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Open Module")`);
    if (openMenuPt) await clickAt(openMenuPt.x, openMenuPt.y);
  }
  await sleep(400);

  const subtopicsRailPt = await getPt(`document.querySelector("button[title='Subtopics']")`);
  const overviewRailPt = await getPt(`document.querySelector("button[title='Overview']")`);
  let subtopicsReadOnlyOk = false;
  if (subtopicsRailPt) {
    await clickAt(subtopicsRailPt.x, subtopicsRailPt.y);
    await sleep(350);
    subtopicsReadOnlyOk = await evalJs(`(() => {
      const txt = document.body.innerText;
      return txt.includes("Optics") && txt.includes("Waves") && txt.includes("Read-only");
    })()`);
  }
  record(
    "5. Module rail shows Overview & Subtopics, and Subtopics displays nested tree read-only",
    Boolean(overviewRailPt && subtopicsRailPt && subtopicsReadOnlyOk),
    JSON.stringify({ hasOv: Boolean(overviewRailPt), hasSub: Boolean(subtopicsRailPt), subtopicsReadOnlyOk }),
  );

  // 5. Open Note "Optics" -> Raw Markdown Syntax Highlighting + Split View + ChatGPT Gallery + Bidirectional Scroll Sync
  const opticsOpenPt = await findExplorerRowPt("Optics", "note");
  assert.ok(opticsOpenPt, "Optics note should exist in sidebar");
  await clickAt(opticsOpenPt.x, opticsOpenPt.y);
  await sleep(450);

  const rawBtnPt = await getPt(`document.querySelector("button[title='Raw Markdown Code']")`);
  const splitBtnPt = await getPt(`document.querySelector("button[title*='Split Screen']")`);
  const canvasBtnPt = await getPt(`document.querySelector("button[title='Canvas Preview']")`);
  assert.ok(rawBtnPt && splitBtnPt && canvasBtnPt, "View mode toggle buttons must exist");

  await clickAt(rawBtnPt.x, rawBtnPt.y);
  await sleep(350);

  const sampleDoc = [
    "# Optics Mastery",
    "",
    "Light exhibits **wave-particle duality** and *refraction* ($n_1 \\sin \\theta_1 = n_2 \\sin \\theta_2$) with `Snell()`:",
    "",
    "[Red Apple](https://images.openai.com/static-rsc-4/red?purpose=inline)",
    "[Green Apple](https://images.openai.com/static-rsc-4/green?purpose=inline)",
    "[Yellow Apple](https://images.openai.com/static-rsc-4/yellow?purpose=inline)",
    "4",
    "",
    ...Array.from({ length: 18 }, (_, i) => [
      `## Topic ${i + 1}: Concept ${i + 1}`,
      `Detailed explanation with **highlight ${i + 1}** and math $E_${i + 1} = h\\nu_${i + 1}$.`,
      "",
      "```ts",
      `const refractiveIndex${i + 1} = 1.${i + 1};`,
      "```",
      "",
    ]).flat(),
  ].join("\n");

  await evalJs(`(() => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, ${JSON.stringify(sampleDoc)});
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(400);

  const syntaxCheck = JSON.parse(
    await evalJs(`(() => {
      const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
      const hl = document.querySelector(".folium-raw-highlight");
      const taStyle = ta ? getComputedStyle(ta) : null;
      return JSON.stringify({
        hasBackdrop: Boolean(hl),
        transparentText: taStyle?.color === "rgba(0, 0, 0, 0)",
        headings: hl?.querySelectorAll(".folium-md-heading").length || 0,
        markers: hl?.querySelectorAll(".folium-md-heading-marker").length || 0,
        bolds: hl?.querySelectorAll(".folium-md-bold").length || 0,
        codes: hl?.querySelectorAll(".folium-md-code").length || 0,
        maths: hl?.querySelectorAll(".folium-md-math").length || 0,
        fences: hl?.querySelectorAll(".folium-md-fence").length || 0,
        urls: hl?.querySelectorAll(".folium-md-link-url").length || 0,
      });
    })()`),
  );
  record(
    "6. Raw Markdown syntax highlighter renders transparent textarea + themed Folium tokens",
    syntaxCheck.hasBackdrop &&
      syntaxCheck.transparentText &&
      syntaxCheck.headings >= 10 &&
      syntaxCheck.markers >= 10 &&
      syntaxCheck.bolds >= 5 &&
      syntaxCheck.codes >= 1 &&
      syntaxCheck.maths >= 5 &&
      syntaxCheck.fences >= 10 &&
      syntaxCheck.urls >= 3,
    JSON.stringify(syntaxCheck),
  );

  // Switch to Split View -> check Canvas gallery, KaTeX, and synchronized scrolling
  await clickAt(splitBtnPt.x, splitBtnPt.y);
  await sleep(500);

  const galleryAndScroll = JSON.parse(
    await evalJs(`(async () => {
      const pm = document.querySelector(".ProseMirror");
      const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
      const hl = document.querySelector(".folium-raw-highlight");
      const canvas = pm?.closest("[data-folium-canvas-scroll='true']");
      const galleryRows = pm?.querySelectorAll("[data-folium-image-row], .folium-image-gallery, img").length || 0;
      const hasOrphan4 = Array.from(pm?.querySelectorAll("p") || []).some(p => p.textContent?.trim() === "4");
      const katexCount = pm?.querySelectorAll(".katex").length || 0;

      ta.scrollTop = 500;
      ta.dispatchEvent(new Event("scroll"));
      await new Promise(r => setTimeout(r, 140));
      const canvasAfterRawScroll = canvas?.scrollTop || 0;
      const hlScrollMatches = Math.abs((hl?.scrollTop || 0) - ta.scrollTop) <= 1;

      await new Promise(r => setTimeout(r, 150));
      canvas.scrollTop = 100;
      canvas.dispatchEvent(new Event("scroll"));
      await new Promise(r => setTimeout(r, 140));
      const rawAfterCanvasScroll = ta.scrollTop;

      return JSON.stringify({
        galleryRows,
        hasOrphan4,
        katexCount,
        canvasScrollH: canvas?.scrollHeight || 0,
        canvasClientH: canvas?.clientHeight || 0,
        canvasOverflowY: canvas ? getComputedStyle(canvas).overflowY : "",
        canvasAfterRawScroll,
        rawAfterCanvasScroll,
        hlScrollMatches,
      });
    })()`),
  );

  record(
    "7. Split view renders remote images + KaTeX, strips ChatGPT '4', syncs scroll & backdrop",
    galleryAndScroll.galleryRows >= 3 &&
      !galleryAndScroll.hasOrphan4 &&
      galleryAndScroll.katexCount >= 5 &&
      galleryAndScroll.canvasAfterRawScroll > 50 &&
      galleryAndScroll.rawAfterCanvasScroll < 450 &&
      galleryAndScroll.hlScrollMatches,
    JSON.stringify(galleryAndScroll),
  );

  // 8. Regression guard: wide <pre> ASCII diagram + wide table + long unbreakable URL must NEVER add horizontal scrollbar on Canvas or wrapped Raw view; Alt+Z toggles Raw wrap
  const wideDoc = [
    "# AUXILIARY VERBS",
    "",
    "```",
    "                Auxiliaries & Verbs Classification",
    "  Primary Auxiliary    Modal Auxiliary    Marginal Auxiliary    Action or State Verbs",
    "         |                    |                   |",
    "    Be, Do, Have         Can, Could,        Need, Dare, Ought to, Used to",
    "```",
    "",
    "https://example.com/very/long/continuous/unbreakable/path/that/should/wrap/cleanly/without/creating/a/horizontal/scrollbar/on/canvas/or/raw/editor",
    "",
    "| Column One Header | Column Two Header | Column Three Header | Column Four Header |",
    "| :--- | :--- | :--- | :--- |",
    "| VeryLongWordOneWithoutSpaces | VeryLongWordTwoWithoutSpaces | Alpha Beta | Gamma Delta |",
  ].join("\n");

  await evalJs(`(() => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, ${JSON.stringify(wideDoc)});
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(450);

  const overflowBeforeAltZ = JSON.parse(
    await evalJs(`(() => {
      const pm = document.querySelector(".ProseMirror");
      const canvas = pm?.closest("[data-folium-canvas-scroll='true']");
      const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
      return JSON.stringify({
        canvasScrollW: canvas?.scrollWidth || 0,
        canvasClientW: canvas?.clientWidth || 0,
        taScrollW: ta?.scrollWidth || 0,
        taClientW: ta?.clientWidth || 0,
        rawWhiteSpace: ta ? getComputedStyle(ta).whiteSpace : "",
      });
    })()`),
  );

  // Toggle Alt+Z inside Raw textarea -> switches to pre (no wrap), then Alt+Z back -> pre-wrap
  const taFocusPt = await getPt(`document.querySelector("textarea[aria-label='Raw Markdown Editor']")`);
  await clickAt(taFocusPt.x, taFocusPt.y);
  await sleep(80);
  await pressKey("z", "KeyZ", 90, 1); // Alt modifier = 1 in CDP
  await sleep(150);
  const unwrappedSpace = await evalJs(`getComputedStyle(document.querySelector("textarea[aria-label='Raw Markdown Editor']")).whiteSpace`);
  await pressKey("z", "KeyZ", 90, 1);
  await sleep(150);
  const rewrappedSpace = await evalJs(`getComputedStyle(document.querySelector("textarea[aria-label='Raw Markdown Editor']")).whiteSpace`);

  record(
    "8. Canvas & Raw panes avoid outer horizontal scrollbars on wide diagrams/tables and Alt+Z toggles Raw wrap",
    overflowBeforeAltZ.canvasScrollW <= overflowBeforeAltZ.canvasClientW &&
      overflowBeforeAltZ.taScrollW <= overflowBeforeAltZ.taClientW &&
      overflowBeforeAltZ.rawWhiteSpace === "pre-wrap" &&
      unwrappedSpace === "pre" &&
      rewrappedSpace === "pre-wrap",
    JSON.stringify({ ...overflowBeforeAltZ, unwrappedSpace, rewrappedSpace }),
  );

  // 9. Rapid Win32 border drag keeps BOTH native caption buttons AND WebView2 HTML toolbar buttons locked to window right edge
  const psResizeCheck = `
Add-Type -ReferencedAssemblies @("System.Drawing") -TypeDefinition @"
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;

public class E2eCaptionLagCheck {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint period);
  [DllImport("winmm.dll")] public static extern uint timeEndPeriod(uint period);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

  static void MeasureOffsets(int screenLeft, int screenTop, int width, out int closeOff, out int exportOff) {
    int stripH = 44;
    int scanW = Math.Min(700, width);
    int scanX = screenLeft + width - scanW;
    using (Bitmap bmp = new Bitmap(scanW, stripH)) {
      using (Graphics g = Graphics.FromImage(bmp)) {
        g.CopyFromScreen(scanX, screenTop, 0, 0, new Size(scanW, stripH));
      }
      int rightmostClose = -1;
      for (int y = 16; y < 32; y++) {
        // Skip outer 13px DWM rounded top-right corner/border so wallpaper bleed never masks Close X
        for (int x = scanW - 14; x >= 0; x--) {
          Color c = bmp.GetPixel(x, y);
          if (((c.R + c.G + c.B) / 3) > 130) {
            if (x > rightmostClose) rightmostClose = x;
            break;
          }
        }
      }
      closeOff = rightmostClose < 0 ? -999 : (scanW - 1) - rightmostClose;
      int rightmostExport = -1;
      if (rightmostClose >= 0) {
        // Export button sits immediately left of the 3 caption buttons (~165px left of Close X at 125% DPI)
        int startX = Math.Max(0, rightmostClose - 165);
        for (int y = 16; y < 32; y++) {
          for (int x = startX; x >= 0; x--) {
            Color c = bmp.GetPixel(x, y);
            if (((c.R + c.G + c.B) / 3) > 55) {
              if (x > rightmostExport) rightmostExport = x;
              break;
            }
          }
        }
      }
      exportOff = rightmostExport < 0 ? -999 : (scanW - 1) - rightmostExport;
    }
  }

  public static string Run(int pid) {
    SetProcessDPIAware();
    timeBeginPeriod(1);
    try {
    var p = System.Diagnostics.Process.GetProcessById(pid);
    IntPtr main = p.MainWindowHandle;
    BringWindowToTop(main);
    SetForegroundWindow(main);
    SetWindowPos(main, IntPtr.Zero, 60, 60, 1220, 820, 0x0040);
    Thread.Sleep(450);

    RECT cr0;
    GetClientRect(main, out cr0);
    POINT tl0 = new POINT { X = 0, Y = 0 };
    POINT br0 = new POINT { X = cr0.Right, Y = (cr0.Top + cr0.Bottom) / 2 };
    ClientToScreen(main, ref tl0);
    ClientToScreen(main, ref br0);
    int baseCloseOff, baseExportOff;
    MeasureOffsets(tl0.X, tl0.Y, cr0.Right, out baseCloseOff, out baseExportOff);
    int baseSep = baseExportOff - baseCloseOff;

    int grabX = br0.X;
    for (int dx = -4; dx <= 6; dx++) {
      int cx = br0.X + dx;
      IntPtr lp = (IntPtr)(((br0.Y & 0xFFFF) << 16) | (cx & 0xFFFF));
      if ((int)SendMessage(main, 0x0084, IntPtr.Zero, lp) == 11) { grabX = cx; break; }
    }
    SetCursorPos(grabX, br0.Y);
    Thread.Sleep(60);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(60);

    int maxCloseLag = 0;
    int maxRelDrift = 0;
    int sumCloseLag = 0;
    int steps = 0;
    int maxWidth = cr0.Right;
    var trace = new System.Text.StringBuilder();
    foreach (int d in new int[] { 60, 120, 180, 240, 300, 240, 180, 120, 60 }) {
      SetCursorPos(grabX + d, br0.Y);
      Thread.Sleep(24);
      RECT cr;
      GetClientRect(main, out cr);
      POINT tl = new POINT { X = 0, Y = 0 };
      ClientToScreen(main, ref tl);
      int cOff, eOff;
      MeasureOffsets(tl.X, tl.Y, cr.Right, out cOff, out eOff);
      if (cOff < 0 || eOff < 0) {
        Thread.Sleep(16);
        MeasureOffsets(tl.X, tl.Y, cr.Right, out cOff, out eOff);
      }
      int cLag = Math.Abs(cOff - baseCloseOff);
      int relDrift = (eOff < 0 || cOff < 0) ? 999 : Math.Abs((eOff - cOff) - baseSep);
      if (cLag > maxCloseLag) maxCloseLag = cLag;
      if (relDrift > maxRelDrift) maxRelDrift = relDrift;
      sumCloseLag += cLag;
      steps++;
      if (cr.Right > maxWidth) maxWidth = cr.Right;
      trace.Append(String.Format("[d={0}:w={1}:c={2}:drift={3}] ", d, cr.Right, cLag, relDrift));
    }
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(250);
    RECT crEnd;
    GetClientRect(main, out crEnd);
    POINT tlEnd = new POINT { X = 0, Y = 0 };
    ClientToScreen(main, ref tlEnd);
    int cEnd, eEnd;
    MeasureOffsets(tlEnd.X, tlEnd.Y, crEnd.Right, out cEnd, out eEnd);
    int endCloseLag = Math.Abs(cEnd - baseCloseOff);
    int endRelDrift = Math.Abs((eEnd - cEnd) - baseSep);
    int avgCloseLag = steps > 0 ? (sumCloseLag / steps) : 0;
    return baseCloseOff + "|" + maxCloseLag + "|" + avgCloseLag + "|" + endCloseLag + "|" + baseSep + "|" + maxRelDrift + "|" + endRelDrift + "|" + maxWidth + "|" + trace.ToString();
    } finally { timeEndPeriod(1); }
  }
}
"@
[E2eCaptionLagCheck]::Run(${session.proc.pid})
`;
  const tmpPs = path.join(os.tmpdir(), "folium_e2e_caption_lag.ps1");
  fs.writeFileSync(tmpPs, psResizeCheck, "utf8");
  let captionLagOut = "";
  try {
    captionLagOut = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${tmpPs}"`, {
      encoding: "utf8",
    }).trim();
  } finally {
    try {
      fs.unlinkSync(tmpPs);
    } catch {}
  }
  const parts = captionLagOut.split("|");
  const [baseCloseOff, maxCloseLagPx, avgCloseLagPx, endCloseLagPx, baseSepPx, maxRelDriftPx, endRelDriftPx, resizedMaxW] =
    parts.slice(0, 8).map(Number);
  const traceStr = parts.slice(8).join("|");
  record(
    "9. Unified TitleBar keeps 0px Export-to-Minimize drift and smooth resize tracking",
    baseCloseOff > 0 &&
      baseCloseOff < 60 &&
      avgCloseLagPx <= 20 &&
      maxCloseLagPx <= 65 &&
      endCloseLagPx <= 2 &&
      maxRelDriftPx <= 4 &&
      endRelDriftPx <= 2 &&
      resizedMaxW >= 1450,
    `baseClose=${baseCloseOff}px, baseSep=${baseSepPx}px, maxCloseLag=${maxCloseLagPx}px, avgCloseLag=${avgCloseLagPx}px, maxRelDrift=${maxRelDriftPx}px, endRelDrift=${endRelDriftPx}px, resizedMaxW=${resizedMaxW}px trace=${traceStr}`,
  );

  // 10. Multi-Tab Bar allows horizontal overflow scrolling without ever triggering a vertical scrollbar
  for (let i = 0; i < 8; i++) {
    const overflows = await evalJs(`(() => {
      const strip = document.querySelector("[data-folium-tab-strip='true']");
      return strip ? strip.scrollWidth > strip.clientWidth : false;
    })()`);
    if (overflows) break;
    await evalJs(`document.querySelector("button[title='New Note']")?.click(); true`);
    await sleep(160);
  }
  const tabScrollCheck = JSON.parse(
    await evalJs(`(() => {
      const strip = document.querySelector("[data-folium-tab-strip='true']");
      if (!strip) return JSON.stringify({ found: false });
      const cs = getComputedStyle(strip);
      return JSON.stringify({
        found: true,
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
        scrollHeight: strip.scrollHeight,
        clientHeight: strip.clientHeight,
        overflowX: cs.overflowX,
        overflowY: cs.overflowY,
      });
    })()`),
  );
  record(
    "10. Multi-Tab Bar stays horizontally scrollable without a vertical scrollbar",
    tabScrollCheck.found &&
      tabScrollCheck.scrollWidth > tabScrollCheck.clientWidth &&
      tabScrollCheck.scrollHeight <= tabScrollCheck.clientHeight &&
      tabScrollCheck.overflowX === "auto" &&
      tabScrollCheck.overflowY === "hidden",
    JSON.stringify(tabScrollCheck),
  );

  // 11. Antigravity tab placement/styling, Ctrl+Shift+A shortcut, consent dialog, state persistence, maximize, & Settings > AI
  // First select a non-locked note ("Optics") and switch to Split View so the live ProseMirror editor + Raw Markdown textarea are both visible
  const opticsRowForAi = await findExplorerRowPt("Optics", "note");
  if (opticsRowForAi) {
    await clickAt(opticsRowForAi.x, opticsRowForAi.y);
    await sleep(300);
  }
  await evalJs(`(() => {
    const btn = document.querySelector("button[title*='Split Screen']");
    btn?.click();
    return Boolean(btn);
  })()`);
  await sleep(350);

  // Trigger Ctrl+Shift+A to open right panel on Antigravity tab
  await pressKey("A", "KeyA", 65, 10);
  await sleep(350);

  const tabBarCheck = JSON.parse(
    await evalJs(`(() => {
      const tablist = document.querySelector("[role='tablist'][aria-label='Right panel views']");
      if (!tablist) return JSON.stringify({ found: false });
      const tabs = Array.from(tablist.querySelectorAll("[role='tab']"));
      const agTab = tabs.find(t => (t.textContent || "").trim().toLowerCase() === "antigravity");
      const outTab = tabs.find(t => (t.textContent || "").trim().toLowerCase() === "outline");
      const panel = document.getElementById("folium-right-panel-antigravity");
      return JSON.stringify({
        found: true,
        labels: tabs.map(t => (t.textContent || "").trim()),
        agAfterOutline: tabs.indexOf(agTab) === tabs.indexOf(outTab) + 1 && tabs.indexOf(outTab) >= 0,
        agSelected: agTab?.getAttribute("aria-selected") === "true",
        agUppercase: agTab ? getComputedStyle(agTab).textTransform === "uppercase" : false,
        sameHeight: Boolean(agTab && outTab && agTab.getBoundingClientRect().height === outTab.getBoundingClientRect().height),
        panelVisible: panel ? getComputedStyle(panel).display === "flex" : false,
      });
    })()`),
  );

  // Check initial state: if Enable AI is present (not_installed in isolated profile), test Consent Dialog open & Cancel (never start live download or sign-out!)
  let consentDialogCheck = { tested: false, ok: false };
  const hasEnableBtn = await evalJs(`Boolean(Array.from(document.querySelectorAll("#folium-right-panel-antigravity button")).find(b => b.textContent?.includes("Enable AI")))`);
  if (hasEnableBtn) {
    await evalJs(`Array.from(document.querySelectorAll("#folium-right-panel-antigravity button")).find(b => b.textContent?.includes("Enable AI"))?.click()`);
    await sleep(250);
    consentDialogCheck = JSON.parse(
      await evalJs(`(() => {
        const dlg = document.querySelector("[role='dialog'][aria-modal='true']");
        const txt = dlg?.textContent || "";
        const hasTerms = txt.includes("https://antigravity.google/terms") || txt.includes("antigravity.google/terms");
        const cancelBtn = Array.from(dlg?.querySelectorAll("button") || []).find(b => b.textContent?.trim() === "Cancel");
        const ok = Boolean(dlg && hasTerms && cancelBtn);
        cancelBtn?.click();
        return JSON.stringify({ tested: true, ok, hasTerms });
      })()`),
    );
    await sleep(200);
  } else {
    // If agy happened to be on PATH, verify Needs sign-in or Ready state renders cleanly without an empty panel
    const panelState = JSON.parse(
      await evalJs(`(() => {
        const p = document.getElementById("folium-right-panel-antigravity");
        return JSON.stringify({ len: (p?.textContent || "").trim().length, hasBtn: (p?.querySelectorAll("button").length || 0) > 0 });
      })()`),
    );
    consentDialogCheck = { tested: false, ok: panelState.len > 10 && panelState.hasBtn, panelState };
  }

  // Test tab switching preserves Antigravity panel mount, and Maximize / Restore works on Antigravity tab
  const panelSwitchAndMax = JSON.parse(
    await evalJs(`(async () => {
      const outlineTab = Array.from(document.querySelectorAll("[role='tablist'] [role='tab']")).find(t => (t.textContent || "").trim().toLowerCase() === "outline");
      const agTab = Array.from(document.querySelectorAll("[role='tablist'] [role='tab']")).find(t => (t.textContent || "").trim().toLowerCase() === "antigravity");
      outlineTab?.click();
      await new Promise(r => setTimeout(r, 120));
      const stillMounted = Boolean(document.getElementById("folium-right-panel-antigravity"));
      agTab?.click();
      await new Promise(r => setTimeout(r, 120));
      const maxBtn = document.querySelector("button[aria-label='Maximize panel']");
      maxBtn?.click();
      await new Promise(r => setTimeout(r, 180));
      const maxWidth = document.getElementById("folium-right-panel-antigravity")?.getBoundingClientRect().width || 0;
      const restoreBtn = document.querySelector("button[aria-label='Restore panel']");
      restoreBtn?.click();
      await new Promise(r => setTimeout(r, 150));
      const restoredWidth = document.getElementById("folium-right-panel-antigravity")?.getBoundingClientRect().width || 0;
      return JSON.stringify({ stillMounted, maxWidth, restoredWidth });
    })()`),
  );

  // Open Folium Settings -> AI section and verify controls render without mutating auth
  await evalJs(`document.querySelector("button[title='Folium Settings']")?.click()`);
  await sleep(250);
  const settingsAiCheck = JSON.parse(
    await evalJs(`(async () => {
      const aiNav = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "AI" && b.getBoundingClientRect().width > 80);
      if (!aiNav) return JSON.stringify({ found: false });
      aiNav.click();
      await new Promise(r => setTimeout(r, 150));
      const body = document.body.textContent || "";
      const bodyLower = body.toLowerCase();
      const hasTermsOrStatus =
        body.includes("Folium AI (Google Antigravity)") &&
        (bodyLower.includes("not installed") ||
          bodyLower.includes("needs sign-in") ||
          bodyLower.includes("ready") ||
          bodyLower.includes("enable ai"));
      document.querySelector("button[title='Close Settings']")?.click();
      return JSON.stringify({ found: true, hasTermsOrStatus });
    })()`),
  );
  await sleep(200);

  record(
    "11. Antigravity tab placement, Ctrl+Shift+A, Consent dialog, Maximize/Restore, & Settings > AI",
    tabBarCheck.found &&
      tabBarCheck.agAfterOutline &&
      tabBarCheck.agSelected &&
      tabBarCheck.agUppercase &&
      tabBarCheck.sameHeight &&
      tabBarCheck.panelVisible &&
      consentDialogCheck.ok &&
      panelSwitchAndMax.stillMounted &&
      panelSwitchAndMax.maxWidth >= 900 &&
      panelSwitchAndMax.restoredWidth > 200 &&
      panelSwitchAndMax.restoredWidth < panelSwitchAndMax.maxWidth &&
      settingsAiCheck.found &&
      settingsAiCheck.hasTermsOrStatus,
    JSON.stringify({ tabBarCheck, consentDialogCheck, panelSwitchAndMax, settingsAiCheck }),
  );

  // 12. Live surgical block edit staging, highlight decoration, Accept -> Ctrl+Z undo, & stale hash detection
  const noteTargetMd = [
    "# Live AI Check",
    "",
    "Original paragraph zero.",
    "",
    "Target paragraph to revise cleanly.",
    "",
    "Trailing untouched paragraph.",
  ].join("\n") + "\n";
  await evalJs(`(() => {
    const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, ${JSON.stringify(noteTargetMd)});
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(600);

  // Split Assertion 12 around real CDP Ctrl+Z so ProseMirror Undo is tested authentically
  const stageAndAcceptRes = JSON.parse(
    await evalJs(`(async () => {
      const tree = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
      const optics = (tree.topics || []).find(t => t.name === "Optics" && !t.is_module);
      const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
      const md = ta ? ta.value : "";
      const hashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(md));
      const baseHash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");

      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://status-changed",
        payload: {
          providerId: "antigravity",
          providerName: "Google Antigravity",
          installState: "ready",
          binarySource: "managed",
          binaryPath: "agy",
          pathAvailable: null,
          installedVersion: "1.6.0",
          latestVersion: "1.6.0",
          updateAvailable: false,
          authenticated: true,
          working: false,
          authenticating: false,
          tierName: "Google AI Pro · Trial",
          tierId: "g1-pro-tier",
          tierUpgradeUri: "https://antigravity.google/g1-upgrade",
          modelName: "Gemini 4 Hydrogen",
          currentModelId: "gemini-4-hydrogen-high",
          currentBaseModelId: "gemini-4-hydrogen",
          availableModels: [
            { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
            { modelId: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
          ],
          baseModels: [
            { modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
          ],
          thoughtLevel: "high",
          thoughtLevelOptions: [],
          sessionId: null,
          error: null,
          termsUrl: "https://antigravity.google/terms",
          consentAccepted: true,
        },
      });
      await new Promise(r => setTimeout(r, 150));

      const agPanelInitial = document.getElementById("folium-right-panel-antigravity")?.textContent || "";
      const histToolbarBtn = document.querySelector("#folium-right-panel-antigravity button[aria-label='Chat history']");
      const newToolbarBtn = document.querySelector("#folium-right-panel-antigravity button[aria-label='New chat']");
      const hasReadyChatChrome =
        Boolean(histToolbarBtn && (histToolbarBtn.textContent || "").trim() === "") &&
        Boolean(newToolbarBtn && (newToolbarBtn.textContent || "").trim() === "") &&
        agPanelInitial.includes("Summarize this note") &&
        agPanelInitial.includes("Optics") &&
        Boolean(document.querySelector("textarea[aria-label='Antigravity prompt input']"));

      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-stage-1",
          toolName: "edit_note",
          arguments: {
            id: optics.id,
            old_str: "Target paragraph to revise cleanly.",
            new_str: "Revised paragraph by Antigravity AI.",
            base_hash: baseHash,
            summary: "E2E block edit test",
          },
        },
      });
      await new Promise(r => setTimeout(r, 300));

      const pm = document.querySelector(".ProseMirror");
      const pendingHighlights = pm?.querySelectorAll(".folium-ai-pending-block").length || 0;
      const inlineReviewEl = pm?.querySelector(".folium-ai-inline-review");
      const inlineStyle = inlineReviewEl ? getComputedStyle(inlineReviewEl) : null;
      const inlineReviewOk = Boolean(
        inlineReviewEl &&
          pm?.querySelector("[data-ai-inline-accept]") &&
          pm?.querySelector("[data-ai-inline-reject]") &&
          inlineStyle &&
          inlineStyle.borderTopStyle === "none",
      );
      const beforeAcceptText = pm?.textContent || "";
      const acceptBtn = Array.from(document.querySelectorAll("#folium-right-panel-antigravity button"))
        .find(b => b.textContent?.trim() === "Accept");
      const hasProposalCard = Boolean(acceptBtn);

      // Accept directly via inline Canvas button (or docked shelf)
      const inlineAccept = pm?.querySelector("[data-ai-inline-accept]");
      if (inlineAccept) inlineAccept.click();
      else if (acceptBtn) acceptBtn.click();
      await new Promise(r => setTimeout(r, 250));

      const afterAcceptText = pm?.textContent || "";
      const highlightsAfterAccept = pm?.querySelectorAll(".folium-ai-pending-block").length || 0;
      const agPostAccept = document.getElementById("folium-right-panel-antigravity")?.textContent || "";
      const dockedCleanedUp =
        !agPostAccept.includes("Note With Changes") &&
        !agPostAccept.includes("Notes With Changes") &&
        !agPostAccept.includes("Applied to") &&
        !agPostAccept.includes("reviewed");

      pm?.focus();
      return JSON.stringify({
        opticsId: optics.id,
        hasReadyChatChrome,
        pendingHighlights,
        inlineReviewOk,
        hasProposalCard,
        untouchedBefore: beforeAcceptText.includes("Target paragraph to revise cleanly."),
        appliedOk: afterAcceptText.includes("Revised paragraph by Antigravity AI.") && afterAcceptText.includes("Trailing untouched paragraph.") && highlightsAfterAccept === 0,
        dockedCleanedUp,
      });
    })()`),
  );

  // Real CDP Ctrl+Z inside focused ProseMirror editor
  const pmPt = await getPt(`document.querySelector(".ProseMirror p")`);
  if (pmPt) await clickAt(pmPt.x, pmPt.y);
  await sleep(100);
  await pressKey("z", "KeyZ", 90, 2);
  await sleep(300);

  const stageStaleRes = JSON.parse(
    await evalJs(`(async () => {
      const opticsId = ${stageAndAcceptRes.opticsId};
      const pm = document.querySelector(".ProseMirror");
      const afterUndoText = pm?.textContent || "";

      // Cycle Canvas -> Split so Raw textarea syncs cleanly after Undo
      document.querySelector("button[title='Canvas Preview']")?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector("button[title*='Split Screen']")?.click();
      let taNow = null;
      for (let w = 0; w < 15; w++) {
        await new Promise(r => setTimeout(r, 100));
        taNow = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
        if (taNow) break;
      }
      if (!taNow) throw new Error("Raw Markdown Editor did not re-appear after Split Screen toggle");
      const mdNow = taNow ? (taNow.value.endsWith("\\n") ? taNow.value : taNow.value + "\\n") : "";
      const hash2Buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(mdNow));
      const hash2 = Array.from(new Uint8Array(hash2Buf)).map(b => b.toString(16).padStart(2, "0")).join("");

      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-stage-2",
          toolName: "edit_note",
          arguments: {
            id: opticsId,
            old_str: "Target paragraph to revise cleanly.",
            new_str: "Second proposal text.",
            base_hash: hash2,
          },
        },
      });
      await new Promise(r => setTimeout(r, 250));
      const pendingSplitRawDiffOk = Boolean(
        document.querySelector("[data-testid='raw-markdown-diff-pane']")?.textContent?.includes("Second proposal text."),
      );
      const topLevelPs = Array.from(document.querySelectorAll(".ProseMirror > p"));
      const pmEditTarget = topLevelPs[topLevelPs.length - 1];
      if (pmEditTarget && pm) {
        pm.focus();
        const rng = document.createRange();
        rng.selectNodeContents(pmEditTarget);
        rng.collapse(false);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(rng);
        document.execCommand("insertText", false, " User added a line.");
      }
      await new Promise(r => setTimeout(r, 500));

      const agText = document.getElementById("folium-right-panel-antigravity")?.textContent || "";
      const accept2 = Array.from(document.querySelectorAll("#folium-right-panel-antigravity button"))
        .find(b => b.textContent?.trim() === "Accept");
      const staleDisabled = Boolean(accept2 && accept2.disabled && agText.includes("Note changed, ask again"));
      const reject2 = Array.from(document.querySelectorAll("#folium-right-panel-antigravity button"))
        .find(b => b.textContent?.trim() === "Reject");
      reject2?.click();
      await new Promise(r => setTimeout(r, 200));

      return JSON.stringify({
        undoRestored: afterUndoText.includes("Target paragraph to revise cleanly.") && !afterUndoText.includes("Revised paragraph by Antigravity AI."),
        pendingSplitRawDiffOk,
        staleDisabled,
      });
    })()`),
  );

  const stageAndApplyCheck = { ...stageAndAcceptRes, ...stageStaleRes };

  record(
    "12. Live ProseMirror seamless inline diff, auto-clearing shelf, Undo, & stale-hash guard",
    stageAndApplyCheck.hasReadyChatChrome &&
      stageAndApplyCheck.pendingHighlights >= 1 &&
      stageAndApplyCheck.inlineReviewOk &&
      stageAndApplyCheck.hasProposalCard &&
      stageAndApplyCheck.untouchedBefore &&
      stageAndApplyCheck.appliedOk &&
      stageAndApplyCheck.dockedCleanedUp &&
      stageAndApplyCheck.undoRestored &&
      stageAndApplyCheck.pendingSplitRawDiffOk &&
      stageAndApplyCheck.staleDisabled,
    JSON.stringify(stageAndApplyCheck),
  );

  // 13. Nested inner Module has "Open Module View", scopes Antigravity chip, and edits sibling note in module
  const modForSub = await findExplorerRowPt("Physics", "module");
  await rightClickAt(modForSub.x, modForSub.y);
  await sleep(180);
  await evalJs(`Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("New Sub-Module"))?.click()`);
  await sleep(150);
  await evalJs(`(() => {
    const inp = document.querySelector("input[placeholder='Module name...']") || document.querySelector("input[placeholder='New module name...']");
    if (!inp) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(inp, "Quantum");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
    return true;
  })()`);
  await sleep(300);

  const quantumRow = await findExplorerRowPt("Quantum", "module");
  let innerHasOpenModuleView = false;
  if (quantumRow) {
    await rightClickAt(quantumRow.x, quantumRow.y);
    await sleep(180);
    const innerMenu = await evalJs(`(() => {
      const btns = Array.from(document.querySelectorAll("button")).filter(b => b.closest("div[style*='z-index']") && b.getBoundingClientRect().width > 80);
      return btns.map(b => b.textContent.trim()).join(" | ");
    })()`);
    innerHasOpenModuleView = innerMenu.includes("Open Module View");
    await pressKey("Escape", "Escape", 27);
    await sleep(150);
  }

  // Open Module View on Physics (which contains Optics & Waves & Quantum)
  const modZoomPt = await findExplorerRowPt("Physics", "module");
  await rightClickAt(modZoomPt.x, modZoomPt.y);
  await sleep(180);
  await evalJs(`Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("Open Module View"))?.click()`);
  await sleep(300);

  const moduleAiCheck = JSON.parse(
    await evalJs(`(async () => {
      const agText = document.getElementById("folium-right-panel-antigravity")?.textContent || "";
      const hasModuleChip = agText.includes("Module: Physics");

      // Create an uncached sibling note "Astrophysics" inside Physics via MCP create_note while "Optics" stays open
      const tree0 = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
      const physics = (tree0.topics || []).find(t => t.name === "Physics" && t.is_module);
      const initialMd = "# Astrophysics\\n\\nStars fuse hydrogen into helium.\\n";
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-create-astro",
          toolName: "create_note",
          arguments: {
            title: "Astrophysics",
            markdown: initialMd,
            parent_id: physics.id,
          },
        },
      });
      await new Promise(r => setTimeout(r, 400));

      const tree1 = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
      const astro = (tree1.topics || []).find(t => t.name === "Astrophysics" && !t.is_module);
      const rawHashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(initialMd));
      const astroHash = Array.from(new Uint8Array(rawHashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");

      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-sibling-1",
          toolName: "edit_note",
          arguments: {
            id: astro.id,
            old_str: "Stars fuse hydrogen into helium.",
            new_str: "Stars fuse hydrogen into helium cleanly via nucleosynthesis.",
            base_hash: astroHash,
            summary: "Expand stellar fusion sentence",
          },
        },
      });
      await new Promise(r => setTimeout(r, 350));

      const panelAfter = document.getElementById("folium-right-panel-antigravity");
      const hasSiblingRow = (panelAfter?.textContent || "").includes("Astrophysics");
      const acceptButtons = Array.from(panelAfter?.querySelectorAll("button") || []).filter(b => b.textContent?.trim() === "Accept" && !b.disabled);
      if (acceptButtons.length > 0) acceptButtons[acceptButtons.length - 1].click();
      await new Promise(r => setTimeout(r, 400));

      const savedAstro = await window.__TAURI_INTERNALS__.invoke("get_note", { topicId: astro.id, sectionType: "NOTES" });
      const siblingUpdated = (savedAstro?.content || "").includes("nucleosynthesis");
      const workingCleared = !(panelAfter?.textContent || "").includes("With Changes");

      return JSON.stringify({
        hasModuleChip,
        hasSiblingRow,
        siblingUpdated,
        workingCleared,
        astroId: astro?.id ?? null,
      });
    })()`),
  );

  record(
    "13. Inner module Open Module View, Module AI scope chip, & cross-note sibling proposal apply",
    innerHasOpenModuleView &&
      moduleAiCheck.hasModuleChip &&
      moduleAiCheck.hasSiblingRow &&
      moduleAiCheck.siblingUpdated &&
      moduleAiCheck.workingCleared,
    JSON.stringify({ innerHasOpenModuleView, moduleAiCheck }),
  );

  // 14. Copy Path menu on Notes & Modules, Thinking Level picker, Chat History select/delete, & Right-aligned user bubble
  const opticsInsideScope = await findExplorerRowPt("Optics", "note");
  let noteHasCopyPath = false;
  if (opticsInsideScope) {
    await rightClickAt(opticsInsideScope.x, opticsInsideScope.y);
    await sleep(180);
    noteHasCopyPath = await evalJs(`Array.from(document.querySelectorAll("button")).some(b => b.closest("div[style*='z-index']") && b.textContent?.trim() === "Copy Path")`);
    await pressKey("Escape", "Escape", 27);
    await sleep(120);
  }
  const quantumInsideScope = await findExplorerRowPt("Quantum", "module");
  let modHasCopyPath = false;
  if (quantumInsideScope) {
    await rightClickAt(quantumInsideScope.x, quantumInsideScope.y);
    await sleep(180);
    modHasCopyPath = await evalJs(`Array.from(document.querySelectorAll("button")).some(b => b.closest("div[style*='z-index']") && b.textContent?.trim() === "Copy Path")`);
    await pressKey("Escape", "Escape", 27);
    await sleep(120);
  }

  const chatUiCheck = JSON.parse(
    await evalJs(`(async () => {
      const panel = document.getElementById("folium-right-panel-antigravity");
      const effortBtn = panel?.querySelector("button[aria-label='Thinking level']");
      effortBtn?.click();
      await new Promise(r => setTimeout(r, 100));
      const effortValues = Array.from(panel?.querySelectorAll("[role='dialog'][aria-label='Thinking level options'] [role='option']") || [])
        .map(o => o.getAttribute("data-value") || "");
      const hasAllEfforts = ["low", "medium", "high", "xhigh"].every(v => effortValues.includes(v));
      effortBtn?.click();
      await new Promise(r => setTimeout(r, 80));

      // Seed 2 saved chats in SQLite so we can test History drawer open -> select -> delete
      await window.__TAURI_INTERNALS__.invoke("ai_save_chat", {
        chat: {
          id: "e2e-chat-a",
          title: "Quantum Review Thread",
          scopeModuleId: null,
          scopeLabel: "Module: Physics",
          acpSessionId: null,
          messagesJson: JSON.stringify([
            { id: "m1", role: "user", text: "Explain wave-particle duality briefly.", createdAt: Date.now() },
            {
              id: "m2",
              role: "assistant",
              text: "Light behaves as both a wave and a particle.",
              createdAt: Date.now(),
              timeline: [
                { id: "tl-1", kind: "tool", tool: { id: "t1", toolName: "read_note", label: "Reading Optics", status: "done" } },
                { id: "tl-2", kind: "thought", text: "Check Optics summary before staging note edit.", startedAt: 1000, endedAt: 3000 },
                { id: "tl-3", kind: "tool", tool: { id: "t2", toolName: "edit_note", label: "Proposed edit", status: "done" } },
              ],
              changedNotes: [
                {
                  id: "cn-e2e-1",
                  topicId: 2,
                  section: "NOTES",
                  noteTitle: "Optics",
                  notePath: "Physics/Optics",
                  diffType: "modified",
                  additions: 2,
                  deletions: 0,
                  diffAdded: ["Added summary note.", "Verified formulas."],
                  diffRemoved: [],
                  userMessageId: "m1",
                  assistantMessageId: "m2",
                },
              ],
            },
          ]),
          proposalsJson: "[]",
          messageCount: 2,
        },
      });
      await window.__TAURI_INTERNALS__.invoke("ai_save_chat", {
        chat: {
          id: "e2e-chat-b",
          title: "Disposable Chat Thread",
          scopeModuleId: null,
          scopeLabel: "All Notes",
          acpSessionId: null,
          messagesJson: JSON.stringify([{ id: "m3", role: "user", text: "Delete me." }]),
          proposalsJson: "[]",
          messageCount: 1,
        },
      });

      const histBtn = panel?.querySelector("button[aria-label='Chat history']");
      histBtn?.click();
      await new Promise(r => setTimeout(r, 250));

      const dlg = panel?.querySelector("[role='dialog'][aria-label='Saved chats']");
      const listedBoth = Boolean(
        dlg &&
          dlg.textContent?.includes("Quantum Review Thread") &&
          dlg.textContent?.includes("Disposable Chat Thread"),
      );

      // Delete "Disposable Chat Thread" via its Trash button
      const delBtn = dlg?.querySelector("button[aria-label='Delete chat Disposable Chat Thread']");
      delBtn?.click();
      await new Promise(r => setTimeout(r, 200));
      const deletedRemoved = Boolean(dlg && !dlg.textContent?.includes("Disposable Chat Thread"));

      // Click "Quantum Review Thread" to load it into chat view
      const rowA = Array.from(dlg?.querySelectorAll("div") || []).find(d => d.textContent?.includes("Quantum Review Thread") && d.style.cursor === "pointer");
      rowA?.click();
      await new Promise(r => setTimeout(r, 250));

      const loadedAssistant = (panel?.textContent || "").includes("Light behaves as both a wave and a particle.");
      const userBubble = panel?.querySelector("[data-role='user-message']");
      const panelRect = panel?.getBoundingClientRect();
      const userRect = userBubble?.getBoundingClientRect();
      const userRightAligned = Boolean(
        panelRect &&
          userRect &&
          userRect.width < panelRect.width * 0.9 &&
          userRect.left - panelRect.left > panelRect.right - userRect.right - 2,
      );

      const modelBtn = panel?.querySelector("button[aria-label='Select Antigravity model']");
      const modelBtnCleanLabel = Boolean(
        modelBtn &&
          modelBtn.textContent?.includes("Gemini 4 Hydrogen") &&
          !/\((High|Low|Medium|XHigh)\)/.test(modelBtn.textContent || ""),
      );
      modelBtn?.click();
      await new Promise(r => setTimeout(r, 150));
      const modelDlg = panel?.querySelector("[role='dialog'][aria-label='Antigravity models']");
      const modelDlgText = modelDlg?.textContent || "";
      const hasPaidModelsAndUpgrade = Boolean(
        modelDlg &&
          modelDlgText.includes("Gemini 4 Carbon") &&
          modelDlgText.includes("Gemini 4 Neon") &&
          modelDlgText.includes("Claude Opus 5.5") &&
          modelDlgText.includes("Claude Sonnet 5.5") &&
          modelDlgText.includes("Upgrade") &&
          modelDlg.querySelector("button[aria-label='Model info for Gemini 4 Carbon']"),
      );
      // Close model dialog cleanly
      modelBtn?.click();
      await new Promise(r => setTimeout(r, 100));

      const scopeBtn = panel?.querySelector("button[aria-label='Module scope']");
      const effortTrigger = panel?.querySelector("button[aria-label='Thinking level']");
      scopeBtn?.click();
      await new Promise(r => setTimeout(r, 100));
      const scopeDlg = panel?.querySelector("[role='dialog'][aria-label='Module scope options']");
      const scopeDlgText = scopeDlg?.textContent || "";
      const hasScopeDropdown = Boolean(
        scopeBtn &&
          effortTrigger &&
          scopeBtn.getBoundingClientRect().left >= effortTrigger.getBoundingClientRect().right - 2 &&
          scopeDlgText.includes("All Modules") &&
          scopeDlgText.includes("Current Module"),
      );
      scopeBtn?.click();
      await new Promise(r => setTimeout(r, 80));

      const scrollTopBtn = panel?.querySelector("button[aria-label='Scroll to top']");
      const scrollBotBtn = panel?.querySelector("button[aria-label='Scroll to bottom']");
      const copyUserBtn = panel?.querySelector("button[aria-label='Copy user message']");
      const copyAgentBtn = panel?.querySelector("button[aria-label='Copy response']");
      const undoTurnBtn = panel?.querySelector("button[aria-label='Undo turn edits']");

      // Expand "Used 3 steps" & check chronological tool -> thought -> tool order
      const stepsBtn = Array.from(panel?.querySelectorAll("button") || []).find(b => b.textContent?.includes("Used 3 steps"));
      stepsBtn?.click();
      await new Promise(r => setTimeout(r, 120));
      const stepChainText = stepsBtn?.parentElement?.textContent || "";
      const posRead = stepChainText.indexOf("Reading Optics");
      const posThought = stepChainText.indexOf("Thought for 2s");
      const posEdit = stepChainText.indexOf("Proposed edit");
      const chronologicalStepsOk = posRead >= 0 && posThought > posRead && posEdit > posThought;

      const agentToolbar = panel?.querySelector("[data-testid='agent-response-toolbar']");
      const copyAgentRect = copyAgentBtn?.getBoundingClientRect();
      const copyOffset = copyAgentRect && panelRect ? copyAgentRect.left - panelRect.left : null;
      const copyLeftAligned = Boolean(
        agentToolbar &&
          panelRect &&
          copyAgentRect &&
          copyOffset !== null &&
          copyOffset < 48 &&
          copyAgentRect.right - panelRect.left < panelRect.width / 2,
      );

      // Verify "1 note changed" + Review button -> reviews inside the actual note tab without hiding toolbar/mode buttons
      const changedCard = panel?.querySelector("[data-testid='turn-changed-notes-card']");
      const changedCardOk = Boolean(changedCard && changedCard.textContent?.includes("1 note changed"));
      const reviewBtn = Array.from(changedCard?.querySelectorAll("button") || []).find(b => b.textContent?.includes("Review"));
      reviewBtn?.click();
      await new Promise(r => setTimeout(r, 220));
      const noModalDialog = !document.querySelector("[role='dialog'][aria-label='Review note changes']");
      const noSeparateReviewTab = !document.querySelector("[data-testid='review-editor-tab']");
      const reviewBanner = document.querySelector("[data-testid='review-changes-banner']");
      const keepsViewButtonsAndToolbar = Boolean(
        document.querySelector("button[title='Canvas Preview']") &&
          document.querySelector("button[title='Raw Markdown Code']") &&
          document.querySelector("button[title*='Split Screen']") &&
          document.querySelector("button[title='Heading 1']"),
      );
      // Verify Raw / Split mode displays the line diff inside the same note tab
      document.querySelector("button[title='Raw Markdown Code']")?.click();
      await new Promise(r => setTimeout(r, 150));
      const rawDiffPane = document.querySelector("[data-testid='raw-markdown-diff-pane']");
      const rawDiffOk = Boolean(rawDiffPane && rawDiffPane.textContent?.includes("Added summary note."));
      document.querySelector("button[title*='Split Screen']")?.click();
      await new Promise(r => setTimeout(r, 150));
      const splitHasBoth = Boolean(
        document.querySelector(".ProseMirror") &&
          document.querySelector("[data-testid='raw-markdown-diff-pane']"),
      );
      const reviewEditorOk = Boolean(
        noModalDialog &&
          noSeparateReviewTab &&
          reviewBanner &&
          reviewBanner.textContent?.includes("Review Changes") &&
          keepsViewButtonsAndToolbar &&
          rawDiffOk &&
          splitHasBoth,
      );
      document.querySelector("button[aria-label='Close Review Changes']")?.click();
      await new Promise(r => setTimeout(r, 150));

      const hasChatScrollAndUserActions = Boolean(
        scrollTopBtn &&
          scrollBotBtn &&
          copyUserBtn &&
          copyAgentBtn &&
          copyLeftAligned &&
          undoTurnBtn &&
          chronologicalStepsOk &&
          changedCardOk &&
          reviewEditorOk,
      );

      return JSON.stringify({
        hasAllEfforts,
        hasScopeDropdown,
        modelBtnCleanLabel,
        hasPaidModelsAndUpgrade,
        hasChatScrollAndUserActions,
        copyLeftAligned,
        copyOffset,
        chronologicalStepsOk,
        changedCardOk,
        reviewEditorOk,
        listedBoth,
        deletedRemoved,
        loadedAssistant,
        userRightAligned,
      });
    })()`),
  );

  record(
    "14. Copy Path menu, Model & Thinking pickers, Chat History select/delete, & right-aligned user bubble",
    noteHasCopyPath &&
      modHasCopyPath &&
      chatUiCheck.hasAllEfforts &&
      chatUiCheck.hasScopeDropdown &&
      chatUiCheck.modelBtnCleanLabel &&
      chatUiCheck.hasPaidModelsAndUpgrade &&
      chatUiCheck.hasChatScrollAndUserActions &&
      chatUiCheck.listedBoth &&
      chatUiCheck.deletedRemoved &&
      chatUiCheck.loadedAssistant &&
      chatUiCheck.userRightAligned,
    JSON.stringify({ noteHasCopyPath, modHasCopyPath, chatUiCheck }),
  );

  // 15. create_module, batch move_items, strict Module View boundary, & relative-path lookup
  const scopeAndMoveCheck = JSON.parse(
    await evalJs(`(async () => {
      const tree0 = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
      const physicsMod = (tree0.topics || []).find(t => t.name === "Physics" && t.is_module);
      const outsideNote = (tree0.topics || []).find(t => t.name === "Physics" && !t.is_module);

      // Create nested module "Nuclear" inside open Module View ("Physics") via MCP create_module
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-create-mod",
          toolName: "create_module",
          arguments: {
            title: "Nuclear",
            overview_markdown: "High-level roadmap of nuclear physics topics.",
          },
        },
      });
      await new Promise(r => setTimeout(r, 350));

      // Batch move Astrophysics & Waves into "Physics/Nuclear" via MCP move_items using workspace-relative paths
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-move-batch",
          toolName: "move_items",
          arguments: {
            paths: ["Physics/Astrophysics", "Physics/Waves"],
            target_parent_path: "Physics/Nuclear",
          },
        },
      });
      await new Promise(r => setTimeout(r, 400));

      const tree1 = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
      const nuclear = (tree1.topics || []).find(t => t.name === "Nuclear" && t.is_module);
      const astroAfter = (tree1.topics || []).find(t => t.name === "Astrophysics" && !t.is_module);
      const wavesAfter = (tree1.topics || []).find(t => t.name === "Waves" && !t.is_module);
      const batchMovedOk = Boolean(
        nuclear &&
          nuclear.parent_id === physicsMod.id &&
          astroAfter?.parent_id === nuclear.id &&
          wavesAfter?.parent_id === nuclear.id,
      );

      // Verify strict boundary blocks moving/creating at root or outside Physics while Module View is open
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-escape-move",
          toolName: "move_items",
          arguments: {
            ids: [wavesAfter.id],
            target_parent_id: null,
          },
        },
      });
      await new Promise(r => setTimeout(r, 250));
      const tree2 = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
      const wavesStillInside = (tree2.topics || []).find(t => t.id === wavesAfter.id)?.parent_id === nuclear.id;

      // Also verify edit_note cannot access root-level "Physics" note outside Physics Module View
      const outsideBefore = await window.__TAURI_INTERNALS__.invoke("get_note", { topicId: outsideNote.id, sectionType: "NOTES" });
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-outside-edit",
          toolName: "edit_note",
          arguments: {
            id: outsideNote.id,
            old_str: "",
            new_str: "Should be blocked",
            base_hash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          },
        },
      });
      await new Promise(r => setTimeout(r, 200));
      const panelText = document.getElementById("folium-right-panel-antigravity")?.textContent || "";
      const outsideBlocked = !panelText.includes("Should be blocked") && Boolean(outsideBefore);

      return JSON.stringify({
        batchMovedOk,
        wavesStillInside,
        outsideBlocked,
      });
    })()`),
  );

  record(
    "15. create_module, batch move_items by relative path, & strict Module View boundary",
    scopeAndMoveCheck.batchMovedOk &&
      scopeAndMoveCheck.wavesStillInside &&
      scopeAndMoveCheck.outsideBlocked,
    JSON.stringify(scopeAndMoveCheck),
  );

  // 16. Antigravity Account menu Sign Out -> Sign in with Google OAuth code flow -> Ready
  const authFlowCheck = JSON.parse(
    await evalJs(`(async () => {
      const baseReady = {
        providerId: "antigravity",
        providerName: "Google Antigravity",
        installState: "ready",
        binarySource: "managed",
        binaryPath: "C:\\\\agy.exe",
        pathAvailable: null,
        installedVersion: "1.6.0",
        latestVersion: "1.6.0",
        updateAvailable: false,
        authenticated: true,
        working: false,
        authenticating: false,
        authUrl: null,
        authAwaitingCode: false,
        accountEmail: "royjit0506@gmail.com",
        tierName: "Free",
        tierId: "free-tier",
        tierUpgradeUri: "https://antigravity.google/g1-upgrade",
        modelName: "Gemini 4 Hydrogen",
        currentModelId: "gemini-4-hydrogen-medium",
        currentBaseModelId: "gemini-4-hydrogen",
        availableModels: [{ modelId: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" }],
        baseModels: [{ modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
        thoughtLevel: "medium",
        thoughtLevelOptions: [{ value: "medium", name: "Medium" }],
        sessionId: "e2e-auth-session",
        error: null,
        termsUrl: "https://antigravity.google/terms",
        consentAccepted: true,
      };

      const calls = [];
      window.__FOLIUM_AI_TEST_INVOKE__ = async (cmd, args) => {
        if (cmd === "ai_sign_out") {
          calls.push("ai_sign_out");
          return {
            ...baseReady,
            installState: "needs_sign_in",
            authenticated: false,
            sessionId: null,
            accountEmail: null,
            tierName: null,
            tierId: null,
            tierUpgradeUri: null,
          };
        }
        if (cmd === "ai_authenticate") {
          calls.push("ai_authenticate");
          return {
            ...baseReady,
            installState: "needs_sign_in",
            authenticated: false,
            authenticating: true,
            authAwaitingCode: true,
            authUrl: "https://accounts.google.com/o/oauth2/auth?client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
            sessionId: null,
            accountEmail: null,
          };
        }
        if (cmd === "ai_submit_auth_code") {
          calls.push("ai_submit_auth_code:" + (args?.code || ""));
          return { ...baseReady, accountEmail: "signed.in@gmail.com" };
        }
        if (cmd === "ai_open_external_url") {
          calls.push("ai_open_external_url");
          return null;
        }
        return null;
      };

      try {
        await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "ai://status-changed", payload: baseReady });
        await new Promise(r => setTimeout(r, 150));

        const panel = document.getElementById("folium-right-panel-antigravity");
        const topAcctRemoved = !panel?.querySelector("button[aria-label='Antigravity account']");
        const modelBtn = panel?.querySelector("button[aria-label='Select Antigravity model']");
        modelBtn?.click();
        await new Promise(r => setTimeout(r, 120));

        const modelDlg = panel?.querySelector("[role='dialog'][aria-label='Antigravity models']");
        const acctHasEmail = Boolean(topAcctRemoved && (modelDlg?.textContent || "").includes("royjit0506@gmail.com"));
        const upgradeBtn = Array.from(modelDlg?.querySelectorAll("button") || []).find(b => (b.textContent || "").trim() === "Upgrade");
        const signOutBtn = Array.from(modelDlg?.querySelectorAll("button") || []).find(b => (b.textContent || "").includes("Sign Out"));
        const signOutBelowUpgrade = Boolean(
          upgradeBtn &&
            signOutBtn &&
            signOutBtn.getBoundingClientRect().top >= upgradeBtn.getBoundingClientRect().bottom - 2,
        );
        signOutBtn?.click();
        await new Promise(r => setTimeout(r, 150));

        const signInText = panel?.textContent || "";
        const inNeedsSignIn = signInText.includes("Sign in to Google Antigravity");
        const signInBtn = Array.from(panel?.querySelectorAll("button") || []).find(b => (b.textContent || "").includes("Sign in with Google"));
        signInBtn?.click();
        await new Promise(r => setTimeout(r, 150));

        const codeInput = panel?.querySelector("input[aria-label='Google authorization code or callback URL']");
        const openBrowserAgainVisible = Boolean(Array.from(panel?.querySelectorAll("button") || []).find(b => (b.textContent || "").includes("Open browser again")));
        if (codeInput) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          setter.call(codeInput, "https://antigravity.google/oauth-callback?code=4/test-auth-code");
          codeInput.dispatchEvent(new Event("input", { bubbles: true }));
          await new Promise(r => setTimeout(r, 60));
        }
        const completeBtn = Array.from(panel?.querySelectorAll("button") || []).find(b => (b.textContent || "").includes("Complete Sign In"));
        completeBtn?.click();
        await new Promise(r => setTimeout(r, 150));

        const readyAgain = Boolean(panel?.querySelector("textarea[aria-label='Antigravity prompt input']"));
        return JSON.stringify({
          acctHasEmail,
          signOutBelowUpgrade,
          inNeedsSignIn,
          hasCodeInput: Boolean(codeInput),
          openBrowserAgainVisible,
          readyAgain,
          calls,
        });
      } finally {
        delete window.__FOLIUM_AI_TEST_INVOKE__;
      }
    })()`),
  );

  record(
    "16. Antigravity Model menu Sign Out below Upgrade -> Sign in with Google OAuth code flow -> Ready",
    authFlowCheck.acctHasEmail &&
      authFlowCheck.signOutBelowUpgrade &&
      authFlowCheck.inNeedsSignIn &&
      authFlowCheck.hasCodeInput &&
      authFlowCheck.openBrowserAgainVisible &&
      authFlowCheck.readyAgain &&
      authFlowCheck.calls.includes("ai_sign_out") &&
      authFlowCheck.calls.includes("ai_authenticate") &&
      authFlowCheck.calls.some(c => c.startsWith("ai_submit_auth_code:")),
    JSON.stringify(authFlowCheck),
  );

  // 17. Replaced QA card shows red deletion styling, and active AI chat restores after app reopen
  const qaDiffAndPersistCheck = JSON.parse(
    await evalJs(`(async () => {
      // Create "History Diff Quiz" with Q1 + 12 trailing questions so full-document Review scrolling & Split sync are tested cleanly
      const fillerQs = Array.from({ length: 12 }, (_, idx) =>
        "### Q: Context Question " + (idx + 2) + "?\\n\\n- (A) Choice A" + (idx + 2) + "\\n- (B) Choice B" + (idx + 2) + "\\n\\n**Answer:**\\n\\n(A) Choice A" + (idx + 2)
      ).join("\\n\\n");
      const firstQaBlock = "### Q: Original history MCQ?\\n\\n- (A) Iron\\n- (B) Copper\\n\\n**Answer:**\\n\\n(B) Copper";
      const origQaMd = firstQaBlock + "\\n\\n" + fillerQs;
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-create-qa-quiz",
          toolName: "create_note",
          arguments: {
            title: "History Diff Quiz",
            questions_markdown: origQaMd,
          },
        },
      });
      await new Promise(r => setTimeout(r, 400));

      const treeAfterCreate = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
      const quizNode = (treeAfterCreate.topics || []).find(t => t.name === "History Diff Quiz" && !t.is_module);
      const quizId = quizNode?.id;
      const titleSpan = Array.from(document.querySelectorAll("[draggable] span")).find(
        s => s.textContent?.trim() === "History Diff Quiz" && s.getBoundingClientRect().left < 360
      );
      titleSpan?.click();
      await new Promise(r => setTimeout(r, 350));
      const qTab = Array.from(document.querySelectorAll("button")).find(b => {
        const lbl = (b.getAttribute("title") || b.getAttribute("aria-label") || b.textContent || "").trim();
        return lbl === "QUESTIONS" || lbl.startsWith("QUESTIONS");
      });
      qTab?.click();
      await new Promise(r => setTimeout(r, 300));

      // Switch to Split Screen so both Canvas Preview and Raw Markdown Editor are mounted cleanly
      const splitBtn = document.querySelector("button[title*='Split Screen']");
      splitBtn?.click();
      await new Promise(r => setTimeout(r, 200));
      const ta = document.querySelector("textarea[aria-label='Raw Markdown Editor']");
      const md = ta ? ta.value : "";
      const hashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(md));
      const baseHash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");

      // Make sure Antigravity is ready, then stage a replacement over the QA card
      const readyPayload = {
        providerId: "antigravity",
        providerName: "Google Antigravity",
        installState: "ready",
        binarySource: "managed",
        binaryPath: "C:\\\\agy.exe",
        pathAvailable: null,
        installedVersion: "1.6.0",
        latestVersion: "1.6.0",
        updateAvailable: false,
        authenticated: true,
        working: false,
        authenticating: false,
        authUrl: null,
        authAwaitingCode: false,
        accountEmail: "royjit0506@gmail.com",
        tierName: "Free",
        tierId: "free-tier",
        tierUpgradeUri: null,
        modelName: "Gemini 4 Hydrogen",
        currentModelId: "gemini-4-hydrogen-medium",
        currentBaseModelId: "gemini-4-hydrogen",
        availableModels: [{ modelId: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" }],
        baseModels: [{ modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
        thoughtLevel: "medium",
        thoughtLevelOptions: [{ value: "medium", name: "Medium" }],
        sessionId: "e2e-qa-persist",
        error: null,
        termsUrl: "https://antigravity.google/terms",
        consentAccepted: true,
      };
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "ai://status-changed", payload: readyPayload });
      await new Promise(r => setTimeout(r, 120));

      const secondQIdx = md.indexOf("### Q: Context Question");
      const firstQaSlice = (secondQIdx > 0 ? md.slice(0, secondQIdx) : md).trim();
      const trailingQaSlice = secondQIdx > 0 ? md.slice(secondQIdx) : "";

      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "ai://mcp-tool-call",
        payload: {
          requestId: "e2e-qa-replace",
          toolName: "edit_note",
          arguments: {
            id: quizId,
            section: "QUESTIONS",
            old_str: firstQaSlice,
            new_str: "### Q: Replacement MCQ?\\n\\n- (A) Copper\\n\\n**Answer:** (A) Copper",
            base_hash: baseHash,
            summary: "Replace QA card",
          },
        },
      });
      await new Promise(r => setTimeout(r, 350));

      const removedCard = document.querySelector(".ProseMirror .folium-qa-card.folium-ai-diff-removed-block");
      const removedQuestion = removedCard?.querySelector(".folium-qa-question");
      const removedBadge = removedCard?.querySelector(".folium-qa-num-badge");
      const removedCounterInc = removedCard ? getComputedStyle(removedCard).counterIncrement : "";
      const removedBadgeContent = removedBadge ? getComputedStyle(removedBadge, "::after").content : "";
      const pendingRemovedNoIncrement = Boolean(
        removedCard &&
          removedCounterInc === "none" &&
          removedBadgeContent.includes("\\u2014"),
      );
      const qBg = removedQuestion ? getComputedStyle(removedQuestion).backgroundColor : "";
      const parseRgb = (s) => (s.match(/\\d+/g) || []).map(Number);
      const qRgb = parseRgb(qBg);
      const qaCardRedOk = Boolean(removedCard && pendingRemovedNoIncrement && qRgb.length >= 3 && qRgb[0] > qRgb[1] + 20 && qRgb[0] > qRgb[2] + 20);
      const inlineNewQaQuestion = document.querySelector(".ProseMirror .folium-ai-inline-review .folium-qa-card .folium-qa-question");
      const inlineNewBg = inlineNewQaQuestion ? getComputedStyle(inlineNewQaQuestion).backgroundColor : "";
      const inlineNewRgb = parseRgb(inlineNewBg);
      const hasGreenReplacement = Boolean(
        document.querySelector(".ProseMirror .folium-ai-inline-review") &&
          inlineNewRgb.length >= 3 &&
          inlineNewRgb[1] > inlineNewRgb[0] + 15 &&
          inlineNewRgb[1] > inlineNewRgb[2] + 15,
      );

      // Check focusing chat textarea does NOT produce a purple border, placeholder is "Ask...", default height fits 3 lines (>= 64px),
      // and pending Split View shows RAW MARKDOWN DIFF immediately without Side / Edit Raw / Copy buttons
      const pendingRawDiffEl = document.querySelector("[data-testid='raw-markdown-diff-pane']");
      const pendingRawHeader = pendingRawDiffEl?.previousElementSibling;
      const pendingHeaderBtns = Array.from(pendingRawHeader?.querySelectorAll("button") || []).map(b => (b.textContent || "").trim());
      const pendingSplitDiffHeaderOk = Boolean(
        pendingRawDiffEl &&
          (pendingRawDiffEl.textContent || "").includes("Replacement MCQ") &&
          pendingHeaderBtns.length === 0,
      );
      const chatBox = document.querySelector(".folium-chat-input-box");
      const chatTa = document.querySelector("textarea[aria-label='Antigravity prompt input']");
      chatTa?.focus();
      await new Promise(r => setTimeout(r, 80));
      const chatBoxStyle = chatBox ? getComputedStyle(chatBox) : null;
      const chatPlaceholderOk = chatTa?.getAttribute("placeholder") === "Ask...";
      const chatBoxThreeLinesOk = Boolean(chatTa && chatTa.clientHeight >= 64);
      const noPurpleChatFocusBorder = Boolean(
        chatBoxStyle &&
          chatBoxStyle.borderTopColor !== "rgb(180, 142, 173)" &&
          chatBoxStyle.boxShadow === "none",
      );

      // Accept replacement edit, save + open a chat turn referencing that change, click Review, and verify applied QA card is green with Q1 numbering + 1 coalesced Removed widget + full-doc scrollable & synchronized split diff
      const acceptQaBtn = document.querySelector(".ProseMirror [data-ai-inline-accept]");
      acceptQaBtn?.click();
      await new Promise(r => setTimeout(r, 250));
      const appliedQaMd = "### Q: Replacement MCQ?\\n\\n- (A) Copper\\n\\n**Answer:**\\n\\n(A) Copper" + (trailingQaSlice ? "\\n\\n" + trailingQaSlice : "\\n");
      await window.__TAURI_INTERNALS__.invoke("ai_save_chat", {
        chat: {
          id: "e2e-qa-review-chat",
          title: "QA Applied Review",
          scopeModuleId: null,
          scopeLabel: "History Diff Quiz",
          acpSessionId: "e2e-qa-rev",
          messagesJson: JSON.stringify([
            { id: "qar-u1", role: "user", text: "Replace Q1" },
            {
              id: "qar-a1",
              role: "assistant",
              text: "Replaced Q1.",
              streaming: false,
              changedNotes: [
                {
                  id: "cn-qar-1",
                  topicId: quizId,
                  section: "QUESTIONS",
                  noteTitle: "History Diff Quiz",
                  notePath: "History Diff Quiz",
                  diffType: "modified",
                  additions: 5,
                  deletions: 7,
                  diffAdded: ["### Q: Replacement MCQ?", "- (A) Copper", "**Answer:**", "(A) Copper"],
                  diffRemoved: ["### Q: Original history MCQ?", "- (A) Iron", "- (B) Copper", "**Answer:**", "(B) Copper"],
                  beforeMarkdown: md,
                  afterMarkdown: appliedQaMd,
                },
              ],
            },
          ]),
          proposalsJson: "[]",
          messageCount: 2,
        },
      });
      const histOpenBtn = document.querySelector("#folium-right-panel-antigravity button[aria-label='Chat history']");
      histOpenBtn?.click();
      await new Promise(r => setTimeout(r, 200));
      const histDlg1 = document.querySelector("#folium-right-panel-antigravity [role='dialog'][aria-label='Saved chats']");
      const revChatRow = Array.from(histDlg1?.querySelectorAll("div") || [])
        .find(d => (d.textContent || "").includes("QA Applied Review") && d.style.cursor === "pointer");
      revChatRow?.click();
      await new Promise(r => setTimeout(r, 250));
      const qaReviewBtn = Array.from(document.querySelectorAll("#folium-right-panel-antigravity [data-testid='turn-changed-notes-card'] button"))
        .find(b => b.textContent?.includes("Review"));
      qaReviewBtn?.click();
      await new Promise(r => setTimeout(r, 280));

      const appliedAddedCard = document.querySelector(".ProseMirror .folium-qa-card.folium-ai-pending-block");
      const appliedAddedQa = appliedAddedCard?.querySelector(".folium-qa-question");
      const appliedRemovedCard = document.querySelector(".ProseMirror [data-ai-applied-removed] .folium-qa-card");
      const appliedRemovedInc = appliedRemovedCard ? getComputedStyle(appliedRemovedCard).counterIncrement : "";
      const appliedAddedInc = appliedAddedCard ? getComputedStyle(appliedAddedCard).counterIncrement : "";
      const appliedCounterVal = appliedRemovedInc + " -> " + appliedAddedInc;
      const qaCounterKeptQ1 = Boolean(
        appliedRemovedCard &&
          appliedRemovedInc === "none" &&
          appliedAddedCard &&
          appliedAddedInc.startsWith("folium-qa-counter"),
      );
      const appliedAddBg = appliedAddedQa ? getComputedStyle(appliedAddedQa).backgroundColor : "";
      const appliedAddRgb = parseRgb(appliedAddBg);
      const appliedRemovedBoxes = document.querySelectorAll(".ProseMirror [data-ai-applied-removed]").length;
      const appliedQaReviewGreenOk = Boolean(
        appliedAddedQa &&
          appliedAddRgb.length >= 3 &&
          appliedAddRgb[1] > appliedAddRgb[0] + 15 &&
          appliedAddRgb[1] > appliedAddRgb[2] + 15 &&
          appliedRemovedBoxes === 1,
      );

      // Verify full-file scrollable raw diff pane, clean diff header (no Side/Edit Raw/Copy), & synchronized Split scroll in Review mode
      const rawDiffEl = document.querySelector("[data-testid='raw-markdown-diff-pane']");
      const rawDiffHeader = rawDiffEl?.previousElementSibling;
      const rawDiffHeaderBtns = Array.from(rawDiffHeader?.querySelectorAll("button") || []).map(b => (b.textContent || "").trim());
      const rawDiffCleanHeaderOk = Boolean(rawDiffHeader && rawDiffHeaderBtns.length === 0);
      const rawDiffFullDocOk = Boolean(
        rawDiffEl &&
          rawDiffCleanHeaderOk &&
          rawDiffEl.scrollHeight > rawDiffEl.clientHeight + 80 &&
          !(rawDiffEl.textContent || "").includes("unchanged line") &&
          (rawDiffEl.textContent || "").includes("Context Question 13"),
      );
      const pmHostCanvas = Array.from(document.querySelectorAll("div")).find(
        d => d.querySelector(".ProseMirror") && getComputedStyle(d).overflowY === "auto" && d.scrollHeight > d.clientHeight + 80,
      );
      let splitReviewSyncOk = false;
      if (pmHostCanvas && rawDiffEl) {
        pmHostCanvas.scrollTop = Math.round((pmHostCanvas.scrollHeight - pmHostCanvas.clientHeight) * 0.55);
        pmHostCanvas.dispatchEvent(new Event("scroll"));
        await new Promise(r => setTimeout(r, 120));
        const rawAfterCanvas = rawDiffEl.scrollTop;

        rawDiffEl.scrollTop = 0;
        rawDiffEl.dispatchEvent(new Event("scroll"));
        await new Promise(r => setTimeout(r, 120));
        const canvasAfterRaw = pmHostCanvas.scrollTop;

        splitReviewSyncOk = rawAfterCanvas > 80 && canvasAfterRaw < pmHostCanvas.scrollHeight * 0.15;
      }

      document.querySelector("button[aria-label='Close Review Changes']")?.click();
      await new Promise(r => setTimeout(r, 150));

      // Save a long multi-turn chat, select it, scroll to a mid-chat offset, and verify persistence
      const longChatMessages = [
        { id: "p-u1", role: "user", text: "Keep this chat open after reload" },
        ...Array.from({ length: 10 }, (_, idx) => ([
          {
            id: "p-u-fill-" + idx,
            role: "user",
            text: "Question " + (idx + 1) + ": Explain wave optics, interference fringes, and path difference in detail.",
          },
          {
            id: "p-a-fill-" + idx,
            role: "assistant",
            text: "Answer " + (idx + 1) + ": Constructive interference occurs when path difference equals $m\\\\lambda$, whereas destructive interference occurs at $(m + \\\\tfrac{1}{2})\\\\lambda$. Double-slit spacing depends directly on screen distance $D$ and wavelength $\\\\lambda$.",
            streaming: false,
          },
        ])).flat(),
        { id: "p-a-last", role: "assistant", text: "Restored assistant answer for Optics.", streaming: false },
      ];
      await window.__TAURI_INTERNALS__.invoke("ai_save_chat", {
        chat: {
          id: "e2e-persist-chat-1",
          title: "Persistent Optics Session",
          scopeModuleId: null,
          scopeLabel: "Optics",
          acpSessionId: "e2e-qa-persist",
          messagesJson: JSON.stringify(longChatMessages),
          proposalsJson: "[]",
          messageCount: longChatMessages.length,
        },
      });
      const histBtn = document.querySelector("#folium-right-panel-antigravity button[aria-label='Chat history']");
      histBtn?.click();
      await new Promise(r => setTimeout(r, 220));
      const dlg = document.querySelector("#folium-right-panel-antigravity [role='dialog'][aria-label='Saved chats']");
      const row = Array.from(dlg?.querySelectorAll("div") || [])
        .find(d => (d.textContent || "").includes("Persistent Optics Session") && d.style.cursor === "pointer");
      row?.click();
      await new Promise(r => setTimeout(r, 350));

      const chatList = Array.from(document.querySelectorAll("#folium-right-panel-antigravity div"))
        .find(el => getComputedStyle(el).overflowY === "auto" && el.scrollHeight > el.clientHeight + 100);
      const maxScroll = chatList ? chatList.scrollHeight - chatList.clientHeight : 0;
      const targetScrollTop = maxScroll > 120 ? Math.round(maxScroll * 0.45) : 0;
      if (chatList && targetScrollTop > 0) {
        chatList.scrollTop = targetScrollTop;
        chatList.dispatchEvent(new Event("scroll"));
      }
      await new Promise(r => setTimeout(r, 350));

      const appStateAfterSelect = await window.__TAURI_INTERNALS__.invoke("get_all_app_state");
      return JSON.stringify({
        qaCardRedOk,
        qBg,
        hasGreenReplacement,
        inlineNewBg,
        appliedQaReviewGreenOk,
        appliedCounterVal,
        qaCounterKeptQ1,
        appliedAddBg,
        appliedRemovedBoxes,
        chatBoxThreeLinesOk,
        chatPlaceholderOk,
        pendingSplitDiffHeaderOk,
        rawDiffFullDocOk,
        splitReviewSyncOk,
        noPurpleChatFocusBorder,
        savedActiveChatId: appStateAfterSelect?.active_ai_chat_id || "",
        targetScrollTop,
        maxScroll,
        hasScrollState: Boolean(appStateAfterSelect?.ai_chat_scroll_positions?.includes("e2e-persist-chat-1")),
      });
    })()`),
  );

  // Simulate closing and reopening the app via full WebView reload, then verify restored chat & exact scroll position!
  await evalJs(`(() => { window.location.reload(); return "reloading"; })()`);
  await new Promise((r) => setTimeout(r, 1400));

  const reopenChatCheck = JSON.parse(
    await evalJs(`(async () => {
      const readyPayload = {
        providerId: "antigravity",
        providerName: "Google Antigravity",
        installState: "ready",
        binarySource: "managed",
        binaryPath: "C:\\\\agy.exe",
        pathAvailable: null,
        installedVersion: "1.6.0",
        latestVersion: "1.6.0",
        updateAvailable: false,
        authenticated: true,
        working: false,
        authenticating: false,
        authUrl: null,
        authAwaitingCode: false,
        accountEmail: "royjit0506@gmail.com",
        tierName: "Free",
        tierId: "free-tier",
        tierUpgradeUri: null,
        modelName: "Gemini 4 Hydrogen",
        currentModelId: "gemini-4-hydrogen-medium",
        currentBaseModelId: "gemini-4-hydrogen",
        availableModels: [{ modelId: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" }],
        baseModels: [{ modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
        thoughtLevel: "medium",
        thoughtLevelOptions: [{ value: "medium", name: "Medium" }],
        sessionId: "e2e-qa-persist-reopen",
        error: null,
        termsUrl: "https://antigravity.google/terms",
        consentAccepted: true,
      };
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "ai://status-changed", payload: readyPayload });
      await new Promise(r => setTimeout(r, 420));
      const panelText = document.getElementById("folium-right-panel-antigravity")?.textContent || "";
      const restoredList = Array.from(document.querySelectorAll("#folium-right-panel-antigravity div"))
        .find(el => getComputedStyle(el).overflowY === "auto" && el.scrollHeight > el.clientHeight + 100);
      const outlineEl = document.getElementById("folium-right-panel-outline");
      const agPanelEl = document.getElementById("folium-right-panel-antigravity");
      const rightRootEl = outlineEl?.parentElement;
      const rightPanelsPureBlackOk = Boolean(
        outlineEl &&
          agPanelEl &&
          rightRootEl &&
          getComputedStyle(rightRootEl).backgroundColor === "rgb(0, 0, 0)" &&
          getComputedStyle(outlineEl).backgroundColor === "rgb(0, 0, 0)" &&
          getComputedStyle(agPanelEl).backgroundColor === "rgb(0, 0, 0)" &&
          agPanelEl.firstElementChild &&
          getComputedStyle(agPanelEl.firstElementChild).backgroundColor === "rgb(0, 0, 0)",
      );
      return JSON.stringify({
        restoredUserMsg: panelText.includes("Keep this chat open after reload"),
        restoredAssistantMsg: panelText.includes("Restored assistant answer for Optics."),
        restoredScrollTop: restoredList ? Math.round(restoredList.scrollTop) : -1,
        restoredMaxScroll: restoredList ? Math.round(restoredList.scrollHeight - restoredList.clientHeight) : -1,
        rightPanelsPureBlackOk,
      });
    })()`),
  );

  record(
    "17. Replaced QA card shows red/green diff, no purple composer focus border, & chat restores exact scroll",
    qaDiffAndPersistCheck.qaCardRedOk &&
      qaDiffAndPersistCheck.hasGreenReplacement &&
      qaDiffAndPersistCheck.appliedQaReviewGreenOk &&
      qaDiffAndPersistCheck.qaCounterKeptQ1 &&
      qaDiffAndPersistCheck.chatBoxThreeLinesOk &&
      qaDiffAndPersistCheck.chatPlaceholderOk &&
      qaDiffAndPersistCheck.pendingSplitDiffHeaderOk &&
      qaDiffAndPersistCheck.rawDiffFullDocOk &&
      qaDiffAndPersistCheck.splitReviewSyncOk &&
      qaDiffAndPersistCheck.noPurpleChatFocusBorder &&
      qaDiffAndPersistCheck.savedActiveChatId === "e2e-persist-chat-1" &&
      qaDiffAndPersistCheck.hasScrollState &&
      qaDiffAndPersistCheck.targetScrollTop > 50 &&
      reopenChatCheck.restoredUserMsg &&
      reopenChatCheck.restoredAssistantMsg &&
      reopenChatCheck.rightPanelsPureBlackOk &&
      Math.abs(reopenChatCheck.restoredScrollTop - qaDiffAndPersistCheck.targetScrollTop) <= 4,
    JSON.stringify({ qaDiffAndPersistCheck, reopenChatCheck }),
  );

  // 18. Consistent .icon-hover-btn hover states on Reference, Outline, Chat Copy buttons, Settings Close & Nav buttons
  const hoverCheck = await (async () => {
    const hoverAndCheckBg = async (expr) => {
      const pt = await getPt(expr);
      if (!pt) return { found: false, ok: false, bg: "" };
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, button: "none" });
      await sleep(180);
      const bg = await evalJs(`(() => {
        const el = (${expr});
        return el ? getComputedStyle(el).backgroundColor : "";
      })()`);
      return {
        found: true,
        bg,
        ok: bg === "rgb(45, 32, 54)" || bg === "rgb(58, 41, 71)",
      };
    };

    const refTab = await hoverAndCheckBg(`Array.from(document.querySelectorAll("[role='tab']")).find(el => el.textContent?.trim() === "REFERENCE")`);
    const outlineTab = await hoverAndCheckBg(`Array.from(document.querySelectorAll("[role='tab']")).find(el => el.textContent?.trim() === "OUTLINE")`);
    // Scroll chat to top & bottom briefly or find any visible Copy user/response button inside chat
    await evalJs(`(() => {
      const cBtn = document.querySelector("#folium-right-panel-antigravity button[aria-label='Copy user message'], #folium-right-panel-antigravity button[aria-label='Copy response']");
      cBtn?.scrollIntoView({ block: "center" });
    })()`);
    await sleep(100);
    const copyMsgBtn = await hoverAndCheckBg(`document.querySelector("#folium-right-panel-antigravity button[aria-label='Copy user message']")`);
    const copyRespBtn = await hoverAndCheckBg(`document.querySelector("#folium-right-panel-antigravity button[aria-label='Copy response']")`);

    // Open Settings modal and hover Close + all 5 nav buttons
    await evalJs(`document.querySelector("button[title='Folium Settings']")?.click()`);
    await sleep(220);
    const settingsClose = await hoverAndCheckBg(`document.querySelector("button[aria-label='Close Settings']")`);
    const settingsTabs = {};
    for (const label of ["Appearance", "AI", "Shortcuts & Editor", "Data & Storage", "About Folium"]) {
      settingsTabs[label] = await hoverAndCheckBg(`Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === ${JSON.stringify(label)} && b.getBoundingClientRect().width > 80)`);
    }
    await evalJs(`document.querySelector("button[aria-label='Close Settings']")?.click()`);
    await sleep(100);

    const allOk =
      refTab.ok &&
      outlineTab.ok &&
      copyMsgBtn.ok &&
      copyRespBtn.ok &&
      settingsClose.ok &&
      Object.values(settingsTabs).every((v) => v.ok);
    return { allOk, refTab, outlineTab, copyMsgBtn, copyRespBtn, settingsClose, settingsTabs };
  })();

  record(
    "18. Reference, Outline, Chat Copy buttons, Settings Close & Settings nav items share Folium hover effect",
    hoverCheck.allOk,
    JSON.stringify(hoverCheck),
  );

  const failed = results.filter((r) => !r.pass);
  console.log(`\nE2E SUMMARY: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exitCode = 1;
} finally {
  await close();
}
