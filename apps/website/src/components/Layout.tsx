import type { ReactNode } from 'react';
import { useT } from '@remoteai/i18n/react';
import { Button } from 'antd';
import { ArrowUpRight, Github, Menu } from 'lucide-react';
import { copy } from '@remoteai/i18n/website-content/copy';
import { tour } from '@remoteai/i18n/website-content/tour';
import { resourcesCopy } from '@remoteai/i18n/website-content/resources-copy';
import type { Language } from '@remoteai/i18n/website-content/types';
import { asset, href, LINKS } from '../lib/site';
import { ui } from '@remoteai/i18n/website-content/ui-text';
import { ThemeToggle } from './ThemeToggle';
import { LanguageMenu, useHeaderMenu } from './LanguageMenu';

interface LayoutProps {
  language: Language;
  path: string;
  children: ReactNode;
}

function Navigation({ language, path }: Omit<LayoutProps, 'children'>) {
  const t = copy(language);
  const translate = useT();
  return (
    <>
      <a href={href(language, 'features/')} aria-current={path.startsWith('features/') ? 'page' : undefined}>
        {translate('website.navigation.features')}
      </a>
      <a href={href(language, 'demo/')} aria-current={path === 'demo/' ? 'page' : undefined}>
        {tour(language).nav}
      </a>
      <a href={href(language, 'guide/')} aria-current={path.startsWith('guide/') ? 'page' : undefined}>
        {t.nav.guide}
      </a>
      <a href={href(language, 'resources/')} aria-current={path === 'resources/' ? 'page' : undefined}>
        {resourcesCopy(language).title}
      </a>
      <a href={LINKS.web}>
        {ui(language, 'webShort')} <ArrowUpRight size={13} aria-hidden="true" />
      </a>
    </>
  );
}

function Header({ language, path }: Omit<LayoutProps, 'children'>) {
  const t = copy(language);
  const menu = useHeaderMenu();
  return (
    <header className="site-header">
      <div className="shell header-inner">
        <a className="brand" href={href(language)} aria-label="Remote AI">
          <img src={asset('logo.png')} width="36" height="36" alt="" />
          <span>
            Remote<span className="brand-ai"> AI</span>
          </span>
        </a>
        <nav className="desktop-nav" aria-label={ui(language, 'mainNavigation')}>
          <Navigation language={language} path={path} />
        </nav>
        <div className="header-actions">
          <a className="header-github" href={LINKS.repository} aria-label="GitHub">
            <Github size={19} aria-hidden="true" />
          </a>
          <ThemeToggle language={language} />
          <LanguageMenu language={language} path={path} />
          <Button className="header-download" type="primary" href={href(language, 'download/')}>
            {t.nav.download}
            <ArrowUpRight size={15} aria-hidden="true" />
          </Button>
          <details className="mobile-menu" ref={menu}>
            <summary aria-label={t.nav.menu}>
              <Menu size={22} aria-hidden="true" />
            </summary>
            <nav aria-label={ui(language, 'mobileNavigation')}>
              <Navigation language={language} path={path} />
              <a href={href(language, 'download/')}>{t.nav.download}</a>
              <a href={LINKS.repository}>GitHub <ArrowUpRight size={13} aria-hidden="true" /></a>
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

function Footer({ language }: { language: Language }) {
  const t = copy(language);
  return (
    <footer className="site-footer">
      <div className="shell">
        <div className="footer-main">
          <div>
            <a className="brand" href={href(language)}>
              <img src={asset('logo.png')} width="36" height="36" alt="" />
              Remote AI
            </a>
            <p>{t.footer.description}</p>
            <span className="open-source-mark">
              <span /> Apache-2.0
            </span>
          </div>
          <div className="footer-column">
            <h2>{t.footer.product}</h2>
            <a href={href(language, 'features/')}>{t.nav.features}</a>
            <a href={href(language, 'demo/')}>{tour(language).nav}</a>
            <a href={href(language, 'download/')}>{t.nav.download}</a>
            <a href={LINKS.web}>{t.common.web}</a>
          </div>
          <div className="footer-column">
            <h2>{t.footer.resources}</h2>
            <a href={href(language, 'guide/')}>{t.nav.guide}</a>
            <a href={href(language, 'resources/')}>{resourcesCopy(language).title}</a>
            <a href={LINKS.releases}>{t.footer.releases}</a>
            <a href={href(language, 'index.md')}>{t.footer.text}</a>
          </div>
          <div className="footer-column">
            <h2>{t.footer.community}</h2>
            <a href={LINKS.repository}>
              <Github size={15} aria-hidden="true" /> GitHub
            </a>
            <a href={LINKS.issues}>{t.footer.issues}</a>
            <a href={LINKS.license}>{t.footer.license}</a>
          </div>
        </div>
        <div className="footer-bottom">
          <span>Remote AI · Apache-2.0</span>
          <span>{t.footer.disclaimer}</span>
          <span>{t.footer.communityText}</span>
        </div>
      </div>
    </footer>
  );
}

export function Layout({ language, path, children }: LayoutProps) {
  return (
    <>
      <a className="skip-link" href="#main">
        {copy(language).common.skip}
      </a>
      <Header language={language} path={path} />
      <main id="main">{children}</main>
      <Footer language={language} />
    </>
  );
}
