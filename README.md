# Better MD Reader

Read Markdown notes page by page in Obsidian and add or remove native highlights directly by selecting text in Reading view.

## Usage

- Use the native view switcher in the upper-right corner of a Markdown tab to enter Reading view.
- Turn pages with the mouse wheel or arrow keys. On touch devices, swipe up for the previous page or down for the next page. Swipe left or right to use Obsidian's sidebars.
- Select a highlight color using the highlighter icon in the upper-right corner. Yellow is selected each time you enter Reading view, and your chosen color stays active during the current reading session.
- Select text to highlight it. Select already highlighted text again to remove the highlight from that selection.
- When a selection includes both highlighted and unhighlighted text, the current color is applied to the entire selection.
- Hold Option on macOS or Alt on other desktop platforms while selecting text to copy it normally.
- Press Cmd/Ctrl+Z in Reading view to undo the most recent highlight operation.
- On touch devices, triple-tap to select a sentence or quadruple-tap to select a paragraph. These gestures still need testing on physical mobile devices.
- Highlights are saved in the original Markdown file and appear in Editing view as well.

Pagination is managed independently for each tab. Changes to fonts, window size, or sidebar width trigger reflow while preserving the current reading position. The `Chapter` and `Total` percentages in the lower-right corner show how much remains in the current chapter and the entire note. They are calculated from the position in the text. Notes without chapter divisions display only `Total`.

## Local development

The project uses TypeScript, the Obsidian API, and esbuild.

```bash
npm install
npm run build
npm test
```

Run `npm run dev` during development to rebuild automatically whenever a source file is saved.

For manual installation, copy the following files into the `.obsidian/plugins/better-md-reader/` directory of a separate test vault, then enable the plugin in Obsidian's community plugin settings.

- `main.js`
- `manifest.json`
- `styles.css`

## Implementation

- `src/main.ts` manages native Markdown views, per-tab reading state, highlights, and file updates.
- `src/touch.ts` distinguishes vertical page swipes from taps and horizontal drags.
- `src/pagination.ts` calculates page boundaries and handles page turns using the actual rendered dimensions.
- `src/progress.ts` calculates the remaining chapter and note progress from the source text position.
- `src/dom-map.ts` maps character positions in the reading interface to the original Markdown file.
- `src/source.ts` handles Markdown selections, native highlights, text positions, and transactional edits.

Reading view uses Obsidian's Markdown renderer. Editing state, outline navigation, external file changes, and theme changes are synchronized through the corresponding Obsidian APIs.

The plugin protects the original Markdown syntax when a selection contains code, mathematical formulas, generated content from embedded notes, or text that cannot be reliably mapped to the source document. A link must be selected in full to be highlighted.

## Testing

`npm test` verifies touch gestures, source position mapping, highlight addition and removal, repeated text, formatting, links, tables, and reading position restoration. Desktop integration testing was performed in a separate Obsidian Sandbox vault. Testing on physical mobile devices and with additional combinations of third-party rendering plugins is still pending.

## License

Better MD Reader is licensed under the [MIT License](LICENSE).
