import { useContext, useState, type ReactNode } from 'react';
import { BrowserPage } from '../../../shared/browser/BrowserPage';
import { BrowserNavigationContext, BrowserNavigationProvider } from '../../../shared/browser/BrowserNavigationProvider';
import { DetailsContext } from '../../../shared/conversation/detailsContext';

const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box}body{margin:0;background:#f6f7f5;color:#26382f;font:16px/1.7 system-ui}
main{max-width:800px;margin:auto;padding:7vh 7vw}header{color:#477665;border-bottom:1px solid #b9d2c8}
h1{line-height:1.2;font-size:2.3em}section{background:#d5e9dd;border-radius:12px;padding:1em 1.5em}</style>
<main><header>设计指南</header><h1>项目交付</h1><p>在提交前，请核对以下信息。</p>
<section><strong>交付清单</strong><p>核对页面内容<br>确认交互状态<br>检查移动端布局</p></section></main>`;

const resource = () => ({
    key: 'guide', title: '项目交付', url: 'https://example.test/guide',
    render: () => <iframe style={{ width: '100%', height: '100%', border: 0 }} title="项目交付" srcDoc={page} />,
});

export function OpenSidebarBrowser() {
  const details = useContext(DetailsContext);
  return <button onClick={() => details?.openResource?.(resource())}>打开侧边网页</button>;
}

function OpenBrowser() {
  const navigation = useContext(BrowserNavigationContext)!;
  return <button onClick={() => navigation.openResource(resource())}>打开网页</button>;
}

export function BrowserAnnotationHarness({ chat }: { chat: (inBrowser: boolean) => ReactNode }) {
  const [browser, setBrowser] = useState(false);
  return <BrowserNavigationProvider onOpen={() => setBrowser(true)}>
    <div hidden={browser} style={{ height: '100%', width: '100%', minWidth: 0 }}><OpenBrowser />{chat(browser)}</div>
    {browser && <BrowserPage active language="zh" onReferenced={() => setBrowser(false)} />}
  </BrowserNavigationProvider>;
}
