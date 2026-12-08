package app.electron.browser;

import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.*;

/** Xray share-link parser; keeps protocol semantics independent of Android UI. */
public final class VpnConfig {
  static JSONObject obj(Object... kv) throws JSONException {
    JSONObject j = new JSONObject();
    for (int i = 0; i < kv.length; i += 2)
      if (kv[i + 1] != null) j.put(kv[i].toString(), kv[i + 1]);
    return j;
  }

  static JSONArray arr(Object... values) {
    return new JSONArray(Arrays.asList(values));
  }

  static String dec(String s) {
    try {
      return URLDecoder.decode(s, "UTF-8");
    } catch (Exception e) {
      return s;
    }
  }

  static String b64(String s) {
    s = s.replace('-', '+').replace('_', '/').replaceAll("\\s", "");
    return new String(Base64.getDecoder().decode(s), StandardCharsets.UTF_8);
  }

  static Map<String, String> query(String q) {
    Map<String, String> p = new HashMap<>();
    if (q != null)
      for (String pair : q.split("&")) {
        String[] a = pair.split("=", 2);
        p.put(dec(a[0]), a.length > 1 ? dec(a[1]) : "");
      }
    return p;
  }

  static void endpoint(String host, int port) throws Exception {
    if (host == null || host.isBlank() || port < 1 || port > 65535)
      throw new Exception("Некорректный адрес или порт VPN");
  }

  public static JSONObject outbound(String link) throws Exception {
    link = link.trim();
    String scheme = link.substring(0, link.indexOf(":")).toLowerCase(Locale.ROOT);
    if (scheme.equals("vmess")) {
      JSONObject v = new JSONObject(b64(link.substring(8).split("#")[0]));
      String host = v.getString("add");
      int port = Integer.parseInt(v.optString("port"));
      endpoint(host, port);
      Map<String, String> p = new HashMap<>();
      p.put("type", v.optString("net", "tcp"));
      p.put("security", v.optString("tls", "none"));
      for (String key : new String[] {"sni", "host", "path", "alpn", "fp", "mode", "pcs", "vcn"})
        p.put(key, v.optString(key));
      if (p.get("type").equals("grpc")) p.put("serviceName", v.optString("path"));
      return obj(
          "protocol",
          "vmess",
          "settings",
          obj(
              "vnext",
              arr(
                  obj(
                      "address",
                      host,
                      "port",
                      port,
                      "users",
                      arr(
                          obj(
                              "id",
                              v.getString("id"),
                              "alterId",
                              v.optInt("aid"),
                              "security",
                              v.optString("scy", "auto")))))),
          "streamSettings",
          stream(p, "none"));
    }
    if (scheme.equals("ss")) {
      String rest = link.substring(5).split("#")[0].split("\\?")[0];
      if (!rest.contains("@")) rest = b64(rest);
      int at = rest.lastIndexOf('@');
      String ui = rest.substring(0, at);
      if (!dec(ui).contains(":")) ui = b64(ui);
      else ui = dec(ui);
      String[] pair = ui.split(":", 2);
      URI u = new URI("ss://" + rest.substring(at + 1));
      endpoint(u.getHost(), u.getPort());
      return obj(
          "protocol",
          "shadowsocks",
          "settings",
          obj(
              "servers",
              arr(
                  obj(
                      "address",
                      u.getHost(),
                      "port",
                      u.getPort(),
                      "method",
                      pair[0],
                      "password",
                      pair[1]))));
    }
    URI u = new URI(link);
    String host = u.getHost();
    int port = u.getPort();
    Map<String, String> p = query(u.getRawQuery());
    String[] ui = (u.getRawUserInfo() == null ? "" : u.getRawUserInfo()).split(":", 2);
    String user = dec(ui[0]), pass = ui.length > 1 ? dec(ui[1]) : "";
    if (scheme.equals("vless") || scheme.equals("trojan")) {
      endpoint(host, port);
      if (user.isEmpty()) throw new Exception("В ключе нет UUID или пароля");
      JSONObject settings;
      if (scheme.equals("vless")) {
        JSONObject account = obj("id", user, "encryption", p.getOrDefault("encryption", "none"));
        if (p.containsKey("flow")) account.put("flow", p.get("flow"));
        settings = obj("vnext", arr(obj("address", host, "port", port, "users", arr(account))));
      } else settings = obj("servers", arr(obj("address", host, "port", port, "password", user)));
      return obj(
          "protocol",
          scheme,
          "settings",
          settings,
          "streamSettings",
          stream(p, scheme.equals("trojan") ? "tls" : "none"));
    }
    if (Set.of("socks", "socks5", "http", "https").contains(scheme)) {
      if (port < 0) port = scheme.equals("https") ? 443 : scheme.equals("http") ? 80 : 1080;
      endpoint(host, port);
      JSONObject server = obj("address", host, "port", port);
      if (!user.isEmpty()) server.put("users", arr(obj("user", user, "pass", pass)));
      JSONObject out =
          obj(
              "protocol",
              scheme.startsWith("http") ? "http" : "socks",
              "settings",
              obj("servers", arr(server)));
      if (scheme.equals("https"))
        out.put(
            "streamSettings",
            obj("network", "tcp", "security", "tls", "tlsSettings", obj("serverName", host)));
      return out;
    }
    throw new Exception("Протокол не поддерживается: " + scheme);
  }

