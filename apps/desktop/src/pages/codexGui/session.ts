import { GuiController } from './controller';
import { guiComposer } from './composerBridge';
import { guiSidebar } from './sidebarBridge';
import { hasLocalBackend, invoke } from '../../api/backend';
import type { GuiAccountSelection } from '../../../../../shared/remote-chat/guiAccounts';
import { modelSettingsApi } from './modelSettingsApi';
import { queueStorage, watchQueueJournal } from './queueStorage';
import { watchModelCatalog } from './modelCatalogRefresh';
import { readGuiProviderModels } from './providerModelSource';
import { isClaudeAccountId } from '../../../../../shared/accounts/claudeAccounts';
import type { GuiEngine } from '../../../../../shared/cli-gui/types';

let controller: GuiController | undefined;
let owners = 0;
let detach: (() => void) | undefined;

/** The workspace and remote host share one queue, including before the GUI is first opened. */
export function getGuiController() { return controller ??= new GuiController(hasLocalBackend ? queueStorage : undefined); }

export function switchGuiAccount(selection: GuiAccountSelection, engine?: GuiEngine) {
  if (selection.kind === 'account' && isClaudeAccountId(selection.id)) {
    return invoke('claude_account_request', { request: { action: 'activate', id: selection.id } })
      .then(() => selection);
  }
  return getGuiController().modelCatalog.switchSource(async () => {
    const saved = await invoke<GuiAccountSelection & { revision?: number }>('codex_gui_switch_account', { selection });
    // Clear the native override only after the requested proxy route was accepted.
    if (engine === 'claude') await invoke('claude_account_request', { request: { action: 'deactivate' } });
    return saved;
  });
}

export function retainGuiSession() {
  const current = getGuiController();
  if (owners++ === 0) {
    current.activate();
    if (hasLocalBackend) current.modelCatalog.setProviderSource(readGuiProviderModels);
    const models = hasLocalBackend ? current.modelSettings.start(modelSettingsApi) : undefined;
    const queue = hasLocalBackend ? watchQueueJournal(current.queueJournal, current.report) : undefined;
    const catalog = hasLocalBackend ? watchModelCatalog(current.modelCatalog, current.report) : undefined;
    const composer = guiComposer.attach(current);
    const sidebar = guiSidebar.attach(current);
    detach = () => { models?.(); queue?.(); catalog?.(); composer(); sidebar(); current.dispose(); };
  }
  return () => { if (--owners === 0) { detach?.(); detach = undefined; } };
}
