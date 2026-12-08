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

async function googleTranslate(text, sl, tl) {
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

/* Backup: Chrome's built-in on-device translator (Chrome 138+). No limits and
 * works offline after a one-time language download, but gives no pinyin. */
const builtIn = {};
async function chromeTranslate(text, sl, tl) {
  if (!("Translator" in self)) throw new Error("no-builtin");
  const s = sl.startsWith("zh") ? "zh" : "en";
  const t = tl.startsWith("zh") ? "zh" : "en";
  const key = s + ">" + t;
  builtIn[key] ??= (async () => {
    const a = await Translator.availability({ sourceLanguage: s, targetLanguage: t });
    if (a === "unavailable") throw new Error("no-builtin");
    // Chrome keeps the language pack for the whole browser after the first
    // download. Only show progress when it is genuinely being downloaded.
    const downloading = a === "downloadable" || a === "downloading";
    return Translator.create({
      sourceLanguage: s,
      targetLanguage: t,
      monitor(m) {
        if (!downloading) return;
        m.addEventListener("downloadprogress", (e) =>
          e.loaded >= 1
            ? setStatus("Offline translator ready")
            : setStatus(`Downloading offline translator (one time)… ${Math.round(e.loaded * 100)}%`, false, 0));
      },
    });
  })().catch((e) => { delete builtIn[key]; throw e; });
  const tr = await builtIn[key];
  // Chrome's translator mangles multi-line text, so always go line by line.
  const out = await perLine(text, "chrome" + key, (line) => tr.translate(line));
  return { out, srcRom: "", tgtRom: "", offline: true };
}

/* Translate each line on its own (remembering lines already done) so the
 * translation has exactly the same lines as the original, blank ones too. */
const lineCache = new Map();
async function perLine(text, tag, fn) {
  const lines = await Promise.all(text.split("\n").map((line) => {
    if (!line.trim()) return line;
    const k = tag + ":" + line;
    if (!lineCache.has(k)) lineCache.set(k, fn(line).catch((e) => { lineCache.delete(k); throw e; }));
    return lineCache.get(k);
  }));
  while (lineCache.size > 500) lineCache.delete(lineCache.keys().next().value);
  return lines.map((l) => String(l).replace(/\n+$/, "")).join("\n");
}

// Google first (it also gives pinyin). If Google refuses — e.g. it is limiting
// requests from your connection — use Chrome's translator for the next 10 minutes.
let googleBlockedUntil = 0;
let offlineNoted = false;
const tCache = new Map();
async function translate(text, sl, tl) {
  const key = `${sl}>${tl}:${text}`;
  if (tCache.has(key)) return tCache.get(key);
  let r;
  if (Date.now() > googleBlockedUntil) {
    try {
      r = await googleTranslate(text, sl, tl);
      const body = text.replace(/\n+$/, "");
      const tail = text.slice(body.length); // keep new lines typed at the end
      const src = body.split("\n");
      const got = r.out.replace(/\n+$/, "").split("\n");
      r.out = got.length === src.length
        ? src.map((l, i) => (l.trim() ? got[i] : l)).join("\n") + tail
        // Google merged or split lines: redo line by line so they match up.
        : await perLine(text, `g${sl}>${tl}`, async (l) => (await googleTranslate(l, sl, tl)).out);
    }
    catch (e) {
      console.warn("Google Translate failed, switching to Chrome's translator", e);
      googleBlockedUntil = Date.now() + 10 * 60 * 1000;
    }
  }
  if (!r) r = await chromeTranslate(text, sl, tl);
  tCache.set(key, r);
  if (tCache.size > 300) tCache.delete(tCache.keys().next().value);
  return r;
}

let source = "zh"; // which box the user last typed in
let tTimer;
let tSeq = 0;

function scheduleTranslate(from, delay = 600) {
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
    if (r.offline && !offlineNoted) {
      offlineNoted = true; // say it once per panel, not on every translation
      setStatus("Google is busy — using Chrome's built-in translator", false, 4000);
    } else if (!statusEl.textContent.startsWith("Downloading")) setStatus("");
  } catch (err) {
    if (seq === tSeq) {
      const msg =
        err.message === "no-builtin" ? "Google Translate is busy — try again in a few minutes"
        : err.name === "NotAllowedError" ? "Type a key to start Chrome's offline translator"
        : !navigator.onLine ? "You're offline"
        : "Translation failed — try again";
      setStatus(msg, true, 5000);
    }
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
const MAX_COLS = 9; // at most 9 choices per row; fewer if the panel is narrow

const ime = {
  on: true,
  buf: "",
  page: 0,     // highlighted row
  rows: [[0, 0]], // [start, end) of each row of choices, packed to the panel width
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
    zh.placeholder = on ? "Type pinyin…" : "Type / paste Chinese…";
    if (hasChrome) chrome.storage.local.set({ imeOn: on });
  },
};

// Measure each choice and pack as many as fit into each row (max 9).
function layoutRows() {
  const box = $("ime");
  const list = $("imeCands");
  const cs = getComputedStyle(box);
  const avail = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
  const probe = document.createElement("div");
  probe.className = "ime-row";
  probe.style.cssText = "position:absolute;visibility:hidden;flex-wrap:nowrap;left:0;top:0;width:max-content";
  list.append(probe);
  const widths = ime.cands.map((c) => {
    const b = document.createElement("button");
    b.innerHTML = '<span class="n">9</span>';
    b.append(c.text);
    probe.append(b);
    return b;
  }).map((b) => b.getBoundingClientRect().width);
  probe.remove();
  const GAP = 2;
  const rows = [];
  for (let start = 0; start < widths.length; ) {
    let end = start, w = 0;
    while (end < widths.length && end - start < MAX_COLS) {
      const next = w + (end > start ? GAP : 0) + widths[end];
      if (end > start && next > avail) break;
      w = next;
      end++;
    }
    rows.push([start, end]);
    start = end;
  }
  ime.rows = rows.length ? rows : [[0, 0]];
  ime.layoutFor = ime.candsFor;
  ime.layoutWidth = box.clientWidth;
}

const rowOf = (i) => Math.max(0, ime.rows.findIndex(([a, b]) => i >= a && i < b));

function render() {
  const box = $("ime");
  const list = $("imeCands");
  box.hidden = !ime.buf;
  box.classList.toggle("open", ime.open);
  if (!ime.buf) { list.textContent = ""; return; }
  if (ime.candsFor !== ime.buf) return; // keep the old row until new choices arrive
  list.textContent = "";
  if (ime.layoutFor !== ime.candsFor || ime.layoutWidth !== box.clientWidth) {
    layoutRows();
    ime.page = rowOf(ime.sel);
  }
  const shown = ime.open ? ime.rows.map((_, r) => r) : [ime.page];
  let selRow;
  for (const r of shown) {
    const [a, z] = ime.rows[r];
    const row = document.createElement("div");
    row.className = "ime-row" + (r === ime.page ? " cur" : "");
    ime.cands.slice(a, z).forEach((c, i) => {
      const idx = a + i;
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
  box.querySelector(".ime-more")?.remove();
  if (ime.rows.length > 1) {
    const t = document.createElement("button");
    t.className = "ime-more";
    t.textContent = ime.open ? "▴" : "▾";
    t.title = ime.open ? "Fewer (↑)" : "More choices (↓)";
    t.addEventListener("mousedown", (e) => {
      e.preventDefault();
      ime.open = !ime.open;
      if (!ime.open) { ime.page = 0; ime.sel = Math.min(ime.sel, ime.rows[0][1] - 1); }
      render();
    });
    box.append(t);
  }
  if (ime.open && selRow) selRow.scrollIntoView({ block: "nearest" });
}
window.addEventListener("resize", () => ime.buf && render());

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
  const ready = ime.candsFor === ime.buf && ime.layoutFor === ime.candsFor;
  const rows = ime.rows.length;
  const goRow = (r) => {
    const col = ime.sel - ime.rows[ime.page][0];
    ime.page = r;
    ime.sel = Math.min(ime.rows[r][0] + col, ime.rows[r][1] - 1);
    render();
  };
  const down = () => {
    if (!ready) return;
    if (!ime.open) { ime.open = true; if (rows > 1) goRow(ime.page + 1); else render(); }
    else if (ime.page < rows - 1) goRow(ime.page + 1);
  };
  const up = () => {
    if (!ready) return;
    if (ime.open && ime.page === 0) { ime.open = false; render(); }
    else if (ime.page > 0) goRow(ime.page - 1);
  };
  if (k === " ") { e.preventDefault(); ime.pick(ime.sel); }
  else if (/^[1-9]$/.test(k)) {
    e.preventDefault();
    const n = +k - 1;
    const [a, z] = ready ? ime.rows[ime.page] : [0, MAX_COLS];
    if (a + n < z) ime.pick(a + n);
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
    if (!ready) return;
    const [a, z] = ime.rows[ime.page];
    const next = ime.sel + (k === "ArrowRight" ? 1 : -1);
    if (next >= a && next < z) { ime.sel = next; render(); }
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
