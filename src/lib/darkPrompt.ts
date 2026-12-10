export function openDarkPrompt(
  title: string,
  initialValue: string,
  multiline: boolean,
  onSubmit: (value: string) => void,
  placeholder = "",
) {
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:200;display:flex;align-items:center;justify-content:center;";

  const box = document.createElement("div");
  box.style.cssText =
    "width:480px;max-width:92vw;background:#1A1A1A;border:1px solid #333333;border-radius:8px;padding:16px;display:flex;flex-direction:column;gap:12px;box-shadow:0 16px 40px rgba(0,0,0,0.75);font-family:Inter,'Segoe UI',system-ui,sans-serif;";

  const hdr = document.createElement("div");
  hdr.textContent = title;
  hdr.style.cssText = "font-size:13.5px;font-weight:700;color:#FFFFFF;";

  const input = document.createElement(multiline ? "textarea" : "input") as
    | HTMLInputElement
    | HTMLTextAreaElement;
  input.value = initialValue;
  if (placeholder) input.placeholder = placeholder;
  if (multiline && "rows" in input) input.rows = 4;
  input.style.cssText =
    "width:100%;background:#121212;border:1px solid #3A3A3A;border-radius:6px;color:#FFFFFF;padding:8px 10px;font-family:Consolas,monospace;font-size:12.5px;resize:vertical;";

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;justify-content:flex-end;gap:8px;";

  const cancelBtn = document.createElement("button");
  cancelBtn.textContent = "Cancel";
  cancelBtn.type = "button";
  cancelBtn.style.cssText =
    "border:none;background:#262626;color:#CCCCCC;border-radius:5px;padding:6px 12px;font-size:12px;cursor:pointer;";

  const okBtn = document.createElement("button");
  okBtn.textContent = "Save";
  okBtn.type = "button";
  okBtn.style.cssText =
    "border:1px solid #4D305A;background:#2D2036;color:#E2BFFF;border-radius:5px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;";

  const close = () => {
    overlay.remove();
  };

  const commit = () => {
    const val = input.value;
    close();
    onSubmit(val);
  };

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  cancelBtn.addEventListener("click", close);
  okBtn.addEventListener("click", commit);
  input.addEventListener("keydown", (e: Event) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Escape") {
      ke.preventDefault();
      close();
    } else if (ke.key === "Enter" && (!multiline || ke.ctrlKey || ke.metaKey)) {
      ke.preventDefault();
      commit();
    }
  });

  actions.append(cancelBtn, okBtn);
  box.append(hdr, input, actions);
  overlay.append(box);
  document.body.appendChild(overlay);
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}
