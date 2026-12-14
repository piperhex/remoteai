import { Alert } from "antd";
import { ComputerUseSetupAlert } from "../../../../../shared/conversation/ComputerUseSetupAlert";
import { uiText } from "../../../../../shared/localization/uiText";
import type { GuiState } from "../../../../../shared/conversation/types";
import styles from "../../../../../shared/conversation/styles.module.less";

export function GuiSetupAlerts({ computerUseSetup, computerUseProgress, unattendedSetup }:
  Pick<GuiState, "computerUseSetup" | "computerUseProgress" | "unattendedSetup">) {
  return <>
    <ComputerUseSetupAlert computerUseSetup={computerUseSetup} computerUseProgress={computerUseProgress} />
    {unattendedSetup === "installing" && <Alert className={styles.error} type="info" showIcon
      message={<span style={{ display: "block", maxWidth: 400 }}>
        {uiText("client.remoteDesktop.enablingUnattendedAccessApproveTheAdministratorPromptWhenItAppears")}</span>} />}
    {unattendedSetup === "failed" && <Alert className={styles.error} type="warning" showIcon closable
      message={<span style={{ display: "block", maxWidth: 400 }}>
        {uiText("client.remoteDesktop.unattendedAccessCouldNotBeEnabledYouCanKeepChatting")}</span>} />}
  </>;
}
