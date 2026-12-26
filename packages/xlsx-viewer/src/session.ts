import { createWorkbook, loadXlsx, saveXlsx, type XlsxEditorElement } from '@christophervr/xlsx-react-viewer';
import type { EditorCommand, EditorEvent, WorkbookInput } from '../../../shared/workbooks/protocol';
import { restoreMultilineHeights } from './rowHeights';

/** Serializes a single mounted model. An older write can never acknowledge a newer edit. */
export class WorkbookSession {
  private revision = 0;
  private saved = 0;
  private timer?: number;
  private writing?: Promise<Uint8Array>;
  private writingRevision = 0;
  private active = true;
  private preview = false;
  private editingObserver?: MutationObserver;

  constructor(
    readonly editor: XlsxEditorElement,
    readonly key: string,
    private readonly send: (event: EditorEvent) => void,
  ) {}

  async open(input: WorkbookInput) {
    this.preview = !!input.preview;
    const book = input.bytes ? await loadXlsx(input.bytes) : createWorkbook();
    if (!this.active) return;
    if (!book.sheets.length || book.vba || (input.bytes && book.format !== 'xlsx')) throw new Error('invalid');
    if (input.bytes) restoreMultilineHeights(book);
    if (input.sheet !== undefined && book.sheets[input.sheet]?.state === 'visible') book.activeSheet = input.sheet;
    this.editor.fileName = input.name;
    this.editor.workbook = book;
    this.editor.calculateNow();
    this.send({ type: 'opened', key: this.key, sheet: this.editor.activeSheet });
    if (this.preview) return;
    this.editor.addEventListener('workbook-change', this.changed);
    // Browsing a project file must never trigger a write to disk.
    if (!input.project) this.editor.addEventListener('sheet-change', this.changed);
    this.editor.shadowRoot?.addEventListener('input', this.input);
    const bar = this.editor.shadowRoot?.querySelector('.xfb');
    if (bar) {
      // Both editing surfaces share the formula bar. Cancel and Escape leave the model untouched.
      this.editingObserver = new MutationObserver(() => {
        if (!bar.classList.contains('xfb-editing')) this.draft(false);
      });
      this.editingObserver.observe(bar, { attributes: true, attributeFilter: ['class'] });
    }
    if (!input.bytes) this.changed();
  }

  private editing = false;
  private draft(editing: boolean) {
    if (this.editing === editing) return;
    this.editing = editing;
    this.send({ type: 'draft', key: this.key, editing });
  }
  private input = (event: Event) => {
    if (event.target instanceof Element && event.target.matches('.xg-field-input')) this.draft(true);
  };

  changed = () => {
    if (!this.active) return;
    this.draft(false);
    this.revision++;
    this.send({ type: 'dirty', key: this.key });
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.snapshot(), 180);
  };

  private async bytes(revision: number) {
    if (this.writing && this.writingRevision !== revision) await this.writing.catch(() => undefined);
    if (this.writing && this.writingRevision === revision) return this.writing;
    const book = this.editor.workbook;
    if (!book || !this.active) throw new Error('closed');
    this.writingRevision = revision;
    const current = saveXlsx(book);
    this.writing = current;
    try {
      return await current;
    } finally {
      if (current === this.writing) this.writing = undefined;
    }
  }

  private async snapshot(request?: number) {
    const key = this.key;
    const revision = this.revision;
    const sheet = this.editor.activeSheet;
    try {
      // A background save must not commit another cell the user is still typing in.
      const bytes = revision > this.saved ? await this.bytes(revision) : undefined;
      if (!this.active) return;
      if (revision !== this.revision) {
        if (request !== undefined) await this.snapshot(request);
        return;
      }
      this.send({ type: 'snapshot', key, revision, request, sheet, bytes });
    } catch {
      if (this.active) this.send({ type: 'failed', key, request, reason: 'saveFailed' });
    }
  }

  receive(message: Exclude<EditorCommand, WorkbookInput | { type: 'settings' | 'close' }>) {
    if (this.preview || message.key !== this.key) return;
    if (message.type === 'rename') this.editor.fileName = message.name;
    if (message.type === 'saved') {
      this.saved = Math.max(this.saved, message.revision);
      if (this.saved === this.revision) this.editor.markClean();
    }
    if (message.type !== 'flush') return;
    if (!this.editor.commitEdit()) {
      return this.send({ type: 'failed', key: this.key, request: message.request, reason: 'blocked' });
    }
    this.draft(false);
    window.clearTimeout(this.timer);
    void this.snapshot(message.request);
  }

  destroy() {
    this.active = false;
    this.editingObserver?.disconnect();
    window.clearTimeout(this.timer);
    this.editor.removeEventListener('workbook-change', this.changed);
    this.editor.removeEventListener('sheet-change', this.changed);
    this.editor.shadowRoot?.removeEventListener('input', this.input);
  }
}
