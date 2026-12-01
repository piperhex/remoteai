import { CompanionPet } from '../../../../shared/companionPet/CompanionPet';
import type { CompanionPetItem } from '../../../../shared/companionPet/types';
import { useCurrencyFormatter } from '../hooks/useTokenCostDisplaySettings';
import { translate } from '../i18n';
import type { PetWindowState } from './targets';
import { desktopPetUsageSource } from './usageSource';

export default function BrowserPet({ items, language, onOpen, reply, onReply }: PetWindowState & {
  onReply: (key: string) => void;
  onOpen: (item: CompanionPetItem) => void;
}) {
  const formatUsageAmount = useCurrencyFormatter();
  return <CompanionPet items={items} language={language} usageSource={desktopPetUsageSource}
    onOpen={onOpen} reply={reply} onReply={onReply}
    formatUsageAmount={formatUsageAmount} t={(key, values) => translate(language, key, values)} />;
}
