package com.cosmoshot.plc.t3210;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.*;
import java.io.*;
import java.net.*;
import java.util.Collections;

// Disposable test profile. Ignore intent extras and URI. No JavaScript bridge.
public final class MainActivity extends Activity {
    private static final String HOME = "http://127.0.0.1:23210/";
    private static final String POLICY = "default-src 'none'; script-src 'self'; worker-src 'self'; "
        + "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    private WebView page;

    private static WebResourceResponse reject() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    // Both clients fetch only these small static assets. Never delegate redirects to WebView.
    private static WebResourceResponse asset(WebResourceRequest request) {
        String url = request.getUrl().toString();
        if (!"GET".equals(request.getMethod()) ||
                !(HOME.equals(url) || (HOME + "sw.js").equals(url) || (HOME + "producer.mjs").equals(url)))
            return reject();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection(Proxy.NO_PROXY);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(5000);
            if (conn.getResponseCode() != 200) return reject();
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int size;
                while ((size = in.read(buffer)) != -1) {
                    if (bytes.size() + size > 1048576) return reject();
                    bytes.write(buffer, 0, size);
                }
                return new WebResourceResponse(HOME.equals(url) ? "text/html" : "application/javascript",
                    "UTF-8", 200, "OK", Collections.singletonMap("Content-Security-Policy", POLICY),
                    new ByteArrayInputStream(bytes.toByteArray()));
            }
        } catch (IOException unavailable) {
            return reject();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(true);
        ServiceWorkerController workers = ServiceWorkerController.getInstance();
        workers.getServiceWorkerWebSettings().setAllowContentAccess(false);
        workers.getServiceWorkerWebSettings().setAllowFileAccess(false);
        workers.setServiceWorkerClient(new ServiceWorkerClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest r) {
                return asset(r);
            }
        });
        page = new WebView(this);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest r) {
                return !HOME.equals(r.getUrl().toString()) || !r.isForMainFrame();
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest r) {
                return asset(r);
            }
        });
        setContentView(page);
        page.loadUrl(HOME);
    }

    @Override protected void onDestroy() {
        page.destroy();
        super.onDestroy();
    }
}
