package app.electron.browser;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyStore;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

/** Local browser data and a fail-closed Android Keystore credential vault. */
public final class Store {
  final Context context;
  JSONObject data;
  private final File dataFile, secretFile;
  private static final String ALIAS = "electron.browser.passwords.v1";

  public Store(Context c) throws Exception {
    context = c;
    dataFile = new File(c.getFilesDir(), "browser.json");
    secretFile = new File(c.getFilesDir(), "passwords.aes");
    data =
        dataFile.exists()
            ? new JSONObject(
                new String(Files.readAllBytes(dataFile.toPath()), StandardCharsets.UTF_8))
            : new JSONObject();
    if (!data.has("bookmarks")) data.put("bookmarks", new JSONArray());
    if (!data.has("history")) data.put("history", new JSONArray());
  }

  synchronized void save() throws Exception {
    atomic(dataFile, data.toString().getBytes(StandardCharsets.UTF_8));
  }

  static void atomic(File f, byte[] bytes) throws Exception {
    File tmp = new File(f.getPath() + ".tmp");
    try (FileOutputStream out = new FileOutputStream(tmp)) {
      out.write(bytes);
      out.getFD().sync();
    }
    java.nio.file.Files.move(
        tmp.toPath(),
        f.toPath(),
        java.nio.file.StandardCopyOption.REPLACE_EXISTING,
        java.nio.file.StandardCopyOption.ATOMIC_MOVE);
  }

  synchronized JSONArray array(String key) {
    return data.optJSONArray(key) == null ? new JSONArray() : data.optJSONArray(key);
  }

  synchronized boolean bool(String key, boolean fallback) {
    return data.optBoolean(key, fallback);
  }

  synchronized String string(String key, String fallback) {
    return data.optString(key, fallback);
  }

  synchronized void put(String k, Object v) throws Exception {
    data.put(k, v);
    save();
  }

  synchronized void history(String url, String title) throws Exception {
    if (origin(url).isEmpty()) return;
    JSONArray old = array("history");
    long now=System.currentTimeMillis();
    JSONObject first=old.optJSONObject(0);
    boolean same=first!=null && url.equals(first.optString("url")) && now-first.optLong("time")<30000;
    JSONArray a = new JSONArray();
    a.put(
        new JSONObject()
            .put("url", url)
            .put("title", title)
            .put("time", same?first.optLong("time"):now));
    for (int i = same?1:0; i < old.length() && a.length()<1500; i++) {
      JSONObject o = old.getJSONObject(i);
      a.put(o);
    }
    put("history", a);
  }

  synchronized void bookmark(String url, String title) throws Exception {
    if (origin(url).isEmpty()) throw new Exception("Откройте сайт");
    JSONArray a = array("bookmarks");
    for (int i = 0; i < a.length(); i++)
      if (url.equals(a.getJSONObject(i).optString("url"))) return;
    a.put(new JSONObject().put("url", url).put("title", title));
    put("bookmarks", a);
  }

  public static String origin(String raw) {
    try {
      URI u = new URI(raw);
      String scheme = u.getScheme();
      if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return "";
      String h = u.getHost();
      if (h == null || h.isEmpty()) return "";
      int p = u.getPort();
      if (p == 80 && scheme.equalsIgnoreCase("http")
          || p == 443 && scheme.equalsIgnoreCase("https")) p = -1;
      return scheme.toLowerCase(Locale.ROOT)
          + "://"
          + h.toLowerCase(Locale.ROOT)
          + (p < 0 ? "" : ":" + p);
    } catch (Exception e) {
      return "";
    }
  }

