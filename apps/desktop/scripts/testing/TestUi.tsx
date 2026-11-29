import { ConfigProvider } from 'antd';
import type { ReactNode } from 'react';

const behaviorTestTheme = { token: { motion: false } };

// Keep animation timing in browser tests; these scenarios assert state and controls.
// Avoid spending their time budget on repeated modal/select animations in jsdom.
export function TestUi({ children }: { children: ReactNode }) {
  return <ConfigProvider theme={behaviorTestTheme}>{children}</ConfigProvider>;
}
