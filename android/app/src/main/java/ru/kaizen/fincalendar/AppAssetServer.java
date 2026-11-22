package ru.kaizen.fincalendar;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Отдаёт WebView файлы приложения по адресу https://appassets.androidplatform.net/ (служебный домен
 * WebView, запросы к нему не уходят в сеть):
 * <ul>
 *   <li>/ и /index.html и другие файлы — только из assets/www, путь проверяется по белому шаблону;</li>
 *   <li>/__shared__/&lt;id&gt; — одноразовая выдача файла выписки из памяти ({@link SharedFileStore});</li>
 *   <li>любой другой адрес — отказ 403, поэтому страница не может ничего загрузить извне.</li>
 * </ul>
 * Вызывается из служебного потока WebView.
 */
final class AppAssetServer {

    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST;
    static final String START_URL = ORIGIN + "/index.html";

    private static final String ASSET_DIR = "www/";
    private static final String SHARED_PREFIX = "/__shared__/";
    /** Сегменты пути — только латиница, цифры, «_», «-» и точки внутри имени: без «..», скрытых файлов и обратных слешей. */
    private static final Pattern SAFE_PATH =
            Pattern.compile("[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*(/[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*)*");
    private static final Pattern SHARED_ID = Pattern.compile("[0-9a-f]{32}");

    private final AssetManager assets;
    private final SharedFileStore store;
    private final byte[] missingPage;

    AppAssetServer(AssetManager assets, SharedFileStore store, String missingTitle, String missingText) {
        this.assets = assets;
        this.store = store;
        String title = escapeHtml(missingTitle);
        String page = "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" + title + "</title></head>"
                + "<body style=\"margin:0;padding:24px;font-family:sans-serif;background:#0B2380;color:#F4F7FF\">"
                + "<h1 style=\"font-size:20px\">" + title + "</h1><p>" + escapeHtml(missingText) + "</p></body></html>";
        this.missingPage = page.getBytes(StandardCharsets.UTF_8);
    }

    static boolean isOwnUrl(String url) {
        return url != null && isOwnUrl(Uri.parse(url));
    }

    static boolean isOwnUrl(Uri uri) {
        return uri != null
                && "https".equalsIgnoreCase(uri.getScheme())
                && HOST.equalsIgnoreCase(uri.getHost())
                && uri.getPort() == -1
                && uri.getUserInfo() == null;
    }

    WebResourceResponse handle(WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!isOwnUrl(uri)) {
            return forbidden();
        }
        String method = request.getMethod();
        if (method != null && !"GET".equalsIgnoreCase(method)) {
            return status(405, "Method Not Allowed");
        }
        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/index.html";
        }
        if (path.startsWith(SHARED_PREFIX)) {
            return sharedFile(path.substring(SHARED_PREFIX.length()));
        }
        if (!path.startsWith("/")) {
            return status(404, "Not Found");
        }
        String relative = path.substring(1);
        if (!SAFE_PATH.matcher(relative).matches()) {
            return status(404, "Not Found");
        }
        try {
            InputStream in = assets.open(ASSET_DIR + relative, AssetManager.ACCESS_STREAMING);
            String mime = mimeFor(relative);
            return response(200, "OK", mime, isText(mime) ? "utf-8" : null, in);
        } catch (IOException e) {
            if ("index.html".equals(relative)) {
                return response(404, "Not Found", "text/html", "utf-8", new ByteArrayInputStream(missingPage));
            }
            return status(404, "Not Found");
        }
    }

    /** Файл выписки отдаётся один раз: после выдачи запись удаляется из памяти. */
    private WebResourceResponse sharedFile(String id) {
        if (!SHARED_ID.matcher(id).matches()) {
            return status(404, "Not Found");
        }
        SharedFileStore.SharedFile file = store.take(id);
        if (file == null) {
            return status(404, "Not Found");
        }
        // Кодировку не указываем: CSV других банков бывает в windows-1251, веб-часть читает байты как есть
        return response(200, "OK", file.mime, null, new ByteArrayInputStream(file.bytes));
    }

    static WebResourceResponse forbidden() {
        return status(403, "Forbidden");
    }

    private static WebResourceResponse status(int code, String reason) {
        return response(code, reason, "text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
    }

    private static WebResourceResponse response(int code, String reason, String mime, String encoding, InputStream body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Referrer-Policy", "no-referrer");
        return new WebResourceResponse(mime, encoding, code, reason, headers, body);
    }

    static String mimeFor(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        int dot = lower.lastIndexOf('.');
        String ext = dot >= 0 ? lower.substring(dot + 1) : "";
        switch (ext) {
            case "html":
            case "htm":
                return "text/html";
            case "js":
            case "mjs":
                return "text/javascript";
            case "css":
                return "text/css";
            case "json":
                return "application/json";
            case "webmanifest":
                return "application/manifest+json";
            case "svg":
                return "image/svg+xml";
            case "png":
                return "image/png";
            case "jpg":
            case "jpeg":
                return "image/jpeg";
            case "webp":
                return "image/webp";
            case "ico":
                return "image/x-icon";
            case "woff2":
                return "font/woff2";
            case "woff":
                return "font/woff";
            case "ttf":
                return "font/ttf";
            case "pdf":
                return "application/pdf";
            case "csv":
                return "text/csv";
            case "txt":
                return "text/plain";
            case "wasm":
                return "application/wasm";
            default:
                return "application/octet-stream";
        }
    }

    private static boolean isText(String mime) {
        return mime.startsWith("text/") || mime.endsWith("+json") || "application/json".equals(mime)
                || "image/svg+xml".equals(mime);
    }

    private static String escapeHtml(String text) {
        if (text == null) {
            return "";
        }
        StringBuilder out = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '&':
                    out.append("&amp;");
                    break;
                case '<':
                    out.append("&lt;");
                    break;
                case '>':
                    out.append("&gt;");
                    break;
                case '"':
                    out.append("&quot;");
                    break;
                default:
                    out.append(c);
            }
        }
        return out.toString();
    }
}
