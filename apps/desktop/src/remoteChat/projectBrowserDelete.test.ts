import { afterEach, expect, it } from 'vitest';
import { setInterfaceLanguage } from '../../../../shared/localization/interfaceLanguage';
import { displayText } from '../../../../shared/localization/messages';
import { remoteErrorText } from '../../../../shared/localization/errors';
import { deleteFeedback } from '../../../../shared/project-browser/deleteFeedback';

const code = 'client.projectBrowser.unableToCompleteTheActionCheckThatTheFileExists';
const failure = (reason: string, removed: unknown) => JSON.stringify({ code, params: { reason, removed } });
afterEach(() => setInterfaceLanguage('zh'));

it.each(['zh', 'en', 'ja', 'ru'] as const)('renders compatible %s delete errors with accurate counts', language => {
  setInterfaceLanguage(language);
  for (const [reason, key, removed] of [
    ['locked', 'client.projectBrowser.deleteLocked', 0],
    ['denied', 'client.projectBrowser.deleteDenied', 0],
    ['partial', 'client.projectBrowser.deletePartial', 3],
  ] as const) {
    const error = failure(reason, removed);
    // Clients that know only the general error code must still display a translated message.
    expect(remoteErrorText(error)).toBe(displayText(code));
    const { message } = deleteFeedback(error);
    expect(message).toBe(displayText(key, { removed }));
    expect(message).not.toMatch(/client\.|[{}]/);
    if (removed) expect(message).toContain('3');
    expect(deleteFeedback(JSON.stringify({ code: key, params: { removed } })).message).toBe(message);
  }
});

it('never reports an invented count or raw message code for incomplete delete errors', () => {
  for (const input of [null, 0, -1, 1.5, '3', Number.MAX_SAFE_INTEGER + 1]) {
    expect(deleteFeedback(failure('partial', input))).toEqual({ message: displayText(code) });
  }
  expect(deleteFeedback('client.projectBrowser.deletePartial')).toEqual({ message: displayText(code) });
  expect(deleteFeedback('{"code":"client.projectBrowser.deletePartial"')).toEqual({ message: displayText(code) });
  expect(deleteFeedback('disconnected')).toEqual({ message: 'disconnected' });
});
