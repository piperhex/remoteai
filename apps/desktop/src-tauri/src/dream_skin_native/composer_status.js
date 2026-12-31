  const localProxyProviderId = "codex-switch-local";
  const isActiveQuery = query => typeof query.isActive === "function"
    ? query.isActive()
    : (query.observers?.length ?? 0) > 0;
  const isLocalConfigQuery = query => {
    const key = query?.queryKey;
    if (!Array.isArray(key)) return false;
    if (key[0] === "user-saved-config") return key[1] == null || key[1] === "local";
    return key[0] === "config" && ["effective", "layered-response", "user", "read-response"].includes(key[1]) &&
      (key[2] == null || key[2] === "local");
  };
  // A stopped proxy can leave an alias for old chats. Require the effective
  // OpenAI override and the managed alias to agree on the exact loopback port.
  const hasOfficialProxyConfig = () => {
    const configs = queryClient.getQueryCache().getAll().filter(query =>
      isLocalConfigQuery(query) && isActiveQuery(query) && query.state?.data);
    const effective = configs.filter(query => query.queryKey[1] === "effective");
    const read = configs.filter(query => ["layered-response", "read-response"].includes(query.queryKey[1]));
    const current = effective.length ? effective : read.length ? read : configs;
    return current.length > 0 && current.every(query => {
      const config = query.state.data.config ?? query.state.data;
      const local = config.model_providers?.[localProxyProviderId];
      const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/v1$/.exec(local?.base_url)?.[1];
      return config.model_provider === "openai" && local?.requires_openai_auth === true &&
        port && Number(port) <= 65535 &&
        config.openai_base_url === `http://127.0.0.1:${port}/codex-switch-official/v1`;
    });
  };
  const hasActiveProxyModelQuery = (noAuthOnly = false) => queryClient.getQueryCache().getAll().some(query => {
    const key = query.queryKey;
    if (!matchesModelsQuery(query) || !isActiveQuery(query) || key[2] !== "local") return false;
    if (key[3] === "no-auth") return true;
    if (noAuthOnly) return false;
    if (key.includes(localProxyProviderId) || key.some(part => part?.modelProvider === localProxyProviderId)) {
      return true;
    }
    // The built-in default may omit the provider or specify it per thread.
    const builtin = key.slice(5).every(part => part == null || part === "page" ||
      part === "openai" || part?.modelProvider === "openai");
    return key[3] === "chatgpt" && builtin && hasOfficialProxyConfig();
  });
  const syncComposerStatus = () => {
    // Logged-in queries can still use our proxy; direct ChatGPT requests are not accounted for here.
    const allowed = proxyRunning && hasActiveProxyModelQuery();
    // Logged-in Codex already provides its own speed controls.
    const fastModeAllowed = allowed && fastModeModels.size > 0 && hasActiveProxyModelQuery(true);
    const changed = window.__CODEX_SWITCH_COMPOSER_STATUS_ALLOWED__ !== allowed ||
      window.__CODEX_SWITCH_FAST_MODE_ALLOWED__ !== fastModeAllowed;
    window.__CODEX_SWITCH_COMPOSER_STATUS_ALLOWED__ = allowed;
    window.__CODEX_SWITCH_FAST_MODE_ALLOWED__ = fastModeAllowed;
    if (changed) window.__CODEX_SWITCH_REFRESH_SPEED_SELECTOR__?.();
  };
  syncComposerStatus();
  window.__CODEX_SWITCH_COMPOSER_STATUS_OBSERVER__?.unsubscribe?.();
  window.__CODEX_SWITCH_COMPOSER_STATUS_OBSERVER__ = {
    proxyRunning,
    unsubscribe: queryClient.getQueryCache().subscribe(event => {
      if (matchesModelsQuery(event?.query) || isLocalConfigQuery(event?.query)) syncComposerStatus();
    }),
  };
  syncComposerStatus();
