import { useEffect, useState } from 'react';
import { invoke } from '../../../../../shared/platform/localBackend';
import type { TranslationKey } from '../../i18n';

export interface PreviousHome { id: string; path: string }
export interface HomeLocation { current: string; history: PreviousHome[]; failed: boolean }

export function homeError(error: unknown): TranslationKey {
  switch (String(error)) {
    case 'HOME_INVALID': return 'settings.remoteaiHome.invalid';
    case 'HOME_BUSY': return 'settings.remoteaiHome.busy';
    default: return 'settings.remoteaiHome.error';
  }
}

export function useRemoteAiHome() {
  const [location, setLocation] = useState<HomeLocation>();
  const [error, setError] = useState<TranslationKey>();
  useEffect(() => {
    let active = true;
    void invoke<HomeLocation>('remoteai_home_location').then(
      value => { if (active) setLocation(value); },
      reason => { if (active) setError(homeError(reason)); },
    );
    return () => { active = false; };
  }, []);
  return { location, setLocation, error, setError };
}
