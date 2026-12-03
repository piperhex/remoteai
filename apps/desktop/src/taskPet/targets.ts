import type { CompanionPetItem } from '../../../../shared/companionPet/types';
import type { GuiCloudIdentity } from '../../../../shared/conversation/remote/types';
import type { Language } from '../i18n';

export interface PetTarget { threadId: string; deviceId?: string; accountScope?: string }
export interface PetWindowState { items: CompanionPetItem[]; language: Language;
  reply?: import('../../../../shared/companionPet/reply').PetReplyView }
export const accountScopeOf = (identity: GuiCloudIdentity) => JSON.stringify([identity.baseUrl, identity.userId]);

export function scopedTasks(items: CompanionPetItem[], scope?: { deviceId: string; accountScope: string; name: string }) {
  return items.map(item => {
    const target: PetTarget = { threadId: item.id, deviceId: scope?.deviceId, accountScope: scope?.accountScope };
    return { target, deviceName: scope?.name, item: { ...item, id: JSON.stringify(target) } };
  });
}

export type ScopedTask = ReturnType<typeof scopedTasks>[number];