  static JSONObject stream(Map<String, String> p, String defaultSecurity) throws Exception {
    String net = p.getOrDefault("type", "tcp");
    if (net.isEmpty() || net.equals("raw")) net = "tcp";
    if (net.equals("splithttp")) net = "xhttp";
    String security = p.getOrDefault("security", defaultSecurity);
    if (security.isEmpty()) security = defaultSecurity;
    JSONObject s = obj("network", net, "security", security);
    String sni = p.getOrDefault("sni", p.getOrDefault("peer", p.getOrDefault("host", "")));
    if (security.equals("tls")) {
      JSONObject tls = obj("serverName", sni);
      for (String[] k :
          new String[][] {
            {"fp", "fingerprint"}, {"pcs", "pinnedPeerCertSha256"}, {"vcn", "verifyPeerCertByName"}
          }) if (p.containsKey(k[0]) && !p.get(k[0]).isEmpty()) tls.put(k[1], p.get(k[0]));
      if (p.containsKey("alpn") && !p.get("alpn").isEmpty())
        tls.put("alpn", arr((Object[]) p.get("alpn").split(",")));
      s.put("tlsSettings", tls);
    } else if (security.equals("reality")) {
      if (!p.containsKey("pbk")) throw new Exception("В Reality нет public key (pbk)");
      s.put(
          "realitySettings",
          obj(
              "serverName",
              sni,
              "fingerprint",
              p.getOrDefault("fp", "chrome"),
              "publicKey",
              p.get("pbk"),
              "shortId",
              p.getOrDefault("sid", ""),
              "spiderX",
              p.getOrDefault("spx", "")));
    }
    String path = p.getOrDefault("path", "/");
    String vhost = p.getOrDefault("host", "");
    switch (net) {
      case "ws":
        s.put("wsSettings", obj("path", path, "host", vhost));
        break;
      case "grpc":
        s.put(
            "grpcSettings",
            obj(
                "serviceName",
                p.getOrDefault("serviceName", p.getOrDefault("path", "")),
                "multiMode",
                "multi".equals(p.get("mode"))));
        break;
      case "xhttp":
        s.put(
            "xhttpSettings",
            obj("path", path, "host", vhost, "mode", p.getOrDefault("mode", "auto")));
        break;
      case "httpupgrade":
        s.put("httpupgradeSettings", obj("path", path, "host", vhost));
        break;
      case "tcp":
        if ("http".equals(p.get("headerType")))
          s.put(
              "tcpSettings",
              obj(
                  "header",
                  obj(
                      "type",
                      "http",
                      "request",
                      obj("path", arr(path), "headers", obj("Host", arr(vhost))))));
        break;
      case "kcp":
      case "mkcp":
        s.put("network", "kcp");
        s.put(
            "kcpSettings",
            obj(
                "header",
                obj("type", p.getOrDefault("headerType", "none")),
                "seed",
                p.getOrDefault("seed", "")));
        break;
      default:
        throw new Exception("Транспорт не поддерживается: " + net);
    }
    return s;
  }

  public static JSONObject config(String link, int socks, int http, boolean bypassLan)
      throws Exception {
    JSONObject out = outbound(link);
    out.put("tag", "proxy");
    JSONArray rules = new JSONArray();
    if (bypassLan)
      rules.put(
          obj(
              "type",
              "field",
              "ip",
              arr(
                  "10.0.0.0/8",
                  "172.16.0.0/12",
                  "192.168.0.0/16",
                  "127.0.0.0/8",
                  "::1/128",
                  "fc00::/7"),
              "outboundTag",
              "direct"));
    return obj(
        "log",
        obj("loglevel", "warning", "access", "none"),
        "inbounds",
        arr(
            obj(
                "listen",
                "127.0.0.1",
                "port",
                socks,
                "protocol",
                "socks",
                "settings",
                obj("auth", "noauth", "udp", true)),
            obj("listen", "127.0.0.1", "port", http, "protocol", "http", "settings", obj())),
        "outbounds",
        arr(
            out,
            obj("protocol", "freedom", "tag", "direct"),
            obj("protocol", "blackhole", "tag", "block")),
        "routing",
        obj("domainStrategy", "AsIs", "rules", rules));
  }

  public static String name(String link) {
    try {
      URI u = new URI(link);
      if (u.getRawFragment() != null) return dec(u.getRawFragment());
      if (link.startsWith("vmess://")) {
        JSONObject j = new JSONObject(b64(link.substring(8).split("#")[0]));
        return j.optString("ps", j.optString("add"));
      }
      return u.getHost() == null ? "VPN" : u.getHost();
    } catch (Exception e) {
      return "VPN";
    }
  }
}
