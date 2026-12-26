# Notes and offline replicas

Open **Discover → Notes**. Desktop users can also pin Notes to the sidebar. Enter a title separately
from the Markdown. The title is visible in the account directory, so avoid including sensitive text
in it. An empty title receives a localized placeholder. Search covers titles and locally available text.

Switching tabs keeps the editor open with its selection and scroll position. When you reopen Notes,
the app restores the last note for that account if a local copy is still available. The button at
the top left of the editor shows or hides the list in a wide window. To start at the list next time,
choose **Close file** from the selected note's menu or use **Back to notes** on a phone. The editor
mode applies to all notes on this device. These preferences stay local and switching modes does
not create a new revision.

See [Organizing files in Discover](discover-folders.md) for nested folders, dragging and search.

## Reading and writing

Choose **Outline** at the bottom of the editor to jump to a heading. The current section follows
your position in the note. In a wide editor, you can keep the outline beside your text. In a
narrow window or on a phone, choose a heading to close the panel and jump to that section.
Use **↑**, **↓**, **Home** or **End** to move between headings and **Enter** to jump.
In Split view, the outline also moves the Markdown pane to the heading.

Use the magnifying glass at the bottom to **Find** text in the current note. On a keyboard,
press **Ctrl+F** or **Cmd+F**. Select a phrase on one line to start searching at that occurrence.
Use **Enter** for the next match, **Shift+Enter** for the previous one and **Aa** to match the
exact case. **Esc** closes the search and selects the highlighted text for editing, including on
phones with an external keyboard. Tap the close button on a phone to dismiss the on-screen keyboard.
Press **F3** for the next match or **Shift+F3** to go back. After closing Find, use the same
keys to resume from the current selection or caret.
In the search field, **Ctrl+G** (**Cmd+G** on Mac) also advances to the next match. Hold **Shift**
to go back. In the desktop editor, **Ctrl+G** or **Cmd+G** still toggles inline code.
Split view searches the Markdown source, including formatting marks.
Custom shortcuts keep their assignments. The magnifying glass is always available.

Choose **Copy code** on the right of a rendered code block to copy the code without its Markdown
fences or language name. The button stays beside the code as you scroll horizontally. In Split
view, use the button in the preview. You can also focus it and press **Enter** or **Space**.

Select a passage to see its word count alongside the total. Open **Word count** for characters,
lines and estimated reading time. Totals use the saved Markdown, including syntax, spaces and line
breaks. A selection uses the text selected in the current view. Han, kana, full-width forms
and arrows count individually. A dotted name such as `console.log` or a hyphenated date counts
as one word. Checking a task does not change the word count. Characters are counted by Unicode
code point. Reading time assumes 250 words per minute and rounds up to the next minute.

Choose **Writing modes** in Instant rendering or WYSIWYG. **Focus mode** dims the surrounding
paragraphs as you write. **Typewriter mode** keeps the current line near the middle of the
editor from the first line onward. Both modes are off by default. You can enable either or both
on this device. They pause in Split view and resume when you return to editing formatted text.
While writing or in the writing modes panel, press **F8** to toggle Focus mode and **F9** to
toggle Typewriter mode.

You can check **Word count** or **Writing modes** while editing a selection, even in a code
block. Press **Esc** to return to the same passage with the text still selected. Start typing
to replace it, or use the arrow keys to move the caret.

## Editor shortcuts

Use **Ctrl+Z** to undo an edit and **Ctrl+Y** or **Ctrl+Shift+Z** to redo it. On Mac use
**Cmd+Z** and **Cmd+Shift+Z**. When you replace selected text, Undo selects the original text
again so you can keep editing in place. Undoing all edits made since entering the current view restores
the original Markdown for saving and export, including line endings, task markers and table spacing.

