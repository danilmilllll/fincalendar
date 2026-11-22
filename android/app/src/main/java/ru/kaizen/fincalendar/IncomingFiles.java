package ru.kaizen.fincalendar;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Parcelable;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import android.webkit.WebChromeClient;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Приём файла выписки: из «Поделиться» (ACTION_SEND), «Открыть с помощью» (ACTION_VIEW) и системного
 * выбора файла (ACTION_OPEN_DOCUMENT). Читаются только адреса content:// через ContentResolver — разрешение
 * на доступ к памяти телефона не нужно; размер ограничен {@link #MAX_BYTES}; тип проверяется по содержимому.
 * Содержимое файла и его имя не записываются в журнал и на диск.
 */
final class IncomingFiles {

    /** Предел размера, совпадает с пределом веб-части (app/src/bridge.js, MAX_FILE_BYTES). */
    static final int MAX_BYTES = 20 * 1024 * 1024;
    static final long READ_TIMEOUT_MS = 60_000L;

    static final String ERROR_TOO_LARGE = "too_large";
    static final String ERROR_NOT_SUPPORTED = "not_supported";
    static final String ERROR_READ_FAILED = "read_failed";
    static final String ERROR_EMPTY = "empty";

    static final String MIME_PDF = "application/pdf";
    static final String MIME_CSV = "text/csv";

    private static final Set<String> CSV_TYPES = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "text/csv", "text/comma-separated-values", "application/csv", "text/x-csv",
            "text/x-comma-separated-values")));
    /** Типы, по которым нельзя судить о содержимом: решение принимается по имени и сигнатуре файла. */
    private static final Set<String> GENERIC_TYPES = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "", "*/*", "application/octet-stream", "application/binary", "application/unknown")));
    private static final int NAME_LIMIT = 120;

    private IncomingFiles() {
    }

    /** Что пришло в Intent: адрес файла или текст CSV. */
    static final class Source {
        final Uri uri;
        final String text;
        final String type;

        Source(Uri uri, String text, String type) {
            this.uri = uri;
            this.text = text;
            this.type = type;
        }
    }

    /** Прочитанный файл или код ошибки (too_large, not_supported, read_failed, empty). */
    static final class Result {
        final byte[] bytes;
        final String name;
        final String mime;
        final String error;

        private Result(byte[] bytes, String name, String mime, String error) {
            this.bytes = bytes;
            this.name = name;
            this.mime = mime;
            this.error = error;
        }

        static Result ok(byte[] bytes, String name, String mime) {
            return new Result(bytes, name, mime, null);
        }

        static Result fail(String error) {
            return new Result(null, null, null, error);
        }

        boolean isOk() {
            return error == null;
        }
    }

    /** null — обычный запуск без файла. */
    static Source sourceOf(Intent intent) {
        if (intent == null) {
            return null;
        }
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri stream = streamOf(intent);
            if (stream != null) {
                return new Source(stream, null, intent.getType());
            }
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (text != null && CSV_TYPES.contains(baseType(intent.getType()))) {
                return new Source(null, text.toString(), MIME_CSV);
            }
            return new Source(null, null, intent.getType());
        }
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            return new Source(intent.getData(), null, intent.getType());
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private static Uri streamOf(Intent intent) {
        Uri uri = null;
        // Типизированный вариант надёжен с Android 14; на Android 13 у него известная ошибка
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        } else {
            Parcelable extra = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (extra instanceof Uri) {
                uri = (Uri) extra;
            }
        }
        if (uri == null) {
            ClipData clip = intent.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                uri = clip.getItemAt(0).getUri();
            }
        }
        return uri;
    }

    /** Читает файл целиком в память; вызывается в фоновом потоке. */
    static Result read(ContentResolver resolver, Source source, String fallbackName) {
        if (source.text != null) {
            byte[] bytes = source.text.getBytes(StandardCharsets.UTF_8);
            if (bytes.length == 0) {
                return Result.fail(ERROR_EMPTY);
            }
            if (bytes.length > MAX_BYTES) {
                return Result.fail(ERROR_TOO_LARGE);
            }
            return Result.ok(bytes, displayName(null, "csv", fallbackName), MIME_CSV);
        }
        Uri uri = source.uri;
        if (!isContentUri(uri)) {
            // file:// и другие схемы не принимаются: так чужое приложение не подсунет путь к файлам Финкалендаря
            return Result.fail(ERROR_NOT_SUPPORTED);
        }
        String name = null;
        long size = -1L;
        try (Cursor cursor = resolver.query(uri,
                new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
                    name = cursor.getString(nameIndex);
                }
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
                    size = cursor.getLong(sizeIndex);
                }
            }
        } catch (RuntimeException e) {
            // Провайдер не отдаёт имя и размер — тип определим по содержимому, размер — при чтении
        }
        String type = null;
        try {
            type = resolver.getType(uri);
        } catch (RuntimeException e) {
            // тип неизвестен
        }
        if (GENERIC_TYPES.contains(baseType(type)) && !GENERIC_TYPES.contains(baseType(source.type))) {
            type = source.type;
        }
        String kind = kindOf(type, name);
        if (kind == null && !GENERIC_TYPES.contains(baseType(type))) {
            return Result.fail(ERROR_NOT_SUPPORTED);
        }
        if (size > MAX_BYTES) {
            return Result.fail(ERROR_TOO_LARGE);
        }
        byte[] bytes;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) {
                return Result.fail(ERROR_READ_FAILED);
            }
            bytes = readLimited(in, MAX_BYTES);
        } catch (TooLargeException e) {
            return Result.fail(ERROR_TOO_LARGE);
        } catch (IOException | RuntimeException e) {
            return Result.fail(ERROR_READ_FAILED);
        }
        if (bytes.length == 0) {
            return Result.fail(ERROR_EMPTY);
        }
        // Тип — по содержимому: PDF узнаётся по сигнатуре %PDF-, CSV должен быть текстом
        if (hasPdfSignature(bytes)) {
            kind = "pdf";
        } else if (!"csv".equals(kind) || !looksLikeText(bytes)) {
            return Result.fail(ERROR_NOT_SUPPORTED);
        }
        String mime = "pdf".equals(kind) ? MIME_PDF : MIME_CSV;
        return Result.ok(bytes, displayName(name, kind, fallbackName), mime);
    }

    /** Intent системного выбора файла для поля &lt;input type="file" accept="..."&gt;. */
    static Intent pickerIntent(WebChromeClient.FileChooserParams params) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        String[] types = pickerTypes(params == null ? null : params.getAcceptTypes());
        if (types.length == 1) {
            intent.setType(types[0]);
        } else {
            intent.setType("*/*");
            if (types.length > 1) {
                intent.putExtra(Intent.EXTRA_MIME_TYPES, types);
            }
        }
        boolean multiple = params != null
                && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        return intent;
    }

    /** Типы для выбора файла по атрибуту accept: расширения (.pdf, .csv) и MIME-типы. */
    static String[] pickerTypes(String[] accept) {
        Set<String> out = new LinkedHashSet<>();
        if (accept != null) {
            for (String item : accept) {
                if (item == null) {
                    continue;
                }
                for (String token : item.split(",")) {
                    String t = token.trim().toLowerCase(Locale.ROOT);
                    if (t.isEmpty()) {
                        continue;
                    }
                    if (t.startsWith(".")) {
                        String ext = t.substring(1);
                        if ("pdf".equals(ext)) {
                            out.add(MIME_PDF);
                        } else if ("csv".equals(ext)) {
                            addCsvTypes(out);
                        } else {
                            String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                            if (mapped != null) {
                                out.add(mapped);
                            }
                        }
                    } else if (t.indexOf('/') > 0) {
                        if (CSV_TYPES.contains(t)) {
                            addCsvTypes(out);
                        } else {
                            out.add(t);
                        }
                    }
                }
            }
        }
        return out.toArray(new String[0]);
    }

    /** CSV на телефонах встречается под разными типами; веб-часть всё равно проверяет содержимое. */
    private static void addCsvTypes(Set<String> out) {
        out.add("text/csv");
        out.add("text/comma-separated-values");
        out.add("application/csv");
        out.add("text/x-csv");
        out.add("application/vnd.ms-excel");
        out.add("text/plain");
    }

    /** Адреса файлов из результата выбора: только content://. */
    static Uri[] urisFromResult(Intent data) {
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri uri = clip.getItemAt(i).getUri();
                if (isContentUri(uri)) {
                    uris.add(uri);
                }
            }
        }
        Uri single = data.getData();
        if (uris.isEmpty() && isContentUri(single)) {
            uris.add(single);
        }
        return uris.isEmpty() ? null : uris.toArray(new Uri[0]);
    }

    static boolean isContentUri(Uri uri) {
        return uri != null && ContentResolver.SCHEME_CONTENT.equalsIgnoreCase(uri.getScheme());
    }

    static String baseType(String type) {
        if (type == null) {
            return "";
        }
        String t = type.trim().toLowerCase(Locale.ROOT);
        int semicolon = t.indexOf(';');
        return semicolon >= 0 ? t.substring(0, semicolon).trim() : t;
    }

    /** "pdf", "csv" или null — по MIME-типу, а если он общий — по расширению имени. */
    static String kindOf(String type, String name) {
        String t = baseType(type);
        if (MIME_PDF.equals(t) || "application/x-pdf".equals(t)) {
            return "pdf";
        }
        if (CSV_TYPES.contains(t)) {
            return "csv";
        }
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".pdf")) {
            return "pdf";
        }
        if (n.endsWith(".csv")) {
            return "csv";
        }
        return null;
    }

    static boolean hasPdfSignature(byte[] data) {
        int last = Math.min(data.length, 1024) - 5;
        for (int i = 0; i <= last; i++) {
            if (data[i] == '%' && data[i + 1] == 'P' && data[i + 2] == 'D' && data[i + 3] == 'F'
                    && data[i + 4] == '-') {
                return true;
            }
        }
        return false;
    }

    static boolean looksLikeText(byte[] data) {
        if (data.length >= 2 && ((data[0] == (byte) 0xFF && data[1] == (byte) 0xFE)
                || (data[0] == (byte) 0xFE && data[1] == (byte) 0xFF))) {
            return true; // UTF-16 с меткой порядка байтов
        }
        int limit = Math.min(data.length, 4096);
        for (int i = 0; i < limit; i++) {
            if (data[i] == 0) {
                return false;
            }
        }
        return true;
    }

    /**
     * Имя для показа клиенту: без пути и служебных символов, не длиннее 120 знаков, с правильным расширением.
     * Веб-часть показывает его на экране импорта и не сохраняет.
     */
    static String displayName(String raw, String kind, String fallback) {
        String base = raw == null ? "" : raw;
        int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (slash >= 0) {
            base = base.substring(slash + 1);
        }
        StringBuilder sb = new StringBuilder(base.length());
        for (int i = 0; i < base.length(); i++) {
            char c = base.charAt(i);
            if (c < 0x20 || c == 0x7f || "<>:\"|?*".indexOf(c) >= 0) {
                sb.append(' ');
            } else {
                sb.append(c);
            }
        }
        String clean = sb.toString().replaceAll("\\s+", " ").trim();
        if (clean.isEmpty()) {
            clean = fallback;
        }
        String ext = "." + kind;
        if (!clean.toLowerCase(Locale.ROOT).endsWith(ext)) {
            clean = clean + ext;
        }
        if (clean.length() > NAME_LIMIT) {
            clean = clean.substring(0, NAME_LIMIT - ext.length()).trim() + ext;
        }
        return clean;
    }

    static int messageFor(String code) {
        if (ERROR_TOO_LARGE.equals(code)) {
            return R.string.share_error_too_large;
        }
        if (ERROR_EMPTY.equals(code)) {
            return R.string.share_error_empty;
        }
        if (ERROR_NOT_SUPPORTED.equals(code)) {
            return R.string.share_error_not_supported;
        }
        return R.string.share_error_read_failed;
    }

    private static byte[] readLimited(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(64 * 1024);
        byte[] buffer = new byte[64 * 1024];
        long deadline = SystemClock.elapsedRealtime() + READ_TIMEOUT_MS;
        int total = 0;
        int n;
        while ((n = in.read(buffer)) != -1) {
            total += n;
            if (total > limit) {
                throw new TooLargeException();
            }
            out.write(buffer, 0, n);
            if (SystemClock.elapsedRealtime() > deadline) {
                throw new IOException("read timeout");
            }
        }
        return out.toByteArray();
    }

    private static final class TooLargeException extends IOException {
        private static final long serialVersionUID = 1L;

        TooLargeException() {
            super("file too large");
        }
    }
}
