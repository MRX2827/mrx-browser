package app.electron.browser;

import android.animation.ValueAnimator;
import android.content.res.ColorStateList;
import android.graphics.*;
import android.graphics.drawable.*;
import android.view.*;
import android.view.animation.PathInterpolator;
import android.widget.*;
import androidx.dynamicanimation.animation.*;
import com.google.android.material.bottomsheet.*;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.color.MaterialColors;
import java.util.*;

/**
 * Pixel-inspired Material 3 browser chrome: rounded vectors, tonal surfaces and spring feedback.
 */
final class BrowserChrome {
  final MainActivity a;
  final int surface, onSurface, muted, primary, onPrimary, container, onContainer, tonal, soft;
  MaterialButton tabButton, vpnButton;
  LinearLayout dock;
  boolean switching;
  BottomSheetDialog lastSheet;

  BrowserChrome(MainActivity activity) {
    a = activity;
    surface = color(com.google.android.material.R.attr.colorSurface, 0xfff9f7fc);
    onSurface = color(com.google.android.material.R.attr.colorOnSurface, 0xff211d28);
    muted = color(com.google.android.material.R.attr.colorOnSurfaceVariant, 0xff635d6b);
    primary = color(androidx.appcompat.R.attr.colorPrimary, 0xff6553a5);
    onPrimary = color(com.google.android.material.R.attr.colorOnPrimary, Color.WHITE);
    container = color(com.google.android.material.R.attr.colorPrimaryContainer, 0xffe9ddff);
    onContainer = color(com.google.android.material.R.attr.colorOnPrimaryContainer, 0xff251047);
    tonal = color(com.google.android.material.R.attr.colorSurfaceContainer, 0xfff0ecf4);
    soft = color(com.google.android.material.R.attr.colorSecondaryContainer, 0xffe8def0);
  }

  int color(int attr, int fallback) {
    return MaterialColors.getColor(a, attr, fallback);
  }

  int dp(int n) {
    return a.dp(n);
  }

  GradientDrawable shape(int color, int radius) {
    GradientDrawable d = new GradientDrawable();
    d.setColor(color);
    d.setCornerRadius(dp(radius));
    return d;
  }

  TextView text(String s, int size, int color, boolean bold) {
    TextView t = new TextView(a);
    t.setText(s);
    t.setTextSize(size);
    t.setTextColor(color);
    t.setTypeface(androidx.core.content.res.ResourcesCompat.getFont(a, R.font.roboto_flex));
    t.setFontVariationSettings("'wght' " + (bold ? 600 : 400));
    return t;
  }

