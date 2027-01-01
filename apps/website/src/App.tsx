import { ConfigProvider } from 'antd';
import { useMemo } from 'react';
import { applications, createI18n } from '@remoteai/i18n';
import { I18nProvider } from '@remoteai/i18n/react';
import { resources } from '@remoteai/i18n/website';
import { findFeature } from '@remoteai/i18n/website-content/features';
import type { Language } from '@remoteai/i18n/website-content/types';
import { Layout } from './components/Layout';
import { ProductTour } from './components/ProductTour';
import { ClosingCta } from './components/Shared';
import { Home } from './pages/Home';
import { Features } from './pages/Features';
import { FeatureDetail } from './pages/FeatureDetail';
import { Download } from './pages/Download';
import { guideChapter } from './lib/guide';
import { Resources } from './pages/Resources';
import { href } from './lib/site';
import { ui } from '@remoteai/i18n/website-content/ui-text';

export interface Route {
  language: Language;
  path: string;
}

type AppProps = Route & { Guide?: typeof import('./pages/Guide').Guide };

function Page({ language, path, Guide }: AppProps) {
  if (!path) return <Home language={language} />;
  if (path === 'demo/') return <><ProductTour language={language} standalone /><ClosingCta language={language} /></>;
  if (path === 'features/') return <Features language={language} />;
  if (path === 'download/') return <Download language={language} />;
  const chapter = guideChapter(path);
  if (Guide && (path === 'guide/' || chapter)) return <Guide language={language} chapter={chapter} />;
  if (path === 'resources/') return <Resources language={language} />;
  const feature = findFeature(path.replace(/^features\//, '').replace(/\/$/, ''));
  if (path.startsWith('features/') && feature) return <FeatureDetail feature={feature} language={language} />;
  return (
    <section className="shell not-found">
      <p className="eyebrow">404 / REMOTE AI</p>
      <h1>{ui(language, 'notFoundTitle')}</h1>
      <a className="text-link" href={href(language)}>
        {ui(language, 'returnHome')} ↗
      </a>
    </section>
  );
}

export function App({ language, path, Guide }: AppProps) {
  const instance = useMemo(() => createI18n({
    locale: language, enabledLanguages: applications.website, resources,
  }), [language]);
  return (
    <I18nProvider instance={instance}>
      <ConfigProvider
        theme={{
          token: {
            colorPrimary: '#126754',
            colorText: '#19191e',
            colorBgContainer: '#fff',
            borderRadius: 8,
            fontFamily: 'Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
            controlHeight: 40,
            controlHeightLG: 50,
            fontSize: 14,
          },
          components: { Button: { primaryShadow: 'none', fontWeight: 600 } },
        }}
      >
        <Layout language={language} path={path}>
          <Page language={language} path={path} Guide={Guide} />
        </Layout>
      </ConfigProvider>
    </I18nProvider>
  );
}
