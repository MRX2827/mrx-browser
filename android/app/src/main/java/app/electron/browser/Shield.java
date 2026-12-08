package app.electron.browser;

import android.content.Context;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.*;
import org.json.*;

/** Network and cosmetic ABP filters, host reputation, exceptions and daily updates. */
public final class Shield {
  private final Context context;
  private final Store store;
  private final VpnManager vpn;
  static final class Snapshot {
    final Map<String,List<Rule>> domains; final List<Rule> general; final Map<String,List<String>> cosmetic; final String globalCss; final Set<String> danger;
    Snapshot(Map<String,List<Rule>> d,List<Rule> g,Map<String,List<String>> c,String css,Set<String> bad){domains=d;general=g;cosmetic=c;globalCss=css;danger=bad;}
  }
  private volatile Snapshot snapshot=new Snapshot(Map.of(),List.of(),Map.of(),"",Set.of());
  private final Map<String,Boolean> decisions=Collections.synchronizedMap(new LinkedHashMap<String,Boolean>(256,.75f,true){protected boolean removeEldestEntry(Map.Entry<String,Boolean> e){return size()>512;}});
  private final Set<String> allowedDanger = Collections.synchronizedSet(new HashSet<>());
  final AtomicLong blocked = new AtomicLong();
  static final String[] ADS = {
    "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist/easylist.txt",
    "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist/easyprivacy.txt",
    "https://raw.githubusercontent.com/dimisa-RUAdList/RUAdListCDN/main/lists/ruadlist.ubo.min.txt"
  };
  static final String MALWARE =
      "https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains-online.txt";
  static final String BAD =
      "https://malware-filter.gitlab.io/malware-filter/phishing-filter-domains.txt";

  Shield(Context c, Store s, VpnManager v) {
    context = c;
    store = s;
    vpn = v;
  }

  static String host(String url) {
    try {
      return new URI(url).getHost().toLowerCase(Locale.ROOT);
    } catch (Exception e) {
      return "";
    }
  }

  void load() throws Exception {
    File ads = new File(context.getFilesDir(), "ads.txt"),
        bad = new File(context.getFilesDir(), "danger.txt");
    String a =
        ads.exists()
            ? new String(Files.readAllBytes(ads.toPath()), StandardCharsets.UTF_8)
            : asset("ads.txt");
    String b =
        bad.exists()
            ? new String(Files.readAllBytes(bad.toPath()), StandardCharsets.UTF_8)
            : asset("danger.txt");
    compile(a, b);
  }

  String asset(String n) {
    try (InputStream in = context.getAssets().open(n)) {
      return new String(Io.read(in, 16 * 1024 * 1024), StandardCharsets.UTF_8);
    } catch (Exception e) {
      return "";
    }
  }

  static final class Rule {
    final Pattern pattern;
    final String literal;
    final boolean allow, thirdOnly;
    final List<String> include, exclude;
    final Set<String> types;

    Rule(Pattern p, String token, boolean a, boolean t, List<String> i, List<String> e, Set<String> ty) {
      pattern = p;literal=token;
      allow = a;
      thirdOnly = t;
      include = i;
      exclude = e;
      types = ty;
    }

    boolean matches(String url,String lower,String requestHost,String topHost,String type) {
      if(thirdOnly && requestHost.equals(topHost))return false;
      if(!types.isEmpty()&&!types.contains(type))return false;
      if(!literal.isEmpty()&&!lower.contains(literal))return false;
      if(!include.isEmpty()){boolean found=false;for(String d:include)if(topHost.equals(d)||topHost.endsWith("."+d)){found=true;break;}if(!found)return false;}
      for(String d:exclude)if(topHost.equals(d)||topHost.endsWith("."+d))return false;
      return pattern==null || pattern.matcher(url).find();
    }
  }

