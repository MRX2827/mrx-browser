package app.electron.browser;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import androidx.webkit.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.*;
import org.json.*;
import org.jsoup.Jsoup;

/** App browser proxy with an Xray process and persistent fail-closed intent. */
public final class VpnManager {
  final Context context;
  final Store store;
  final Handler main = new Handler(Looper.getMainLooper());
  final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
  volatile Process core;
  volatile boolean enabled, on;
  volatile boolean foreground = true, closed;
  ScheduledFuture<?> watchTask;
  final Set<Process> probeProcesses=ConcurrentHashMap.newKeySet();
  final Set<HttpURLConnection> connections=ConcurrentHashMap.newKeySet();
  volatile String status = "Отключено";
  Runnable changed = () -> {};
  private volatile boolean stopping = false;
  private int failed = 0;
  private String activeLink = "";
  final Map<String, Long> pings = new ConcurrentHashMap<>();
  static final int SOCKS = 10808, HTTP = 10809;

  VpnManager(Context c, Store s) {
    context = c;
    store = s;
    enabled = store.bool("vpnEnabled", false);
  }

  synchronized void startWatch() {
    if (watchTask!=null || closed || !foreground || !enabled || !on) return;
    watchTask=worker.scheduleWithFixedDelay(()->{
      if(!foreground || !enabled || !on)return;
      try {fetch("https://www.gstatic.com/generate_204",8000);failed=0;}
      catch(Exception e){if(++failed>=2){failed=0;if(foreground&&enabled)connectBest();}}
    },30,30,TimeUnit.SECONDS);
  }
  synchronized void stopWatch(){if(watchTask!=null)watchTask.cancel(true);watchTask=null;}
  void setForeground(boolean active) {
    foreground=active;
    if(closed)return;
    if(!active){
      stopWatch();
      for(HttpURLConnection c:connections)c.disconnect();connections.clear();
      for(Process p:probeProcesses)p.destroyForcibly();probeProcesses.clear();
      Process p=core;core=null;on=false;if(p!=null)p.destroyForcibly();
      if(enabled)state("VPN приостановлен. Трафик заблокирован");
    } else if(enabled && !on) {
      if(activeLink.isEmpty())activeLink=store.string("vpnActive","");
      if(!activeLink.isEmpty())connect(activeLink); else connectBest();
    }
  }

  void state(String s) {
    status = s;
    main.post(changed);
  }