  void build() {
    a.root = new LinearLayout(a);
    a.root.setOrientation(LinearLayout.VERTICAL);
    a.root.setBackgroundColor(surface);
    a.setContentView(a.root);
    a.root.setOnApplyWindowInsetsListener((v, insets) -> {
      a.root.setPadding(
          insets.getSystemWindowInsetLeft(),
          insets.getSystemWindowInsetTop(),
          insets.getSystemWindowInsetRight(),
          insets.getSystemWindowInsetBottom());
      return insets;
    });
    LinearLayout top = new LinearLayout(a);
    top.setGravity(Gravity.CENTER_VERTICAL);
    top.setPadding(dp(18), dp(4), dp(12), dp(4));
    a.root.addView(top, new LinearLayout.LayoutParams(-1, dp(64)));
    ImageView mark = new ImageView(a);
    mark.setImageResource(R.drawable.ic_app);
    mark.setImageTintList(null);
    mark.setBackground(shape(container, 16));
    mark.setPadding(dp(9), dp(9), dp(9), dp(9));
    top.addView(mark, new LinearLayout.LayoutParams(dp(38), dp(38)));
    press(
        mark,
        () -> {
          if (a.current != null) a.home(a.current);
        });
    TextView name = text("MRX", 21, onSurface, true);
    name.setLetterSpacing(-.025f);
    LinearLayout.LayoutParams brand = new LinearLayout.LayoutParams(0, -2, 1);
    brand.leftMargin = dp(10);
    top.addView(name, brand);
    top.addView(icon(R.drawable.ic_download,"Загрузки",()->a.downloads(),Color.TRANSPARENT,primary),new LinearLayout.LayoutParams(dp(46),dp(46)));
    vpnButton =
        icon(R.drawable.ic_shield, "VPN и защита", () -> a.vpnDialog(), container, onContainer);
    vpnButton.setText("VPN");
    vpnButton.setTextSize(12);
    vpnButton.setIconSize(dp(17));
    vpnButton.setIconPadding(dp(5));
    vpnButton.setPadding(dp(12), 0, dp(12), 0);
    top.addView(vpnButton, new LinearLayout.LayoutParams(dp(82), dp(38)));
    MaterialButton menu =
        icon(R.drawable.ic_more_horiz, "Меню", this::menu, Color.TRANSPARENT, onSurface);
    LinearLayout.LayoutParams more = new LinearLayout.LayoutParams(dp(46), dp(46));
    more.leftMargin = dp(4);
    top.addView(menu, more);
    a.vpnLabel = text("", 12, muted, false);
    a.vpnLabel.setVisibility(View.GONE);
    a.root.addView(a.vpnLabel);
    a.tabRow = new LinearLayout(a);
    a.tabRow.setVisibility(View.GONE);
    a.root.addView(a.tabRow);
    a.progress = new ProgressBar(a, null, android.R.attr.progressBarStyleHorizontal);
    a.progress.setProgressTintList(ColorStateList.valueOf(primary));
    a.progress.setProgressBackgroundTintList(ColorStateList.valueOf(surface));
    a.root.addView(a.progress, new LinearLayout.LayoutParams(-1, dp(2)));
    a.pages = new FrameLayout(a);
    a.pages.setBackgroundColor(surface);
    a.root.addView(a.pages, new LinearLayout.LayoutParams(-1, 0, 1));
    dock = new LinearLayout(a);
    dock.setOrientation(LinearLayout.VERTICAL);
    dock.setPadding(dp(16), dp(8), dp(16), dp(6));
    a.root.addView(dock, new LinearLayout.LayoutParams(-1, -2));

    LinearLayout addressPill = new LinearLayout(a);
    addressPill.setGravity(Gravity.CENTER_VERTICAL);
    addressPill.setBackground(shape(tonal, 30));
    addressPill.setElevation(dp(1));
    dock.addView(addressPill, new LinearLayout.LayoutParams(-1, dp(58)));
    MaterialButton site =
        icon(
            R.drawable.ic_search,
            "Поиск или адрес",
            () -> {
              a.address.requestFocus();
              ((android.view.inputmethod.InputMethodManager)
                      a.getSystemService(a.INPUT_METHOD_SERVICE))
                  .showSoftInput(
                      a.address, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
            },
            Color.TRANSPARENT,
            muted);
    addressPill.addView(site, new LinearLayout.LayoutParams(dp(48), dp(48)));
    a.address = new EditText(a);
    a.address.setSingleLine(true);
    a.address.setSelectAllOnFocus(true);
    a.address.setTextSize(15);
    a.address.setTextColor(onSurface);
    a.address.setHintTextColor(muted);
    a.address.setBackgroundColor(Color.TRANSPARENT);
    a.address.setPadding(0, 0, 0, 0);
    a.address.setHint("Поиск или адрес сайта");
    a.address.setInputType(
        android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
    a.address.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_GO);
    addressPill.addView(a.address, new LinearLayout.LayoutParams(0, -1, 1));
    a.address.setOnEditorActionListener((v, id, event) -> {
      a.navigate(a.address.getText().toString());
      a.address.clearFocus();
      return true;
    });
    addressPill.addView(
        icon(
            R.drawable.ic_refresh,
            "Обновить",
            () -> {
              if (a.current != null) a.current.web.reload();
            },
            Color.TRANSPARENT,
            muted),
        new LinearLayout.LayoutParams(dp(48), dp(48)));
    LinearLayout navigation = new LinearLayout(a);

    navigation.setPadding(0, dp(7), 0, 0);
    navigation.setGravity(Gravity.CENTER_VERTICAL);
    dock.addView(navigation, new LinearLayout.LayoutParams(-1, dp(56)));
    nav(
        navigation,
        R.drawable.ic_arrow_back,
        "Назад",
        () -> {
          if (a.current != null && a.current.web.canGoBack()) a.current.web.goBack();
        });
    nav(
        navigation,
        R.drawable.ic_arrow_forward,
        "Вперёд",
        () -> {
          if (a.current != null && a.current.web.canGoForward()) a.current.web.goForward();
        });
    nav(
        navigation,
        R.drawable.ic_home,
        "Новая страница",
        () -> {
          if (a.current != null) a.home(a.current);
        });
    tabButton = nav(navigation, R.drawable.ic_tab, "Вкладки", this::tabs);
    tabButton.setText("1");
    tabButton.setTextSize(12);
    tabButton.setIconPadding(dp(5));
    MaterialButton add =
        icon(R.drawable.ic_add, "Новая вкладка", () -> a.newTab(null), primary, onPrimary);
    add.setCornerRadius(dp(18));
    navigation.addView(add, new LinearLayout.LayoutParams(dp(60), dp(46)));
    dock.setAlpha(0);
    dock.setTranslationY(dp(16));
    dock.animate()
        .alpha(1)
        .translationY(0)
        .setDuration(duration(420))
        .setInterpolator(new PathInterpolator(.2f, 0, 0, 1))
        .start();
  }

  MaterialButton nav(LinearLayout row, int drawable, String label, Runnable action) {
    MaterialButton b = icon(drawable, label, action, Color.TRANSPARENT, onSurface);
    row.addView(b, new LinearLayout.LayoutParams(0, dp(48), 1));
    return b;
  }

  MaterialButton icon(int drawable, String label, Runnable action, int background, int foreground) {
    MaterialButton b =
        new MaterialButton(a, null, com.google.android.material.R.attr.materialButtonStyle);
    b.setText("");
    b.setContentDescription(label);
    b.setMinWidth(0);
    b.setMinimumWidth(0);
    b.setMinimumHeight(0);
    b.setMinHeight(0);
    b.setInsetTop(0);
    b.setInsetBottom(0);
    b.setPadding(dp(12), 0, dp(12), 0);
    b.setCornerRadius(dp(24));
    b.setIconResource(drawable);
    b.setIconSize(dp(23));
    b.setIconTint(ColorStateList.valueOf(foreground));
    b.setTextColor(foreground);
    b.setBackgroundTintList(ColorStateList.valueOf(background));
    b.setIconGravity(MaterialButton.ICON_GRAVITY_TEXT_START);
    b.setIconPadding(0);
    b.setElevation(0);
    b.setOnClickListener(v -> action.run());
    feedback(b);
    return b;
  }

  void press(View v, Runnable action) {
    v.setClickable(true);
    v.setOnClickListener(w -> action.run());
    feedback(v);
  }

  void feedback(View v) {
    v.setOnTouchListener((view, event) -> {
      if (!ValueAnimator.areAnimatorsEnabled()) return false;
      if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
        view.animate().scaleX(.93f).scaleY(.93f).setDuration(100).start();
        view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
      } else if (event.getActionMasked() == MotionEvent.ACTION_UP
          || event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
        view.animate().cancel();
        new SpringAnimation(view, DynamicAnimation.SCALE_X, 1)
            .setSpring(new SpringForce(1).setDampingRatio(.68f).setStiffness(650))
            .start();
        new SpringAnimation(view, DynamicAnimation.SCALE_Y, 1)
            .setSpring(new SpringForce(1).setDampingRatio(.68f).setStiffness(650))
            .start();
      }
      return false;
    });
  }

