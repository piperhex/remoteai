function moveFocus(event: KeyboardEvent) {
  const button = event.composedPath()[0];
  if (!(button instanceof HTMLButtonElement)) return;
  const tab = button.classList.contains('pptxv-inspector-tab');
  if (!tab && !button.dataset.mobileAction) return;
  const buttons = Array.from(button.parentElement!.querySelectorAll<HTMLButtonElement>('button:enabled:not([hidden])'));
  const index = buttons.indexOf(button);
  const last = buttons.length - 1;
  const keys: Record<string, number> = {
    Home: 0, End: last, ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1,
  };
  const next = buttons[keys[event.key]];
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  if (tab) next.click();
}

// A submenu replaces its triggering tile. Keep the keyboard and scroll position with that tile on return.
function bindPicker(body: HTMLElement, bar: HTMLElement) {
  let origin: string | undefined;
  let offset = 0;
  // The ribbon's comment command would open the desktop side pane beside an already narrow slide.
  body.addEventListener('insert-request', event => {
    const { kind, value } = (event as CustomEvent<{ kind: string; value: string }>).detail;
    if (kind !== 'command' || value !== 'comment') return;
    const comments = bar.shadowRoot?.querySelector<HTMLButtonElement>('[data-mobile-action=comments]:enabled');
    if (!comments) return;
    event.stopPropagation();
    comments.click();
    body.querySelector<HTMLTextAreaElement>('.pptxv-mobile-comment-add textarea')?.focus();
  }, true);
  body.addEventListener('click', event => {
    const element = event.composedPath()[0];
    if (!(element instanceof Element)) return;
    const button = element.closest('button');
    if (!button) return;
    if (button.matches('[role=tab]')) body.scrollTop = 0;
    const picker = body.querySelector('pptx-ui-mobile-insert')?.shadowRoot;
    if (!picker) return;
    const back = picker.querySelector<HTMLButtonElement>('.back');
    if (button.classList.contains('tile') && back) {
      origin = button.dataset.insertControl;
      body.scrollTop = 0;
      if (!event.detail) back.focus();
    } else if (button.classList.contains('back') && origin) {
      body.scrollTop = offset;
      if (!event.detail) picker.querySelector<HTMLButtonElement>('[data-insert-control="' + origin + '"]')?.focus();
    }
  });
  body.addEventListener('click', () => {
    if (body.querySelector('pptx-ui-mobile-insert')?.shadowRoot?.querySelector('.grid')) offset = body.scrollTop;
  }, true);
}

type Controls = {
  actions: HTMLElement;
  bar: HTMLElement;
  body: HTMLElement;
  dialog: HTMLElement;
  notes: HTMLElement;
  close: HTMLButtonElement;
};

export function bindNavigation({ actions, notes, bar, body, dialog, close }: Controls) {
  bindPicker(body, bar);
  bar.addEventListener('click', event => {
    if (event.detail) return;
    if (!dialog.hidden) close.focus();
    else if (notes.dataset.collapsed === 'false') {
      notes.querySelector<HTMLButtonElement>('.pptxv-notes-header')?.focus();
    }
  });
  close.addEventListener('click', event => {
    if (!event.detail) bar.shadowRoot?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
  }, true);
  const navigate = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'Escape') return moveFocus(event);
    if (!bar.offsetHeight) return;
    const active = bar.shadowRoot?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    if (!active) return;
    event.preventDefault();
    event.stopPropagation();
    const back = body.querySelector('pptx-ui-mobile-insert')?.shadowRoot?.querySelector<HTMLButtonElement>('.back');
    if (!dialog.hidden && back) return back.click();
    active.click();
    active.focus();
  };
  // Handle keys after nested menus and popovers, before the viewer's canvas shortcuts.
  actions.addEventListener('keydown', navigate);
  notes.addEventListener('keydown', navigate);
}
