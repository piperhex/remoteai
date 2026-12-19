import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { CompanionPet } from '../../../../shared/companionPet/CompanionPet';
import { useCompanionPetSize, useCompanionPetUsageEnabled } from '../../../../shared/companionPet/preferences';
import { useApplicationFontSize } from '../../../../shared/appearance/useApplicationFontSize';
import { useCurrencyFormatter } from '../hooks/useTokenCostDisplaySettings';
import { getLocale, translate } from '../i18n';
import { applyThemeMode, isThemeModeStorageEvent, loadThemeMode } from '../utils/themeMode';
import type { PetWindowState } from './targets';
import { desktopPetUsageSource } from './usageSource';
import { usePetWindowLayout } from './usePetWindowLayout';
import '../../../../shared/appearance/textCaret.css';
import './window.css';

const startDrag = () => { void invoke('drag_task_pet_window').catch(console.error); };

function PetWindow() {
  const [state, setState] = useState<PetWindowState>();
  const size = useCompanionPetSize();
  const showUsage = useCompanionPetUsageEnabled();
  const formatUsageAmount = useCurrencyFormatter();
  const resize = usePetWindowLayout(size, showUsage, !!state);
  useApplicationFontSize();
  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    void listen<PetWindowState>('task-pet-state', event => {
      if (!active) return;
      document.documentElement.lang = getLocale(event.payload.language);
      setState(event.payload);
    }).then(async unlisten => {
      if (!active) { unlisten(); return; }
      stop = unlisten;
      await emitTo('main', 'task-pet-ready');
    }).catch(console.error);
    const updateTheme = (event: StorageEvent) => {
      if (isThemeModeStorageEvent(event) || event.key === null) applyThemeMode(loadThemeMode());
    };
    applyThemeMode(loadThemeMode());
    window.addEventListener('storage', updateTheme);
    return () => { active = false; stop?.(); window.removeEventListener('storage', updateTheme); };
  }, []);
  if (!state) return null;
  return <main>
    <CompanionPet floatingWindow items={state.items} language={state.language} usageSource={desktopPetUsageSource}
      reply={state.reply} onReply={key => { void emitTo('main', 'task-pet-send-reply', key).catch(console.error); }}
      formatUsageAmount={formatUsageAmount}
      t={(key, values) => translate(state.language, key, values)}
      onExpandedChange={resize} onStartDrag={startDrag} onOpen={item => {
        void emitTo('main', 'task-pet-open-task', { id: item.id })
          .then(() => invoke('focus_task_pet_main')).catch(console.error);
      }} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<PetWindow />);
