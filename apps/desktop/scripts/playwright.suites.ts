import type { PlaywrightTestConfig } from '@playwright/test';
import activityGroupsSuite from './playwright.activity-groups.config';
import agentDraftsSuite from './playwright.agent-drafts.config';
import androidDisplaySuite from './playwright.android-display.config';
import antigravitySuite from './playwright.antigravity.config';
import boardsSuite from './playwright.boards.config';
import browserAnnotationSuite from './playwright.browser-annotation.config';
import browserBookmarksSuite from './playwright.browser-bookmarks.config';
import browserCaptureSuite from './playwright.browser-capture.config';
import browserExtensionsSuite from './playwright.browser-extensions.config';
import browserHomeSuite from './playwright.browser-home.config';
import browserMainSuite from './playwright.browser-main.config';
import browserPageMenuSuite from './playwright.browser-page-menu.config';
import browserSettingsSuite from './playwright.browser-settings.config';
import browserSuggestionsSuite from './playwright.browser-suggestions.config';
import browserTabSortingSuite from './playwright.browser-tab-sorting.config';
import changesSelectionSuite from './playwright.changes-selection.config';
import chatSurfaceThemeSuite from './playwright.chat-surface-theme.config';
import cliGuiSuite from './playwright.cli-gui.config';
import clipboardHttpSuite from './playwright.clipboard-http.config';
import clipboardRegressionSuite from './playwright.clipboard-regression.config';
import clipboardTextSuite from './playwright.clipboard-text.config';
import codexStatusSuite from './playwright.codex-status.config';
import commandDetailsNavigationSuite from './playwright.command-details-navigation.config';
import computerUseAdminSuite from './playwright.computer-use-admin.config';
import conversationSyncSuite from './playwright.conversation-sync.config';
import deferredToolDetailsSuite from './playwright.deferred-tool-details.config';
import desktopOpenSuite from './playwright.desktop-open.config';
import diffCacheSuite from './playwright.diff-cache.config';
import directorySuite from './playwright.directory.config';
import downloadsSuite from './playwright.downloads.config';
import filePreviewSuite from './playwright.file-preview.config';
import fontSizeSuite from './playwright.font-size.config';
import gitLoadingSuite from './playwright.git-loading.config';
import gitUpdateSuite from './playwright.git-update.config';
import helpSuite from './playwright.help.config';
import hostedNotificationsSuite from './playwright.hosted-notifications.config';
import hostedImagesSuite from './playwright.hosted-images.config';
import hostedTerminalSuite from './playwright.hosted-terminal.config';
import imageAiSuite from './playwright.image-ai.config';
import imageAnnotationSuite from './playwright.image-annotation.config';
import imageBrowserLayerSuite from './playwright.image-browser-layer.config';
import imagePlaceholderSuite from './playwright.image-placeholder.config';
import jsonPreviewSuite from './playwright.json-preview.config';
import languageSuite from './playwright.language.config';
import librarySuite from './playwright.library.config';
import loungeAttachmentsSuite from './playwright.lounge-attachments.config';
import loungeCompatSuite from './playwright.lounge-compat.config';
import loungeHistoryRemovalSuite from './playwright.lounge-history-removal.config';
import loungeReceiptsSuite from './playwright.lounge-receipts.config';
import loungeSuite from './playwright.lounge.config';
import macPermissionsSuite from './playwright.mac-permissions.config';
import mailboxSuite from './playwright.mailbox.config';
import mermaidSuite from './playwright.mermaid.config';
import mindMapSuite from './playwright.mind-map.config';
import notesSuite from './playwright.notes.config';
import officialAccountsSuite from './playwright.official-accounts.config';
import pdfContinuousSuite from './playwright.pdf-continuous.config';
import pdfPolicySuite from './playwright.pdf-policy.config';
import pdfPreviewSuite from './playwright.pdf-preview.config';
import pdfRegressionsSuite from './playwright.pdf-regressions.config';
import pdfRoutingSuite from './playwright.pdf-routing.config';
import pdfTouchSuite from './playwright.pdf-touch.config';
import projectEditorSuite from './playwright.project-editor.config';
import projectExplorerSuite from './playwright.project-explorer.config';
import providerMarketAdminSuite from './playwright.provider-market-admin.config';
import providerMarketSuite from './playwright.provider-market.config';
import questionDialogSuite from './playwright.question-dialog.config';
import quotaWindowSyncSuite from './playwright.quota-window-sync.config';
import requestErrorTimelineSuite from './playwright.request-error-timeline.config';
import resourceNavigationSuite from './playwright.resource-navigation.config';
import runningConversationsSuite from './playwright.running-conversations.config';
import shortcutsSuite from './playwright.shortcuts.config';
import sshMentionsSuite from './playwright.ssh-mentions.config';
import storageCleanupSuite from './playwright.storage-cleanup.config';
import streamRenderingSuite from './playwright.stream-rendering.config';
import taskRecoverySuite from './playwright.task-recovery.config';
import terminalPathsSuite from './playwright.terminal-paths.config';
import terminalTabsSuite from './playwright.terminal-tabs.config';
import terminalSuite from './playwright.terminal.config';
import themeGallerySuite from './playwright.theme-gallery.config';
import threadActivitySuite from './playwright.thread-activity.config';
import toolWindowsSuite from './playwright.tool-windows.config';
import totpSuite from './playwright.totp.config';
import unifiedAccountsSuite from './playwright.unified-accounts.config';
import updateSharingSuite from './playwright.update-sharing.config';
import webhooksSuite from './playwright.webhooks.config';
import websiteIconsSuite from './playwright.website-icons.config';
import websiteLinksSuite from './playwright.website-links.config';
import websiteTabsSuite from './playwright.website-tabs.config';
import workbookSuite from './playwright.workbook.config';
import workbooksSuite from './playwright.workbooks.config';
import workspaceSidebarSuite from './playwright.workspace-sidebar.config';

