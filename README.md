# VisualFingerprint

Manifest V3 Chrome extension that copies a **text-only** fingerprint of the current page’s visual feel (design tokens + a small component tree) to your clipboard.

## What it does
- Scans **visible DOM elements** and computed styles.
- Produces **YAML by default**.
- **Shift+Click** produces **JSON**.
- Copies the output to clipboard.

## What it does NOT do (privacy)
- No screenshots, no images.
- No network requests.
- No reading storage (localStorage/sessionStorage/IndexedDB/cookies).
- No console capture.
- Cross-origin iframe subtrees are skipped.

## Install (developer / unpacked)
1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select this folder (the one containing `manifest.json`)

## Usage
1. Navigate to a normal `https://` page.
2. Click the extension icon.
3. Click **Copy Visual Feel**
   - Click = YAML
   - Shift+Click = JSON
4. Paste into your editor.

## Permissions
- `activeTab`: allows running on the active tab when you click.
- `scripting`: required for `chrome.scripting.executeScript` injection.
- `clipboardWrite`: allows copying the result.

## Output
Top-level keys:
- `meta`: url/title/viewport/mood/captured_at
- `design_tokens`: palette/typography/spacing/radius/layout_patterns (+ shadows when meaningful)
- `components`: small component tree (depth <= 4, nodes <= 40)

## License
MIT
