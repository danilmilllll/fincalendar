package ru.kaizen.fincalendar;

import android.os.SystemClock;

import java.security.SecureRandom;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Файлы выписок, которыми поделились с Финкалендарём, — только в памяти процесса, до одноразовой выдачи
 * веб-части по адресу /__shared__/&lt;id&gt;. На диск ничего не пишется. Идентификатор — 128 случайных бит
 * (32 шестнадцатеричных знака); невостребованный файл удаляется через {@link #TTL_MS}; одновременно
 * хранится не больше {@link #MAX_FILES} файлов. Потокобезопасен: выдача идёт из служебного потока WebView.
 */
final class SharedFileStore {

    static final long TTL_MS = 10L * 60L * 1000L;
    static final int MAX_FILES = 3;

    private static final char[] HEX = "0123456789abcdef".toCharArray();

    static final class SharedFile {
        final byte[] bytes;
        final String mime;
        final long createdAt;

        SharedFile(byte[] bytes, String mime, long createdAt) {
            this.bytes = bytes;
            this.mime = mime;
            this.createdAt = createdAt;
        }
    }

    private final SecureRandom random = new SecureRandom();
    private final LinkedHashMap<String, SharedFile> files = new LinkedHashMap<>();

    /** Кладёт файл и возвращает одноразовый идентификатор; самый старый файл вытесняется при переполнении. */
    synchronized String put(byte[] bytes, String mime) {
        long now = SystemClock.elapsedRealtime();
        purgeExpiredLocked(now);
        while (files.size() >= MAX_FILES) {
            Iterator<String> oldest = files.keySet().iterator();
            oldest.next();
            oldest.remove();
        }
        String id;
        do {
            id = newId();
        } while (files.containsKey(id));
        files.put(id, new SharedFile(bytes, mime, now));
        return id;
    }

    /** Выдаёт файл и сразу удаляет его; повторный запрос того же id получит null. */
    synchronized SharedFile take(String id) {
        purgeExpiredLocked(SystemClock.elapsedRealtime());
        return id == null ? null : files.remove(id);
    }

    synchronized void purgeExpired() {
        purgeExpiredLocked(SystemClock.elapsedRealtime());
    }

    synchronized void clear() {
        files.clear();
    }

    synchronized int size() {
        return files.size();
    }

    private void purgeExpiredLocked(long now) {
        Iterator<Map.Entry<String, SharedFile>> it = files.entrySet().iterator();
        while (it.hasNext()) {
            if (now - it.next().getValue().createdAt > TTL_MS) {
                it.remove();
            }
        }
    }

    private String newId() {
        byte[] raw = new byte[16];
        random.nextBytes(raw);
        char[] out = new char[32];
        for (int i = 0; i < raw.length; i++) {
            int v = raw[i] & 0xff;
            out[i * 2] = HEX[v >>> 4];
            out[i * 2 + 1] = HEX[v & 0x0f];
        }
        return new String(out);
    }
}
