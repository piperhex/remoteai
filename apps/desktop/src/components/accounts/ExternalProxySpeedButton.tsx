import { Button, Dropdown, Tooltip, theme } from "antd";
import { Check, ChevronDown, Gauge, Link2, Zap } from "lucide-react";
import { useState } from "react";

import type { Translate, TranslationKey } from "../../i18n";
import type { LocalProxyStatus, ProxyServiceTier } from "../../types";

const LABELS: Record<ProxyServiceTier, TranslationKey> = {
  follow: "usage.speedFollowClient",
  default: "providers.proxy.sessionsRequestSpeedStandard",
  priority: "providers.proxy.sessionsRequestSpeedFast",
  ultrafast: "providers.proxy.sessionsRequestSpeedUltrafast",
};

function SpeedIcon({ tier }: { tier: ProxyServiceTier }) {
  const { token } = theme.useToken();
  if (tier === "follow") return <Link2 size="1.2em" aria-hidden />;
  if (tier === "default") return <Gauge size="1.2em" aria-hidden />;
  const color = tier === "priority" ? token.colorInfo : token.purple;
  return <Zap size="1.2em" color={color} fill={color} aria-hidden />;
}

function SpeedOption({ tier, selected, t }: { tier: ProxyServiceTier; selected: boolean; t: Translate }) {
  const { token } = theme.useToken();
  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", alignItems: "center",
      columnGap: token.marginXS, whiteSpace: "normal", overflowWrap: "anywhere" }}>
      <SpeedIcon tier={tier} />
      <span>{t(LABELS[tier])}</span>
      {selected && <Check size="1em" aria-hidden />}
      {tier === "follow" && (
        <span style={{ gridColumn: "2 / -1", color: token.colorTextSecondary }}>
          {t("usage.speedFollowHint")}
        </span>
      )}
    </div>
  );
}

export function ExternalProxySpeedButton({ proxy, busy, onChange, t }: {
  proxy: LocalProxyStatus | null;
  busy: boolean;
  onChange: (tier: ProxyServiceTier) => void;
  t: Translate;
}) {
  const [open, setOpen] = useState(false);
  const { token } = theme.useToken();
  const tier = proxy?.serviceTier ?? (proxy?.fastModeEnabled ? "priority" : "default");
  const label = t(LABELS[tier]);
  const hint = tier === "follow" ? t("usage.speedFollowHint") : t("usage.speedOverrideHint");
  const option = (value: ProxyServiceTier) => ({
    key: value,
    label: <SpeedOption tier={value} selected={tier === value} t={t} />,
    disabled: (value === "priority" || value === "ultrafast") && !proxy?.fastModeAvailable,
    // Confirming a temporary choice from the Codex overlay also saves it for the next launch.
    onClick: () => onChange(value),
  });
  const overrideHint = (
    <div style={{ color: token.colorTextSecondary, whiteSpace: "normal", overflowWrap: "anywhere" }}>
      {t("usage.speedOverrideHint")}
      {!proxy?.fastModeAvailable && <div>{t("usage.speedUnavailable")}</div>}
    </div>
  );
  const disabled = !proxy?.running || busy;
  const tooltip = proxy?.running ? hint : t("usage.speedProxyRequired");
  return (
    <Tooltip title={open ? null : tooltip} trigger={["hover", "focus"]} styles={{ root: { maxWidth: 400 } }}>
      <span>
        <Dropdown trigger={["click"]} placement="bottomLeft" disabled={disabled}
          open={open && !disabled} onOpenChange={setOpen} autoFocus
          menu={{ selectable: true, selectedKeys: [tier], style: { width: "min(22em, 360px, calc(100vw - 24px))" },
            items: [
              option("follow"),
              { type: "divider" },
              { type: "group", label: overrideHint,
                children: [option("default"), option("priority"), option("ultrafast")] },
            ] }}>
          <Button className="external-proxy-speed" size="small" data-tier={tier} disabled={disabled}
            aria-busy={busy} aria-haspopup="menu" aria-expanded={open && !disabled}
            aria-label={t("usage.speedProxyLabel", { speed: label })} icon={<SpeedIcon tier={tier} />}>
            {label}<ChevronDown size="1em" aria-hidden />
          </Button>
        </Dropdown>
      </span>
    </Tooltip>
  );
}
