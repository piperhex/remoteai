import { localClaudeAccounts as local, type ClaudeAccountTransport } from '../../../../shared/accounts/claudeAccounts';
import { watchLocalGuiTool } from './guiToolUpdates';

export const localClaudeAccounts: ClaudeAccountTransport = { ...local, watch: watchLocalGuiTool };
