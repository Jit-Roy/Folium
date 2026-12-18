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
      Thread.Sleep(20);
      RECT cr;
      GetClientRect(main, out cr);
      POINT tl = new POINT { X = 0, Y = 0 };
      ClientToScreen(main, ref tl);
      int cOff, eOff;
      MeasureOffsets(tl.X, tl.Y, cr.Right, out cOff, out eOff);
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

  const failed = results.filter((r) => !r.pass);
  console.log(`\nE2E SUMMARY: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exitCode = 1;
} finally {
  await close();
}