  void proxy(boolean block, Runnable done) {
    main.post(() -> {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
        state("Android System WebView не поддерживает прокси. Обновите его.");
        return;
      }
      if (block) {
        ProxyConfig cfg =
            new ProxyConfig.Builder()
                .addProxyRule("http://127.0.0.1:" + HTTP)
                .removeImplicitRules()
                .build();
        ProxyController.getInstance().setProxyOverride(cfg, Runnable::run, () -> main.post(done));
      } else ProxyController.getInstance().clearProxyOverride(Runnable::run, () -> main.post(done));
    });
  }

  void initialize(Runnable done) {
    proxy(
        enabled,
        () -> {
          done.run();
          if (enabled && foreground) { activeLink=store.string("vpnActive",""); if(activeLink.isEmpty())connectBest();else connect(activeLink); }
        });
  }

  void stopCore() {
    stopping = true;
    Process p = core;
    core = null;
    on = false;
    if (p != null) {
      p.destroy();
      try {
        p.waitFor(1500, TimeUnit.MILLISECONDS);
      } catch (Exception ignored) {
      }
      if (p.isAlive()) p.destroyForcibly();
    }
    stopping = false;
  }

  void disconnect() {
    stopWatch();
    enabled = false;
    try {
      store.put("vpnEnabled", false);
    } catch (Exception e) {
      state(e.getMessage());
    }
    worker.execute(() -> {
      stopCore();
      proxy(false, () -> state("Отключено"));
    });
  }

  void connect(String link) {
    enableThen(() -> connectNow(link, true));
  }

  void connectBest() {
    enableThen(() -> {
      JSONArray list = store.array("vpnProfiles");
      String error = "Нет рабочих серверов";
      try {
        checkAll();
      } catch (Exception ignored) {
      }
      List<String> candidates = new ArrayList<>();
      for (int i = 0; i < list.length(); i++)
        candidates.add(list.optJSONObject(i).optString("link"));
      candidates.sort(Comparator.comparingLong(l -> pings.getOrDefault(l, Long.MAX_VALUE)));
      for (String link : candidates) {
        if (!enabled || !foreground || closed) return;
        if (connectNow(link, false)) return;
      }
      state(error + ". Трафик заблокирован");
    });
  }

  private void enableThen(Runnable task) {
    if(closed || !foreground)return;
    enabled = true;
    try {
      store.put("vpnEnabled", true);
    } catch (Exception e) {
      state(e.getMessage());
      return;
    }
    state("Подключение…");
    proxy(true, () -> {if(!closed&&foreground)worker.execute(task);});
  }

  private boolean connectNow(String link, boolean manual) {
    if (!enabled || !foreground || closed) return false;
    stopCore();
    state("Подключение: " + VpnConfig.name(link));
    try {
      JSONObject conf = VpnConfig.config(link, SOCKS, HTTP, store.bool("bypassLan", true));
      File file = new File(context.getFilesDir(), "xray-config.json");
      Store.atomic(file, conf.toString().getBytes(StandardCharsets.UTF_8));
      File exe = new File(context.getApplicationInfo().nativeLibraryDir, "libxray.so");
      Process p =
          new ProcessBuilder(exe.getAbsolutePath(), "run", "-c", file.getAbsolutePath())
              .directory(context.getFilesDir())
              .redirectErrorStream(true)
              .start();
      core = p;
      if(!foreground||closed||!enabled){p.destroyForcibly();throw new InterruptedIOException("Отменено");}
      Thread logs =
          new Thread(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
              while (r.readLine() != null) {}
            } catch (Exception ignored) {
            }
          });
      logs.setDaemon(true);
      logs.start();
      long until = System.currentTimeMillis() + 8000;
      boolean ready = false;
      while (System.currentTimeMillis() < until && p.isAlive() && enabled && foreground && !closed) {
        try (Socket s = new Socket()) {
          s.connect(new InetSocketAddress("127.0.0.1", HTTP), 200);
          ready = true;
          break;
        } catch (Exception e) {
          Thread.sleep(100);
        }
      }
      if (!ready || !enabled || !foreground || closed) throw new IOException("Ядро VPN не запустилось");
      fetch("https://www.gstatic.com/generate_204", 8000);
      if (!enabled || !foreground || closed) {
        stopCore();
        return false;
      }
      on = true;
      startWatch();
      activeLink = link;
      store.put("vpnActive", link);
      state("Защищено · " + VpnConfig.name(link));
      Thread watch =
          new Thread(() -> {
            try {
              p.waitFor();
            } catch (Exception ignored) {
            }
            if (core == p && enabled && foreground && !closed && !stopping) {
              on = false;
              state("Соединение оборвалось. Трафик заблокирован");
              connectBest();
            }
          });
      watch.setDaemon(true);
      watch.start();
      return true;
    } catch (Exception e) {
      stopCore();
      state("Ошибка VPN: " + e.getMessage() + ". Трафик заблокирован");
      return false;
    }
  }

  HttpURLConnection open(String url, int timeout) throws Exception {
    URL u = new URL(url);
    if (!Set.of("http", "https").contains(u.getProtocol())) throw new IOException("Только HTTP(S)");
    Proxy proxy =
        enabled
            ? new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", HTTP))
            : Proxy.NO_PROXY;
    HttpURLConnection c = (HttpURLConnection) u.openConnection(proxy);
    c.setConnectTimeout(timeout);
    c.setReadTimeout(timeout);
    c.setRequestProperty("User-Agent", "Mozilla/5.0 Electron/1.5.0");
    c.setInstanceFollowRedirects(true);
    return c;
  }

  String fetch(String url, int timeout) throws Exception {
    if(!foreground || closed || Thread.currentThread().isInterrupted())throw new InterruptedIOException("Браузер свёрнут");
    HttpURLConnection c = open(url, timeout);
    connections.add(c);
    try {
      int code = c.getResponseCode();
      if (code >= 400) throw new IOException("HTTP " + code);
      try (InputStream in = c.getInputStream()) {
        byte[] b = Io.read(in, 16 * 1024 * 1024);
        if (b.length > 16 * 1024 * 1024) throw new IOException("Ответ слишком большой");
        return new String(b, StandardCharsets.UTF_8);
      }
    } finally {
      c.disconnect();connections.remove(c);
    }
  }

  String mediaProxy() throws Exception {
    if (enabled && !on) throw new Exception("VPN не подключён. Kill switch блокирует загрузку");
    return enabled ? "socks5h://127.0.0.1:" + SOCKS : "";
  }

  int add(String text) throws Exception {
    LinkedHashSet<String> links = new LinkedHashSet<>();
    List<String> sources = new ArrayList<>();
    for (String token : text.trim().split("\\s+")) {
      if (token.startsWith("#")) continue;
      if (token.matches("https?://.*") && isSource(token)) {
        sources.add(token);
        String body = fetch(token, 20000);
        extract(body, links);
        if (links.isEmpty() && body.contains("<")) {
          var doc = Jsoup.parse(body, token);
          int count = 0;
          for (var a : doc.select("a[href]")) {
            String href = a.absUrl("href");
            if (href.contains("/keys/")
                && new URL(href).getHost().equals(new URL(token).getHost())
                && count++ < 100) {
              try {
                extract(fetch(href, 15000), links);
              } catch (Exception ignored) {
              }
            }
          }
        }
      } else extract(token, links);
    }
    JSONArray old = store.array("vpnProfiles");
    Set<String> known = new HashSet<>();
    for (int i = 0; i < old.length(); i++) known.add(old.getJSONObject(i).optString("link"));
    int n = 0;
    for (String link : links) {
      try {
        VpnConfig.outbound(link);
        if (known.add(link)) {
          old.put(new JSONObject().put("link", link).put("name", VpnConfig.name(link)));
          n++;
        }
      } catch (Exception ignored) {
      }
    }
    store.put("vpnProfiles", old);
    JSONArray subs = store.array("vpnSources");
    Set<String> have = new HashSet<>();
    for (int i = 0; i < subs.length(); i++) have.add(subs.optString(i));
    for (String source : sources) if (have.add(source)) subs.put(source);
    store.put("vpnSources", subs);
    if (n == 0 && sources.isEmpty()) throw new Exception("Поддерживаемые ключи не найдены");
    return n;
  }

  static boolean isSource(String raw) {
    try {
      URI u = new URI(raw);
      return u.getRawUserInfo() == null
          && ((u.getPath() != null && !u.getPath().equals("/") && !u.getPath().isEmpty())
              || u.getQuery() != null
              || u.getPort() < 0);
    } catch (Exception e) {
      return false;
    }
  }

  static void extract(String text, Set<String> out) {
    text = org.jsoup.parser.Parser.unescapeEntities(text, false);
    if (!text.contains("://")) {
      try {
        text = VpnConfig.b64(text);
      } catch (Exception ignored) {
      }
    }
    Matcher m =
        Pattern.compile(
                "(?:vless|vmess|trojan|ss|socks5?|https?)://[^\\s<>\\\"']+",
                Pattern.CASE_INSENSITIVE)
            .matcher(text);
    while (m.find()) {
      String l = m.group();
      if (!l.startsWith("http") || !isSource(l)) out.add(l);
    }
  }

  long probe(String link) throws Exception {
    if(!foreground||closed||Thread.currentThread().isInterrupted())throw new InterruptedIOException("Отменено");
    int socks, http;
    try (ServerSocket a = new ServerSocket(0);
        ServerSocket b = new ServerSocket(0)) {
      socks = a.getLocalPort();
      http = b.getLocalPort();
    }
    File cfg = new File(context.getCacheDir(), "probe-" + UUID.randomUUID() + ".json");
    Process p = null;
    try {
      Store.atomic(
          cfg,
          VpnConfig.config(link, socks, http, false).toString().getBytes(StandardCharsets.UTF_8));
      File exe = new File(context.getApplicationInfo().nativeLibraryDir, "libxray.so");
      p =
          new ProcessBuilder(exe.getAbsolutePath(), "run", "-c", cfg.getAbsolutePath())
              .redirectErrorStream(true)
              .start();
      probeProcesses.add(p);
      if(!foreground||closed){p.destroyForcibly();throw new InterruptedIOException("Отменено");}
      Process running = p;
      Thread drain =
          new Thread(() -> {
            try {
              Io.copy(running.getInputStream(), null);
            } catch (Exception ignored) {
            }
          });
      drain.setDaemon(true);
      drain.start();
      long until = System.currentTimeMillis() + 8000;
      boolean ready = false;
      while (p.isAlive() && System.currentTimeMillis() < until) {
        try (Socket socket = new Socket()) {
          socket.connect(new InetSocketAddress("127.0.0.1", http), 150);
          ready = true;
          break;
        } catch (Exception e) {
          Thread.sleep(100);
        }
      }
      if (!ready) throw new IOException("Ядро не запустилось");
      long start = System.currentTimeMillis();
      HttpURLConnection c =
          (HttpURLConnection)
              new URL("https://www.gstatic.com/generate_204")
                  .openConnection(
                      new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", http)));
      try {
        c.setConnectTimeout(6000);
        c.setReadTimeout(6000);
        if (c.getResponseCode() >= 400) throw new IOException("Нет ответа");
        return System.currentTimeMillis() - start;
      } finally {
        c.disconnect();
      }
    } finally {
      if (p != null) {p.destroyForcibly();probeProcesses.remove(p);}
      cfg.delete();
    }
  }

  String checkAll() throws Exception {
    JSONArray list = store.array("vpnProfiles");
    ExecutorService probes = Executors.newFixedThreadPool(4);
    List<Future<String>> futures = new ArrayList<>();
    try {
      for (int i = 0; i < list.length(); i++) {
        JSONObject profile = list.getJSONObject(i);
        String link = profile.getString("link");
        futures.add(
            probes.submit(() -> {
              try {
                long ms = probe(link);
                pings.put(link, ms);
                return VpnConfig.name(link) + ": " + ms + " мс";
              } catch (Exception e) {
                pings.put(link, Long.MAX_VALUE);
                return VpnConfig.name(link) + ": нет ответа";
              }
            }));
      }
      StringBuilder result = new StringBuilder();
      for (Future<String> f : futures) result.append(f.get()).append('\n');
      return result.length() == 0 ? "Серверов пока нет" : result.toString();
    } finally {
      probes.shutdownNow();
    }
  }

  int refresh() throws Exception {
    int n = 0;
    JSONArray sources = store.array("vpnSources");
    for (int i = 0; i < sources.length(); i++) n += add(sources.optString(i));
    return n;
  }

  void close() {
    setForeground(false);closed=true;stopWatch();
    enabled = false;
    worker.shutdownNow();
    stopCore();
  }
}
