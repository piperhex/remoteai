#import <Network/Network.h>
#import <WebKit/WebKit.h>
#include <stdbool.h>

void set_browser_agent(WKWebView *view, const char *agent) {
    view.customUserAgent = agent ? [NSString stringWithUTF8String:agent] : nil;
}

bool configure_browser_profile_proxy(WKWebView *view, const char *address) {
    if (@available(macOS 14.0, *)) {
        NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:address]];
        if (!url.host.length || !url.port || !url.port.unsignedShortValue) return false;
        nw_endpoint_t endpoint = nw_endpoint_create_host(url.host.UTF8String, url.port.stringValue.UTF8String);
        if (!endpoint) return false;
        nw_proxy_config_t proxy;
        if ([url.scheme isEqualToString:@"http"]) proxy = nw_proxy_config_create_http_connect(endpoint, NULL);
        else if ([url.scheme isEqualToString:@"socks5"]) proxy = nw_proxy_config_create_socksv5(endpoint);
        else return false;
        if (!proxy) return false;
        view.configuration.websiteDataStore.proxyConfigurations = @[proxy];
        return true;
    }
    return false;
}

bool configure_mapping_domains(WKWebView *view, uint16_t port, const char *domains) {
    if (@available(macOS 14.0, *)) {
        NSString *service = [@(port) stringValue];
        nw_endpoint_t endpoint = nw_endpoint_create_host("127.0.0.1", service.UTF8String);
        nw_proxy_config_t proxy = nw_proxy_config_create_socksv5(endpoint);
        if (!proxy) return false;
        for (NSString *domain in [[NSString stringWithUTF8String:domains] componentsSeparatedByString:@","]) {
            nw_proxy_config_add_match_domain(proxy, domain.UTF8String);
        }
        view.configuration.websiteDataStore.proxyConfigurations = @[proxy];
        return true;
    }
    return false;
}
