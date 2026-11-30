import { CliInstallLink } from '../../../shared/cli-gui/CliInstallLink';
import { BrowserMarkdown } from '../../../shared/file-preview/BrowserMarkdown';
import { ChatFileLink } from '../../../shared/remote-chat/views/ChatFileLink';
import { Installer } from '../../../shared/conversation/Installer';
import { TokenCostLongContextSettings } from '../src/components/TokenCostLongContextSettings';
import { translate } from '../src/i18n';

export function ExternalLinksFixture({ mode }: { mode: string }) {
  return <main style={{ boxSizing: 'border-box', width: '100%', maxWidth: 760, margin: '24px auto', padding: 24 }}>
    <p>Remote AI · {mode} · HTTP</p>
    <CliInstallLink engine="claude" officialOnly />
    <BrowserMarkdown text="[项目文档](https://example.invalid/docs)" path="README.md"
      load={async () => { throw new Error('No file requested'); }} openFile={() => {}} />
    <ChatFileLink href="https://example.invalid/chat">对话参考链接</ChatFileLink>
    <Installer compact installer={{ version: null, release: null, checking: false, installing: false,
      progress: null, checked: true, check: async () => {}, install: async () => {} }} />
    <TokenCostLongContextSettings t={(key, values) => translate('zh', key, values)} />
  </main>;
}
