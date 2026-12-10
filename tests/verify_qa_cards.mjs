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

  const clickSel = async (sel) => {
    const pt = JSON.parse(
      await evalJs(`(() => {
        const el = document.querySelector(${JSON.stringify(sel)});
        const r = el?.getBoundingClientRect();
        return JSON.stringify(r && r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
      })()`),
    );
    if (!pt) throw new Error(`Missing clickable element: ${sel}`);
    await clickAt(pt.x, pt.y);
  };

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

  await sleep(1600);

  tempTopicId = await evalJs(`(async () => {
    const tree = await window.__TAURI_INTERNALS__.invoke("list_topics_tree");
    for (const t of (tree?.topics || [])) {
      if (t.name === "__TestQaCards__") {
        await window.__TAURI_INTERNALS__.invoke("delete_topic", { id: t.id });
      }
    }
    return await window.__TAURI_INTERNALS__.invoke("create_topic", {
      name: "__TestQaCards__",
      parentId: null,
    });
  })()`);
  assert("Created isolated Q&A test topic", Number(tempTopicId) > 0, `id=${tempTopicId}`);

  await evalJs(`location.reload()`);
  await sleep(1800);

  // Open __TestQaCards__ in Explorer sidebar
  const sidePt = JSON.parse(
    await evalJs(`(() => {
      const el = Array.from(document.querySelectorAll("span")).find(s => s.textContent?.trim() === "__TestQaCards__");
      const r = el?.getBoundingClientRect();
      return JSON.stringify(r ? { x: r.left + 20, y: r.top + r.height / 2 } : null);
    })()`),
  );
  if (!sidePt) throw new Error("Missing __TestQaCards__ in sidebar");
  await clickAt(sidePt.x, sidePt.y);
  await sleep(450);

  await clickSel('button[title="Canvas Preview"]');
  await clickSel('button[title="NOTES"]');
  await sleep(300);
  const barHiddenOnNotes = await evalJs(`!document.querySelector('[data-testid="questions-deck-bar"]')`);

  await clickSel('button[title="QUESTIONS"]');
  await sleep(400);
  const barShownOnQuestions = await evalJs(`Boolean(document.querySelector('[data-testid="questions-deck-bar"]'))`);
  assert("Questions Deck Bar visible ONLY on QUESTIONS", barHiddenOnNotes && barShownOnQuestions);

  await clickSel('[data-testid="copy-mode-master"]');
  // Ensure Quiz Mode is ON
  const quizText0 = await evalJs(`document.querySelector('[data-testid="qa-quiz-mode-btn"]')?.innerText || ""`);
  if (quizText0.includes("OFF")) {
    await clickSel('[data-testid="qa-quiz-mode-btn"]');
    await sleep(150);
  }
  const removedMasteryUi = await evalJs(`!(
    document.querySelector('[data-testid="qa-card-gotit-btn"]') ||
    document.querySelector('[data-testid="qa-card-review-btn"]') ||
    document.querySelector('[data-testid="qa-filter-practice"]') ||
    document.querySelector('[data-testid="qa-filter-mastered"]') ||
    document.querySelector('[data-testid="qa-reset-round-btn"]')
  )`);
  assert("Got It / Review Again / Filter / Reset Round system completely removed", removedMasteryUi);

  // WAY 1: + Add Question button + typing in Q + Ctrl+Enter -> A (answer must NOT be blurred when newly added!) + Delete card
  await clickSel('[data-testid="qa-add-btn"]');
  await sleep(250);
  const newCardBlur = await evalJs(`(() => {
    const c = document.querySelector('.folium-qa-card');
    const ov = c?.querySelector('[data-testid="qa-reveal-overlay"]');
    const a = c?.querySelector('.folium-qa-a-content');
    return JSON.stringify({
      revealed: c?.getAttribute('data-revealed'),
      emptyAns: c?.getAttribute('data-empty-answer'),
      overlayDisplay: ov ? getComputedStyle(ov).display : '',
      filter: a ? getComputedStyle(a).filter : '',
    });
  })()`);
  const parsedNewBlur = JSON.parse(newCardBlur);
  assert(
    "Way 1: Newly added card Answer is NOT hidden/blurred (ready to type immediately)",
    parsedNewBlur.revealed === "true" &&
      parsedNewBlur.overlayDisplay === "none" &&
      parsedNewBlur.filter === "none",
    newCardBlur,
  );
  await cdp("Input.insertText", { text: "What is BPE?" });
  await pressKey("Enter", "Enter", 13, 2); // Ctrl+Enter -> moves cursor to A!
  await sleep(150);
  await cdp("Input.insertText", { text: "Subword tokenization algorithm." });
  await sleep(350);

  const way1Info = JSON.parse(
    await evalJs(`JSON.stringify({
      cards: document.querySelectorAll('.folium-qa-card').length,
      q: document.querySelector('.folium-qa-q-content')?.innerText?.trim() || "",
      a: document.querySelector('.folium-qa-a-content')?.innerText?.trim() || "",
      aFilterWhileAuthoring: getComputedStyle(document.querySelector('.folium-qa-a-content')).filter,
    })`),
  );
  assert(
    "Way 1: + Add Question inserts editable Q&A card and stays unblurred while typing answer",
    way1Info.cards === 1 &&
      way1Info.q.includes("What is BPE?") &&
      way1Info.a.includes("Subword tokenization") &&
      way1Info.aFilterWhileAuthoring === "none",
    JSON.stringify(way1Info),
  );

  // Delete that card via its X button
  await clickSel('[data-testid="qa-card-del-btn"]');
  await sleep(300);
  const afterDelCount = await evalJs(`document.querySelectorAll('.folium-qa-card').length`);
  assert("Way 1: Delete Card button removes card cleanly", afterDelCount === 0);

  // WAY 2: Smart Paste from ChatGPT / Gemini -> auto-split into Q&A Cards
  const pmPt = JSON.parse(
    await evalJs(`(() => {
      const r = document.querySelector('.ProseMirror')?.getBoundingClientRect();
      return JSON.stringify(r ? { x: r.left + 30, y: r.top + 20 } : null);
    })()`),
  );
  await clickAt(pmPt.x, pmPt.y);
  await sleep(100);

  const chatGptSample = [
    "Q1. What is Self-Attention?",
    "",
    "Self-attention computes weighted relationships between all tokens in a sequence.",
    "",
    "Q2. Write the formula for Scaled Dot-Product Attention.",
    "",
    "Answer:",
    "$$Attention(Q,K,V)=\\\\text{softmax}\\\\left(\\\\frac{QK^T}{\\\\sqrt{d_k}}\\\\right)V$$",
  ].join("\n");

  await evalJs(`(() => {
    const pm = document.querySelector('.ProseMirror');
    const dt = new DataTransfer();
    dt.setData('text/plain', ${JSON.stringify(chatGptSample)});
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    pm.dispatchEvent(ev);
  })()`);
  await sleep(500);

  const way2Info = JSON.parse(
    await evalJs(`(() => {
      const cards = Array.from(document.querySelectorAll('.folium-qa-card'));
      const firstAnsStyle = cards[0] ? getComputedStyle(cards[0].querySelector('.folium-qa-a-content')).filter : '';
      return JSON.stringify({
        cards: cards.length,
        q1: cards[0]?.querySelector('.folium-qa-q-content')?.innerText?.trim() || '',
        a1: cards[0]?.querySelector('.folium-qa-a-content')?.innerText?.trim() || '',
        q2: cards[1]?.querySelector('.folium-qa-q-content')?.innerText?.trim() || '',
        a2Katex: cards[1]?.querySelectorAll('.folium-qa-a-content .katex').length || 0,
        blurredInitially: firstAnsStyle.includes('blur'),
        countText: document.querySelector('[data-testid="qa-card-count"]')?.innerText || '',
      });
    })()`),
  );
  assert(
    "Way 2: ChatGPT paste auto-splits into 2 blurred Q&A cards with KaTeX",
    way2Info.cards === 2 &&
      way2Info.q1.includes("Self-Attention") &&
      way2Info.a1.includes("weighted relationships") &&
      way2Info.q2.includes("Scaled Dot-Product Attention") &&
      way2Info.a2Katex > 0 &&
      way2Info.blurredInitially &&
      way2Info.countText.includes("2 Questions"),
    JSON.stringify(way2Info),
  );

  // Reveal Card 1 answer + Hide All Answers button re-blurs
  await clickSel('.folium-qa-card:first-of-type [data-testid="qa-reveal-overlay"]');
  await sleep(300);
  const revealState = JSON.parse(
    await evalJs(`JSON.stringify({
      revealed: document.querySelector('.folium-qa-card:first-of-type')?.getAttribute('data-revealed'),
      filter: getComputedStyle(document.querySelector('.folium-qa-card:first-of-type .folium-qa-a-content')).filter
    })`),
  );
  assert(
    "Clicking Reveal unblurs Card 1 answer",
    revealState.revealed === "true" && revealState.filter === "none",
    JSON.stringify(revealState),
  );

  await clickSel('[data-testid="qa-hide-all-btn"]');
  await sleep(200);
  const afterHideAll = JSON.parse(
    await evalJs(`JSON.stringify({
      revealed: document.querySelector('.folium-qa-card:first-of-type')?.getAttribute('data-revealed'),
      filter: getComputedStyle(document.querySelector('.folium-qa-card:first-of-type .folium-qa-a-content')).filter
    })`),
  );
  assert(
    "Hide All Answers re-blurs Card 1 answer",
    afterHideAll.revealed === "false" && afterHideAll.filter.includes("blur"),
    JSON.stringify(afterHideAll),
  );

  const noGotItInCard = await evalJs(`!(document.querySelector('[data-testid="qa-card-gotit-btn"]') || document.querySelector('[data-testid="qa-card-review-btn"]'))`);
  assert("Cards contain no Got It / Review Again buttons", noGotItInCard);

  // WAY 3: Split Screen Raw Markdown -> typing `### Q: ...` + `**Answer:**` spawns live Q&A Card
  await clickSel('button[title*="Split Screen"]');
  await sleep(400);
  const initialRawMd = await evalJs(`document.querySelector('textarea')?.value || ""`);
  assert(
    "Way 3: Raw Markdown contains clean ### Q: and **Answer:** syntax",
    initialRawMd.includes("### Q: What is Self-Attention?") && initialRawMd.includes("**Answer:**"),
  );

  const appendedRaw =
    initialRawMd.trimEnd() +
    "\n\n### Q: Trace how the nominal FSA accepts `fox`?\n\n**Answer:**\n\nStart at `q0` -> `f` -> `q1` -> `o` -> `q2` -> `x` -> `q3` (accept).\n";
  await evalJs(`(() => {
    const ta = document.querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(appendedRaw)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(450);

  const way3Info = JSON.parse(
    await evalJs(`(() => {
      const cards = Array.from(document.querySelectorAll('.folium-qa-card'));
      return JSON.stringify({
        cards: cards.length,
        q3: cards[2]?.querySelector('.folium-qa-q-content')?.innerText?.trim() || '',
        a3: cards[2]?.querySelector('.folium-qa-a-content')?.innerText?.trim() || '',
      });
    })()`),
  );
  assert(
    "Way 3: Typing ### Q: + **Answer:** in Raw Markdown turns into live Q&A Card on Canvas",
    way3Info.cards === 3 && way3Info.q3.includes("nominal FSA accepts fox") && way3Info.a3.includes("q3 (accept)"),
    JSON.stringify(way3Info),
  );

  // Switch back to Canvas & verify Study Copy clones Q&A cards + independent elimination
  await clickSel('button[title="Canvas Preview"]');
  await sleep(600);
  await clickSel('[data-testid="copy-mode-study"]');
  await sleep(600);
  const studyCardCount = await evalJs(`document.querySelectorAll('.folium-qa-card').length`);
  assert("Study Copy on QUESTIONS clones all 3 Q&A cards cleanly", studyCardCount === 3, `count=${studyCardCount}`);

  // Test pasting the exact user-reported "**1. Q: ...**" + "A: ..." 10-pair format into Study Copy (or fresh)
  await evalJs(`(() => {
    const pm = document.querySelector('.ProseMirror');
    pm?.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(pm);
    sel.removeAllRanges();
    sel.addRange(range);
  })()`);
  await pressKey("Backspace", "Backspace", 8);
  await sleep(200);

  const userSample10 = [
    "Here are 10 random Question–Answer pairs from different topics.",
    "",
    "**1. Q: What is Artificial Intelligence?**",
    "",
    "A: Artificial Intelligence (AI) is a branch of computer science that enables machines to perform tasks that normally require human intelligence, such as learning, reasoning, problem-solving, and decision-making.",
    "",
    "**2. Q: What is an Operating System?**",
    "",
    "A: An Operating System (OS) is system software that manages computer hardware and software resources and provides an interface between the user and the computer.",
    "",
    "**3. Q: What is Machine Learning?**",
    "",
    "A: Machine Learning is a branch of AI that enables computers to learn from data and improve their performance without being explicitly programmed for every task.",
    "",
    "**4. Q: What is Cloud Computing?**",
    "",
    "A: Cloud Computing is the delivery of computing services such as storage, databases, servers, and software over the internet.",
    "",
    "**5. Q: What is a Database?**",
    "",
    "A: A database is an organized collection of related data that can be easily stored, accessed, managed, and updated.",
    "",
    "**6. Q: What is Encryption?**",
    "",
    "A: Encryption is the process of converting readable information (plaintext) into an unreadable format (ciphertext) to protect it from unauthorized access.",
    "",
    "**7. Q: What is a Compiler?**",
    "",
    "A: A compiler is a software program that translates source code written in a high-level programming language into machine code or another target language.",
    "",
    "**8. Q: What is Natural Language Processing?**",
    "",
    "A: Natural Language Processing (NLP) is a branch of AI that enables computers to understand, interpret, and generate human languages.",
    "",
    "**9. Q: What is an API?**",
    "",
    "A: An API (Application Programming Interface) is a set of rules and protocols that allows different software applications to communicate and exchange data.",
    "",
    "**10. Q: What is a Neural Network?**",
    "",
    "A: A Neural Network is a machine learning model inspired by the structure of the human brain. It consists of interconnected artificial neurons that process information and learn patterns from data.",
  ].join("\n");

  await evalJs(`(() => {
    const pm = document.querySelector('.ProseMirror');
    const dt = new DataTransfer();
    dt.setData('text/plain', ${JSON.stringify(userSample10)});
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    pm.dispatchEvent(ev);
  })()`);
  await sleep(500);

  const sample10Info = JSON.parse(
    await evalJs(`(() => {
      const cards = Array.from(document.querySelectorAll('.folium-qa-card'));
      return JSON.stringify({
        cards: cards.length,
        q1: cards[0]?.querySelector('.folium-qa-q-content')?.innerText?.trim() || '',
        a1: cards[0]?.querySelector('.folium-qa-a-content')?.innerText?.trim() || '',
        q10: cards[9]?.querySelector('.folium-qa-q-content')?.innerText?.trim() || '',
        a10: cards[9]?.querySelector('.folium-qa-a-content')?.innerText?.trim() || '',
      });
    })()`),
  );
  assert(
    "Numbered '**1. Q: ...**' + 'A: ...' 10-pair ChatGPT sample parses into all 10 cards",
    sample10Info.cards === 10 &&
      sample10Info.q1 === "What is Artificial Intelligence?" &&
      sample10Info.a1.startsWith("Artificial Intelligence (AI)") &&
      sample10Info.q10 === "What is a Neural Network?" &&
      sample10Info.a10.startsWith("A Neural Network is"),
    JSON.stringify(sample10Info),
  );

  // Restore clean app state & delete temp topic
  await clickSel('[data-testid="copy-mode-master"]');
  await clickSel('button[title="NOTES"]');
  await sleep(300);

  if (tempTopicId) {
    await evalJs(`(async () => {
      await window.__TAURI_INTERNALS__.invoke("delete_topic", { id: ${tempTopicId} });
      await window.__TAURI_INTERNALS__.invoke("set_app_state_batch", {
        entries: {
          active_note_section: "NOTES",
          study_mode_NOTES: "master",
          study_mode_QUESTIONS: "master",
          note_view_mode: "canvas",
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
