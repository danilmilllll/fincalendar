package ru.kaizen.fincalendar;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.SystemClock;
import android.util.Log;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Единственный экран Финкалендаря на Android: WebView с веб-частью из assets/www.
 *
 * <ul>
 *   <li>страница открывается с https://appassets.androidplatform.net/index.html, файлы отдаёт {@link AppAssetServer};
 *       чужие адреса не загружаются и не передаются ни внешнему браузеру, ни другим приложениям,
 *       разрешения INTERNET у приложения нет;</li>
 *   <li>мост {@link NativeBridge} (window.FinNative): platform(), version(), openBankApps();</li>
 *   <li>выписка через «Поделиться» или «Открыть с помощью» читается в память ({@link IncomingFiles}),
 *       веб-часть получает её метаданные в window.FinApp.onSharedFile (имя — только statement.pdf или
 *       statement.csv) и один раз забирает байты по адресу /__shared__/&lt;id&gt;;</li>
 *   <li>выбор файла в поле &lt;input type="file"&gt; — системный ACTION_OPEN_DOCUMENT;</li>
 *   <li>кнопка «Назад» — сначала веб-части (FinApp.onBack), затем по истории WebView.</li>
 * </ul>
 */
public final class MainActivity extends Activity {

    private static final String TAG = "Finkalendar";
    private static final int REQUEST_PICK_FILE = 4101;
    private static final long CHOOSER_DEBOUNCE_MS = 1000L;
    /** Самая старая версия системного WebView, на которой проверялась веб-часть (допущение, docs/tech/android.md). */
    private static final int MIN_WEBVIEW_MAJOR = 90;
    /** Повторы доставки файла, если веб-часть ещё не подписалась на FinApp.onSharedFile. */
    private static final long[] DRAIN_DELAYS_MS = {300L, 1000L, 3000L, 6000L};

    /** Метаданные файла: сразу в FinApp.onSharedFile или в очередь window.__finSharedQueue до подписки. */
    private static final String JS_DELIVER_HEAD =
            "(function(m){var q=window.__finSharedQueue=window.__finSharedQueue||[];q.push(m);"
                    + "var a=window.FinApp;if(a&&typeof a.onSharedFile==='function'){"
                    + "while(q.length){try{a.onSharedFile(q.shift());}catch(e){}}return 'delivered';}"
                    + "return 'queued';})(";
    private static final String JS_DELIVER_TAIL = ")";
    private static final String JS_DRAIN =
            "(function(){var q=window.__finSharedQueue,a=window.FinApp;if(!q||!q.length){return 'empty';}"
                    + "if(a&&typeof a.onSharedFile==='function'){"
                    + "while(q.length){try{a.onSharedFile(q.shift());}catch(e){}}return 'delivered';}"
                    + "return 'queued';})()";
    private static final String JS_BACK =
            "(function(){try{var a=window.FinApp;"
                    + "return !!(a&&typeof a.onBack==='function'&&a.onBack()===true);}catch(e){return false;}})()";
    private static final String JS_SHARE_ERROR_HEAD =
            "(function(c){try{var a=window.FinApp;if(a&&typeof a.onSharedFileError==='function'){"
                    + "a.onSharedFileError({code:c});return 'handled';}}catch(e){}return 'none';})(";

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();
    private final SharedFileStore store = new SharedFileStore();
    private final List<JSONObject> pending = new ArrayList<>();

