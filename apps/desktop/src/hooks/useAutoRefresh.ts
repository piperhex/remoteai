import { useCallback, useEffect, useRef, useState } from "react";

const INTERVAL_KEY = "codex-switch:auto-refresh-seconds";
const ENABLED_KEY = "codex-switch:auto-refresh-enabled";
const CURRENT_ACCOUNT_INTERVAL_KEY = "codex-switch:current-account-auto-refresh-seconds";
const CURRENT_ACCOUNT_ENABLED_KEY = "codex-switch:current-account-auto-refresh-enabled";
const DEFAULT_GLOBAL_INTERVAL_SECONDS = 600;
const DEFAULT_ACCOUNT_INTERVAL_SECONDS = 10;

export const MIN_AUTO_REFRESH_SECONDS = 1;
export const MAX_AUTO_REFRESH_SECONDS = 3600;

interface AccountAutoRefreshSetting {
  enabled: boolean;
  seconds: number;
}

function clampInterval(value: unknown, fallback: number) {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return fallback;
  }
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return fallback;
  return Math.min(MAX_AUTO_REFRESH_SECONDS, Math.max(MIN_AUTO_REFRESH_SECONDS, Math.round(seconds)));
}

function loadCurrentAccountSetting(): AccountAutoRefreshSetting {
  const enabled = window.localStorage.getItem(CURRENT_ACCOUNT_ENABLED_KEY);
  return {
    enabled: enabled === null || enabled === "true",
    seconds: clampInterval(window.localStorage.getItem(CURRENT_ACCOUNT_INTERVAL_KEY), DEFAULT_ACCOUNT_INTERVAL_SECONDS),
  };
}

function persistCurrentAccountSetting(setting: AccountAutoRefreshSetting) {
  window.localStorage.setItem(CURRENT_ACCOUNT_ENABLED_KEY, String(setting.enabled));
  window.localStorage.setItem(CURRENT_ACCOUNT_INTERVAL_KEY, String(setting.seconds));
}

export function useAutoRefresh(active: boolean, onRefresh: () => Promise<void>) {
  const [seconds, setSeconds] = useState(() => clampInterval(
    window.localStorage.getItem(INTERVAL_KEY),
    DEFAULT_GLOBAL_INTERVAL_SECONDS,
  ));
  const [enabled, setEnabled] = useState(() => window.localStorage.getItem(ENABLED_KEY) !== "false");
  const refreshRef = useRef(onRefresh);
  const refreshingRef = useRef(false);
  refreshRef.current = onRefresh;

  const updateSeconds = useCallback((value: number | string | null) => {
    setSeconds(clampInterval(value, DEFAULT_GLOBAL_INTERVAL_SECONDS));
  }, []);

  useEffect(() => window.localStorage.setItem(INTERVAL_KEY, String(seconds)), [seconds]);
  useEffect(() => window.localStorage.setItem(ENABLED_KEY, String(enabled)), [enabled]);

  useEffect(() => {
    if (!enabled || !active) return;
    const timer = window.setInterval(async () => {
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      try {
        await refreshRef.current();
      } finally {
        refreshingRef.current = false;
      }
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [active, enabled, seconds]);

  return { seconds, enabled, setEnabled, updateSeconds };
}

export function useAccountAutoRefresh(
  accountId: string | null,
  onRefresh: (accountId: string) => Promise<void>,
) {
  const [setting, setSetting] = useState(loadCurrentAccountSetting);
  const refreshRef = useRef(onRefresh);
  const refreshingRef = useRef(false);
  refreshRef.current = onRefresh;

  const enabled = setting.enabled;
  const seconds = setting.seconds;

  const updateSetting = useCallback((update: Partial<AccountAutoRefreshSetting>) => {
    setSetting((current) => {
      const next = { ...current, ...update };
      persistCurrentAccountSetting(next);
      return next;
    });
  }, []);

  const setEnabled = useCallback((value: boolean) => {
    updateSetting({ enabled: value });
  }, [updateSetting]);

  const updateSeconds = useCallback((value: number | string | null) => {
    updateSetting({ seconds: clampInterval(value, DEFAULT_ACCOUNT_INTERVAL_SECONDS) });
  }, [updateSetting]);

  useEffect(() => {
    if (!accountId || !enabled) return;
    const timer = window.setInterval(async () => {
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      try {
        await refreshRef.current(accountId);
      } finally {
        refreshingRef.current = false;
      }
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [accountId, enabled, seconds]);

  return { seconds, enabled, setEnabled, updateSeconds };
}
