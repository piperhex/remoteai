import { useContext } from 'react';
import { BrowserNavigationContext } from '../../../shared/browser/BrowserNavigationProvider';

const page = '<!doctype html><meta charset="utf-8"><style>'
  + 'body{margin:48px;font:18px/1.8 system-ui;color:#26382f;background:#f6f8f7}'
  + '</style><h1>项目资料</h1><p>查看资料后，返回聊天继续阅读。</p>';

export function RemoteBrowserNavigation({ returnToChat }: { returnToChat: () => void }) {
  const browser = useContext(BrowserNavigationContext)!;
  return <nav aria-label="页面切换" style={{ display: 'inline-flex', gap: 12, marginLeft: 24 }}>
    <button onClick={returnToChat}>聊天</button>
    <button onClick={() => browser.openResource({ key: 'reference', title: '项目资料',
      url: 'https://example.test/reference',
      render: () => <iframe title="项目资料" srcDoc={page} style={{ width: '100%', height: '100%', border: 0 }} />,
    })}>浏览器</button>
  </nav>;
}
