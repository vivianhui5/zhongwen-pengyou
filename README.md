# 中文朋友 Zhongwen Pengyou

A Chrome side-panel translator for Chinese (Simplified) ⇄ English.

- Two boxes: type or paste into either one and the other one fills in.
- **Built-in pinyin keyboard** in the 中文 box. Leave your Mac keyboard on English (ABC):
  type pinyin, then press `Space` (first match) or `1`–`9` to pick. 
  `←`/`→` move the highlight, `↓` opens a grid of all the choices (arrows move around it, `↑` from the top row or `Esc` closes it), `Enter` keeps the letters, `Esc` cancels, punctuation becomes full-width (，。？！).
  Press `Shift` (or click 拼) to type plain letters instead.
- Pinyin with tone marks under the Chinese text, 🔊 listen, ⧉ copy, ✕ clear.
- Paste Chinese into the English box (or the other way round) and it moves to the right box.
- Right-click selected text → "Translate … with 中文朋友".
- Shortcut: `Alt+Shift+T` (change it at chrome://extensions/shortcuts).

## Install
1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder.
3. Pin the extension and click its icon to open the side panel.

Uses Google's free translate and Input Tools endpoints (no API key).
