import { PawPrint } from 'lucide-react';
import { CompanionPetSettings } from '../../../../../shared/companionPet/CompanionPetSettings';
import type { Translate } from '../../i18n';
import { isDesktopApp } from '../../api/backend';

export function CompanionPetSettingsCard({ t }: { t: Translate }) {
  return <section className="settings-card">
    <div className="settings-icon"><PawPrint size={23} /></div>
    <div style={{ flex: 1, minWidth: 0 }}><CompanionPetSettings t={t} browserShortcut={!isDesktopApp} /></div>
  </section>;
}
