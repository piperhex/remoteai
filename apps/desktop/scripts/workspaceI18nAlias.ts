import { createRequire } from 'node:module';
import { normalizePath } from 'vite';

// Resolve from the package itself so Node applies its exports without traversing npm's junction.
const languagePackage = createRequire(new URL('../../../packages/i18n/package.json', import.meta.url));
export const workspaceI18nAlias = {
  find: '@remoteai/i18n',
  replacement: '@remoteai/i18n',
  customResolver: (specifier: string) => normalizePath(languagePackage.resolve(specifier)),
};
