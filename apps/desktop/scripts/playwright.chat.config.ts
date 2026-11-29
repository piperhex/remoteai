import { defineConfig } from '@playwright/test';
import base from './playwright.base';
import { specializedPatterns } from './playwright.suites';

export default defineConfig({ ...base, testIgnore: specializedPatterns });
