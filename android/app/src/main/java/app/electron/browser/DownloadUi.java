package app.electron.browser;

import android.app.DownloadManager;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.view.*;
import android.widget.*;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.card.MaterialCardView;
import com.google.android.material.progressindicator.LinearProgressIndicator;
import java.util.*;

/** Vector download cards, with bounded session history. No service or notification worker. */
final class DownloadUi {
  static final class Entry {
    final String id;
    String name, detail="Подготовка…", state="progress";
    int percent=-1; Uri uri; Runnable cancel;
    Entry(String id,String name){this.id=id;this.name=name;}
    boolean busy(){return state.equals("progress");}
  }
  final MainActivity a;
  final LinkedHashMap<String,Entry> entries=new LinkedHashMap<>();
  MaterialCardView floating; String visibleId;
  final Map<String,MaterialCardView> panelCards=new HashMap<>();
  DownloadUi(MainActivity activity){a=activity;}

  void update(String id,String name,int pct,String state,String detail,Uri uri,Runnable cancel){
    a.handler.post(()->{
      if(a.isDestroyed()||a.isFinishing())return;
      Entry e=entries.get(id);
      boolean fresh=e==null;String before=fresh?"":e.state;
      if(e==null){e=new Entry(id,name);entries.put(id,e);}
      if(e.state.equals("cancelled")&&!state.equals("cancelled"))return;
      e.name=name;e.percent=pct;e.state=state;e.detail=detail;e.uri=uri;e.cancel=cancel;
      if(entries.size()>100){Iterator<Entry> it=entries.values().iterator();while(entries.size()>100&&it.hasNext()){Entry old=it.next();if(!old.busy()&&!old.id.equals(id))it.remove();}}
      MaterialCardView panelCard=panelCards.get(id);if(panelCard!=null)bind(panelCard,e);
      if(!a.foreground)return;
      if(id.equals(visibleId)&&floating!=null)bind(floating,e);else if(fresh || !state.equals(before))show(e);
    });
  }
  MaterialCardView card(Entry e,boolean dismiss){
    BrowserChrome c=a.chrome;
    MaterialCardView card=new MaterialCardView(a);
    card.setRadius(a.dp(28));card.setCardBackgroundColor(c.tonal);card.setStrokeWidth(0);card.setCardElevation(a.dp(dismiss?5:0));
    LinearLayout content=new LinearLayout(a);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(a.dp(20),a.dp(16),a.dp(16),a.dp(16));card.addView(content);
    LinearLayout head=new LinearLayout(a);head.setGravity(Gravity.CENTER_VERTICAL);content.addView(head);
    ImageView icon=new ImageView(a);icon.setTag("icon");icon.setPadding(a.dp(10),a.dp(10),a.dp(10),a.dp(10));icon.setBackground(c.shape(c.container,18));icon.setImageTintList(android.content.res.ColorStateList.valueOf(c.onContainer));head.addView(icon,new LinearLayout.LayoutParams(a.dp(44),a.dp(44)));
    TextView status=c.text("",16,c.onSurface,true);status.setTag("status");LinearLayout.LayoutParams title=new LinearLayout.LayoutParams(0,-2,1);title.leftMargin=a.dp(12);head.addView(status,title);
    if(dismiss)head.addView(c.icon(R.drawable.ic_close,"Скрыть уведомление",this::dismiss,Color.TRANSPARENT,c.muted),new LinearLayout.LayoutParams(a.dp(40),a.dp(40)));
    TextView name=c.text(e.name,14,c.onSurface,false);name.setTag("name");name.setMaxLines(2);name.setEllipsize(android.text.TextUtils.TruncateAt.END);name.setPadding(0,a.dp(12),0,a.dp(4));content.addView(name);
    TextView detail=c.text("",12,c.muted,false);detail.setTag("detail");content.addView(detail);
    LinearProgressIndicator progress=new LinearProgressIndicator(a);progress.setTag("progress");progress.setTrackThickness(a.dp(5));progress.setTrackCornerRadius(a.dp(3));progress.setIndicatorColor(c.primary);progress.setTrackColor(c.container);LinearLayout.LayoutParams track=new LinearLayout.LayoutParams(-1,a.dp(6));track.topMargin=a.dp(14);track.bottomMargin=a.dp(8);content.addView(progress,track);
    LinearLayout actions=new LinearLayout(a);actions.setGravity(Gravity.END);content.addView(actions);
    MaterialButton open=c.icon(R.drawable.ic_open_in_new,"Открыть файл",()->open(e),c.primary,c.onPrimary);open.setText("Открыть");open.setTag("open");open.setIconPadding(a.dp(6));actions.addView(open);
    MaterialButton cancel=c.icon(R.drawable.ic_close,"Отменить загрузку",()->{cancel(e);bind(card,e);},Color.TRANSPARENT,c.primary);cancel.setText("Отменить");cancel.setTag("cancel");actions.addView(cancel);
    bind(card,e);return card;
  }
  void bind(MaterialCardView card,Entry e){
    ((ImageView)card.findViewWithTag("icon")).setImageResource(e.state.equals("completed")?R.drawable.ic_check:e.busy()?R.drawable.ic_download:R.drawable.ic_close);
    ((TextView)card.findViewWithTag("status")).setText(e.state.equals("completed")?"Файл готов":e.busy()?"Скачивание":"Загрузка остановлена");
    ((TextView)card.findViewWithTag("name")).setText(e.name);((TextView)card.findViewWithTag("detail")).setText(e.detail);
    LinearProgressIndicator progress=card.findViewWithTag("progress");progress.setVisibility(e.busy()||e.state.equals("completed")?View.VISIBLE:View.GONE);progress.setIndeterminate(e.busy()&&e.percent<0);if(!progress.isIndeterminate())progress.setProgressCompat(e.state.equals("completed")?100:Math.max(0,e.percent),true);
    card.findViewWithTag("open").setVisibility(e.uri!=null&&e.state.equals("completed")?View.VISIBLE:View.GONE);card.findViewWithTag("cancel").setVisibility(e.busy()?View.VISIBLE:View.GONE);
  }
  void show(Entry e){dismiss();visibleId=e.id;floating=card(e,true);FrameLayout.LayoutParams params=new FrameLayout.LayoutParams(-1,-2,Gravity.BOTTOM);params.setMargins(a.dp(12),a.dp(12),a.dp(12),a.dp(12));a.pages.addView(floating,params);if(android.animation.ValueAnimator.areAnimatorsEnabled()){floating.setAlpha(0);floating.setTranslationY(a.dp(16));floating.animate().alpha(1).translationY(0).setDuration(240).start();}}
  void dismiss(){if(floating!=null){floating.animate().cancel();a.pages.removeView(floating);floating=null;}visibleId=null;}
  void cancel(Entry e){if(e.cancel!=null)e.cancel.run();e.state="cancelled";e.detail="Отменено";if(floating!=null&&e.id.equals(visibleId))bind(floating,e);}
  void open(Entry e){try{a.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(e.uri,MediaTools.mimeType(e.name)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));}catch(Exception error){a.message("Нет приложения для этого типа файла. Откройте его через «Загрузки».");}}
  void list(){
    android.app.Dialog dialog=new android.app.Dialog(a);dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);LinearLayout body=new LinearLayout(a);body.setOrientation(LinearLayout.VERTICAL);body.setPadding(a.dp(16),a.dp(20),a.dp(16),a.dp(28));LinearLayout heading=new LinearLayout(a);heading.setGravity(Gravity.CENTER_VERTICAL);heading.addView(a.chrome.text("Загрузки",24,a.chrome.onSurface,true),new LinearLayout.LayoutParams(0,-2,1));heading.addView(a.chrome.icon(R.drawable.ic_close,"Закрыть загрузки",dialog::dismiss,Color.TRANSPARENT,a.chrome.onSurface),new LinearLayout.LayoutParams(a.dp(48),a.dp(48)));body.addView(heading);
    TextView hint=a.chrome.text("Загрузки работают, пока браузер на экране. При сворачивании незавершённые задания отменяются.",13,a.chrome.muted,false);hint.setPadding(0,a.dp(8),0,a.dp(12));body.addView(hint);
    MaterialButton system=a.chrome.icon(R.drawable.ic_download,"Все сохранённые файлы",()->{try{a.startActivity(new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS));}catch(Exception ex){a.message("Файлы сохранены в Download/MRX");}},a.chrome.container,a.chrome.onContainer);system.setText("Все сохранённые файлы");body.addView(system);
    panelCards.clear();dialog.setOnDismissListener(value->panelCards.clear());ArrayList<Entry> list=new ArrayList<>(entries.values());Collections.reverse(list);for(Entry e:list){MaterialCardView card=card(e,false);panelCards.put(e.id,card);LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);p.topMargin=a.dp(12);body.addView(card,p);}if(list.isEmpty())body.addView(a.chrome.text("Здесь появятся ваши загрузки",15,a.chrome.muted,false));ScrollView scroll=new ScrollView(a);scroll.addView(body);scroll.setBackgroundColor(a.chrome.surface);dialog.setContentView(scroll);dialog.show();android.view.Window window=dialog.getWindow();if(window!=null){window.setBackgroundDrawableResource(android.R.color.transparent);window.setGravity(Gravity.END);window.setLayout(Math.min(a.dp(400),a.getResources().getDisplayMetrics().widthPixels-a.dp(24)),android.view.ViewGroup.LayoutParams.MATCH_PARENT);window.setWindowAnimations(android.animation.ValueAnimator.areAnimatorsEnabled()?R.style.DownloadPanelAnimation:0);}
  }
  void cancelAll(){for(Entry e:new ArrayList<>(entries.values()))if(e.busy())cancel(e);dismiss();}
}
