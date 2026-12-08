package app.electron.browser;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.speech.tts.TextToSpeech;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import androidx.appcompat.app.AlertDialog;
import androidx.webkit.*;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import org.json.*;
import org.jsoup.Jsoup;

/**
 * Native Android host for the Electron browser's feature set. No JS-to-native bridge is exposed to
 * sites.
 */
public class MainActivity extends androidx.appcompat.app.AppCompatActivity {
  BrowserChrome chrome;
  DownloadUi downloadUi;
  UpdateManager updates;
  UpdateUi updateUi;
  volatile boolean foreground;
  final Map<String, HttpURLConnection> fileConnections = new ConcurrentHashMap<>();
  final Set<String> cancelledFiles = ConcurrentHashMap.newKeySet();
  Store store;
  VpnManager vpn;
  Shield shield;
  MediaTools media;
  final Handler handler = new Handler(Looper.getMainLooper());
  final ExecutorService jobs = Io.executor(3);
  LinearLayout root, tabRow;
  FrameLayout pages;
  EditText address;
  TextView vpnLabel;
  ProgressBar progress;
  final List<Tab> tabs = new ArrayList<>();
  Tab current;
  TextToSpeech tts;
  boolean ttsReady;
  JSONArray translation;
  Tab translationTab;
  int spoken = -1;
  boolean voice = true, subs = true;
  double duck = .25;
  String pendingExport = "", pendingImport = "";
  ValueCallback<Uri[]> fileCallback;
  View customVideo;
  WebChromeClient.CustomViewCallback customVideoCallback;
  static final int PICK = 10, SAVE = 11, FILE = 12;
  static final String RTC_GUARD =
      "(()=>{for(const k of"
          + " ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceGatherer']){try{Object.defineProperty(window,k,{value:undefined,writable:false,configurable:false});}catch(e){}}})();";

  static class Tab {
    WebView web;
    Button button;
    String title = "Новая вкладка";
    volatile String url = "about:blank";

    Tab(WebView w) {
      web = w;
    }
  }

  @Override
  public void onCreate(Bundle state) {
    try {
      store = new Store(this);
      String theme=store.string("theme",store.data.has("dark")?(store.bool("dark",false)?"dark":"light"):"red");
      setTheme(theme.equals("red")?R.style.AppTheme_Red:theme.equals("dark")?R.style.AppTheme_Dark:R.style.AppTheme);
    } catch (Exception ignored) {
    }
    if(store!=null && !store.string("theme",store.data.has("dark")?"light":"red").equals("red"))com.google.android.material.color.DynamicColors.applyToActivityIfAvailable(this);
    super.onCreate(state);
    try {
      if (store == null) store = new Store(this);
      vpn = new VpnManager(this, store);
      shield = new Shield(this, store, vpn);
      media = new MediaTools(this, vpn);
      updates = new UpdateManager(this, store, vpn);
    } catch (Exception e) {
      new MaterialAlertDialogBuilder(this)
          .setMessage(e.toString())
          .setPositiveButton("Закрыть", (d, w) -> finish())
          .show();
      return;
    }
    buildUi();
    getOnBackPressedDispatcher()
        .addCallback(
            this,
            new androidx.activity.OnBackPressedCallback(true) {
              @Override
              public void handleOnBackPressed() {
                goBack();
              }
            });
    vpn.changed =
        () -> {
          chrome.update();
        };
    jobs.execute(() -> {
      try {
        shield.load();
        // Load offline; updating lists is an explicit Protection action.
      } catch (Exception e) {
        message("Списки защиты: " + e.getMessage());
      }
    });
    vpn.initialize(() -> {
      if(isDestroyed()||isFinishing())return;
      String url = getIntent().getDataString();
      if (state != null) {
        ArrayList<String> saved = state.getStringArrayList("urls");
        if (saved != null) for (String s : saved) newTab(s);
      }
      if (tabs.isEmpty()) newTab(url);

    });
  }

  int dp(int n) {
    return Math.round(n * getResources().getDisplayMetrics().density);
  }

  void buildUi() {
    chrome = new BrowserChrome(this);
    chrome.build();
    downloadUi = new DownloadUi(this);
    updateUi = new UpdateUi(this, updates);
  }