  private SecretKey key() throws Exception {
    KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
    ks.load(null);
    if (!ks.containsAlias(ALIAS)) {
      KeyGenerator kg =
          KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
      kg.init(
          new KeyGenParameterSpec.Builder(
                  ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .build());
      kg.generateKey();
    }
    return (SecretKey) ks.getKey(ALIAS, null);
  }

  synchronized JSONArray passwords() throws Exception {
    if (!secretFile.exists()) return new JSONArray();
    byte[] all = Files.readAllBytes(secretFile.toPath());
    if (all.length < 29) throw new IOException("Хранилище паролей повреждено");
    Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
    c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Arrays.copyOf(all, 12)));
    return new JSONArray(
        new String(c.doFinal(Arrays.copyOfRange(all, 12, all.length)), StandardCharsets.UTF_8));
  }

  synchronized void savePasswords(JSONArray a) throws Exception {
    Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
    c.init(Cipher.ENCRYPT_MODE, key());
    byte[] enc = c.doFinal(a.toString().getBytes(StandardCharsets.UTF_8)), iv = c.getIV();
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.write(iv);
    out.write(enc);
    atomic(secretFile, out.toByteArray());
  }

  synchronized List<JSONObject> matches(String url) throws Exception {
    String site = origin(url);
    List<JSONObject> out = new ArrayList<>();
    if (site.isEmpty()) return out;
    JSONArray all = passwords();
    for (int i = 0; i < all.length(); i++) {
      JSONObject p = all.getJSONObject(i);
      if (site.equals(origin(p.optString("url")))) out.add(p);
    }
    return out;
  }

  synchronized void addPassword(String url, String user, String password) throws Exception {
    if (origin(url).isEmpty()) throw new Exception("Нужен корректный HTTP(S)-адрес сайта");
    JSONArray a = passwords();
    for (int i = 0; i < a.length(); i++) {
      JSONObject p = a.getJSONObject(i);
      if (origin(url).equals(origin(p.optString("url"))) && user.equals(p.optString("username"))) {
        p.put("password", password);
        savePasswords(a);
        return;
      }
    }
    a.put(
        new JSONObject()
            .put("id", UUID.randomUUID().toString())
            .put("url", url)
            .put("username", user)
            .put("password", password));
    savePasswords(a);
  }

  public static List<List<String>> csv(String text) {
    List<List<String>> rows = new ArrayList<>();
    List<String> row = new ArrayList<>();
    StringBuilder f = new StringBuilder();
    boolean quoted = false;
    text = text.replaceFirst("^\\uFEFF", "");
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (quoted) {
        if (c == '"') {
          if (i + 1 < text.length() && text.charAt(i + 1) == '"') {
            f.append('"');
            i++;
          } else quoted = false;
        } else f.append(c);
      } else if (c == '"') quoted = true;
      else if (c == ',') {
        row.add(f.toString());
        f.setLength(0);
      } else if (c == '\n' || c == '\r') {
        if (c == '\r' && i + 1 < text.length() && text.charAt(i + 1) == '\n') i++;
        row.add(f.toString());
        f.setLength(0);
        rows.add(row);
        row = new ArrayList<>();
      } else f.append(c);
    }
    if (f.length() > 0 || !row.isEmpty()) {
      row.add(f.toString());
      rows.add(row);
    }
    return rows;
  }

  synchronized int importPasswords(String text) throws Exception {
    List<List<String>> rows = csv(text);
    if (rows.size() < 2) throw new Exception("Пустой CSV");
    List<String> h = new ArrayList<>();
    for (String s : rows.get(0)) h.add(s.trim().toLowerCase(Locale.ROOT));
    int u = column(h, "url", "login_uri", "website", "hostname"),
        n = column(h, "username", "login_username", "login", "email"),
        p = column(h, "password", "login_password", "pass");
    if (u < 0 || n < 0 || p < 0) throw new Exception("Нужны столбцы url, username, password");
    // Validate encryption before changing any imported record.
    key();
    JSONArray a = passwords();
    int added = 0;
    for (List<String> r : rows.subList(1, rows.size())) {
      if (r.size() <= Math.max(u, Math.max(n, p))) continue;
      String url = r.get(u);
      if (origin(url).isEmpty()) continue;
      JSONObject found = null;
      for (int i = 0; i < a.length(); i++) {
        JSONObject it = a.getJSONObject(i);
        if (origin(url).equals(origin(it.optString("url")))
            && r.get(n).equals(it.optString("username"))) {
          found = it;
          break;
        }
      }
      if (found == null) {
        found = new JSONObject().put("id", UUID.randomUUID().toString());
        a.put(found);
      }
      found.put("url", url).put("username", r.get(n)).put("password", r.get(p));
      added++;
    }
    savePasswords(a);
    return added;
  }

  private static int column(List<String> h, String... names) {
    for (String n : names) {
      int i = h.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  }

  synchronized String exportPasswords() throws Exception {
    StringBuilder s = new StringBuilder("url,username,password\n");
    JSONArray a = passwords();
    for (int i = 0; i < a.length(); i++) {
      JSONObject p = a.getJSONObject(i);
      s.append(quote(p.optString("url")))
          .append(',')
          .append(quote(p.optString("username")))
          .append(',')
          .append(quote(p.optString("password")))
          .append('\n');
    }
    return s.toString();
  }

  private static String quote(String s) {
    return '"' + s.replace("\"", "\"\"") + '"';
  }
}
