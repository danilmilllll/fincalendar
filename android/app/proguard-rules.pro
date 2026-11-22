# Правила R8 для оболочки Финкалендаря.
# Мост JavaScript -> Android: WebView вызывает методы по имени, их нельзя удалять и переименовывать.
-keep public class ru.kaizen.fincalendar.NativeBridge {
    @android.webkit.JavascriptInterface public <methods>;
}
-keepattributes RuntimeVisibleAnnotations
# Номера строк в отчётах о сбоях без исходных имён файлов
-keepattributes LineNumberTable
-renamesourcefileattribute SourceFile