  void newTab(String url) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      new MaterialAlertDialogBuilder(this)
          .setMessage(
              "Обновите Android System WebView: требуется безопасное отключение WebRTC до запуска"
                  + " скриптов сайтов.")
          .setPositiveButton("Закрыть", (d, w) -> finish())
          .show();
      return;
    }
    WebView w = new WebView(this);
    Tab tab = new Tab(w);
    WebSettings s = w.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setAllowFileAccessFromFileURLs(false);
    s.setAllowUniversalAccessFromFileURLs(false);
    s.setSafeBrowsingEnabled(true);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setSupportMultipleWindows(true);
    s.setJavaScriptCanOpenWindowsAutomatically(false);
    s.setBuiltInZoomControls(true);
    s.setDisplayZoomControls(false);
    s.setLoadWithOverviewMode(true);
    s.setUseWideViewPort(true);
    s.setMediaPlaybackRequiresUserGesture(true);
    android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(w, false);
    WebViewCompat.addDocumentStartJavaScript(w, RTC_GUARD, Set.of("*"));
    if (!store.string("theme",store.bool("dark",false)?"dark":"red").equals("light")
        && WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING))
      WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, true);
    w.setWebViewClient(
        new WebViewClient() {
          @Override
          public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String u = request.getUrl().toString();
            if (!u.startsWith("http://") && !u.startsWith("https://")) {
              message("Этот тип ссылки не поддерживается");
              return true;
            }
            if (request.isForMainFrame() && shield.dangerous(u)) {
              danger(tab, u);
              return true;
            }
            return false;
          }

          @Override
          public WebResourceResponse shouldInterceptRequest(
              WebView view, WebResourceRequest request) {
            String u = request.getUrl().toString();
            if("appassets.androidplatform.net".equals(request.getUrl().getHost())) {
              if(u.equals("https://appassets.androidplatform.net/fonts/roboto_flex.ttf"))try{return new WebResourceResponse("font/ttf",null,getAssets().open("fonts/roboto_flex.ttf"));}catch(IOException ignored){}
              return empty();
            }
            if (shield.dangerous(u)) {
              if (request.isForMainFrame()) danger(tab, u);
              return empty();
            }
            if (!request.isForMainFrame() && shield.block(u, viewUrl(tab))) {
              handler.post(vpn.changed);
              return empty();
            }
            return null;
          }

          @Override
          public void onPageStarted(WebView view, String u, android.graphics.Bitmap icon) {
            tab.url = u;
            if (tab == translationTab) stopTranslation();
            if (tab == current) {
              address.setText((u.startsWith("about:") || HomePage.isHome(u)) ? "" : u);
              progress.setVisibility(View.VISIBLE);
            }
          }

          @Override
          public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
            if (tab == translationTab && !tab.url.equals(url)) stopTranslation();
            tab.url = url;
          }

          @Override
          public void onPageFinished(WebView view, String url) {
            tab.url = url;
            final String visitUrl=url, visitTitle=tab.title;
            if(!HomePage.isHome(url) && !jobs.isShutdown())jobs.execute(()->{try{store.history(visitUrl,visitTitle);}catch(Exception ignored){}});
            String css = shield.css(url);
            if (!css.isEmpty())
              view.evaluateJavascript(
                  "(()=>{const s=document.createElement('style');s.textContent="
                      + JSONObject.quote(css)
                      + ";document.documentElement.appendChild(s)})()",
                  null);
            android.webkit.CookieManager.getInstance().flush();
            if (tab == current) progress.setVisibility(View.INVISIBLE);
          }

          @Override
          public void onReceivedSslError(
              WebView view, android.webkit.SslErrorHandler h, android.net.http.SslError error) {
            h.cancel();
            message("Сертификат сайта недействителен");
          }

          @Override
          public void onSafeBrowsingHit(
              WebView view, WebResourceRequest request, int threat, SafeBrowsingResponse response) {
            if (Build.VERSION.SDK_INT >= 27) response.backToSafety(true);
          }
        });
    w.setWebChromeClient(
        new WebChromeClient() {
          @Override
          public void onProgressChanged(WebView view, int p) {
            if (tab == current) progress.setProgress(p);
          }

          @Override
          public void onReceivedTitle(WebView view, String title) {
            if (isDestroyed() || isFinishing() || jobs.isShutdown()) return;
            tab.title = title == null ? "Вкладка" : title;
            tab.button.setText(shortTitle(tab.title));
            chrome.update();

          }

          @Override
          public boolean onCreateWindow(
              WebView view, boolean dialog, boolean gesture, Message result) {
            if (!gesture) return false;
            WebView tmp = new WebView(MainActivity.this);
            tmp.setWebViewClient(
                new WebViewClient() {
                  @Override
                  public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                    newTab(r.getUrl().toString());
                    v.destroy();
                    return true;
                  }
                });
            ((WebView.WebViewTransport) result.obj).setWebView(tmp);
            result.sendToTarget();
            return true;
          }

          @Override
          public void onShowCustomView(View v, CustomViewCallback cb) {
            if (customVideo != null) {
              cb.onCustomViewHidden();
              return;
            }
            customVideo = v;
            customVideoCallback = cb;
            pages.addView(v, new FrameLayout.LayoutParams(-1, -1));
            getWindow().getDecorView().setSystemUiVisibility(5894);
          }

          @Override
          public void onHideCustomView() {
            hideVideo();
          }

          @Override
          public boolean onShowFileChooser(
              WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = cb;
            Intent i =
                new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .setType("*/*")
                    .addCategory(Intent.CATEGORY_OPENABLE);
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(i, FILE);
            return true;
          }

          @Override
          public void onPermissionRequest(PermissionRequest request) {
            request.deny();
            message("Доступ сайта к камере и микрофону отключён");
          }
        });
    w.setDownloadListener((u, ua, disposition, mime, length) ->
        downloadFile(u, URLUtil.guessFileName(u, disposition, mime)));
    w.setOnLongClickListener(v -> {
      WebView.HitTestResult hit = w.getHitTestResult();
      String extra = hit.getExtra();
      if (extra != null && (extra.startsWith("http://") || extra.startsWith("https://")))
        new MaterialAlertDialogBuilder(this)
            .setItems(
                new String[] {"Открыть в новой вкладке", "Скачать", "Скопировать ссылку"},
                (d, n) -> {
                  if (n == 0) newTab(extra);
                  else if (n == 1) downloadFile(extra, URLUtil.guessFileName(extra, null, null));
                  else copy(extra);
                })
            .show();
      return extra != null;
    });
    tabs.add(tab);
    tab.button = new Button(this);
    tab.button.setText(shortTitle(tab.title));
    tab.button.setTextSize(12);
    tabRow.addView(tab.button, new LinearLayout.LayoutParams(dp(140), -1));
    tab.button.setOnClickListener(v -> activate(tab));
    tab.button.setOnLongClickListener(v -> {
      close(tab);
      return true;
    });
    pages.addView(w, new FrameLayout.LayoutParams(-1, -1));
    activate(tab);
    if (url == null || HomePage.isHome(url) || Store.origin(url).isEmpty()) home(tab);
    else navigate(url);
  }

  String viewUrl(Tab t) {
    return t.url;
  }

  String shortTitle(String title) {
    return title.length() > 18 ? title.substring(0, 17) + "…" : title;
  }

  WebResourceResponse empty() {
    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
  }

  void activate(Tab tab) {
    if(current!=null && current!=tab)current.web.onPause();
    if(foreground){tab.web.onResume();tab.web.resumeTimers();}
    if(tab==translationTab){handler.removeCallbacks(tick);handler.post(tick);}
    current = tab;
    for (Tab t : tabs) {
      t.web.setVisibility(t == tab ? View.VISIBLE : View.GONE);
      t.button.setAlpha(t == tab ? 1 : .55f);
    }
    address.setText((viewUrl(tab).startsWith("about:") || HomePage.isHome(viewUrl(tab))) ? "" : viewUrl(tab));
    chrome.update();
    chrome.reveal(tab.web);
  }

  void close(Tab tab) {
    if (tab == translationTab) stopTranslation();
    tabs.remove(tab);
    tabRow.removeView(tab.button);
    pages.removeView(tab.web);
    tab.web.destroy();
    if(current==tab)current=null;
    if (tabs.isEmpty()) newTab(null);
    else activate(tabs.get(tabs.size() - 1));
  }

  void home(Tab tab) {
    try {
      tab.web.loadDataWithBaseURL(HomePage.URL, HomePage.render(this), "text/html", "UTF-8", null);
    } catch (Exception e) {
      message(e.getMessage());
    }
  }

  void navigate(String input) {
    if (current == null) return;
    String u = input.trim();
    if (u.isEmpty()) return;
    if (!u.startsWith("http://") && !u.startsWith("https://")) {
      if (u.matches("[^\\s]+\\.[a-zA-Z]{2,}.*") || u.matches("[0-9.]+(:[0-9]+)?.*"))
        u = "https://" + u;
      else u = engine() + Uri.encode(u);
    }
    if (Store.origin(u).isEmpty()) {
      message("Некорректный адрес");
      return;
    }
    if (shield.dangerous(u)) {
      danger(current, u);
      return;
    }
    current.web.loadUrl(u);
    current.web.requestFocus();
    ((android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
        .hideSoftInputFromWindow(address.getWindowToken(), 0);
  }

  String engine() {
    switch (store.string("engine", "google")) {
      case "yandex":
        return "https://yandex.ru/search/?text=";
      case "duckduckgo":
        return "https://duckduckgo.com/?q=";
      case "bing":
        return "https://www.bing.com/search?q=";
      default:
        return "https://www.google.com/search?q=";
    }
  }

  void danger(Tab tab, String url) {
    handler.post(() ->
        new MaterialAlertDialogBuilder(this)
            .setTitle("Опасный сайт")
            .setMessage(url + "\nСайт найден в списке фишинга или вредоносных сайтов.")
            .setNegativeButton("Назад", null)
            .setPositiveButton(
                "Всё равно открыть",
                (d, w) -> {
                  shield.allow(url);
                  tab.web.loadUrl(url);
                })
            .show());
  }

  void menu() {
    chrome.menu();
  }

  void performAction(int i) {
    try {
      switch (i) {
        case 0:
          newTab(null);
          break;
        case 1:
          if (current != null) close(current);
          break;
        case 2:
          if (current != null) home(current);
          break;
        case 3:
          store.bookmark(viewUrl(current), current.title);
          message("Закладка добавлена");
          break;
        case 4:
          list("bookmarks");
          break;
        case 5:
          list("history");
          break;
        case 6:
          prompt(
              "Найти на странице",
              "",
              q -> {
                if (current != null) current.web.findAllAsync(q);
              });
          break;
        case 7:
          vpnDialog();
          break;
        case 8:
          shieldDialog();
          break;
        case 9:
          passwords();
          break;
        case 10:
          downloadVideo();
          break;
        case 11:
          translationDialog();
          break;
        case 12:
          downloads();
          break;
        case 13:
          importDialog();
          break;
        case 14:
          exportDialog();
          break;
        case 15:
          settings();
          break;
      }
    } catch (Exception e) {
      message(e.getMessage());
    }
  }

  void list(String key) { new LibraryUi(this).show(key); }

  void vpnDialog() {
    String[] items = {
      vpn.enabled ? "Отключить VPN" : "Включить: выбрать рабочий сервер",
      "Добавить ключ / подписку / страницу",
      "Выбрать сервер",
      "Проверить серверы",
      "Обновить подписки",
      "Импорт списка серверов",
      "Экспорт списка серверов",
      "Добавить общедоступный источник",
      "Настройки локальной сети"
    };
    new MaterialAlertDialogBuilder(this)
        .setTitle("VPN · " + vpn.status + "\nKill switch включён вместе с VPN")
        .setItems(
            items,
            (d, i) -> {
              switch (i) {
                case 0:
                  if (vpn.enabled) vpn.disconnect();
                  else vpn.connectBest();
                  break;
                case 1:
                  prompt(
                      "Ключ или ссылка",
                      "",
                      t -> background(() -> "Добавлено серверов: " + vpn.add(t)));
                  break;
                case 2:
                  chooseServer(false);
                  break;
                case 3:
                  chooseServer(true);
                  break;
                case 4:
                  background(() -> "Добавлено серверов: " + vpn.refresh());
                  break;
                case 5:
                  pick("vpn");
                  break;
                case 6:
                  try {
                    JSONArray p = store.array("vpnProfiles");
                    StringBuilder s = new StringBuilder();
                    for (int n = 0; n < p.length(); n++)
                      s.append(p.getJSONObject(n).getString("link")).append('\n');
                    export("electron-vpn.txt", "text/plain", s.toString());
                  } catch (Exception e) {
                    message(e.getMessage());
                  }
                  break;
                case 7:
                  background(
                      () -> "Добавлено серверов: " + vpn.add("https://vlesska.com/protocol/vless"));
                  break;
                case 8:
                  try {
                    store.put("bypassLan", !store.bool("bypassLan", true));
                    message("Локальная сеть напрямую: " + store.bool("bypassLan", true));
                  } catch (Exception e) {
                    message(e.getMessage());
                  }
                  break;
              }
            })
        .show();
  }

  void chooseServer(boolean check) {
    JSONArray a = store.array("vpnProfiles");
    String[] labels = new String[a.length()];
    for (int i = 0; i < a.length(); i++) labels[i] = a.optJSONObject(i).optString("name");
    if (check) {
      background(() -> vpn.checkAll());
      return;
    }
    new MaterialAlertDialogBuilder(this)
        .setTitle("Серверы · удерживайте для удаления")
        .setItems(labels, (d, i) -> vpn.connect(a.optJSONObject(i).optString("link")))
        .setNeutralButton(
            "Удалить все",
            (d, w) -> {
              try {
                store.put("vpnProfiles", new JSONArray());
              } catch (Exception e) {
                message(e.getMessage());
              }
            })
        .show();
  }

  void shieldDialog() {
    boolean[] checked = {
      store.bool("adblock", true),
      store.bool("protect", true),
      current != null && shield.allowedSite(viewUrl(current))
    };
    new MaterialAlertDialogBuilder(this)
        .setTitle("Защита · заблокировано " + shield.blocked.get())
        .setMultiChoiceItems(
            new String[] {
              "Блокировать рекламу и трекеры",
              "Защищать от опасных сайтов",
              "Разрешить рекламу на этом сайте"
            },
            checked,
            (d, i, b) -> {
              try {
                if (i < 2) store.put(i == 0 ? "adblock" : "protect", b);
                else if (current != null) {
                  String host = Shield.host(viewUrl(current));
                  JSONArray a = store.array("adsAllowed"), n = new JSONArray();
                  for (int j = 0; j < a.length(); j++)
                    if (!host.equals(a.optString(j))) n.put(a.optString(j));
                  if (b) n.put(host);
                  store.put("adsAllowed", n);
                }
              } catch (Exception e) {
                message(e.getMessage());
              }
            })
        .setPositiveButton(
            "Готово",
            (d, w) -> {
              if (current != null) current.web.reload();
            })
        .setNeutralButton(
            "Обновить списки",
            (d, w) ->
                background(() -> {
                  shield.update();
                  return "Списки защиты обновлены";
                }))
        .show();
  }

  void fill() {
    if (current == null) return;
    Tab tab = current;
    String url = viewUrl(tab);
    try {
      List<JSONObject> found = store.matches(url);
      if (found.isEmpty()) {
        message("Для этого адреса нет паролей");
        return;
      }
      String[] names = new String[found.size()];
      for (int i = 0; i < names.length; i++) names[i] = found.get(i).optString("username");
      new MaterialAlertDialogBuilder(this)
          .setTitle("Заполнить · " + Store.origin(url))
          .setItems(
              names,
              (d, n) -> {
                if (!Store.origin(url).equals(Store.origin(viewUrl(tab)))) {
                  message("Страница изменилась");
                  return;
                }
                JSONObject p = found.get(n);
                String script =
                    "(()=>{if(location.origin!=="
                        + JSONObject.quote(Store.origin(url))
                        + ")return;const"
                        + " p=document.querySelector('input[type=password]');if(!p)return;const"
                        + " scope=p.form||document;const"
                        + " u=scope.querySelector('input[autocomplete=username],input[type=email],input[name*=user"
                        + " i],input[name*=login i],input[type=text]');const"
                        + " put=(e,v)=>{if(!e)return;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,v);e.dispatchEvent(new"
                        + " Event('input',{bubbles:true}));e.dispatchEvent(new"
                        + " Event('change',{bubbles:true}));};put(u,"
                        + JSONObject.quote(p.optString("username"))
                        + ");put(p,"
                        + JSONObject.quote(p.optString("password"))
                        + ");})()";
                tab.web.evaluateJavascript(script, null);
              })
          .show();
    } catch (Exception e) {
      message("Пароли недоступны: " + e.getMessage());
    }
  }

  void passwords() {
    try {
      JSONArray a = store.passwords();
      String[] labels = new String[a.length() + 3];
      labels[0] = "Добавить пароль";
      labels[1] = "Импортировать CSV";
      labels[2] = "Экспортировать CSV";
      for (int i = 0; i < a.length(); i++) {
        JSONObject p = a.getJSONObject(i);
        labels[i + 3] = Store.origin(p.optString("url")) + " · " + p.optString("username");
      }
      new MaterialAlertDialogBuilder(this)
          .setTitle("Пароли · Android Keystore")
          .setItems(
              labels,
              (d, n) -> {
                if (n == 0) addPassword();
                else if (n == 1) pick("passwords");
                else if (n == 2) {
                  try {
                    export("electron-passwords.csv", "text/csv", store.exportPasswords());
                  } catch (Exception e) {
                    message(e.getMessage());
                  }
                } else {
                  JSONObject p = a.optJSONObject(n - 3);
                  new MaterialAlertDialogBuilder(this)
                      .setTitle(p.optString("username"))
                      .setItems(
                          new String[] {"Копировать логин", "Копировать пароль", "Удалить"},
                          (x, i) -> {
                            try {
                              if (i == 0) copy(p.optString("username"));
                              else if (i == 1) copy(p.optString("password"));
                              else {
                                a.remove(n - 3);
                                store.savePasswords(a);
                              }
                            } catch (Exception e) {
                              message(e.getMessage());
                            }
                          })
                      .show();
                }
              })
          .show();
    } catch (Exception e) {
      message("Системное шифрование недоступно: " + e.getMessage());
    }
  }

  void addPassword() {
    LinearLayout l = new LinearLayout(this);
    l.setOrientation(LinearLayout.VERTICAL);
    EditText u = edit(l, "Адрес сайта", current == null ? "" : viewUrl(current)),
        n = edit(l, "Логин", ""),
        p = edit(l, "Пароль", "");
    p.setInputType(129);
    new MaterialAlertDialogBuilder(this)
        .setTitle("Сохранить пароль")
        .setView(l)
        .setNegativeButton("Отмена", null)
        .setPositiveButton(
            "Сохранить",
            (d, w) -> {
              try {
                store.addPassword(
                    u.getText().toString(), n.getText().toString(), p.getText().toString());
                message("Пароль зашифрован");
              } catch (Exception e) {
                message(e.getMessage());
              }
            })
        .show();
  }

  EditText edit(LinearLayout l, String hint, String value) {
    EditText e = new EditText(this);
    e.setHint(hint);
    e.setText(value);
    l.addView(e);
    return e;
  }

  void downloadVideo() {
    if (current == null) return;
    String url = viewUrl(current);
    new MaterialAlertDialogBuilder(this)
        .setTitle("Скачать видео")
        .setItems(
            new String[] {"Видео до 1080p", "Видео 720p", "Музыка MP3", "Быстрый режим"},
            (d, i) ->
                media.download(
                    url, new String[] {"1080", "720", "audio", "quick"}[i], downloadUi))
        .show();
  }

  void downloads() { downloadUi.list(); }

  void downloadFile(String url, String name) {
    String id = UUID.randomUUID().toString();
    String safeName = name.replace('\\', '_').replace('/', '_').replaceAll("[\\p{Cntrl}]", "_");
    if (safeName.isBlank() || safeName.equals(".") || safeName.equals("..")) safeName = "download";
    final String filename = safeName.length()>180 ? safeName.substring(0,180) : safeName;
    String cookies = android.webkit.CookieManager.getInstance().getCookie(url);
    Runnable cancel = () -> { cancelledFiles.add(id); HttpURLConnection c=fileConnections.remove(id); if(c!=null)c.disconnect(); };
    downloadUi.update(id,filename,-1,"progress","Подготовка…",null,cancel);
    jobs.execute(() -> {
      File tmp = new File(getCacheDir(), "file-" + id); tmp.mkdirs();
      File out = new File(tmp, filename);
      HttpURLConnection connection = null;
      try {
        String target=url;
        for(int redirect=0;redirect<=5;redirect++) {
          if(cancelledFiles.contains(id)||!foreground)throw new InterruptedIOException("Загрузка отменена");
          connection=vpn.open(target,20000); connection.setInstanceFollowRedirects(false);fileConnections.put(id,connection);
          if(cookies!=null && Store.origin(target).equals(Store.origin(url)))connection.setRequestProperty("Cookie",cookies);
          int code=connection.getResponseCode();
          if(code>=300 && code<400) { String location=connection.getHeaderField("Location");if(location==null)throw new IOException("Перенаправление без адреса"); target=new URL(new URL(target),location).toString(); connection.disconnect(); if(redirect==5)throw new IOException("Слишком много перенаправлений");continue; }
          if(code<200||code>=300)throw new IOException("HTTP "+code);
          break;
        }
        long total=connection.getContentLengthLong(), received=0, last=0;
        try(InputStream in=connection.getInputStream();OutputStream sink=new FileOutputStream(out)) {
          byte[] buffer=new byte[65536];int count;
          while((count=in.read(buffer))!=-1) {
            if(cancelledFiles.contains(id)||!foreground||Thread.currentThread().isInterrupted())throw new InterruptedIOException("Загрузка отменена");
            sink.write(buffer,0,count);received+=count;
            long now=SystemClock.elapsedRealtime();
            if(now-last>=180) { last=now;int pct=total>0?(int)Math.min(100,received*100/total):-1;downloadUi.update(id,filename,pct,"progress",(pct<0?"":pct+"% · ")+String.format(Locale.ROOT,"%.1f МБ",received/1048576.0),null,cancel); }
          }
        }
        if(cancelledFiles.contains(id)||!foreground)throw new InterruptedIOException("Загрузка отменена");
        Uri uri=media.publish(out);
        downloadUi.update(id,filename,100,"completed","Сохранено в Download/MRX",uri,null);
      } catch(Exception e) {
        downloadUi.update(id,filename,0,cancelledFiles.contains(id)||!foreground?"cancelled":"error",e.getMessage(),null,null);
      } finally {
        if(connection!=null)connection.disconnect();fileConnections.remove(id);cancelledFiles.remove(id);MediaTools.deleteTree(tmp);
      }
    });
  }

  void translationDialog() {
    new MaterialAlertDialogBuilder(this)
        .setTitle("Перевод видео на русский")
        .setMultiChoiceItems(
            new String[] {"Озвучивать", "Показывать субтитры"},
            new boolean[] {voice, subs},
            (d, i, b) -> {
              if (i == 0) voice = b;
              else subs = b;
            })
        .setPositiveButton(
            translation == null ? "Включить" : "Выключить",
            (d, w) -> {
              if (translation != null) {
                stopTranslation();
                return;
              }
              if (current == null) return;
              Tab tab = current;
              String url = viewUrl(tab);
              ensureSpeech();
              message("Получаю русские субтитры…");
              media.worker.execute(() -> {
                try {
                  JSONArray cues = media.subtitles(url);
                  handler.post(() -> {
                    if (!viewUrl(tab).equals(url)) {
                      message("Видео изменилось");
                      return;
                    }
                    if (!foreground || isDestroyed()) return;
                    translation = cues;
                    translationTab = tab;
                    spoken = -1;
                    handler.removeCallbacks(tick); handler.post(tick);
                    if (!ttsReady)
                      message(
                          "Нет русского голоса. Установите его в настройках синтеза речи Android;"
                              + " субтитры доступны.");
                    else message("Перевод включён");
                  });
                } catch (Exception e) {
                  message("Перевод: " + e.getMessage());
                }
              });
            })
        .setNegativeButton("Закрыть", null)
        .show();
  }

  final Runnable tick =
      new Runnable() {
        public void run() {
          if (!foreground || translation == null || translationTab == null || translationTab != current) return;
          if (translation != null && translationTab != null) {
            Tab tab = translationTab;
            tab.web.evaluateJavascript(
                "(()=>{const v=document.querySelector('video');return"
                    + " v?{t:v.currentTime,paused:v.paused,ad:!!document.querySelector('.ad-showing')}:null})()",
                raw -> {
                  if (translation == null
                      || translationTab != tab
                      || raw == null
                      || raw.equals("null")) return;
                  try {
                    JSONObject state = new JSONObject(raw);
                    if (state.optBoolean("paused") || state.optBoolean("ad")) {
                      if (tts != null) tts.stop();
                      return;
                    }
                    double time = state.getDouble("t");
                    JSONObject cue = null;
                    int index = -1;
                    for (int i = 0; i < translation.length(); i++) {
                      JSONObject c = translation.getJSONObject(i);
                      if (time >= c.getDouble("start") && time < c.getDouble("end")) {
                        cue = c;
                        index = i;
                        break;
                      }
                    }
                    String text = cue == null ? "" : cue.optString("text");
                    String js =
                        "(()=>{const v=document.querySelector('video');if(!v)return;let"
                            + " b=document.getElementById('electron-android-sub');if(!b){b=document.createElement('div');b.id='electron-android-sub';b.style='position:fixed;bottom:12%;left:5%;right:5%;background:#111c;color:white;padding:8px;text-align:center;font:18px"
                            + " sans-serif;z-index:2147483647;pointer-events:none';document.documentElement.appendChild(b);}b.textContent="
                            + JSONObject.quote(subs ? text : "")
                            + ";b.style.display=b.textContent?'block':'none';if(window.__electronAndroidVolume===undefined)window.__electronAndroidVolume=v.volume;v.volume="
                            + (voice && ttsReady && !text.isEmpty()
                                ? "window.__electronAndroidVolume*" + duck
                                : "window.__electronAndroidVolume")
                            + ";})()";
                    tab.web.evaluateJavascript(js, null);
                    if (index >= 0 && index != spoken && voice && ttsReady) {
                      spoken = index;
                      tts.setSpeechRate(
                          (float)
                              Math.min(
                                  1.9,
                                  Math.max(
                                      1,
                                      text.length()
                                          / 14.0
                                          / Math.max(.5, cue.getDouble("end") - time))));
                      tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "electron-translation");
                    }
                    if (cue == null) spoken = -1;
                  } catch (Exception ignored) {
                  }
                });
          }
          handler.postDelayed(this, 250);
        }
      };

  void stopTranslation() {
    handler.removeCallbacks(tick);
    if (tts != null) tts.stop();
    if (translationTab != null)
      translationTab.web.evaluateJavascript(
          "(()=>{document.getElementById('electron-android-sub')?.remove();const"
              + " v=document.querySelector('video');if(v&&window.__electronAndroidVolume!==undefined)v.volume=window.__electronAndroidVolume;delete"
              + " window.__electronAndroidVolume;})()",
          null);
    translation = null;
    translationTab = null;
    spoken = -1;
  }

  void importDialog() {
    new MaterialAlertDialogBuilder(this)
        .setTitle("Импорт из файла")
        .setItems(
            new String[] {"Закладки HTML или данные JSON", "Пароли CSV", "Список VPN"},
            (d, i) -> pick(new String[] {"data", "passwords", "vpn"}[i]))
        .show();
  }

  void exportDialog() {
    new MaterialAlertDialogBuilder(this)
        .setTitle("Экспорт")
        .setItems(
            new String[] {"Закладки, история и настройки JSON", "Пароли CSV", "Список VPN"},
            (d, i) -> {
              try {
                if (i == 0)
                  export("electron-data.json", "application/json", store.data.toString(2));
                else if (i == 1)
                  export("electron-passwords.csv", "text/csv", store.exportPasswords());
                else {
                  StringBuilder s = new StringBuilder();
                  JSONArray a = store.array("vpnProfiles");
                  for (int n = 0; n < a.length(); n++)
                    s.append(a.getJSONObject(n).getString("link")).append('\n');
                  export("electron-vpn.txt", "text/plain", s.toString());
                }
              } catch (Exception e) {
                message(e.getMessage());
              }
            })
        .show();
  }

  void pick(String kind) {
    pendingImport = kind;
    startActivityForResult(
        new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .setType("*/*")
            .addCategory(Intent.CATEGORY_OPENABLE),
        PICK);
  }

  void export(String name, String mime, String content) {
    pendingExport = content;
    Intent i =
        new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .setType(mime)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .putExtra(Intent.EXTRA_TITLE, name);
    startActivityForResult(i, SAVE);
  }

  @Override
  protected void onActivityResult(int request, int result, Intent intent) {
    super.onActivityResult(request, result, intent);
    if (request == FILE) {
      if (fileCallback != null) {
        List<Uri> uris = new ArrayList<>();
        if (result == RESULT_OK && intent != null) {
          if (intent.getClipData() != null)
            for (int i = 0; i < intent.getClipData().getItemCount(); i++)
              uris.add(intent.getClipData().getItemAt(i).getUri());
          else if (intent.getData() != null) uris.add(intent.getData());
        }
        fileCallback.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
        fileCallback = null;
      }
      return;
    }
    if (result != RESULT_OK || intent == null || intent.getData() == null) return;
    Uri uri = intent.getData();
    if (request == SAVE) {
      String text = pendingExport;
      pendingExport = "";
      background(() -> {
        try (OutputStream out = getContentResolver().openOutputStream(uri)) {
          out.write(text.getBytes(StandardCharsets.UTF_8));
        }
        return "Файл сохранён";
      });
    } else if (request == PICK) {
      String kind = pendingImport;
      background(() -> {
        String text;
        try (InputStream in = getContentResolver().openInputStream(uri)) {
          byte[] bytes = Io.read(in, 32 * 1024 * 1024);
          if (bytes.length > 32 * 1024 * 1024) throw new IOException("Файл больше 32 МБ");
          text = new String(bytes, StandardCharsets.UTF_8);
        }
        if (kind.equals("passwords"))
          return "Импортировано паролей: " + store.importPasswords(text);
        if (kind.equals("vpn")) return "Добавлено серверов: " + vpn.add(text);
        return importData(text);
      });
    }
  }

  String importData(String text) throws Exception {
    int count = 0;
    if (text.stripLeading().startsWith("{")) {
      JSONObject data = new JSONObject(text);
      for (String key : new String[] {"bookmarks", "history"}) {
        JSONArray incoming = data.optJSONArray(key);
        if (incoming == null) continue;
        JSONArray target = store.array(key);
        Set<String> have = new HashSet<>();
        for (int i = 0; i < target.length(); i++)
          have.add(target.getJSONObject(i).optString("url"));
        for (int i = 0; i < incoming.length(); i++) {
          JSONObject it = incoming.optJSONObject(i);
          if (it != null
              && !Store.origin(it.optString("url")).isEmpty()
              && have.add(it.optString("url"))) {
            target.put(it);
            count++;
          }
        }
        store.put(key, target);
      }
    } else {
      var doc = Jsoup.parse(text);
      for (var a : doc.select("a[href]")) {
        String url = a.attr("href");
        if (!Store.origin(url).isEmpty()) {
          store.bookmark(url, a.text());
          count++;
        }
      }
    }
    return "Импортировано записей: " + count;
  }

  void settings() {
    new MaterialAlertDialogBuilder(this)
        .setTitle("Настройки")
        .setItems(
            new String[] {
              "Поисковая система",
              "Тема оформления",
              "Масштаб страницы",
              "Очистить cookies и кэш",
              "Голоса синтеза речи",
              "О браузере",
              "Обновления MRX"
            },
            (d, i) -> {
              switch (i) {
                case 0:
                  new MaterialAlertDialogBuilder(this)
                      .setItems(
                          new String[] {"Google", "Яндекс", "DuckDuckGo", "Bing"},
                          (x, n) -> {
                            try {
                              store.put(
                                  "engine",
                                  new String[] {"google", "yandex", "duckduckgo", "bing"}[n]);
                            } catch (Exception e) {
                              message(e.getMessage());
                            }
                          })
                      .show();
                  break;
                case 1:
                  new MaterialAlertDialogBuilder(this).setTitle("Тема оформления").setSingleChoiceItems(new String[]{"Светлая · системные цвета","Тёмная · системные цвета","MRX · красно-чёрная"},List.of("light","dark","red").indexOf(store.string("theme",store.bool("dark",false)?"dark":"red")),(dialog,selected)->{try{store.put("theme",new String[]{"light","dark","red"}[selected]);store.put("dark",selected!=0);dialog.dismiss();recreate();}catch(Exception e){message(e.getMessage());}}).setNegativeButton("Закрыть",null).show();
                  break;
                case 2:
                  prompt(
                      "Масштаб текста, %",
                      "100",
                      q -> {
                        try {
                          if (current != null)
                            current
                                .web
                                .getSettings()
                                .setTextZoom(Math.max(50, Math.min(250, Integer.parseInt(q))));
                        } catch (Exception e) {
                          message("Введите число от 50 до 250");
                        }
                      });
                  break;
                case 3:
                  new MaterialAlertDialogBuilder(this)
                      .setMessage(
                          "Удалить cookies и кэш сайтов? Будет выполнен выход из аккаунтов.")
                      .setNegativeButton("Отмена", null)
                      .setPositiveButton(
                          "Удалить",
                          (x, n) -> {
                            android.webkit.CookieManager.getInstance().removeAllCookies(null);
                            for (Tab t : tabs) t.web.clearCache(true);
                            message("Данные сайтов очищены");
                          })
                      .show();
                  break;
                case 4:
                  try {
                    startActivity(new Intent("com.android.settings.TTS_SETTINGS"));
                  } catch (Exception e) {
                    message("Откройте системные настройки синтеза речи");
                  }
                  break;
                case 6:
                  updateUi.open();
                  break;
                case 5:
                  new MaterialAlertDialogBuilder(this)
                      .setTitle("MRX 1.6.0 для Android")
                      .setMessage(
                          "Вкладки · закладки · история\n"
                              + "Xray VPN с kill switch\n"
                              + "Блокировка рекламы и фишинга\n"
                              + "Пароли: AES-GCM / Android Keystore\n"
                              + "yt-dlp + FFmpeg · перевод субтитров\n\n"
                              + "WebRTC отключён для защиты IP. Импорт из других браузеров"
                              + " выполняется через экспортированные файлы.")
                      .setPositiveButton("Готово", null)
                      .show();
                  break;
              }
            })
        .show();
  }

  void prompt(String title, String initial, Consumer<String> action) {
    EditText e = new EditText(this);
    e.setText(initial);
    new MaterialAlertDialogBuilder(this)
        .setTitle(title)
        .setView(e)
        .setPositiveButton("Готово", (d, w) -> action.accept(e.getText().toString()))
        .setNegativeButton("Отмена", null)
        .show();
  }

  interface Task {
    String run() throws Exception;
  }

  void background(Task task) {
    message("Выполняю…");
    jobs.execute(() -> {
      try {
        String s = task.run();
        handler.post(() ->
            new MaterialAlertDialogBuilder(this)
                .setMessage(s)
                .setPositiveButton("Готово", null)
                .show());
      } catch (Exception e) {
        message(e.getMessage());
      }
    });
  }

  void message(String s) {
    handler.post(() -> {
      if (!isFinishing() && !isDestroyed() && foreground && chrome != null) com.google.android.material.snackbar.Snackbar.make(root, s == null ? "Ошибка" : s, com.google.android.material.snackbar.Snackbar.LENGTH_LONG).setAnchorView(chrome.dock).show();
    });
  }

  void copy(String s) {
    ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
        .setPrimaryClip(ClipData.newPlainText("MRX", s));
    message("Скопировано");
  }

  void hideVideo() {
    if (customVideo != null) {
      pages.removeView(customVideo);
      customVideo = null;
      if (customVideoCallback != null) customVideoCallback.onCustomViewHidden();
      customVideoCallback = null;
      getWindow().getDecorView().setSystemUiVisibility(0);
    }
  }

  void goBack() {
    if (customVideo != null) {
      hideVideo();
      return;
    }
    if (current != null && current.web.canGoBack()) current.web.goBack();
    else if (tabs.size() > 1) close(current);
    else finish();
  }

  @Override
  protected void onSaveInstanceState(Bundle out) {
    super.onSaveInstanceState(out);
    ArrayList<String> urls = new ArrayList<>();
    for (Tab t : tabs) urls.add(viewUrl(t));
    out.putStringArrayList("urls", urls);
  }

  void ensureSpeech() {
    if (!voice || tts!=null) return;
    tts=new TextToSpeech(this,result->{ if(tts!=null && result==TextToSpeech.SUCCESS)ttsReady=tts.setLanguage(new Locale("ru","RU"))>=TextToSpeech.LANG_AVAILABLE; });
  }

  @Override protected void onStart() {
    super.onStart(); foreground=true;
    if(vpn!=null)vpn.setForeground(true);
    if(media!=null)media.setForeground(true);
    if(updates!=null)updates.setForeground(true);
    if(current!=null) { current.web.resumeTimers();current.web.onResume(); }
    if(translation!=null && translationTab==current)handler.post(tick);
  }
  @Override protected void onStop() {
    foreground=false;handler.removeCallbacks(tick);
    stopTranslation();
    if(tts!=null){tts.shutdown();tts=null;ttsReady=false;}
    if(downloadUi!=null)downloadUi.cancelAll();
    if(media!=null)media.setForeground(false);
    if(updates!=null)updates.setForeground(false);
    for(Tab tab:tabs){tab.web.onPause();tab.web.stopLoading();}
    if(current!=null)current.web.pauseTimers();
    if(vpn!=null)vpn.setForeground(false);
    super.onStop();
  }

  @Override protected void onResume(){super.onResume();if(updates!=null)updates.onResume();}

  @Override
  protected void onDestroy() {
    handler.removeCallbacks(tick);
    stopTranslation();
    if (tts != null) tts.shutdown();
    for (Tab t : tabs) t.web.destroy();
    if (vpn != null) vpn.close();
    if (media != null) media.close();
    if(updates!=null)updates.close();
    if(updateUi!=null)updateUi.close();
    jobs.shutdownNow();
    super.onDestroy();
  }
}