    private AppAssetServer server;
    private FrameLayout root;
    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    /** Открыта ли сейчас своя страница; читается из потока моста. */
    private volatile boolean trustedPage;
    private boolean pageReady;
    private long lastChooserAt;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (BuildConfig.SECURE_SCREEN) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
        server = new AppAssetServer(getAssets(), store,
                getString(R.string.error_page_title), getString(R.string.error_page_text));
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.fc_bg));
        setContentView(root);
        try {
            // Отладка страницы через chrome://inspect — только в отладочной сборке
            WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
            configureServiceWorkers();
            createWebView();
        } catch (RuntimeException e) {
            // Системный WebView отключён или не установлен: понятное сообщение вместо падения
            showWebViewMissing();
            return;
        }
        if (savedInstanceState == null) {
            handleIntent(getIntent());
        }
        checkWebViewVersion();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        ui.removeCallbacksAndMessages(null);
        io.shutdownNow();
        pending.clear();
        store.clear();
        destroyWebView();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        WebView view = webView;
        if (view == null || !pageReady) {
            goBackOrLeave(view);
            return;
        }
        // Сначала веб-часть: закрыть лист или вернуться на предыдущий шаг; затем — история WebView
        view.evaluateJavascript(JS_BACK, value -> {
            if (!"true".equals(value)) {
                goBackOrLeave(webView);
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void goBackOrLeave(WebView view) {
        if (view != null && view.canGoBack()) {
            view.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQUEST_PICK_FILE) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        ValueCallback<Uri[]> callback = fileCallback;
        fileCallback = null;
        if (callback == null) {
            return;
        }
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            result = IncomingFiles.urisFromResult(data);
        }
        callback.onReceiveValue(result);
    }

    // ------------------------------------------------------------------
    // WebView
    // ------------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    private void createWebView() {
        WebView view = new WebView(this);
        view.setBackgroundColor(getColor(R.color.fc_bg));
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setGeolocationEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        // Safe Browsing не трогаем: остаётся включённым, как задано в WebView по умолчанию
        view.setWebViewClient(new ShellWebViewClient());
        view.setWebChromeClient(new ShellChromeClient());
        view.addJavascriptInterface(new NativeBridge(this), NativeBridge.NAME);
        root.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView = view;
        pageReady = false;
        // Загружается только свой адрес; чужая навигация запрещена в shouldOverrideUrlLoading
        trustedPage = true;
        view.loadUrl(AppAssetServer.START_URL);
    }

    private void destroyWebView() {
        WebView view = webView;
        webView = null;
        pageReady = false;
        trustedPage = false;
        if (view != null) {
            root.removeView(view);
            view.removeJavascriptInterface(NativeBridge.NAME);
            view.destroy();
        }
    }

    private void recreateWebView() {
        if (isFinishing() || isDestroyed()) {
            return;
        }
        try {
            createWebView();
        } catch (RuntimeException e) {
            showWebViewMissing();
        }
    }

    /** Service Worker в оболочке не нужен: офлайн-работу обеспечивают assets. Все его запросы отклоняются. */
    private static void configureServiceWorkers() {
        ServiceWorkerController controller = ServiceWorkerController.getInstance();
        ServiceWorkerWebSettings settings = controller.getServiceWorkerWebSettings();
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setBlockNetworkLoads(true);
        controller.setServiceWorkerClient(new ServiceWorkerClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return AppAssetServer.forbidden();
            }
        });
    }

    private final class ShellWebViewClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return server.handle(request);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // Свой адрес открывается в WebView. Чужой не открывается нигде: ни в WebView, ни во внешнем браузере
            // и других приложениях — у них есть сеть, а данные можно унести в самом адресе. Внешних ссылок
            // в веб-части нет: условия продуктов банка показываются внутри приложения (docs/security/android-security.md, A-4)
            return !AppAssetServer.isOwnUrl(request.getUrl());
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            pageReady = false;
            trustedPage = AppAssetServer.isOwnUrl(url);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            trustedPage = AppAssetServer.isOwnUrl(url);
            pageReady = trustedPage;
            if (pageReady) {
                flushPending();
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Процесс отрисовки завершился (нехватка памяти или сбой): пересоздаём WebView вместо падения приложения
            if (view == webView) {
                destroyWebView();
                ui.post(MainActivity.this::recreateWebView);
            } else {
                view.destroy();
            }
            return true;
        }
    }

    private final class ShellChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(null);
                fileCallback = null;
            }
            Intent intent = IncomingFiles.pickerIntent(params);
            try {
                startActivityForResult(intent, REQUEST_PICK_FILE);
            } catch (ActivityNotFoundException e) {
                callback.onReceiveValue(null);
                toast(R.string.error_no_file_picker);
                return true;
            }
            fileCallback = callback;
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            // Камера, микрофон и другие ресурсы странице не нужны
            request.deny();
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            callback.invoke(origin, false, false);
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            return false;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage message) {
            // В release сообщения консоли не попадают в системный журнал телефона
            if (BuildConfig.DEBUG) {
                Log.d(TAG, message.messageLevel() + " " + message.sourceId() + ":" + message.lineNumber()
                        + " " + message.message());
            }
            return true;
        }
    }

    // ------------------------------------------------------------------
    // Мост: выбор приложения банка
    // ------------------------------------------------------------------

    /** Открыта ли своя страница (для проверки вызовов моста). */
    boolean isTrustedPage() {
        return trustedPage;
    }

    /** Вызывается из потока моста; выбор открывается в главном потоке. */
    void requestBankAppChooser() {
        ui.post(this::showBankAppChooser);
    }

    private void showBankAppChooser() {
        WebView view = webView;
        if (view == null || isFinishing() || !AppAssetServer.isOwnUrl(view.getUrl())) {
            return;
        }
        long now = SystemClock.elapsedRealtime();
        if (now - lastChooserAt < CHOOSER_DEBOUNCE_MS) {
            return;
        }
        lastChooserAt = now;
        // Системный выбор среди приложений с ярлыком на рабочем столе; список приложений Финкалендарь не получает
        Intent launcher = new Intent(Intent.ACTION_MAIN);
        launcher.addCategory(Intent.CATEGORY_LAUNCHER);
        launcher.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        Intent chooser = Intent.createChooser(launcher, getString(R.string.chooser_bank_apps));
        chooser.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS,
                new ComponentName[] {new ComponentName(this, MainActivity.class)});
        try {
            startActivity(chooser);
        } catch (ActivityNotFoundException e) {
            toast(R.string.error_no_apps);
        }
    }

    // ------------------------------------------------------------------
    // Выписка через «Поделиться» и «Открыть с помощью»
    // ------------------------------------------------------------------

    private void handleIntent(Intent intent) {
        final IncomingFiles.Source source;
        try {
            source = IncomingFiles.sourceOf(intent);
        } catch (RuntimeException e) {
            // Экран открыт другим приложениям: подделанный Intent (например, Parcelable неизвестного класса
            // в extras — BadParcelableException) не роняет приложение, а страница получает ошибку приёма файла
            reportShareError(IncomingFiles.ERROR_READ_FAILED);
            return;
        }
        if (source == null) {
            return;
        }
        io.execute(() -> {
            // Чтение — отдельной задачей с пределом времени: источник, который не отдаёт данные, не держит приём
            // бесконечно — по истечении срока файл закрывается, и страница получает ошибку read_failed
            IncomingFiles.Result result = IncomingFiles.readWithin(io, getContentResolver(), source,
                    IncomingFiles.READ_TIMEOUT_MS);
            ui.post(() -> onIncomingFile(result));
        });
    }

    private void onIncomingFile(IncomingFiles.Result result) {
        if (isDestroyed()) {
            return;
        }
        if (!result.isOk()) {
            reportShareError(result.error);
            return;
        }
        String id = store.put(result.bytes, result.mime);
        JSONObject meta = new JSONObject();
        try {
            meta.put("id", id);
            // Только формат (statement.pdf или statement.csv): исходное имя файла часто содержит ФИО
            meta.put("name", IncomingFiles.nameFor(result.mime));
            meta.put("mime", result.mime);
            meta.put("size", result.bytes.length);
        } catch (JSONException e) {
            store.take(id);
            reportShareError(IncomingFiles.ERROR_READ_FAILED);
            return;
        }
        pending.add(meta);
        // Невостребованный файл удаляется из памяти по истечении срока
        ui.postDelayed(store::purgeExpired, SharedFileStore.TTL_MS + 1000L);
        flushPending();
    }

    private void flushPending() {
        WebView view = webView;
        if (!pageReady || view == null || pending.isEmpty()) {
            return;
        }
        List<JSONObject> batch = new ArrayList<>(pending);
        pending.clear();
        for (JSONObject meta : batch) {
            view.evaluateJavascript(JS_DELIVER_HEAD + meta.toString() + JS_DELIVER_TAIL, value -> {
                if ("\"queued\"".equals(value)) {
                    scheduleDrain(0);
                }
            });
        }
    }

    private void scheduleDrain(int attempt) {
        if (attempt >= DRAIN_DELAYS_MS.length) {
            return;
        }
        ui.postDelayed(() -> {
            WebView view = webView;
            if (view == null || !pageReady) {
                return;
            }
            view.evaluateJavascript(JS_DRAIN, value -> {
                if ("\"queued\"".equals(value)) {
                    scheduleDrain(attempt + 1);
                }
            });
        }, DRAIN_DELAYS_MS[attempt]);
    }

    private void reportShareError(String code) {
        final int message = IncomingFiles.messageFor(code);
        WebView view = webView;
        if (view == null || !pageReady) {
            toast(message);
            return;
        }
        // Если веб-часть умеет показать ошибку сама (FinApp.onSharedFileError), системное сообщение не нужно
        view.evaluateJavascript(JS_SHARE_ERROR_HEAD + JSONObject.quote(code) + ")", value -> {
            if (!"\"handled\"".equals(value)) {
                toast(message);
            }
        });
    }

    // ------------------------------------------------------------------
    // Служебное
    // ------------------------------------------------------------------

    private void checkWebViewVersion() {
        PackageInfo info = WebView.getCurrentWebViewPackage();
        if (info == null || info.versionName == null) {
            return;
        }
        int major = leadingNumber(info.versionName);
        if (major <= 0 || major >= MIN_WEBVIEW_MAJOR) {
            return;
        }
        final String provider = info.packageName;
        new AlertDialog.Builder(this)
                .setTitle(R.string.webview_old_title)
                .setMessage(R.string.webview_old_message)
                .setPositiveButton(R.string.webview_old_update, (dialog, which) -> openStorePage(provider))
                .setNegativeButton(R.string.webview_old_later, null)
                .show();
    }

    private void showWebViewMissing() {
        new AlertDialog.Builder(this)
                .setMessage(R.string.webview_missing)
                .setCancelable(false)
                .setPositiveButton(android.R.string.ok, (dialog, which) -> finish())
                .show();
    }

    private void openStorePage(String packageName) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + Uri.encode(packageName)));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            toast(R.string.error_open_link);
        }
    }

    private void toast(int message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    static int leadingNumber(String text) {
        int value = 0;
        int digits = 0;
        for (int i = 0; i < text.length() && digits < 6; i++) {
            char c = text.charAt(i);
            if (c < '0' || c > '9') {
                break;
            }
            value = value * 10 + (c - '0');
            digits++;
        }
        return digits == 0 ? -1 : value;
    }
}
