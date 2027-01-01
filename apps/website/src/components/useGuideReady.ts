import { useEffect, useState } from 'react';

// The static page is readable before the optional search and clipboard handlers attach.
export function useGuideReady() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}
