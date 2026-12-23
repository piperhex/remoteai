import { guiLocale, uiText } from "../../../../../shared/localization/uiText";
import { useState, useSyncExternalStore } from "react";
import { Popover } from "antd";
import { mobileConnection } from "../../remoteChat/mobileConnection";
import { connectionDetails, type ConnectedDevice } from "../../remoteChat/connectionDetails";
import { formatRelayBytes } from "../../../../../shared/remote-chat/relayUsage";
import type { AttemptSource } from "../../../../../shared/remote-chat/connectionAttempts";
import { useDirectCount, useDirectPaths } from "../../../../../shared/remote-chat/useConnectionAttempts";
import styles from "./MobileConnectionStatus.module.less";

function DeviceMode({ device }: { device: ConnectedDevice }) {
  const count = useDirectCount(device.attempts);
  const key = device.mode === 'direct' ? 'client.conversation.p2pDirect'
    : device.mode === 'relay' ? 'client.conversation.relay' : 'client.conversation.connecting';
  return <span className={styles.mode} data-mode={device.mode}>
    {uiText(key)}{count && (device.mode === 'direct' ? ` ${count}` : ` · P2P ${count}`)}
  </span>;
}

function DevicePaths({ source }: { source?: AttemptSource }) {
  const paths = useDirectPaths(uiText, source);
  if (!paths.length) return null;
  return <div className={styles.paths}>{paths.map(path =>
    <div key={path.id} className={styles.path} data-state={path.state}>
      <strong>{path.label}</strong>
      {path.name && <span className={styles.transport}>{path.name}</span>}
      <span className={styles.pathStatus}>{path.status}</span>
      {path.latency && <span className={styles.latency}>{path.latency}</span>}
    </div>)}</div>;
}

export function MobileConnectionStatus() {
  const [open, setOpen] = useState(false);
  const connected = useSyncExternalStore(mobileConnection.subscribe, mobileConnection.getSnapshot);
  const details = useSyncExternalStore(connectionDetails.subscribe, connectionDetails.getSnapshot);
  const active = details.devices.filter((device) => device.mode !== 'offline');
  const content = <div className={styles.details}>
    <strong>{uiText("client.conversation.deviceConnections")}</strong>
    {!active.length && <p className={styles.muted}>{uiText("client.conversation.noDevicesAreConnectedToThisComputer")}</p>}
    <div className={styles.devices}>{active.map((device) => <section key={device.id} className={styles.device}>
      <div className={styles.heading}><strong>{device.name}</strong>
        <DeviceMode device={device} />
      </div>
      <div className={styles.muted}>{device.platform || uiText("client.app.devices")} · {device.id.slice(0, 8)} ·
        {' '}{new Date(device.connectedAt).toLocaleTimeString(guiLocale(), { hour: '2-digit', minute: '2-digit' })}  {uiText("client.conversation.connection")}</div>
      <DevicePaths source={device.attempts} />
      <div>{uiText("client.conversation.relayedThisSession")}{device.uploadBytes === undefined || device.downloadBytes === undefined ? uiText("client.conversation.waitingForUsageData")
        : formatRelayBytes(device.uploadBytes + device.downloadBytes)}</div>
      {device.uploadBytes !== undefined && device.downloadBytes !== undefined && <div className={styles.muted}>
        {uiText("client.conversation.sent")}{formatRelayBytes(device.uploadBytes)}  {uiText("client.conversation.received")} {formatRelayBytes(device.downloadBytes)}
      </div>}
    </section>)}</div>
    {details.usage && <section className={styles.allowance}>
      <strong>{uiText("client.conversation.accountRelayUsageThisMonth")}</strong>
      <div>{formatRelayBytes(details.usage.monthUsedBytes)} / {details.usage.monthlyLimitBytes === -1
        ? uiText("client.conversation.unlimited") : formatRelayBytes(details.usage.monthlyLimitBytes)}</div>
      <p className={styles.muted}>{uiText("client.conversation.theQuotaResetsOnTheFirstDayOfEachMonth")}</p>
    </section>}
    {details.blocked && <p className={styles.warning}>{uiText("client.conversation.theRelayServerIsUnavailableUseADirectP2pConnection")}</p>}
    <p className={styles.muted}>{uiText("client.conversation.onlyServerRelayTrafficIsCountedDirectP2pTrafficIs")}</p>
  </div>;
  return <Popover trigger="click" placement="bottomRight" arrow={false} content={content}
    open={open} onOpenChange={setOpen} styles={{ body: { maxWidth: 400 } }}>
    <button type="button" className={styles.status} aria-label={uiText("client.conversation.viewDeviceConnectionDetails")}
      aria-expanded={open} data-connected={connected}>
    <span className={styles.dot} aria-hidden="true" />
    {connected ? uiText("client.conversation.otherDevicesConnected") : uiText("client.conversation.noDevicesConnected")}
    </button>
  </Popover>;
}
