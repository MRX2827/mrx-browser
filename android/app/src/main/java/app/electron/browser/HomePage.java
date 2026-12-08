package app.electron.browser;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.*;

final class HomePage {
  static final String URL="https://appassets.androidplatform.net/start/";
  static String template;
  static final Map<String,String> icons=new HashMap<>();
  static boolean isHome(String url){return url!=null&&url.startsWith(URL);}

  static String esc(String s) {
    return android.text.TextUtils.htmlEncode(s);
  }

  static String svg(MainActivity a, String name) {
    if(icons.containsKey(name))return icons.get(name);
    try (InputStream in = a.getAssets().open("icons/" + name + ".svg")) {
      String svg=new String(Io.read(in,100000),StandardCharsets.UTF_8);icons.put(name,svg);return svg;
    } catch (Exception e) {
      return "";
    }
  }

  static String hex(int c) {
    return String.format(Locale.ROOT, "#%06X", c & 0xFFFFFF);
  }

  static String render(MainActivity a) throws Exception {
    if(template==null)try(InputStream in=a.getAssets().open("home.html")){template=new String(Io.read(in,100000),StandardCharsets.UTF_8);}
    String h=template.replace("</style>","@font-face{font-family:BrowserFlex;src:url(/fonts/roboto_flex.ttf);font-weight:100 1000;}body,input{font-family:BrowserFlex,system-ui,sans-serif}</style>");
    h=h.replace("Реклама и трекеры блокируются.",a.store.bool("adblock",true)?"Реклама и трекеры блокируются.":"Блокировка рекламы выключена.");
    BrowserChrome c = a.chrome;
    String[] keys = {
      "surface", "onSurface", "muted", "primary", "container", "onContainer", "tonal", "soft"
    };
    int[] colors = {
      c.surface, c.onSurface, c.muted, c.primary, c.container, c.onContainer, c.tonal, c.soft
    };
    for (int i = 0; i < keys.length; i++) h = h.replace("{{" + keys[i] + "}}", hex(colors[i]));
    JSONArray sites = a.store.array("bookmarks");
    if (sites.length() == 0)
      sites =
          new JSONArray(
              "[{\"title\":\"Google\",\"url\":\"https://google.com\"},{\"title\":\"YouTube\",\"url\":\"https://youtube.com\"},{\"title\":\"Wikipedia\",\"url\":\"https://ru.wikipedia.org\"},{\"title\":\"GitHub\",\"url\":\"https://github.com\"}]");
    StringBuilder tiles = new StringBuilder();
    for (int i = 0; i < Math.min(sites.length(), 8); i++) {
      JSONObject p = sites.getJSONObject(i);
      String url = p.optString("url");
      if (Store.origin(url).isEmpty()) continue;
      String icon =
          url.contains("youtube")
              ? "play_circle"
              : url.contains("github") ? "code" : url.contains("wikipedia") ? "public" : "search";
      tiles
          .append("<a class='site' href='")
          .append(esc(url))
          .append("'><span class='tile'>")
          .append(svg(a, icon))
          .append("</span><label>")
          .append(esc(p.optString("title")))
          .append("</label></a>");
    }
    JSONArray history = a.store.array("history");
    StringBuilder recent = new StringBuilder();
    int count = 0;
    for (int i = 0; i < history.length() && count < 3; i++) {
      JSONObject p = history.getJSONObject(i);
      String url = p.optString("url");
      if (Store.origin(url).isEmpty() || url.contains("127.0.0.1")) continue;
      recent
          .append("<a class='recent' href='")
          .append(esc(url))
          .append("'><span class='small-icon'>")
          .append(svg(a, "history"))
          .append("</span><div><b>")
          .append(esc(p.optString("title")))
          .append("</b><small>")
          .append(esc(Shield.host(url)))
          .append("</small></div></a>");
      count++;
    }
    if (count == 0)
      recent.append(
          "<p class='empty'>Здесь появятся страницы, к которым<br>захочется вернуться.</p>");
    return h.replace("{{sites}}", tiles)
        .replace("{{recent}}", recent)
        .replace("{{historyCount}}", count > 0 ? "<span>" + count + " страницы</span>" : "")
        .replace("{{search}}", svg(a, "search"))
        .replace("{{shield}}", svg(a, "shield"))
        .replace("{{engine}}", esc(JSONObject.quote(a.engine())));
  }
}
