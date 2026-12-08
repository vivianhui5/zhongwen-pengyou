"use strict";

const $ = (id) => document.getElementById(id);
const zh = $("zh");
const en = $("en");
const statusEl = $("status");
const pinyinEl = $("pinyin");
const hasChrome = typeof chrome !== "undefined" && chrome.storage;

/* ---------------------------------------------------------------- status */
let statusTimer;
function setStatus(msg, isErr = false, ms = 2500) {
  statusEl.textContent = msg;
  statusEl.classList.toggle("err", isErr);
  clearTimeout(statusTimer);
  if (msg && ms) statusTimer = setTimeout(() => (statusEl.textContent = ""), ms);
}

/* ----------------------------------------------------------- translation */
const CJK = /[㐀-鿿豈-﫿]/;

async function translate(text, sl, tl) {
  const url =
    "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&dt=rm" +
    `&sl=${sl}&tl=${tl}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: "q=" + encodeURIComponent(text),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  let out = "", srcRom = "", tgtRom = "";
  for (const seg of data[0] || []) {
    if (seg[0] != null) out += seg[0];
    else {
      if (seg[2]) tgtRom += seg[2];
      if (seg[3]) srcRom += seg[3];
    }
  }
  return { out, srcRom, tgtRom };
}

let source = "zh"; // which box the user last typed in
let tTimer;
let tSeq = 0;

function scheduleTranslate(from, delay = 350) {
  source = from;
  clearTimeout(tTimer);
  tTimer = setTimeout(runTranslate, delay);
}

async function runTranslate() {
  const from = source;
  const srcBox = from === "zh" ? zh : en;
  const dstBox = from === "zh" ? en : zh;
  let text = srcBox.value;
  if (srcBox === zh && ime.compStart != null) {
    text = text.slice(0, ime.compStart) + text.slice(ime.compStart + ime.shown);
  }
  const seq = ++tSeq;
  if (!text.trim()) {
    dstBox.value = "";
    pinyinEl.textContent = "";
    return;
  }
  setStatus("Translating…", false, 0);
  try {
    const r = await translate(text, from === "zh" ? "zh-CN" : "en", from === "zh" ? "en" : "zh-CN");
    if (seq !== tSeq) return; // a newer request superseded this one
    dstBox.value = r.out;
    pinyinEl.textContent = (from === "zh" ? r.srcRom : r.tgtRom) || "";
    setStatus("");
  } catch (err) {
    if (seq === tSeq) setStatus("Translation failed — check connection", true, 4000);
    console.error(err);
  }
}

zh.addEventListener("input", () => scheduleTranslate("zh"));
en.addEventListener("input", () => scheduleTranslate("en"));

/* Paste the "wrong" language into a box → route it to the right box. */
function routePaste(e, box) {
  const text = e.clipboardData?.getData("text/plain") || "";
  if (!text.trim()) return;
  const isZh = CJK.test(text);
  const wrong = (box === en && isZh) || (box === zh && !isZh && /[a-z]/i.test(text));
  if (!wrong) return;
  e.preventDefault();
  const target = box === en ? zh : en;
  target.value = text;
  target.focus();
  setStatus(box === en ? "Moved to 中文 box" : "Moved to English box");
  scheduleTranslate(target === zh ? "zh" : "en", 0);
}
zh.addEventListener("paste", (e) => routePaste(e, zh));
en.addEventListener("paste", (e) => routePaste(e, en));

/* ---------------------------------------------------------- card buttons */
document.querySelectorAll("[data-act]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const box = btn.dataset.for === "zh" ? zh : en;
    const act = btn.dataset.act;
    if (act === "copy") {
      if (!box.value) return;
      await navigator.clipboard.writeText(box.value);
      btn.classList.add("done");
      setTimeout(() => btn.classList.remove("done"), 1200);
    } else if (act === "clear") {
      zh.value = en.value = pinyinEl.textContent = "";
      ime.reset();
      box.focus();
    } else if (act === "speak") {
      if (!box.value) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(box.value);
      u.lang = box === zh ? "zh-CN" : "en-US";
      document.querySelectorAll(".icon.speak").forEach((b) => b.classList.remove("talking"));
      btn.classList.add("talking");
      u.onend = u.onerror = () => btn.classList.remove("talking");
      speechSynthesis.speak(u);
    }
  });
});

/* ------------------------------------------------------------ text insert */
function insertAtCaret(el, text) {
  el.focus();
  // execCommand keeps native undo and fires an input event.
  if (!document.execCommand("insertText", false, text)) {
    el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

/* ------------------------------------------------- built-in pinyin keyboard
 * Works no matter what OS keyboard is active (keep your Mac on "ABC"):
 * typing letters in the 中文 box builds a pinyin buffer, candidates come
 * from Google Input Tools, Space / 1-9 picks one.
 */
const PUNCT = {
  ",": "，", ".": "。", "?": "？", "!": "！", ":": "：", ";": "；",
  "(": "（", ")": "）", "<": "《", ">": "》", "\\": "、", "~": "～",
  "[": "【", "]": "】", "^": "……", "_": "——", "$": "￥",
};
const COLS = 5; // choices per row

const ime = {
  on: true,
  buf: "",
  page: 0,     // highlighted row
  open: false, // grid expanded (↓), like the Mac keyboard
  sel: 0, // highlighted candidate (index into cands)
  cands: [], // [{text, len}]
  candsFor: null,
  cache: new Map(),
  quoteOpen: false,
  squoteOpen: false,
  typed: 0,    // letters typed so far (buf = letters typed[consumed .. typed))
  consumed: 0, // letters already turned into characters (or discarded)
  chain: Promise.resolve(), // picks run in order, even while choices are loading
  compStart: null, // where the pinyin letters start inside the textarea
  shown: 0,        // how many letters are currently shown there

  // Show the current pinyin letters inline in the 中文 box (no input event,
  // so the half-typed letters are never translated).
  syncComp() {
    if (this.compStart == null) {
      if (!this.buf) return;
      this.compStart = zh.selectionStart;
      this.shown = zh.selectionEnd - zh.selectionStart; // typing over a selection replaces it
    }
    zh.setRangeText(this.buf, this.compStart, this.compStart + this.shown, "end");
    this.shown = this.buf.length;
    if (!this.buf) this.compStart = null;
  },

  // Esc: remove the letters entirely.
  cancel() {
    this.buf = "";
    this.syncComp();
    this.reset();
  },

  reset() {
    this.consumed = this.typed;
    this.compStart = null;
    this.shown = 0;
    this.buf = "";
    this.page = 0;
    this.open = false;
    this.sel = 0;
    this.cands = [];
    this.candsFor = null;
    render();
  },

  fetchCands(buf) {
    if (this.cache.has(buf)) return this.cache.get(buf);
    const url =
      "https://inputtools.google.com/request?itc=zh-t-i0-pinyin&num=50&cp=0&cs=1" +
      "&ie=utf-8&oe=utf-8&app=sidetranslate&text=" + encodeURIComponent(buf);
    const p = fetch(url)
      .then((r) => r.json())
      .then((d) => {
        if (d[0] !== "SUCCESS") throw new Error("ime");
        const [, words, , meta] = d[1][0];
        return words.map((text, i) => ({
          text,
          len: meta?.matched_length?.[i] ?? buf.length,
        }));
      })
      .catch((e) => {
        this.cache.delete(buf);
        setStatus("Pinyin lookup failed — check connection", true, 3000);
        throw e;
      });
    this.cache.set(buf, p);
    return p;
  },

  async update() {
    const buf = this.buf;
    this.page = 0;
    this.open = false;
    this.sel = 0;
    render();
    if (!buf) return;
    try {
      const cands = await this.fetchCands(buf);
      if (buf !== this.buf) return; // stale
      this.cands = cands;
      this.candsFor = buf;
      render();
    } catch {}
  },

  // Remember how much had been typed when the key was pressed, so a fast
  // typist's later letters aren't swallowed into this pick.
  pick(index) {
    const upto = this.typed;
    this.chain = this.chain.then(() => this._pick(index, upto)).catch(() => {});
    return this.chain;
  },

  async _pick(index, upto) {
    const want = this.buf.slice(0, upto - this.consumed);
    if (!want) return;
    let cands = this.candsFor === want ? this.cands : null;
    if (!cands) {
      try { cands = await this.fetchCands(want); } catch { return; }
      if (this.buf.slice(0, upto - this.consumed) !== want) return; // erased meanwhile
    }
    const c = cands[index];
    if (!c || this.compStart == null) return;
    // Swap the matched letters for the chosen characters; the rest stay inline.
    zh.focus();
    zh.setSelectionRange(this.compStart, this.compStart + c.len);
    insertAtCaret(zh, c.text);
    this.buf = this.buf.slice(c.len);
    this.consumed += c.len;
    this.compStart += c.text.length;
    this.shown = this.buf.length;
    if (!this.buf) this.compStart = null;
    else zh.setSelectionRange(this.compStart + this.shown, this.compStart + this.shown);
    this.cands = [];
    this.candsFor = null;
    this.update();
  },

  // Keep the typed letters as they are.
  commitRaw() {
    const had = !!this.buf;
    this.reset();
    if (had) zh.dispatchEvent(new Event("input", { bubbles: true }));
  },

  setOn(on) {
    this.commitRaw();
    this.on = on;
    const t = $("imeToggle");
    t.textContent = on ? "拼" : "英";
    t.classList.toggle("off", !on);
    t.title = on
      ? "Pinyin keyboard ON — Shift to switch to English letters"
      : "Pinyin keyboard OFF — Shift to switch back to 拼音";
    zh.placeholder = on ? "输入拼音… (type pinyin, Space picks)" : "Type / paste Chinese…";
    if (hasChrome) chrome.storage.local.set({ imeOn: on });
  },
};

function render() {
  const box = $("ime");
  const list = $("imeCands");
  box.hidden = !ime.buf;
  box.classList.toggle("open", ime.open);
  if (!ime.buf) { list.textContent = ""; return; }
  if (ime.candsFor !== ime.buf) return; // keep the old row until new choices arrive
  list.textContent = "";
  const rows = Math.ceil(ime.cands.length / COLS);
  const shown = ime.open ? [...Array(rows).keys()] : [ime.page];
  let selRow;
  for (const r of shown) {
    const row = document.createElement("div");
    row.className = "ime-row" + (r === ime.page ? " cur" : "");
    ime.cands.slice(r * COLS, r * COLS + COLS).forEach((c, i) => {
      const idx = r * COLS + i;
      const b = document.createElement("button");
      b.className = idx === ime.sel ? "first" : "";
      b.innerHTML = `<span class="n">${r === ime.page ? i + 1 : ""}</span>`;
      b.append(c.text);
      b.addEventListener("mousedown", (e) => {
        e.preventDefault(); // keep focus in the textarea
        ime.pick(idx);
      });
      row.append(b);
    });
    if (r === ime.page) selRow = row;
    list.append(row);
  }
  if (rows > 1) {
    const t = document.createElement("button");
    t.className = "ime-more";
    t.textContent = ime.open ? "▴" : "▾";
    t.title = ime.open ? "Fewer (↑)" : "More choices (↓)";
    t.addEventListener("mousedown", (e) => {
      e.preventDefault();
      ime.open = !ime.open;
      if (!ime.open) { ime.page = 0; ime.sel = Math.min(ime.sel, COLS - 1); }
      render();
    });
    box.querySelector(".ime-more")?.remove();
    box.append(t);
  } else box.querySelector(".ime-more")?.remove();
  if (ime.open && selRow) selRow.scrollIntoView({ block: "nearest" });
}

let shiftAlone = false;

zh.addEventListener("keydown", (e) => {
  if (e.key === "Shift") { shiftAlone = !e.repeat; return; }
  shiftAlone = false;

  // OS input method is composing (e.g. Mac Pinyin is on) → stay out of its way.
  if (e.isComposing || e.keyCode === 229) return;
  // Leave Cmd/Ctrl shortcuts (copy, paste, select all, undo) alone.
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (!ime.on) return;

  const k = e.key;

  if (/^[a-z]$/.test(k) || (/^[A-Z]$/.test(k) && ime.buf)) {
    e.preventDefault();
    ime.buf += k.toLowerCase();
    ime.typed++;
    ime.syncComp();
    ime.update();
    return;
  }
  if (k === "'" && ime.buf) { // syllable separator, e.g. xi'an
    e.preventDefault();
    ime.buf += "'";
    ime.typed++;
    ime.syncComp();
    ime.update();
    return;
  }

  if (!ime.buf) {
    // Nothing composing: just turn punctuation into full-width Chinese punctuation.
    let p = PUNCT[k];
    if (k === '"') { p = ime.quoteOpen ? "”" : "“"; ime.quoteOpen = !ime.quoteOpen; }
    if (k === "'") { p = ime.squoteOpen ? "’" : "‘"; ime.squoteOpen = !ime.squoteOpen; }
    if (p) { e.preventDefault(); insertAtCaret(zh, p); }
    return;
  }

  // Composing: the IME owns the keyboard.
  const rows = Math.max(1, Math.ceil(ime.cands.length / COLS));
  const col = ime.sel % COLS;
  const goRow = (r) => {
    ime.page = r;
    ime.sel = Math.min(r * COLS + col, ime.cands.length - 1);
    render();
  };
  const down = () => {
    if (!ime.open) { ime.open = true; if (rows > 1) goRow(ime.page + 1); else render(); }
    else if (ime.page < rows - 1) goRow(ime.page + 1);
  };
  const up = () => {
    if (ime.open && ime.page === 0) { ime.open = false; render(); }
    else if (ime.page > 0) goRow(ime.page - 1);
  };
  if (k === " ") { e.preventDefault(); ime.pick(ime.sel); }
  else if (/^[1-9]$/.test(k)) {
    e.preventDefault();
    const n = +k - 1;
    if (n < COLS) ime.pick(ime.page * COLS + n);
  }
  else if (k === "Enter") { e.preventDefault(); ime.open ? ime.pick(ime.sel) : ime.commitRaw(); }
  else if (k === "Escape") {
    e.preventDefault();
    if (ime.open) { ime.open = false; render(); } else ime.cancel();
  }
  else if (k === "Backspace") {
    e.preventDefault();
    ime.buf = ime.buf.slice(0, -1);
    ime.typed--;
    ime.syncComp();
    ime.update();
  }
  // ← → move within the row; ↓ opens the full grid, ↑ ↓ move between rows.
  else if (k === "ArrowRight" || k === "ArrowLeft") {
    e.preventDefault();
    const first = ime.page * COLS;
    const last = Math.min(first + COLS, ime.cands.length) - 1;
    const next = ime.sel + (k === "ArrowRight" ? 1 : -1);
    if (next >= first && next <= last) { ime.sel = next; render(); }
  }
  else if (k === "ArrowDown" || k === "PageDown" || k === "=") { e.preventDefault(); down(); }
  else if (k === "ArrowUp" || k === "PageUp" || k === "-") { e.preventDefault(); up(); }
  else if (PUNCT[k] || k === "Tab") {
    // Punctuation while composing: commit the top candidate, then the punctuation.
    e.preventDefault();
    ime.pick(ime.sel).then(() => PUNCT[k] && insertAtCaret(zh, PUNCT[k]));
  }
  else if (k.length === 1) { e.preventDefault(); } // swallow stray keys
});

zh.addEventListener("keyup", (e) => {
  if (e.key === "Shift" && shiftAlone) ime.setOn(!ime.on);
  shiftAlone = false;
});
zh.addEventListener("blur", () => ime.buf && ime.commitRaw());
zh.addEventListener("mousedown", () => ime.buf && ime.commitRaw()); // clicking elsewhere ends typing
$("imeToggle").addEventListener("click", () => { ime.setOn(!ime.on); zh.focus(); });

/* ------------------------------------------ text sent from the right-click menu */
function takePending(p) {
  if (!p || !p.text) return;
  const box = CJK.test(p.text) ? zh : en;
  (box === zh ? en : zh).value = "";
  box.value = p.text;
  box.focus();
  scheduleTranslate(box === zh ? "zh" : "en", 0);
  chrome.storage.session.remove("pending");
}

/* ------------------------------------------------------------------- init */
if (hasChrome) {
  chrome.storage.local.get("imeOn").then(({ imeOn }) => ime.setOn(imeOn !== false));
  chrome.storage.session.get("pending").then(({ pending }) => takePending(pending));
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "session" && ch.pending?.newValue) takePending(ch.pending.newValue);
  });
} else {
  ime.setOn(true);
}
zh.focus();