  void compile(String adText, String badText) {
    Map<String, List<Rule>> d = new HashMap<>();
    List<Rule> g = new ArrayList<>();
    Map<String, List<String>> css = new HashMap<>();
    List<String> allCss = new ArrayList<>();
    for (String raw : adText.split("\\r?\\n")) {
      String line = raw.trim();
      if (line.isEmpty() || line.startsWith("!") || line.startsWith("[")) continue;
      int cosmeticAt = line.indexOf("##");
      if (cosmeticAt >= 0) {
        String selector = line.substring(cosmeticAt + 2);
        if (selector.contains(":has-text")
            || selector.contains(":-abp")
            || selector.startsWith("+js")
            || selector.length() > 1000) continue;
        String sites = line.substring(0, cosmeticAt);
        if(sites.contains("~"))continue;
        if (sites.isEmpty()) allCss.add(selector);
        else
          for (String site : sites.split(","))
            if (!site.startsWith("~"))
              css.computeIfAbsent(site, k -> new ArrayList<>()).add(selector);
        continue;
      }
      if (line.contains("#@#") || line.contains("#$#") || line.contains("#?#")) continue;
      try {
        boolean allow = line.startsWith("@@");
        if (allow) line = line.substring(2);
        String[] parts = line.split("\\$", 2);
        String filter = parts[0];
        boolean third = false;
        List<String> inc = new ArrayList<>(), exc = new ArrayList<>();
        Set<String> types = new HashSet<>();
        boolean unsupported = false;
        if (parts.length > 1)
          for (String opt : parts[1].split(",")) {
            if (opt.equals("third-party")) third = true;
            else if (opt.startsWith("domain=")) {
              for (String h : opt.substring(7).split("\\|")) {
                if (h.startsWith("~")) exc.add(h.substring(1));
                else inc.add(h);
              }
            } else if (Set.of(
                    "script",
                    "image",
                    "stylesheet",
                    "xmlhttprequest",
                    "media",
                    "font",
                    "subdocument")
                .contains(opt)) types.add(opt);
            else if (!Set.of("important", "match-case", "~third-party").contains(opt)) {
              unsupported = true;
              break;
            }
          }
        if (unsupported || filter.length() < 4) continue;
        String domain = "", prefix = "";
        if (filter.startsWith("||")) {
          filter = filter.substring(2);
          Matcher m = Pattern.compile("^([a-zA-Z0-9.-]+)").matcher(filter);
          if (m.find()) domain = m.group(1).toLowerCase(Locale.ROOT);
          prefix = "^https?://([^/]+\\.)?";
        } else if (filter.startsWith("|")) {
          filter = filter.substring(1);
          prefix = "^";
        }
        boolean end = filter.endsWith("|");
        if (end) filter = filter.substring(0, filter.length() - 1);
        boolean domainOnly=!domain.isEmpty() && filter.equals(domain+"^");
        String token="";for(String part:filter.split("[\\*^|]"))if(part.length()>token.length())token=part;
        token=token.toLowerCase(Locale.ROOT);
        StringBuilder regex = new StringBuilder(prefix);
        for (char ch : filter.toCharArray()) {
          if (ch == '*') regex.append(".*");
          else if (ch == '^') regex.append("(?:[^A-Za-z0-9_.%-]|$)");
          else regex.append(Pattern.quote(String.valueOf(ch)));
        }
        if (end) regex.append('$');
        Rule rule =
            new Rule(
                domainOnly?null:Pattern.compile(regex.toString(), Pattern.CASE_INSENSITIVE),
                token,
                allow,
                third,
                inc,
                exc,
                types);
        if (!domain.isEmpty()) d.computeIfAbsent(domain, k -> new ArrayList<>()).add(rule);
        else if (g.size() < 12000) g.add(rule);
      } catch (Exception ignored) {
      }
    }
    Set<String> bad = new HashSet<>();
    for (String raw : badText.split("\\r?\\n")) {
      String h = raw.trim().toLowerCase(Locale.ROOT);
      if (h.matches("[a-z0-9.-]+\\.[a-z]{2,}")) bad.add(h);
    }
    StringBuilder global=new StringBuilder();for(String selector:allCss)global.append(selector).append("{display:none!important;}\n");
    snapshot=new Snapshot(d,g,css,global.toString(),bad);decisions.clear();
  }