  long duration(long n) {
    return ValueAnimator.areAnimatorsEnabled() ? n : 0;
  }

  void update() {
    if (tabButton != null) tabButton.setText(Integer.toString(a.tabs.size()));
    if (vpnButton != null) {
      vpnButton.setText(a.vpn.on ? "ВКЛ" : a.vpn.enabled ? "…" : "VPN");
      vpnButton.setContentDescription("VPN: " + a.vpn.status);
    }
  }

  void reveal(View view) {
    view.setAlpha(0);
    view.setTranslationY(dp(10));
    view.animate()
        .alpha(1)
        .translationY(0)
        .setDuration(duration(280))
        .setInterpolator(new PathInterpolator(.2f, 0, 0, 1))
        .start();
  }

  LinearLayout sheetRoot(String title, String subtitle) {
    LinearLayout l = new LinearLayout(a);
    l.setOrientation(LinearLayout.VERTICAL);
    l.setPadding(dp(22), dp(10), dp(22), dp(20));
    View handle = new View(a);
    handle.setBackground(shape(muted, 3));
    LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(dp(34), dp(4));
    hp.gravity = Gravity.CENTER;
    hp.bottomMargin = dp(24);
    l.addView(handle, hp);
    TextView h = text(title, 28, onSurface, true);
    h.setLetterSpacing(-.02f);
    l.addView(h);
    if (subtitle != null) {
      TextView sub = text(subtitle, 13, muted, false);
      sub.setPadding(0, dp(6), 0, dp(20));
      l.addView(sub);
    }
    return l;
  }

