package app.electron.browser;

import android.content.*;
import android.os.Environment;
import android.provider.MediaStore;
import com.yausername.ffmpeg.FFmpeg;
import com.yausername.youtubedl_android.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import org.json.*;

/** yt-dlp/FFmpeg jobs and Russian subtitle extraction through the selected proxy. */
public final class MediaTools {
  final Context context;
  final VpnManager vpn;
  final ExecutorService worker = Io.executor(2);
  final Map<String, String> jobs = new ConcurrentHashMap<>();
  final Set<String> activeProcesses = ConcurrentHashMap.newKeySet();
  final Set<String> cancelled = ConcurrentHashMap.newKeySet();
  volatile boolean foreground=true;
  private volatile boolean initialized;

  MediaTools(Context c, VpnManager v) {
    context = c;
    vpn = v;
  }

  synchronized void init() throws Exception {
    if (initialized) return;
    YoutubeDL.getInstance().init(context);
    FFmpeg.getInstance().init(context);
    // Pin the current official yt-dlp Python zip instead of the older copy in the AAR.
    File ytDir = new File(context.getNoBackupFilesDir(), "youtubedl-android/yt-dlp");
    File marker = new File(ytDir, "electron-bundled-version.txt");
    String version;
    try (InputStream in = context.getAssets().open("yt-dlp-version.txt")) {
      version = new String(Io.read(in, 10000), StandardCharsets.UTF_8);
    }
    String installed =
        marker.exists()
            ? new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8)
            : "";
    if (!version.equals(installed)) {
      try (InputStream in = context.getAssets().open("yt-dlp")) {
        Store.atomic(new File(ytDir, "yt-dlp"), Io.read(in, 32 * 1024 * 1024));
      }
      Store.atomic(marker, version.getBytes(StandardCharsets.UTF_8));
    }
    initialized = true;
  }

  YoutubeDLRequest request(String url) throws Exception {
    if (Store.origin(url).isEmpty()) throw new Exception("Нужна ссылка HTTP(S)");
    if(!foreground)throw new InterruptedIOException("Браузер свёрнут");
    init();
    if(!foreground || Thread.currentThread().isInterrupted())throw new InterruptedIOException("Отменено");
    YoutubeDLRequest r = new YoutubeDLRequest(url);
    r.addOption("--no-playlist");
    r.addOption("--remote-components", "ejs:github");
    String proxy = vpn.mediaProxy();
    if (!proxy.isEmpty()) r.addOption("--proxy", proxy);
    r.addOption("--socket-timeout", "20");
    return r;
  }

  void download(String url, String mode, DownloadUi ui) {
    String id = UUID.randomUUID().toString();
    jobs.put(id, "В очереди");
    activeProcesses.add(id);
    ui.update(id,"Видео",-1,"progress","Подготовка…",null,()->cancel(id));
    worker.execute(() -> {
      File dir = new File(context.getCacheDir(), "download-" + id);
      dir.mkdirs();
      try {
        if(cancelled.contains(id))throw new InterruptedIOException("Отменено");
        YoutubeDLRequest r = request(url);
        r.addOption("-o", new File(dir, "%(title).100B [%(id)s].%(ext)s").getAbsolutePath());
        r.addOption("--restrict-filenames");
        if (mode.equals("audio")) {
          r.addOption("-f", "ba/b");
          r.addOption("-x");
          r.addOption("--audio-format", "mp3");
        } else if (mode.equals("quick")) r.addOption("-f", "b[ext=mp4]/b");
        else {
          r.addOption(
              "-f",
              mode.equals("720")
                  ? "bv*[height<=720]+ba/b[height<=720]/b"
                  : "bv*[height<=1080]+ba/b[height<=1080]/b");
          r.addOption("--merge-output-format", "mp4");
        }
        jobs.put(id, "Скачивание…");
        ui.update(id,"Видео",-1,"progress","Получение файла…",null,()->cancel(id));
        final long[] lastUpdate={0};
        if(cancelled.contains(id)||!foreground)throw new InterruptedIOException("Отменено");
        YoutubeDL.getInstance()
            .execute(
                r,
                id,
                (progress, eta, line) -> {
                  jobs.put(id, Math.round(progress) + "% · " + eta + " с");
                  long now=android.os.SystemClock.elapsedRealtime();
                  if(now-lastUpdate[0]>=180){lastUpdate[0]=now;ui.update(id,"Видео",Math.round(progress),"progress",Math.round(progress)+"% · осталось "+eta+" с",null,()->cancel(id));}
                  return kotlin.Unit.INSTANCE;
                });
        File[] files = dir.listFiles();
        if (files == null || files.length == 0) throw new IOException("Файл не создан");
        if(cancelled.contains(id))throw new InterruptedIOException("Отменено");
        int count = 0;
        android.net.Uri savedUri=null;String savedName="Видео";
        for (File f : files)
          if (!f.getName().endsWith(".part") && !f.getName().endsWith(".ytdl")) {
            savedUri=publish(f);savedName=f.getName();
            count++;
          }
        if (count == 0) throw new IOException("Скачивание не завершено");
        jobs.put(id, "Готово · Download/MRX");
        ui.update(id,savedName,100,"completed","Сохранено в Download/MRX",savedUri,null);
      } catch (Exception e) {
        jobs.put(id, "Ошибка: " + e.getMessage());
        ui.update(id,"Видео",0,cancelled.contains(id)?"cancelled":"error",cancelled.contains(id)?"Отменено":e.getMessage(),null,null);
      } finally {
        activeProcesses.remove(id);cancelled.remove(id);
        deleteTree(dir);
      }
    });
  }

  static String mimeType(String name) {
    int dot = name.lastIndexOf('.');
    String type = dot < 0 ? null : android.webkit.MimeTypeMap.getSingleton()
        .getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
    return type == null ? "application/octet-stream" : type;
  }

  android.net.Uri publish(File file) throws Exception {
    if (android.os.Build.VERSION.SDK_INT >= 29) {
      ContentValues v = new ContentValues();
      v.put(MediaStore.Downloads.DISPLAY_NAME, file.getName());
      v.put(
          MediaStore.Downloads.MIME_TYPE,
          mimeType(file.getName()));
      v.put(MediaStore.Downloads.RELATIVE_PATH, "Download/MRX");
      v.put(MediaStore.Downloads.IS_PENDING, 1);
      android.net.Uri uri =
          context.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
      if (uri == null) throw new IOException("Не удалось создать загрузку");
      try (OutputStream out = context.getContentResolver().openOutputStream(uri);
          InputStream in = new FileInputStream(file)) {
        Io.copy(in, out);
      } catch (Exception e) {
        context.getContentResolver().delete(uri, null, null);
        throw e;
      }
      v.clear();
      v.put(MediaStore.Downloads.IS_PENDING, 0);
      context.getContentResolver().update(uri, v, null, null);
      return uri;
    } else {
      File dst =
          new File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), file.getName());
      Files.copy(file.toPath(), dst.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
      return androidx.core.content.FileProvider.getUriForFile(context, context.getPackageName()+".files",dst);
    }
  }

  JSONArray subtitles(String url) throws Exception {
    File dir = new File(context.getCacheDir(), "subs-" + UUID.randomUUID());
    dir.mkdirs();
    String processId="subs-"+dir.getName();activeProcesses.add(processId);
    try {
      YoutubeDLRequest r = request(url);
      r.addOption("--skip-download");
      r.addOption("--write-subs");
      r.addOption("--write-auto-subs");
      r.addOption("--sub-langs", "ru,ru-orig");
      r.addOption("--sub-format", "json3");
      r.addOption("-o", new File(dir, "s.%(ext)s").getAbsolutePath());
      YoutubeDL.getInstance().execute(r, processId, null);
      File[] files = dir.listFiles((d, n) -> n.endsWith(".json3"));
      if (files == null || files.length == 0)
        throw new Exception("У видео нет русских или переведённых субтитров");
      File chosen = files[0];
      for (File f : files) if (f.getName().equals("s.ru.json3")) chosen = f;
      return cues(
          new JSONObject(new String(Files.readAllBytes(chosen.toPath()), StandardCharsets.UTF_8)));
    } finally {
      activeProcesses.remove(processId);cancelled.remove(processId);
      deleteTree(dir);
    }
  }

  static JSONArray cues(JSONObject json) throws Exception {
    JSONArray events = json.optJSONArray("events"), out = new JSONArray();
    if (events == null) return out;
    String last = "";
    for (int i = 0; i < events.length(); i++) {
      JSONObject ev = events.getJSONObject(i);
      JSONArray segs = ev.optJSONArray("segs");
      if (segs == null || !ev.has("tStartMs")) continue;
      StringBuilder text = new StringBuilder();
      for (int j = 0; j < segs.length(); j++) text.append(segs.getJSONObject(j).optString("utf8"));
      String t =
          text.toString()
              .replaceAll("\\[[^]]*]", " ")
              .replaceAll("[♪♫]", " ")
              .replaceAll("\\s+", " ")
              .trim();
      if (t.isEmpty() || t.equals(last)) continue;
      double start = ev.getDouble("tStartMs") / 1000,
          end = start + ev.optDouble("dDurationMs", 2000) / 1000;
      out.put(new JSONObject().put("start", start).put("end", end).put("text", t));
      last = t;
    }
    return out;
  }

  static void deleteTree(File f) {
    File[] children = f.listFiles();
    if (children != null) for (File c : children) deleteTree(c);
    f.delete();
  }

  void cancel(String id) {
    cancelled.add(id);
    YoutubeDL.getInstance().destroyProcessById(id);
    jobs.put(id, "Отменено");
  }

  void setForeground(boolean value){foreground=value;if(!value)cancelAll();}
  void cancelAll() { for(String id:activeProcesses) cancel(id); }

  void close() {
    cancelAll();
    worker.shutdownNow();
  }
}
