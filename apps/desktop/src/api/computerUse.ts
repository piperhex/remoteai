import { invoke } from "./backend";
import { Channel } from "@tauri-apps/api/core";
import type { ComputerUseProgress } from "../../../../shared/conversation/computerUseSetup";

export interface ComputerUsePermissions {
  accessibility: boolean;
  screenRecording: boolean;
  restartRequired?: ComputerUsePermission[];
}

export type ComputerUsePermission = 'accessibility' | 'screenRecording';

export interface ComputerUseAdministrator {
  requested: boolean;
  active: boolean;
  inherited: boolean;
  attempted: boolean;
}

export interface ComputerUseStatus {
  installed: boolean;
  enabled: boolean;
  needsRepair: boolean;
  supported: boolean;
  version: string;
  permissions: ComputerUsePermissions | null;
  administrator?: ComputerUseAdministrator | null;
}

export type ComputerUseAction = "install" | "enable" | "disable" | "remove"
  | "enableAdministrator" | "grantAdministrator" | "revokeAdministrator";

export function computerUseStatus(homeId: string) {
  return invoke<ComputerUseStatus>("computer_use_status", { homeId });
}

export function computerUseAction(homeId: string, action: ComputerUseAction,
  onProgress?: (progress: ComputerUseProgress) => void) {
  return invoke<ComputerUseStatus>("computer_use_action", { homeId, action,
    ...(onProgress && { onProgress: new Channel(onProgress) }) });
}

export function requestComputerUsePermission(permission: ComputerUsePermission) {
  return invoke<void>("computer_use_request_permission", { permission });
}
