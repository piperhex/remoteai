import { Switch } from "antd";
import { useEffect, useId, useState } from "react";
import type { Translate } from "../../i18n";
import type { Provider } from "../../types";
import "./providerForm.less";

function endpoint(value: string) {
  return value.trim().replace(/\/+$/, "");
}

export function useProviderImageUpload(provider: Provider | null, baseUrl: string) {
  const saved = provider?.imageUploadEnabled ? endpoint(provider.baseUrl) : null;
  const [approved, setApproved] = useState(saved);
  useEffect(() => {
    setApproved(saved);
  }, [provider?.id, saved]);
  // Never silently transfer permission to a different address or a different preset endpoint.
  const current = endpoint(baseUrl);
  return { enabled: approved === current, onChange: (value: boolean) => setApproved(value ? current : null) };
}

type Props = ReturnType<typeof useProviderImageUpload> & { saving: boolean; t: Translate };

export function ProviderImageUpload({ enabled, onChange, saving, t }: Props) {
  const id = useId();
  return <div className="provider-form-switch">
    <div>
      <label htmlFor={id}>{t("providers.form.imageUpload")}</label>
      <small id={`${id}-hint`}>{t("providers.form.imageUploadHint")}</small>
    </div>
    <Switch id={id} size="small" aria-describedby={`${id}-hint`} checked={enabled}
      disabled={saving} onChange={onChange} />
  </div>;
}
