import { createRoot, hydrateRoot } from 'react-dom/client';
import { App, type Route } from './App';
import { isLanguage, languageTags, readRoute } from './lib/site';
import './styles/theme.css';
import './styles/base.css';
import './styles/base-responsive.css';
import './styles/home.css';
import './styles/home-responsive.css';
import './styles/pages.css';
import './styles/download.css';
import './styles/pages-responsive.css';
import './styles/illustrations.css';
import './styles/showcase.css';
import './styles/tour.css';
import './styles/screenshots.css';
import './styles/resources.css';
import './styles/guide-navigation.less';
import './styles/guide.css';

const container = document.getElementById('root');
if (!container) throw new Error('Website root is missing.');
const language = container.dataset.language;
// Pages serves the same 404 HTML for unknown URLs, including English-looking paths.
const route: Route =
  isLanguage(language) && container.dataset.path !== undefined
    ? { language, path: container.dataset.path }
    : readRoute(window.location.pathname);
// The dev server uses the template; production always hydrates exported HTML.
document.documentElement.lang = languageTags[route.language];
async function mount(root: HTMLElement) {
  // Only guide pages need the full illustrated manual and its search index.
  const Guide = route.path.startsWith('guide/') ? (await import('./pages/Guide')).Guide : undefined;
  const content = <App {...route} Guide={Guide} />;
  if (root.querySelector('main')) hydrateRoot(root, content);
  else createRoot(root).render(content);
}

void mount(container);