Press **Ctrl+/** to switch between **Split view** and **WYSIWYG**. From **Instant rendering**,
the first press opens Split view. The Markdown and its live preview appear side by side on desktop
and one above the other on phones. The mode menu still lets you select any of the three views.
When you change views, the editor follows the caret or selection. If you scrolled away from the
caret to read another section, the editor keeps your place in the document.

Changing the interface language or resizing the Web window between desktop and phone layouts
also keeps your place. You can continue typing in the same paragraph or replace the same
selection, even when the same word appears more than once. If you are composing text with an
input method, the change waits until you finish. If you move to the title, typing stays there.
These positions are temporary and apply only to the open copy of that note.

In **WYSIWYG**, the default shortcuts **Shift+Alt+↑** and **Shift+Alt+↓** move the current block up and down.
Inside a list, the shortcut moves the current item within its list. Click a heading to edit its ID.

Drag the divider left or right on desktop, or up or down on a phone. Press **Esc** during a drag
to cancel it. Double-click or double-tap the divider to return to equal panes. The app remembers
each layout's proportions on this device without creating a new note revision.

With the divider focused, use the arrow keys to move it in 5% steps. **Home** and **End** move
it to either limit. Press **Enter** to restore an even split.

Open **Edit mode → Customize shortcuts** in the formatting toolbar. Select an action and press
the new combination, or choose the modifier keys and the final key from the lists. Select **Save**
to apply it to all notes on this device. Set **Move up** and **Move down** independently with
arrow keys, letters, digits or punctuation. You can also change the shortcuts for bold, italic,
strikethrough, inserting a table and saving a note. To undo your changes, choose **Reset to defaults**
and **Save**.

In **Instant rendering**, type three backticks followed by part of a language name, such as
`javas`. Use **↑** or **↓** to select a suggestion, then press **Enter** to complete the name and
start typing code. **Esc** closes the suggestions. Pressing **Enter** without using the arrow keys
keeps the language as typed, including an empty one.

In **Instant rendering** and **WYSIWYG**, editing a code block shows just the editable code.
Move to another paragraph to see the highlighted result. **Split view** keeps the preview open.

In a code block or the Markdown pane, **Tab** inserts a tab character with four-column stops.
At the start of a paragraph in Instant rendering or WYSIWYG, it inserts four en spaces
so Markdown keeps the text in a paragraph. Select several lines and press **Tab** to indent them
together. Press **Shift+Tab** to remove one level. In a table, these keys move between cells.

## Opening links

Click or tap a link label or a web address to open it in a new tab in the built-in browser.
Use **Back** to return to the same note. In Split view, follow links in the preview and edit
them in the Markdown pane. Addresses in code stay editable. Only HTTP and HTTPS links open.

## Highlighting text

Select text and click the **Highlight** pen in the formatting toolbar. Click it again to remove the
highlight. On phones the pen is next to **Bold**. You can also type `==text==` in Markdown, even
within a word or a table cell. In `asfsaf==as==f`, only the last `as` is highlighted. Inside code,
the equals signs stay literal.

## Tables

Click **Insert table** in the toolbar or press **Ctrl+T**. On a phone, open **More → Insert table**.
If your browser uses **Ctrl+T** to open a tab, use the toolbar or assign another shortcut in Notes.

The picker starts at three rows and three columns. The first row is the header. Click the bottom-right
cell of the size you want in the grid, or enter the row and column counts and press **Enter** or
**Insert**. The picker accepts up to 10,000 cells. Press **Esc** to cancel.

Select a cell to show the toolbar above the table. Press **Alt+F10** to reach it with the keyboard.
**Resize table** shows columns first, then rows including the header. Choose a size on the grid or
enter both numbers. If shrinking would delete content, review the warning before confirming.

**Align left**, **Center** and **Align right** apply to the entire column, including the header.
In the Markdown separator row, `:---`, `:--:` and `---:` represent these alignments. A column
without explicit alignment uses `----`. Longer entries extend the dashes to match the column.

Choose **More**, right-click or press and hold a cell to insert, move or delete rows and columns.
In Split view you can do this directly in the preview. **Ctrl+Enter** adds a row below the current one. **Alt+↑** and
**Alt+↓** move a row, and **Alt+←** and **Alt+→** move a column with its alignment. **Shift+F10**
opens the same menu from the keyboard.

**Copy table** copies that table as Markdown. **Format table Markdown** aligns the source columns.
To remove the entire table, choose **Delete table**. Use **Undo** to restore it.

## Markdown files

Use **Import Markdown** above the list or drop files anywhere on the Notes page, including over an
open editor. Choose UTF-8 `.md` or `.markdown` files, up to 16 MiB in total. Each file becomes a new
note, even if a title already exists. The first file opens automatically. An invalid selection leaves
the library unchanged. The filename without its extension becomes the title and is visible in the
account directory. The original files stay untouched.

Use **Export Markdown** in the editor to save the current text as a `.md` file. The title becomes a
safe filename and is not inserted into the text. Right-click a list entry or press and hold it to
import files or export that entry directly. A note without a local copy needs an available peer.
Each export adds an independent copy to **Downloads** on this device. Select **View** in the
confirmation to open it. Back returns to the note or list you were using. Editing a note or
exporting it again under the same name leaves earlier copies intact. Removing a download leaves
the original note intact.

Desktop and Web also hand the file to the browser for saving. Removing the managed copy leaves
files already saved outside the app in place. Android publishes the managed file in
**Downloads → Remote AI**. iOS opens the managed file for preview. On mobile, deleting a download
also removes its managed file.

## Where data lives

| Location | Stored data |
| --- | --- |
| Account directory | Account and note IDs, title, revision, opaque version key, modification time and deletion marker |
| Desktop or browser | Account-scoped replicas, drafts and pending updates in IndexedDB `remoteai-notes` |
| Native | The same records in the app's SQLite key-value store |
| Downloads | Exported Markdown and download history on this device, separate from note synchronization |
| Relay | Encrypted packets in transit, with no persistent body storage |

A signed-out desktop has a separate local library. A signed-in device can read a saved copy without
the directory service. A Web client still needs the application and editor assets available to load.
The Vditor runtime is bundled with its locales, syntax highlighting, diagrams and math fonts. The
sandbox disallows external image, script and network requests. Copy Markdown to take a separate backup.

Opening an uncached note requires another running client on the account with that revision. Its
Notes page can be closed. Fetching starts on the existing encrypted Relay channel and can switch to
a direct WebRTC connection. The receiver checks the transfer size and the salted version key before
replacing the local copy. The transfer limit is 16 MiB of UTF-8 Markdown. Oversized drafts stay local.
Clearing site storage, removing an app or losing a device with the sole copy can permanently lose text.

## Revision handling

- Local changes are persisted before a directory update. The server accepts only metadata on
  `GET /api/v1/notes` and `PUT /api/v1/notes/:id`. It never receives Markdown via those endpoints.
- A successful edit advances that note's revision. A lost acknowledgement can be retried. Device
  timestamps are for display and ordering only. Directory refreshes and writes are single-flight.
- When another device has a newer version, the editor identifies the older local copy. Fetch the
  newer version, or edit to keep a separate note. Conflicting drafts also survive remote deletion.
  A stale delete is canceled. Local browser writes check for concurrent changes from other tabs.
- A confirmed deletion clears the local copy when each device next synchronizes. A deletion marker
  prevents an older device from silently recreating the original ID.

## Rollout and verification

Apply [the directory migration](../apps/admin/sql/20261215-note-directory.sql), update the protected
Kong route and release the Go service with the account-scoped `note-connect` handler before enabling
cross-device use. See [the server contract](../apps/admin/docs/notes.md). On an older server the client
retains pending edits locally until synchronization succeeds.

Install the Desktop, Web and Native dependencies according to [development.md](development.md).
Use the repository's [bundled Chromium setup](browser-tests.md). Run the following from the parent root.

```powershell
npm run build:desktop
npm run build:web
Push-Location apps/desktop
$env:NOTES_PRODUCTION = '1'
npx playwright test --config scripts/playwright.notes.config.ts
Pop-Location
```

For mobile WebKit coverage, install the Playwright WebKit browser and set `NOTES_WEBKIT=1`.
This also exercises creating a note while offline, reloading, and publishing after reconnecting.

The optional Android test uses a dedicated physical test device. Build the fixture with
`apps/native/android/gradlew` from its Android directory using
`--init-script ../scripts/discovery-back-fixture.init.gradle :app:assembleRelease -PnotesTest`.
Install the isolated APK from `app/build-notes/outputs/apk/release` with an empty fixture cache.
Set `NOTES_ANDROID_SERIAL` for the Playwright run. The script checks the foreground package,
uses a temporary ADB reverse mapping on port 18427, tests system font scales 1.0 and 1.3 and
restores the original scale. It exports from the editor and the list, previews a managed copy,
imports it through the system document picker and checks download history after restarting.
It verifies the test app owns the file before removing it and checks that the notes remain.
It uses a local fixture account and no production service.

For the separate outline and writing checks, start with an empty copy of the same isolated test app.
Set `NOTES_READING_ANDROID_SERIAL` and run `notes-android.pw.ts`. The test transfers a short note and
a 36-section note from the local Web fixture, then checks navigation, statistics, find and writing modes
in both themes at font scales 1.0 and 1.3. It checks the exact text of a copied code block against
an isolated clipboard, repeats the checks offline and restores the original scale.