  BottomSheetDialog sheet(LinearLayout root) {
    BottomSheetDialog d = new BottomSheetDialog(a);
    ScrollView sc = new ScrollView(a);
    sc.setFillViewport(true);
    sc.addView(root);
    d.setContentView(sc);
    d.getBehavior().setSkipCollapsed(true);
    d.getBehavior().setState(BottomSheetBehavior.STATE_EXPANDED);
    d.show();
    lastSheet = d;
    return d;
  }

  void tabs() {
    LinearLayout l = sheetRoot("Ваши вкладки", a.tabs.size() + " открыто · всё под рукой");
    BottomSheetDialog[] dialog = new BottomSheetDialog[1];
    MaterialButton add =
        icon(
            R.drawable.ic_add,
            "Добавить вкладку",
            () -> {
              dialog[0].dismiss();
              a.newTab(null);
            },
            container,
            onContainer);
    add.setText("Новая вкладка");
    add.setIconPadding(dp(9));
    LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(-1, dp(56));
    ap.bottomMargin = dp(20);
    l.addView(add, ap);
    for (int i = 0; i < a.tabs.size(); i += 2) {
      LinearLayout row = new LinearLayout(a);
      for (int j = i; j < Math.min(i + 2, a.tabs.size()); j++) {
        MainActivity.Tab tab = a.tabs.get(j);
        LinearLayout card = new LinearLayout(a);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(12), dp(10), dp(12), dp(12));
        card.setBackground(shape(tab == a.current ? container : tonal, 26));
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, dp(178), 1);
        cp.setMargins(0, 0, dp(8), dp(12));
        row.addView(card, cp);
        LinearLayout top = new LinearLayout(a);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView name = text(tab.title, 13, tab == a.current ? onContainer : onSurface, true);
        name.setMaxLines(1);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        top.addView(name, new LinearLayout.LayoutParams(0, -2, 1));
        top.addView(
            icon(
                R.drawable.ic_close,
                "Закрыть вкладку",
                () -> {
                  a.close(tab);
                  dialog[0].dismiss();
                  tabs();
                },
                Color.TRANSPARENT,
                onSurface),
            new LinearLayout.LayoutParams(dp(32), dp(32)));
        card.addView(top);
        FrameLayout preview = new FrameLayout(a);
        preview.setBackground(shape(surface, 18));
        LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(-1, 0, 1);
        pp.topMargin = dp(8);
        card.addView(preview, pp);
        ImageView globe = new ImageView(a);
        globe.setImageResource(R.drawable.ic_public);
        globe.setImageTintList(ColorStateList.valueOf(primary));
        FrameLayout.LayoutParams gp = new FrameLayout.LayoutParams(dp(44), dp(44), Gravity.CENTER);
        preview.addView(globe, gp);
        try {
          if (tab.web.getWidth() > 0 && tab.web.getHeight() > 0) {
            Bitmap bm = Bitmap.createBitmap(240, 160, Bitmap.Config.RGB_565);
            Canvas c = new Canvas(bm);
            c.scale(240f / tab.web.getWidth(), 240f / tab.web.getWidth());
            tab.web.draw(c);
            ImageView shot = new ImageView(a);
            shot.setImageBitmap(bm);
            shot.setScaleType(ImageView.ScaleType.CENTER_CROP);
            preview.addView(shot, new FrameLayout.LayoutParams(-1, -1));
          }
        } catch (Exception ignored) {
        }
        press(
            preview,
            () -> {
              dialog[0].dismiss();
              a.activate(tab);
            });
      }
      if (i + 1 == a.tabs.size())
        row.addView(new View(a), new LinearLayout.LayoutParams(0, dp(178), 1));
      l.addView(row);
    }
    dialog[0] = sheet(l);
  }

  void menu() {
    LinearLayout l = sheetRoot("Всё нужное", "Инструменты вашего браузера");
    BottomSheetDialog[] d = new BottomSheetDialog[1];
    String[] names = {
      "Закладки", "История", "Загрузки", "VPN", "Защита", "Пароли", "Видео", "Перевод", "Настройки"
    };
    int[] ids = {
      R.drawable.ic_bookmark,
      R.drawable.ic_history,
      R.drawable.ic_download,
      R.drawable.ic_shield,
      R.drawable.ic_lock,
      R.drawable.ic_key,
      R.drawable.ic_play_circle,
      R.drawable.ic_translate,
      R.drawable.ic_settings
    };
    int[] actions = {4, 5, 12, 7, 8, 9, 10, 11, 15};
    for (int r = 0; r < 3; r++) {
      LinearLayout row = new LinearLayout(a);
      for (int c = 0; c < 3; c++) {
        int i = r * 3 + c;
        LinearLayout tile = new LinearLayout(a);
        tile.setGravity(Gravity.CENTER);
        tile.setOrientation(LinearLayout.VERTICAL);
        tile.setBackground(shape(i == 3 ? container : tonal, 25));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(100), 1);
        p.setMargins(0, 0, c < 2 ? dp(9) : 0, dp(9));
        row.addView(tile, p);
        ImageView icon = new ImageView(a);
        icon.setImageResource(ids[i]);
        icon.setImageTintList(ColorStateList.valueOf(i == 3 ? onContainer : onSurface));
        tile.addView(icon, new LinearLayout.LayoutParams(dp(25), dp(25)));
        TextView label = text(names[i], 12, i == 3 ? onContainer : onSurface, true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.topMargin = dp(9);
        tile.addView(label, lp);
        press(
            tile,
            () -> {
              d[0].dismiss();
              a.performAction(actions[i]);
            });
      }
      l.addView(row);
    }
    rowAction(
        l,
        R.drawable.ic_bookmark,
        "Добавить в закладки",
        () -> {
          d[0].dismiss();
          a.performAction(3);
        });
    rowAction(
        l,
        R.drawable.ic_search,
        "Найти на странице",
        () -> {
          d[0].dismiss();
          a.performAction(6);
        });
    rowAction(
        l,
        R.drawable.ic_upload_file,
        "Импорт данных",
        () -> {
          d[0].dismiss();
          a.performAction(13);
        });
    rowAction(
        l,
        R.drawable.ic_open_in_new,
        "Экспорт данных",
        () -> {
          d[0].dismiss();
          a.performAction(14);
        });
    d[0] = sheet(l);
  }

  void rowAction(LinearLayout parent, int drawable, String title, Runnable action) {
    LinearLayout row = new LinearLayout(a);
    row.setGravity(Gravity.CENTER_VERTICAL);
    row.setPadding(dp(12), 0, dp(12), 0);
    ImageView icon = new ImageView(a);
    icon.setImageResource(drawable);
    icon.setImageTintList(ColorStateList.valueOf(muted));
    row.addView(icon, new LinearLayout.LayoutParams(dp(22), dp(22)));
    TextView label = text(title, 15, onSurface, false);
    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
    lp.leftMargin = dp(16);
    row.addView(label, lp);
    parent.addView(row, new LinearLayout.LayoutParams(-1, dp(54)));
    press(row, action);
  }
}
