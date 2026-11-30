import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { setGuiLanguage, uiText } from '../../../shared/localization/uiText';
import { ProviderWebsiteIcon } from '../../../shared/provider-market/ProviderWebsiteIcon';
import { WebsiteIcon } from '../../../shared/conversation/WebsiteIcon';
import { ComposerCatalogIcon } from '../../../shared/conversation/ComposerCatalogIcon';
import { MessageImage } from '../../../shared/conversation/MessageImage';
import { BrowserPreviewImage } from '../../../shared/file-preview/BrowserPreviewImage';
import { PreviewMarkdown } from '../../../shared/file-preview/workspace/PreviewMarkdown';
import { HostedImage } from '../../../shared/platform/useHostedImage';
import { prepareImageEdit } from '../../../shared/remote-chat/views/prepareImageEdit';
import { ConversationAttachment } from '../src/components/ProxySessionManager/ConversationAttachment';
import { OfficialPluginGrid } from '../src/pages/skillsMarket/OfficialPluginGrid';
import { SkillMarketGrid } from '../src/pages/skillsMarket/SkillMarketGrid';
import { SkillDetailModal } from '../src/pages/skillsMarket/SkillDetailModal';
import { CommunityThemeCard, MarketThemeCard } from '../src/pages/dreamSkin/ThemeCards';
import { translate } from '../src/i18n';
import type { DreamSkinCommunityTheme, DreamSkinMarketTheme, OfficialPluginItem, SkillMarketItem } from '../src/types';
import '../src/styles.css';

const params = new URLSearchParams(location.search);
const dark = params.has('dark');
document.documentElement.dataset.theme = dark ? 'dark' : 'light';
document.body.style.minWidth = '0';
document.body.style.overflow = 'auto';
setGuiLanguage('zh');
localStorage.setItem('codex-switch:global-font-size', params.get('font') || '14');
sessionStorage.setItem('codex-switch:hosted-web-api-key', 'image-fixture-key');
const plugin: OfficialPluginItem = { id: 'plugin', name: 'plugin', title: 'Client plugin', description: '',
  version: '1.0', category: '', developer: '', installed: true, enabled: true,
  iconUrl: 'https://images.example/plugin.png' };
const skill: SkillMarketItem = { id: 'skill', title: 'Client skill', description: '', version: '1.0', archiveSize: 1,
  archiveSha256: '', hasPreview: true, official: false, installCount: 0, createdAt: '', updatedAt: '',
  installed: true, enabled: true };
const marketTheme: DreamSkinMarketTheme = { id: 'theme', name: 'Client theme', version: '1.0', author: 'Remote AI',
  description: '', license: '', sourceUrl: 'https://github.com/example/theme', tags: [], theme: '', image: '', preview: '', themeSha256: '',
  imageSha256: '', previewUrl: 'https://images.example/theme.png', installed: true, updateAvailable: false };
const communityTheme: DreamSkinCommunityTheme = { ...marketTheme, id: 'community-version', applyCompatible: true,
  authorDisplayName: 'Remote AI', authorUserId: 'author', displayMeta: {}, downloadCount: 0,
  packageBytes: 1024, packageSha256: '', reviewedAt: '', submittedAt: '', slug: 'theme', themeId: 'theme' };
const noop = async () => {};
const t: Parameters<typeof ConversationAttachment>[0]['t'] = (key, values) => translate('zh', key, values);

function Fixture() {
  const [edited, setEdited] = useState(false);
  const [details, setDetails] = useState(false);
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [
    dark ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm,
  ] }}><main style={{ minHeight: '100vh', padding: 24, boxSizing: 'border-box',
    background: dark ? '#151515' : '#faf8f4', color: dark ? '#eee' : '#222', fontFamily: 'sans-serif' }}>
    <h2>Remote AI · Hosted images</h2>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 24 }}>
      <section data-testid="icons"><h3>Provider / conversation / plugin icons</h3>
        <ProviderWebsiteIcon url="https://provider.example" size={32} />
        <WebsiteIcon href="https://conversation.example/page" />
        <ComposerCatalogIcon urls={['https://images.example/catalog.png']} size={32} fallback="…" />
        <OfficialPluginGrid items={[plugin]} busyAction={null} onAction={noop} t={t} />
      </section>
      <section data-testid="conversation"><h3>Conversation and file preview</h3>
        <MessageImage src="https://images.example/conversation.png" alt="Hosted conversation" />
        <BrowserPreviewImage src="https://images.example/markdown.png" path="/project/readme.md"
          alt="Hosted Markdown" load={async () => { throw new Error('Unexpected local file load'); }} />
        <PreviewMarkdown text="![Workspace preview](https://images.example/workspace.png)"
          path="/project/readme.md" url="http://lan-images.test:1513/readme.md" />
      </section>
      <section data-testid="skill"><h3>Skill catalog</h3>
        <SkillMarketGrid items={[skill]} baseUrl="https://catalog.example" authenticated={false} brokenPreviews={new Set()}
          busyAction={null} onEdit={() => {}} onInstall={noop} onRemove={noop} onSetEnabled={noop}
          onOpen={() => setDetails(true)} onPreviewError={() => {}} t={t} />
      </section>
      <section data-testid="theme"><h3>Theme preview</h3>
        <MarketThemeCard theme={marketTheme} active busy={false} onInstall={() => {}} t={t} />
        <CommunityThemeCard theme={communityTheme} active busy={false} onInstall={() => {}} t={t} />
      </section>
      <section data-testid="proxy"><h3>Proxy attachment</h3>
        <ConversationAttachment attachment={{ id: 'attachment-1' }} index={0} t={t} />
      </section>
      <section><h3>Unavailable image and edit action</h3>
        <HostedImage src="https://images.example/active.svg" alt="blocked"
          fallback={<span data-testid="fallback">{uiText('client.workspaceActions.thisImageCannotBeDisplayedRightNow')}</span>} />
        <Button data-testid="edit" onClick={async () => {
          const result = await prepareImageEdit('https://images.example/edit.png'); setEdited(result.startsWith('data:image/'));
        }}>{uiText('client.composer.previewFile')}</Button>
        <output data-testid="edited">{String(edited)}</output>
      </section>
    </div>
    {details && <SkillDetailModal skill={skill} busyAction={null} isPublisher={false}
      preview="https://images.example/skill-detail.png" previewBroken={false} onClose={() => setDetails(false)}
      onEdit={() => {}} onInstall={noop} onRemove={noop} onSetEnabled={noop} onPreviewError={() => {}} t={t} />}
  </main></ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
