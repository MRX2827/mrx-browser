package app.electron.browser;

import android.content.*;
import android.content.pm.*;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.net.HttpURLConnection;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

/** Foreground-only OTA, with pinned release signature and the installed APK signing identity. */
final class UpdateManager {
  final MainActivity a;final Store store;final VpnManager vpn;final ExecutorService worker=Io.executor(1);
  final Handler main=new Handler(Looper.getMainLooper());final File directory;final String publicKey,currentVersion;final long currentCode;
  volatile String state="idle",message="Новые функции и исправления — в одном месте.";volatile int percent;volatile long received;
  volatile UpdateManifest release;volatile File readyFile;volatile HttpURLConnection connection;volatile boolean foreground,closed,cancelled,busy;
  Runnable changed=()->{};boolean permissionRequested;
  final Runnable automatic=()->{if(foreground&&!closed)check(false);};
  UpdateManager(MainActivity activity,Store data,VpnManager proxy)throws Exception{
    a=activity;store=data;vpn=proxy;directory=new File(a.getFilesDir(),"updates");directory.mkdirs();
    try(InputStream in=a.getAssets().open("ota-public.pem")){publicKey=new String(Io.read(in,10000),StandardCharsets.UTF_8);}
    PackageInfo info=a.getPackageManager().getPackageInfo(a.getPackageName(),0);currentVersion=info.versionName;currentCode=Build.VERSION.SDK_INT>=28?info.getLongVersionCode():info.versionCode;
  }
  boolean supported(){return Arrays.asList(Build.SUPPORTED_ABIS).contains("arm64-v8a");}
  void notifyUi(){main.post(()->{if(!closed)changed.run();});}
  void state(String value,String detail){state=value;message=detail;notifyUi();}
  void setForeground(boolean active){foreground=active;main.removeCallbacks(automatic);if(!active){cancelled=true;HttpURLConnection current=connection;if(current!=null)disconnectAsync(current);}else if(!closed&&System.currentTimeMillis()-store.data.optLong("updateCheckedAt")>=86400000L)main.postDelayed(automatic,5000);}
  synchronized void check(boolean manual){
    if(busy||closed||!foreground)return;if(!supported()){state("unsupported","Для этого устройства пока нет сборки OTA");return;}busy=true;cancelled=false;state("checking","Проверяем новую версию…");
    worker.execute(()->{
      try{
        HttpURLConnection c=vpn.open(UpdateManifest.ENDPOINT,15000);connection=c;
        String text;try(InputStream input=c.getInputStream()){text=new String(Io.read(input,262144),StandardCharsets.UTF_8);}finally{c.disconnect();connection=null;}
        UpdateManifest value=UpdateManifest.verify(text,publicKey);if(!value.assets.has("android-arm64"))throw new IOException("Нет Android-сборки");if(cancelled||closed||!foreground)throw new InterruptedIOException();
        release=value;readyFile=null;store.put("updateCheckedAt",System.currentTimeMillis());
        if(UpdateManifest.compare(value.version,currentVersion)<=0||value.androidVersionCode<=currentCode)state("current","У вас актуальная версия MRX");else state("available","Доступно обновление MRX");
      }catch(Exception error){if(!cancelled){try{store.put("updateCheckedAt",System.currentTimeMillis());}catch(Exception ignored){}state(manual?"error":"idle","Не удалось проверить обновления. Попробуйте позже.");}else state("idle","Проверка остановлена");}
      finally{busy=false;notifyUi();}
    });
  }
  void dismiss(){try{if(release!=null)store.put("updateDismissedVersion",release.version);}catch(Exception ignored){}notifyUi();}
  boolean dismissed(){return release!=null&&release.version.equals(store.string("updateDismissedVersion",""));}
  synchronized void download(){
    if(busy||closed||!foreground||release==null)return;
    try{if(UpdateManifest.compare(release.version,currentVersion)<=0||release.androidVersionCode<=currentCode)return;}catch(Exception e){return;}
    busy=true;cancelled=false;readyFile=null;percent=0;received=0;state("downloading","Загружаем обновление…");
    final UpdateManifest expected=release;
    worker.execute(()->{
      File part=null;
      try{
        JSONObject asset=expected.assets.getJSONObject("android-arm64");String name=asset.getString("name");long size=asset.getLong("size");part=new File(directory,name+".part");File target=new File(directory,name);
        MessageDigest digest=MessageDigest.getInstance("SHA-256");HttpURLConnection c=vpn.open(asset.getString("url"),20000);connection=c;
        try(InputStream input=c.getInputStream();OutputStream output=new FileOutputStream(part)){
          byte[] buffer=new byte[65536];int count;long last=0;
          while((count=input.read(buffer))!=-1){if(cancelled||closed||!foreground)throw new InterruptedIOException();received+=count;if(received>size)throw new IOException("Размер файла не совпал");digest.update(buffer,0,count);output.write(buffer,0,count);long now=SystemClock.elapsedRealtime();if(now-last>=180){last=now;percent=(int)(received*100/size);notifyUi();}}
        }finally{c.disconnect();connection=null;}
        state("verifying","Проверяем файл…");percent=100;
        if(cancelled||closed||!foreground||received!=size||!hex(digest.digest()).equals(asset.getString("sha256")))throw new IOException("Проверка файла не пройдена");
        verifyPackage(part,expected);Files.move(part.toPath(),target.toPath(),java.nio.file.StandardCopyOption.REPLACE_EXISTING);readyFile=target;state("ready","Обновление готово к установке");
      }catch(Exception error){readyFile=null;percent=0;state(cancelled?"available":"error",cancelled?"Загрузка остановлена. Её можно запустить снова.":"Не удалось получить проверенный файл. Повторите загрузку.");}
      finally{if(part!=null)part.delete();busy=false;notifyUi();}
    });
  }
  static String hex(byte[] bytes){StringBuilder value=new StringBuilder();for(byte b:bytes)value.append(String.format(Locale.ROOT,"%02x",b&255));return value.toString();}
  android.content.pm.Signature[] signatures(PackageInfo info){if(Build.VERSION.SDK_INT>=28&&info.signingInfo!=null)return info.signingInfo.getApkContentsSigners();return info.signatures;}
  void verifyPackage(File file,UpdateManifest manifest)throws Exception{
    PackageManager pm=a.getPackageManager();int flags=PackageManager.GET_SIGNATURES;if(Build.VERSION.SDK_INT>=28)flags|=PackageManager.GET_SIGNING_CERTIFICATES;
    PackageInfo next=pm.getPackageArchiveInfo(file.getAbsolutePath(),flags),current=pm.getPackageInfo(a.getPackageName(),flags);
    if(next==null||!a.getPackageName().equals(next.packageName)||!manifest.version.equals(next.versionName))throw new IOException("Это другое приложение");
    long code=Build.VERSION.SDK_INT>=28?next.getLongVersionCode():next.versionCode;if(code!=manifest.androidVersionCode||code<=currentCode)throw new IOException("Версия APK не совпала");
    android.content.pm.Signature[] old=signatures(current),fresh=signatures(next);if(old==null||fresh==null||old.length!=fresh.length||old.length==0)throw new IOException("Не удалось проверить сертификат APK");
    Set<String> expected=new HashSet<>(),actual=new HashSet<>();for(var certificate:old)expected.add(hex(MessageDigest.getInstance("SHA-256").digest(certificate.toByteArray())));for(var certificate:fresh)actual.add(hex(MessageDigest.getInstance("SHA-256").digest(certificate.toByteArray())));if(!expected.equals(actual))throw new IOException("Другой ключ подписи APK");
  }
  static void disconnectAsync(HttpURLConnection connection){Thread close=new Thread(connection::disconnect,"MRX-update-cancel");close.setDaemon(true);close.start();}
  void cancel(){cancelled=true;HttpURLConnection c=connection;if(c!=null)disconnectAsync(c);}
  synchronized void install(){
    if(busy||closed||readyFile==null||release==null)return;
    if(!a.getPackageManager().canRequestPackageInstalls()){state("permission","Разрешите MRX устанавливать обновления в настройках Android");return;}
    busy=true;final File file=readyFile;final UpdateManifest expected=release;state("verifying","Проверяем файл перед установкой…");
    worker.execute(()->{
      try{
        JSONObject asset=expected.assets.getJSONObject("android-arm64");MessageDigest digest=MessageDigest.getInstance("SHA-256");try(InputStream in=new FileInputStream(file)){byte[] buffer=new byte[65536];int n;while((n=in.read(buffer))!=-1)digest.update(buffer,0,n);}
        if(file.length()!=asset.getLong("size")||!hex(digest.digest()).equals(asset.getString("sha256")))throw new IOException("Файл изменился");verifyPackage(file,expected);
        main.post(()->{if(closed||!foreground)return;try{Uri uri=FileProvider.getUriForFile(a,a.getPackageName()+".files",file);Intent intent=new Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);state("ready","Подтвердите обновление в окне Android");a.startActivity(intent);}catch(Exception e){state("error","Не удалось открыть установщик Android");}});
      }catch(Exception error){state("error","Не удалось подтвердить файл обновления. Загрузите его заново.");}
      finally{busy=false;notifyUi();}
    });
  }
  void requestPermission(){try{permissionRequested=true;a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+a.getPackageName())));}catch(Exception e){state("error","Откройте настройки установки приложений Android");}}
  void onResume(){if(permissionRequested&&a.getPackageManager().canRequestPackageInstalls()){permissionRequested=false;install();}}
  void openRelease(){try{a.startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("https://github.com/"+UpdateManifest.REPOSITORY+"/releases"+(release==null?"":"/tag/v"+release.version))));}catch(Exception e){a.message("Откройте GitHub MRX2827/mrx-browser");}}
  void close(){closed=true;setForeground(false);cancel();worker.shutdownNow();changed=()->{};}
}
