package app.electron.browser;

import android.app.Dialog;
import android.graphics.Color;
import android.view.*;
import android.widget.*;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.card.MaterialCardView;
import com.google.android.material.progressindicator.LinearProgressIndicator;
import java.util.*;

/** Material update banner and right-hand details panel, sharing the browser's selected palette. */
final class UpdateUi {
  final MainActivity a;final UpdateManager manager;
  MaterialCardView banner;TextView bannerTitle,bannerDetail,title,message,version,notes,progressLabel;
  MaterialButton bannerAction,primary,cancel,release;
  LinearProgressIndicator progress;Dialog dialog;
  UpdateUi(MainActivity activity,UpdateManager updates){a=activity;manager=updates;buildBanner();manager.changed=this::render;render();}
  boolean busy(){return List.of("checking","downloading","verifying","installing").contains(manager.state);}
  boolean offer(){return manager.release!=null&&List.of("available","downloading","verifying","ready","permission","installing").contains(manager.state);}
  MaterialButton button(String text,Runnable click){MaterialButton b=a.chrome.icon(R.drawable.ic_refresh,text,click,a.chrome.primary,a.chrome.onPrimary);b.setIconSize(a.dp(18));b.setIconPadding(a.dp(6));b.setText(text);b.setTextSize(12);b.setPadding(a.dp(14),0,a.dp(14),0);return b;}
  void buildBanner(){
    BrowserChrome c=a.chrome;banner=new MaterialCardView(a);banner.setCardBackgroundColor(c.tonal);banner.setRadius(a.dp(22));banner.setStrokeWidth(0);
    LinearLayout row=new LinearLayout(a);row.setGravity(Gravity.CENTER_VERTICAL);row.setPadding(a.dp(12),a.dp(10),a.dp(8),a.dp(10));banner.addView(row);
    ImageView icon=new ImageView(a);icon.setImageResource(R.drawable.ic_refresh);icon.setImageTintList(android.content.res.ColorStateList.valueOf(c.primary));row.addView(icon,new LinearLayout.LayoutParams(a.dp(25),a.dp(25)));
    LinearLayout text=new LinearLayout(a);text.setOrientation(LinearLayout.VERTICAL);LinearLayout.LayoutParams textParams=new LinearLayout.LayoutParams(0,-2,1);textParams.leftMargin=a.dp(10);textParams.rightMargin=a.dp(6);row.addView(text,textParams);
    bannerTitle=c.text("",13,c.onSurface,true);bannerDetail=c.text("",11,c.muted,false);text.addView(bannerTitle);text.addView(bannerDetail);c.press(text,this::open);
    bannerAction=button("Обновить",this::action);row.addView(bannerAction,new LinearLayout.LayoutParams(-2,a.dp(40)));
    row.addView(c.icon(R.drawable.ic_close,"Позже",manager::dismiss,Color.TRANSPARENT,c.muted),new LinearLayout.LayoutParams(a.dp(36),a.dp(40)));
    LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(-1,-2);params.setMargins(a.dp(12),a.dp(2),a.dp(12),a.dp(8));a.root.addView(banner,1,params);banner.setVisibility(View.GONE);
  }
  void open(){
    if(a.isDestroyed()||a.isFinishing())return;if(dialog!=null&&dialog.isShowing()){render();return;}
    BrowserChrome c=a.chrome;dialog=new Dialog(a);dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
    LinearLayout body=new LinearLayout(a);body.setOrientation(LinearLayout.VERTICAL);body.setPadding(a.dp(24),a.dp(22),a.dp(24),a.dp(28));body.setBackgroundColor(c.surface);
    LinearLayout heading=new LinearLayout(a);heading.setGravity(Gravity.CENTER_VERTICAL);heading.addView(c.text("Обновления MRX",18,c.onSurface,true),new LinearLayout.LayoutParams(0,-2,1));heading.addView(c.icon(R.drawable.ic_close,"Закрыть",dialog::dismiss,Color.TRANSPARENT,c.onSurface),new LinearLayout.LayoutParams(a.dp(44),a.dp(44)));body.addView(heading);
    ImageView icon=new ImageView(a);icon.setImageResource(R.drawable.ic_refresh);icon.setImageTintList(android.content.res.ColorStateList.valueOf(c.primary));icon.setBackground(c.shape(c.container,22));icon.setPadding(a.dp(16),a.dp(16),a.dp(16),a.dp(16));LinearLayout.LayoutParams hero=new LinearLayout.LayoutParams(a.dp(64),a.dp(64));hero.topMargin=a.dp(28);hero.bottomMargin=a.dp(22);body.addView(icon,hero);
    title=c.text("",27,c.onSurface,true);body.addView(title);message=c.text("",14,c.muted,false);message.setPadding(0,a.dp(12),0,a.dp(14));body.addView(message);version=c.text("",12,c.primary,true);body.addView(version);
    progress=new LinearProgressIndicator(a);progress.setIndicatorColor(c.primary);progress.setTrackColor(c.container);progress.setTrackThickness(a.dp(6));progress.setTrackCornerRadius(a.dp(3));LinearLayout.LayoutParams track=new LinearLayout.LayoutParams(-1,a.dp(7));track.topMargin=a.dp(22);body.addView(progress,track);
    progressLabel=c.text("",12,c.muted,false);progressLabel.setPadding(0,a.dp(8),0,a.dp(8));body.addView(progressLabel);
    primary=button("Проверить обновления",this::action);LinearLayout.LayoutParams action=new LinearLayout.LayoutParams(-1,a.dp(50));action.topMargin=a.dp(20);body.addView(primary,action);
    cancel=c.icon(R.drawable.ic_close,"Отменить загрузку",manager::cancel,Color.TRANSPARENT,c.primary);cancel.setText("Отменить загрузку");body.addView(cancel,new LinearLayout.LayoutParams(-1,a.dp(44)));
    release=c.icon(R.drawable.ic_open_in_new,"Страница релиза",manager::openRelease,Color.TRANSPARENT,c.primary);release.setText("Страница релиза");body.addView(release,new LinearLayout.LayoutParams(-1,a.dp(44)));
    TextView changes=c.text("Что нового",15,c.onSurface,true);changes.setPadding(0,a.dp(22),0,a.dp(10));body.addView(changes);notes=c.text("",14,c.onSurface,false);notes.setPadding(a.dp(16),a.dp(16),a.dp(16),a.dp(16));notes.setBackground(c.shape(c.tonal,20));body.addView(notes);
    TextView hint=c.text("Загрузка идёт, пока MRX на экране. Установка начнётся после вашего нажатия и подтверждения Android.",12,c.muted,false);hint.setPadding(0,a.dp(22),0,0);body.addView(hint);
    ScrollView scroll=new ScrollView(a);scroll.addView(body);dialog.setContentView(scroll);dialog.setOnDismissListener(value->{dialog=null;title=null;message=null;version=null;notes=null;progress=null;progressLabel=null;primary=null;cancel=null;release=null;});dialog.show();Window window=dialog.getWindow();if(window!=null){window.setBackgroundDrawableResource(android.R.color.transparent);window.setGravity(Gravity.END);window.setLayout(Math.min(a.dp(410),a.getResources().getDisplayMetrics().widthPixels-a.dp(24)),-1);window.setWindowAnimations(android.animation.ValueAnimator.areAnimatorsEnabled()?R.style.DownloadPanelAnimation:0);}render();
  }
  void action(){if(busy()||manager.busy)return;switch(manager.state){case "ready":manager.install();break;case "permission":manager.requestPermission();break;case "available":manager.download();break;case "error":if(manager.release!=null)manager.download();else manager.check(true);break;default:manager.check(true);}}
  void render(){
    if(a.isDestroyed()||a.isFinishing())return;
    boolean visible=offer()&&(!manager.dismissed()||List.of("downloading","verifying","ready","permission","installing").contains(manager.state));
    if(banner!=null){boolean fresh=visible&&banner.getVisibility()!=View.VISIBLE;banner.setVisibility(visible?View.VISIBLE:View.GONE);if(fresh&&a.foreground)a.chrome.reveal(banner);bannerTitle.setText("MRX "+(manager.release==null?"":manager.release.version)+(manager.state.equals("ready")?" готов":" доступен"));bannerDetail.setText(manager.state.equals("downloading")?"Загружено "+manager.percent+"%":manager.state.equals("ready")?"Нажмите, когда будете готовы":"Нажмите на текст — что нового");bannerAction.setText(manager.state.equals("ready")?"Установить":manager.state.equals("permission")?"Разрешить":"Обновить");bannerAction.setEnabled(!busy()&&!manager.busy);}
    if(title==null)return;
    String heading;
    switch(manager.state){case "checking":heading="Проверяем новую версию";break;case "available":heading="Новая версия уже здесь";break;case "downloading":heading="Скачиваем обновление";break;case "verifying":heading="Почти готово";break;case "ready":heading="Можно устанавливать";break;case "permission":heading="Разрешение Android";break;case "current":heading="Вы в актуальной версии";break;case "error":heading="Попробуем ещё раз";break;default:heading="Всегда свежее";}
    title.setText(heading);message.setText(manager.message);version.setText("MRX "+manager.currentVersion+(offer()?" → "+manager.release.version:""));notes.setText(manager.release==null?"Здесь появится описание следующей версии.":manager.release.notes);
    boolean loading=List.of("checking","downloading","verifying").contains(manager.state);boolean indeterminate=!manager.state.equals("downloading");if(progress.isIndeterminate()!=indeterminate){progress.setVisibility(View.GONE);progress.setIndeterminate(indeterminate);}progress.setVisibility(loading?View.VISIBLE:View.GONE);if(!indeterminate)progress.setProgressCompat(manager.percent,true);
    long size=manager.release==null?0:manager.release.assets.optJSONObject("android-arm64").optLong("size");progressLabel.setVisibility(loading?View.VISIBLE:View.GONE);progressLabel.setText(manager.state.equals("downloading")?String.format(Locale.ROOT,"%d%% · %.1f из %.1f МБ",manager.percent,manager.received/1048576d,size/1048576d):manager.message);
    primary.setText(manager.state.equals("ready")?"Установить обновление":manager.state.equals("permission")?"Разрешить установку":manager.state.equals("available")||manager.state.equals("error")&&manager.release!=null?"Скачать обновление":busy()?"Пожалуйста, подождите…":"Проверить обновления");primary.setEnabled(!busy()&&!manager.busy&&manager.supported());cancel.setVisibility(manager.state.equals("downloading")?View.VISIBLE:View.GONE);release.setVisibility(manager.release==null?View.GONE:View.VISIBLE);
  }
  void close(){if(dialog!=null)dialog.dismiss();}
}