  boolean dangerous(String url) {
    if (!store.bool("protect", true)) return false;
    String h = host(url);
    if (allowedDanger.contains(h)) return false;
    while (h.contains(".")) {
      if (snapshot.danger.contains(h)) return true;
      h = h.substring(h.indexOf('.') + 1);
    }
    return false;
  }

  void allow(String url) {
    allowedDanger.add(host(url));
  }

  boolean allowedSite(String url) {
    JSONArray a = store.array("adsAllowed");
    String h = host(url);
    for (int i = 0; i < a.length(); i++) if (h.equals(a.optString(i))) return true;
    return false;
  }

  boolean block(String url, String top) {
    if (!store.bool("adblock", true) || allowedSite(top) || !url.startsWith("http")) return false;
    boolean result=blockCompiled(url,top);
    if(result)blocked.incrementAndGet();return result;
  }

  boolean blockCompiled(String url,String top) {
    Snapshot rules=snapshot;
    String requestHost=host(url),topHost=host(top),lower=url.toLowerCase(Locale.ROOT),key=topHost+"\n"+url;
    Boolean cached=decisions.get(key);if(cached!=null)return cached;
    String path=lower.split("[?#]",2)[0];
    String type=path.endsWith(".js")?"script":path.endsWith(".css")?"stylesheet":path.matches(".*\\.(png|jpg|jpeg|gif|webp|svg|ico)$")?"image":"xmlhttprequest";
    boolean block=false;
    // Domain rules first; allow rules still override general/domain blocking rules.
    String part=requestHost;
    while(part.contains(".")) {
      List<Rule> list=rules.domains.get(part);
      if(list!=null)for(Rule r:list)if(r.matches(url,lower,requestHost,topHost,type)){if(r.allow){if(snapshot==rules)decisions.put(key,false);return false;}block=true;}
      part=part.substring(part.indexOf('.')+1);
    }
    for(Rule r:rules.general)if(r.matches(url,lower,requestHost,topHost,type)){if(r.allow){if(snapshot==rules)decisions.put(key,false);return false;}block=true;}
    // Do not repopulate the cache with results from an old compiled snapshot.
    if(snapshot==rules)decisions.put(key,block);
    return block;
  }

  String css(String url) {
    if (!store.bool("adblock", true) || allowedSite(url)) return "";
    Snapshot rules=snapshot;
    List<String> selectors = new ArrayList<>();
    String h = host(url);
    while (h.contains(".")) {
      selectors.addAll(rules.cosmetic.getOrDefault(h, List.of()));
      h = h.substring(h.indexOf('.') + 1);
    }
    StringBuilder out = new StringBuilder(rules.globalCss);
    for (String s : selectors) out.append(s).append("{display:none!important;}\n");
    return out.toString();
  }

  synchronized void update() throws Exception {
    StringBuilder ad = new StringBuilder();
    for (String url : ADS) ad.append(vpn.fetch(url, 25000)).append('\n');
    String bad = vpn.fetch(BAD, 25000);
    try {
      bad += "\n" + vpn.fetch(MALWARE, 25000);
    } catch (Exception ignored) {
    }
    Store.atomic(
        new File(context.getFilesDir(), "ads.txt"), ad.toString().getBytes(StandardCharsets.UTF_8));
    Store.atomic(
        new File(context.getFilesDir(), "danger.txt"), bad.getBytes(StandardCharsets.UTF_8));
    compile(ad.toString(), bad);
    store.put("shieldUpdated", System.currentTimeMillis());
  }
}
