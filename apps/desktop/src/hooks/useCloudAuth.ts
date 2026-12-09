import { useCallback, useEffect, useRef, useState } from "react";
import { clearBrowserMailboxCache, mailboxCacheScope } from '../../../../shared/mailbox/browserCache';
import {
  changeCloudPassword,
  loadCloudAuthState,
  deleteCloudAccount,
  deleteCloudProvider,
  loginCloud,
  logoutCloud,
  pullCloudAccount,
  pushCloudAccount,
  pushCloudAccounts,
  pushCloudProvider,
  pushCloudProviders,
  registerCloud,
  requestCloudRegistrationCode,
  syncCloudAccounts,
  updateCloudBaseUrl,
} from "../api/backend";
import type { Translate } from "../i18n";
import type { CloudAuthState } from "../types";
import { cloudLoginErrorMessage } from "../utils/cloudLoginError";
import type { MarketIdentity } from '../../../../shared/provider-market/types';

const DISABLED_STATE: CloudAuthState = {
  enabled: false,
  baseUrl: null,
  authenticated: false,
  userEmail: null,
  userId: null,
  lastSyncAt: null,
  sessionExpired: false,
};

export function useCloudAuth(notify: (message: string) => void, t: Translate) {
  const [state, setState] = useState<CloudAuthState>(DISABLED_STATE);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [sendingRegistrationCode, setSendingRegistrationCode] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const previousMailScope = useRef('');
  const authRevision = useRef(0);

  const applyAuthState = useCallback((next: CloudAuthState) => {
    authRevision.current++;
    const scope = next.authenticated ? mailboxCacheScope(next.baseUrl, next.userId) : '';
    if (previousMailScope.current && previousMailScope.current !== scope) {
      void clearBrowserMailboxCache(previousMailScope.current).catch(() => undefined);
    }
    previousMailScope.current = scope;
    setState(next);
  }, []);

  const load = useCallback(async () => {
    const revision = ++authRevision.current;
    const nextState = await loadCloudAuthState();
    if (authRevision.current === revision) applyAuthState(nextState);
    return nextState;
  }, [applyAuthState]);

  const syncAfterAuthentication = useCallback(async () => {
    try {
      await syncCloudAccounts();
      await load();
    } catch (error) {
      notify(String(error));
    }
  }, [load, notify]);

  useEffect(() => {
    let active = true;
    const revision = ++authRevision.current;
    void loadCloudAuthState()
      .then((nextState) => {
        if (active && authRevision.current === revision) applyAuthState(nextState);
      })
      .catch((error) => notify(String(error)))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [applyAuthState, notify]);

  const saveBaseUrl = useCallback(async (baseUrl: string) => {
    setLoading(true);
    try {
      const nextState = await updateCloudBaseUrl(baseUrl);
      applyAuthState(nextState);
      notify(nextState.enabled ? t("toast.cloudServerSaved") : t("toast.cloudServerDisabled"));
      return nextState;
    } catch (error) {
      notify(String(error));
      return state;
    } finally {
      setLoading(false);
    }
  }, [applyAuthState, notify, state, t]);

  const login = useCallback(async (email: string, password: string, rememberPassword: boolean) => {
    setLoading(true);
    try {
      const result = await loginCloud(email, password, rememberPassword);
      applyAuthState(result.state);
      notify(t("toast.cloudLoginSuccess"));
      if (!result.credentialStorageUpdated) {
        notify(t("toast.cloudPasswordSaveFailed"));
      }
      if (result.syncWarning === "aggregateSyncUnavailable") {
        notify(t("toast.cloudAggregateSyncUnavailable"));
      } else {
        await syncAfterAuthentication();
      }
      return true;
    } catch (error) {
      notify(cloudLoginErrorMessage(error, t));
      return false;
    } finally {
      setLoading(false);
    }
  }, [applyAuthState, notify, syncAfterAuthentication, t]);

  const sendRegistrationCode = useCallback(async (email: string) => {
    setSendingRegistrationCode(true);
    try {
      await requestCloudRegistrationCode(email);
      notify(t("toast.cloudVerificationCodeSent"));
      return true;
    } catch (error) {
      notify(String(error));
      return false;
    } finally {
      setSendingRegistrationCode(false);
    }
  }, [notify, t]);

  const register = useCallback(async (
    email: string,
    password: string,
    verificationCode: string,
    rememberPassword: boolean,
  ) => {
    setLoading(true);
    try {
      const result = await registerCloud(email, password, verificationCode, rememberPassword);
      applyAuthState(result.state);
      notify(t("toast.cloudRegisterSuccess"));
      if (!result.credentialStorageUpdated) {
        notify(t("toast.cloudPasswordSaveFailed"));
      }
      if (result.syncWarning === "aggregateSyncUnavailable") {
        notify(t("toast.cloudAggregateSyncUnavailable"));
      } else {
        await syncAfterAuthentication();
      }
      return true;
    } catch (error) {
      notify(String(error));
      return false;
    } finally {
      setLoading(false);
    }
  }, [applyAuthState, notify, syncAfterAuthentication, t]);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    setChangingPassword(true);
    try {
      await changeCloudPassword(currentPassword, newPassword);
      notify(t("toast.cloudPasswordChanged"));
      return true;
    } catch (error) {
      notify(String(error));
      return false;
    } finally {
      setChangingPassword(false);
    }
  }, [notify, t]);

  const logout = useCallback(async () => {
    setLoading(true);
    try {
      const nextState = await logoutCloud();
      applyAuthState(nextState);
      notify(t("toast.cloudLogoutSuccess"));
    } catch (error) {
      notify(String(error));
    } finally {
      setLoading(false);
    }
  }, [applyAuthState, notify, t]);

  const sync = useCallback(async () => {
    if (!state.authenticated) return null;
    setSyncing(true);
    try {
      const result = await syncCloudAccounts();
      await load();
      notify(t("toast.cloudSynced", { uploaded: result.uploaded, downloaded: result.downloaded }));
      return result;
    } catch (error) {
      notify(String(error));
      return null;
    } finally {
      setSyncing(false);
    }
  }, [load, notify, state.authenticated, t]);

  const pushQuietly = useCallback(async () => {
    if (!state.authenticated) return;
    try {
      await pushCloudAccounts();
      await load();
    } catch {
      // Local account operations should stay local-first even when the cloud is temporarily unreachable.
    }
  }, [load, state.authenticated]);

  const pushAccountQuietly = useCallback(async (id: string) => {
    if (!state.authenticated) return;
    try {
      await pushCloudAccount(id);
      await load();
    } catch {
      // Local account operations remain local-first if cloud sync is temporarily unavailable.
    }
  }, [load, state.authenticated]);

  const pullAccount = useCallback(async (id: string) => {
    if (!state.authenticated) return { uploaded: 0, downloaded: 0 };
    const result = await pullCloudAccount(id);
    await load();
    return result;
  }, [load, state.authenticated]);

  const restoreAndPushAccountQuietly = useCallback(async (id: string) => {
    if (!state.authenticated) return;
    try {
      await pushCloudAccount(id, true);
      await load();
    } catch {
      // Explicit account additions stay local-first if cloud recovery or upload is unavailable.
    }
  }, [load, state.authenticated]);

  const deleteAccountQuietly = useCallback(async (id: string) => {
    if (!state.authenticated) return;
    try {
      await deleteCloudAccount(id);
      await load();
    } catch {
      // Deletion can be retried by manual full sync if the cloud is temporarily unreachable.
    }
  }, [load, state.authenticated]);

  const pushProvidersQuietly = useCallback(async () => {
    if (!state.authenticated) return;
    try {
      await pushCloudProviders();
      await load();
    } catch {
      // Provider operations remain local-first if cloud sync is temporarily unavailable.
    }
  }, [load, state.authenticated]);

  const pushProviderQuietly = useCallback(async (id: string, identity?: MarketIdentity) => {
    if (!state.authenticated) return;
    try {
      await pushCloudProvider(id, identity);
      await load();
    } catch {
      // Provider operations remain local-first if cloud sync is temporarily unavailable.
    }
  }, [load, state.authenticated]);

  const deleteProviderQuietly = useCallback(async (id: string) => {
    if (!state.authenticated) return;
    try {
      await deleteCloudProvider(id);
      await load();
    } catch {
      // Deletion can be retried manually if the cloud is temporarily unreachable.
    }
  }, [load, state.authenticated]);

  return {
    state,
    loading,
    syncing,
    sendingRegistrationCode,
    changingPassword,
    load,
    saveBaseUrl,
    login,
    sendRegistrationCode,
    register,
    changePassword,
    logout,
    sync,
    pushQuietly,
    pushAccountQuietly,
    pullAccount,
    restoreAndPushAccountQuietly,
    deleteAccountQuietly,
    pushProvidersQuietly,
    pushProviderQuietly,
    deleteProviderQuietly,
  };
}
