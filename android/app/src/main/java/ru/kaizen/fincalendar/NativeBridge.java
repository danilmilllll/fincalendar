package ru.kaizen.fincalendar;

import android.webkit.JavascriptInterface;

import java.lang.ref.WeakReference;

/**
 * Мост веб-части с оболочкой — объект window.FinNative (docs/tech/contracts.md, раздел 5).
 * Ровно три метода; данных клиента мост не передаёт и не принимает. Каждый вызов проверяет,
 * что в WebView открыта своя страница (https://appassets.androidplatform.net/): чужие адреса
 * в оболочке не загружаются, а проверка — вторая линия защиты.
 * Методы вызываются из служебного потока WebView (JavaBridge), поэтому действия с интерфейсом
 * передаются в главный поток.
 */
public final class NativeBridge {

    static final String NAME = "FinNative";

    private final WeakReference<MainActivity> activity;

    NativeBridge(MainActivity activity) {
        this.activity = new WeakReference<>(activity);
    }

    /** 'android' — веб-часть понимает, что работает в оболочке. */
    @JavascriptInterface
    public String platform() {
        return trusted() ? "android" : "";
    }

    /** Версия приложения, например 3.0.0. */
    @JavascriptInterface
    public String version() {
        return trusted() ? BuildConfig.VERSION_NAME : "";
    }

    /**
     * «Запросить выписку»: системный выбор приложения (Intent chooser, MAIN/LAUNCHER) с заголовком
     * «Откройте приложение банка». Список установленных приложений Финкалендарь не читает.
     */
    @JavascriptInterface
    public boolean openBankApps() {
        MainActivity host = activity.get();
        if (host == null || !host.isTrustedPage()) {
            return false;
        }
        host.requestBankAppChooser();
        return true;
    }

    private boolean trusted() {
        MainActivity host = activity.get();
        return host != null && host.isTrustedPage();
    }
}
