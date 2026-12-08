package app.electron.browser;

import static org.junit.Assert.*;

import android.content.*;
import android.net.Uri;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.json.*;
import org.junit.*;
import org.junit.runner.RunWith;

/** Explicitly invoked device checks, using synthetic data and a local test server. */
@RunWith(AndroidJUnit4.class)
public class DeviceSmokeTest {
  @Test
  public void nativeComponentsVaultAndBrowser() throws Exception {
    var instrumentation = InstrumentationRegistry.getInstrumentation();
    Context c = instrumentation.getTargetContext();
    Process p =
        new ProcessBuilder(c.getApplicationInfo().nativeLibraryDir + "/libxray.so", "version")
            .redirectErrorStream(true)
            .start();
    String version = new String(Io.read(p.getInputStream(), 100000), StandardCharsets.UTF_8);
    assertEquals(version, 0, p.waitFor());
    assertTrue(version.contains("Xray"));
    Store store = new Store(c);
    File vault = new File(c.getFilesDir(), "passwords.aes");
    byte[] saved = vault.exists() ? java.nio.file.Files.readAllBytes(vault.toPath()) : null;
    try {
      store.addPassword("https://synthetic-test.invalid", "test", "  synthetic-password  ");
      assertEquals(
          "  synthetic-password  ",
          store.matches("https://synthetic-test.invalid").get(0).getString("password"));
      assertTrue(store.matches("https://other.invalid").isEmpty());
      assertFalse(
          new String(java.nio.file.Files.readAllBytes(vault.toPath()), StandardCharsets.ISO_8859_1)
              .contains("synthetic-password"));
    } finally {
      if (saved == null) vault.delete();
      else Store.atomic(vault, saved);
    }
    MediaTools media = new MediaTools(c, null);
    media.init();
    assertTrue(new File(c.getApplicationInfo().nativeLibraryDir, "libffmpeg.so").exists());
    assertTrue(new File(c.getApplicationInfo().nativeLibraryDir, "libpython.so").exists());
    ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
    AtomicInteger hits = new AtomicInteger();
    Thread web =
        new Thread(() -> {
          while (!server.isClosed())
            try (Socket s = server.accept()) {
              hits.incrementAndGet();
              BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream()));
              String first = r.readLine(), line;
              while ((line = r.readLine()) != null && !line.isEmpty()) {}
              boolean video = first != null && first.contains("sample.mp4");
              byte[] html =
                  video
                      ? readSample()
                      : "<html><title>Electron test OK</title><body>OK<input type=password></body></html>"
                          .getBytes(StandardCharsets.UTF_8);
              s.getOutputStream()
                  .write(
                      ("HTTP/1.1 200 OK\r\nContent-Length: "
                              + html.length
                              + "\r\nContent-Type: "
                              + (video ? "video/mp4" : "text/html")
                              + "\r\nConnection: close\r\n\r\n")
                          .getBytes());
              s.getOutputStream().write(html);
            } catch (Exception ignored) {
            }
        });
    web.setDaemon(true);
    web.start();
    String url = "http://127.0.0.1:" + server.getLocalPort() + "/";
    Intent intent =
        new Intent(c, MainActivity.class)
            .setData(Uri.parse(url))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    MainActivity activity = (MainActivity) instrumentation.startActivitySync(intent);
    try {
      long until = System.currentTimeMillis() + 20000;
      while (System.currentTimeMillis() < until) {
        AtomicReference<String> title = new AtomicReference<>();
        instrumentation.runOnMainSync(
            () -> title.set(activity.current == null ? "" : activity.current.web.getTitle()));
        if ("Electron test OK".equals(title.get())) break;
        Thread.sleep(200);
      }
      assertEquals("\"undefined\"", eval(activity, "typeof RTCPeerConnection"));
      assertEquals("\"OK\"", eval(activity, "document.body.childNodes[0].textContent"));
      MediaTools downloader = new MediaTools(c, activity.vpn);
      File output = new File(c.getCacheDir(), "synthetic-audio.mp3");
      try {
        var request = downloader.request(url + "sample.mp4");
        request.addOption("-x");
        request.addOption("--audio-format", "mp3");
        request.addOption(
            "-o", new File(c.getCacheDir(), "synthetic-audio.%(ext)s").getAbsolutePath());
        com.yausername.youtubedl_android.YoutubeDL.getInstance()
            .execute(request, "device-media-test", null);
        assertTrue("yt-dlp and FFmpeg must create MP3", output.length() > 1000);
      } finally {
        output.delete();
        downloader.close();
      }
      nativeTunnel(c, url);
      AtomicReference<String> exception = new AtomicReference<>();
      CountDownLatch configured = new CountDownLatch(1);
      activity.vpn.enabled = true;
      activity.vpn.proxy(true, configured::countDown);
      assertTrue(configured.await(5, TimeUnit.SECONDS));
      int before = hits.get();
      instrumentation.runOnMainSync(() -> activity.current.web.loadUrl(url + "?blocked=1"));
      Thread.sleep(2000);
      assertEquals("Kill switch must prevent even local implicit bypass", before, hits.get());
      activity.vpn.enabled = false;
      CountDownLatch cleared = new CountDownLatch(1);
      activity.vpn.proxy(false, cleared::countDown);
      assertTrue(cleared.await(5, TimeUnit.SECONDS));
      instrumentation.runOnMainSync(() -> activity.current.web.loadUrl(url + "?direct=1"));
      Thread.sleep(1200);
      assertTrue(hits.get() > before);
    } finally {
      instrumentation.runOnMainSync(activity::finish);
      server.close();
      media.close();
    }
  }

  static byte[] readSample() {
    try (InputStream in =
        InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("sample.mp4")) {
      return Io.read(in, 1000000);
    } catch (Exception e) {
      throw new RuntimeException(e);
    }
  }

  static int port() throws Exception {
    try (ServerSocket s = new ServerSocket(0)) {
      return s.getLocalPort();
    }
  }

  static void drain(Process p) {
    Thread t =
        new Thread(() -> {
          try {
            Io.copy(p.getInputStream(), null);
          } catch (Exception ignored) {
          }
        });
    t.setDaemon(true);
    t.start();
  }

  static void waitPort(int port) throws Exception {
    long until = System.currentTimeMillis() + 8000;
    while (System.currentTimeMillis() < until) {
      try (Socket s = new Socket()) {
        s.connect(new InetSocketAddress("127.0.0.1", port), 200);
        return;
      } catch (Exception e) {
        Thread.sleep(100);
      }
    }
    throw new IOException("No local Xray listener");
  }

  static void nativeTunnel(Context context, String target) throws Exception {
    int inbound = port(), socks = port(), http = port();
    String id = "9f8e675c-5941-44ac-87e7-09c329b3b280";
    JSONObject server =
        VpnConfig.obj(
            "log",
            VpnConfig.obj("loglevel", "warning"),
            "inbounds",
            VpnConfig.arr(
                VpnConfig.obj(
                    "listen",
                    "127.0.0.1",
                    "port",
                    inbound,
                    "protocol",
                    "vless",
                    "settings",
                    VpnConfig.obj(
                        "clients", VpnConfig.arr(VpnConfig.obj("id", id)), "decryption", "none"))),
            "outbounds",
            VpnConfig.arr(
                VpnConfig.obj(
                    "protocol",
                    "freedom",
                    "settings",
                    VpnConfig.obj("finalRules", VpnConfig.arr(VpnConfig.obj("action", "allow"))))));
    File sf = new File(context.getCacheDir(), "test-server.json"),
        cf = new File(context.getCacheDir(), "test-client.json");
    Process sp = null, cp = null;
    try {
      Store.atomic(sf, server.toString().getBytes(StandardCharsets.UTF_8));
      Store.atomic(
          cf,
          VpnConfig.config(
                  "vless://" + id + "@127.0.0.1:" + inbound + "?security=none", socks, http, false)
              .toString()
              .getBytes(StandardCharsets.UTF_8));
      String exe = context.getApplicationInfo().nativeLibraryDir + "/libxray.so";
      sp =
          new ProcessBuilder(exe, "run", "-c", sf.getAbsolutePath())
              .redirectErrorStream(true)
              .start();
      drain(sp);
      waitPort(inbound);
      cp =
          new ProcessBuilder(exe, "run", "-c", cf.getAbsolutePath())
              .redirectErrorStream(true)
              .start();
      drain(cp);
      waitPort(http);
      HttpURLConnection connection =
          (HttpURLConnection)
              new URL(target + "?tunnel=1")
                  .openConnection(
                      new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", http)));
      connection.setConnectTimeout(5000);
      connection.setReadTimeout(5000);
      try {
        assertEquals(200, connection.getResponseCode());
        assertTrue(
            new String(Io.read(connection.getInputStream(), 100000), StandardCharsets.UTF_8)
                .contains("Electron test OK"));
      } finally {
        connection.disconnect();
      }
    } finally {
      if (cp != null) cp.destroy();
      if (sp != null) sp.destroy();
      sf.delete();
      cf.delete();
    }
  }

  static String eval(MainActivity a, String script) throws Exception {
    CountDownLatch latch = new CountDownLatch(1);
    AtomicReference<String> result = new AtomicReference<>();
    InstrumentationRegistry.getInstrumentation()
        .runOnMainSync(() ->
            a.current.web.evaluateJavascript(
                script,
                s -> {
                  result.set(s);
                  latch.countDown();
                }));
    assertTrue(latch.await(10, TimeUnit.SECONDS));
    return result.get();
  }
}