// Register new specialized configurations here; the suite audit checks this list.
export const specializedSuites: Record<string, PlaywrightTestConfig> = {
  'playwright.browser-page-menu.config.ts': browserPageMenuSuite,
  'playwright.activity-groups.config.ts': activityGroupsSuite,
  'playwright.agent-drafts.config.ts': agentDraftsSuite,
  'playwright.android-display.config.ts': androidDisplaySuite,
  'playwright.antigravity.config.ts': antigravitySuite,
  'playwright.boards.config.ts': boardsSuite,
  'playwright.browser-annotation.config.ts': browserAnnotationSuite,
  'playwright.browser-bookmarks.config.ts': browserBookmarksSuite,
  'playwright.browser-tab-sorting.config.ts': browserTabSortingSuite,
  'playwright.browser-capture.config.ts': browserCaptureSuite,
  'playwright.browser-extensions.config.ts': browserExtensionsSuite,
  'playwright.browser-home.config.ts': browserHomeSuite,
  'playwright.browser-main.config.ts': browserMainSuite,
  'playwright.browser-settings.config.ts': browserSettingsSuite,
  'playwright.browser-suggestions.config.ts': browserSuggestionsSuite,
  'playwright.changes-selection.config.ts': changesSelectionSuite,
  'playwright.chat-surface-theme.config.ts': chatSurfaceThemeSuite,
  'playwright.cli-gui.config.ts': cliGuiSuite,
  'playwright.clipboard-http.config.ts': clipboardHttpSuite,
  'playwright.clipboard-regression.config.ts': clipboardRegressionSuite,
  'playwright.clipboard-text.config.ts': clipboardTextSuite,
  'playwright.codex-status.config.ts': codexStatusSuite,
  'playwright.command-details-navigation.config.ts': commandDetailsNavigationSuite,
  'playwright.computer-use-admin.config.ts': computerUseAdminSuite,
  'playwright.conversation-sync.config.ts': conversationSyncSuite,
  'playwright.deferred-tool-details.config.ts': deferredToolDetailsSuite,
  'playwright.desktop-open.config.ts': desktopOpenSuite,
  'playwright.diff-cache.config.ts': diffCacheSuite,
  'playwright.directory.config.ts': directorySuite,
  'playwright.downloads.config.ts': downloadsSuite,
  'playwright.file-preview.config.ts': filePreviewSuite,
  'playwright.font-size.config.ts': fontSizeSuite,
  'playwright.git-loading.config.ts': gitLoadingSuite,
  'playwright.git-update.config.ts': gitUpdateSuite,
  'playwright.help.config.ts': helpSuite,
  'playwright.hosted-notifications.config.ts': hostedNotificationsSuite,
  'playwright.hosted-images.config.ts': hostedImagesSuite,
  'playwright.hosted-terminal.config.ts': hostedTerminalSuite,
  'playwright.image-ai.config.ts': imageAiSuite,
  'playwright.image-annotation.config.ts': imageAnnotationSuite,
  'playwright.image-browser-layer.config.ts': imageBrowserLayerSuite,
  'playwright.image-placeholder.config.ts': imagePlaceholderSuite,
  'playwright.json-preview.config.ts': jsonPreviewSuite,
  'playwright.language.config.ts': languageSuite,
  'playwright.library.config.ts': librarySuite,
  'playwright.lounge-attachments.config.ts': loungeAttachmentsSuite,
  'playwright.lounge-compat.config.ts': loungeCompatSuite,
  'playwright.lounge-history-removal.config.ts': loungeHistoryRemovalSuite,
  'playwright.lounge-receipts.config.ts': loungeReceiptsSuite,
  'playwright.lounge.config.ts': loungeSuite,
  'playwright.mac-permissions.config.ts': macPermissionsSuite,
  'playwright.mailbox.config.ts': mailboxSuite,
  'playwright.mermaid.config.ts': mermaidSuite,
  'playwright.mind-map.config.ts': mindMapSuite,
  'playwright.notes.config.ts': notesSuite,
  'playwright.official-accounts.config.ts': officialAccountsSuite,
  'playwright.pdf-continuous.config.ts': pdfContinuousSuite,
  'playwright.pdf-policy.config.ts': pdfPolicySuite,
  'playwright.pdf-preview.config.ts': pdfPreviewSuite,
  'playwright.pdf-regressions.config.ts': pdfRegressionsSuite,
  'playwright.pdf-routing.config.ts': pdfRoutingSuite,
  'playwright.pdf-touch.config.ts': pdfTouchSuite,
  'playwright.project-editor.config.ts': projectEditorSuite,
  'playwright.project-explorer.config.ts': projectExplorerSuite,
  'playwright.provider-market-admin.config.ts': providerMarketAdminSuite,
  'playwright.provider-market.config.ts': providerMarketSuite,
  'playwright.question-dialog.config.ts': questionDialogSuite,
  'playwright.quota-window-sync.config.ts': quotaWindowSyncSuite,
  'playwright.request-error-timeline.config.ts': requestErrorTimelineSuite,
  'playwright.resource-navigation.config.ts': resourceNavigationSuite,
  'playwright.running-conversations.config.ts': runningConversationsSuite,
  'playwright.shortcuts.config.ts': shortcutsSuite,
  'playwright.ssh-mentions.config.ts': sshMentionsSuite,
  'playwright.storage-cleanup.config.ts': storageCleanupSuite,
  'playwright.stream-rendering.config.ts': streamRenderingSuite,
  'playwright.task-recovery.config.ts': taskRecoverySuite,
  'playwright.terminal-paths.config.ts': terminalPathsSuite,
  'playwright.terminal-tabs.config.ts': terminalTabsSuite,
  'playwright.terminal.config.ts': terminalSuite,
  'playwright.theme-gallery.config.ts': themeGallerySuite,
  'playwright.thread-activity.config.ts': threadActivitySuite,
  'playwright.tool-windows.config.ts': toolWindowsSuite,
  'playwright.totp.config.ts': totpSuite,
  'playwright.unified-accounts.config.ts': unifiedAccountsSuite,
  'playwright.update-sharing.config.ts': updateSharingSuite,
  'playwright.webhooks.config.ts': webhooksSuite,
  'playwright.website-icons.config.ts': websiteIconsSuite,
  'playwright.website-links.config.ts': websiteLinksSuite,
  'playwright.website-tabs.config.ts': websiteTabsSuite,
  'playwright.workbook.config.ts': workbookSuite,
  'playwright.workbooks.config.ts': workbooksSuite,
  'playwright.workspace-sidebar.config.ts': workspaceSidebarSuite,
};

export const specializedPatterns = Object.values(specializedSuites)
  // Filtered suites own only part of a file; keep its remaining scenarios in chat.
  .filter(config => config.testDir === '../e2e' && !config.grep && !config.grepInvert)
  .flatMap(config => config.testMatch ? [config.testMatch].flat() : []);
