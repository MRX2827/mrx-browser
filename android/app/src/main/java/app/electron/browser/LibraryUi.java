package app.electron.browser;

import android.view.*;
import android.widget.*;
import android.text.*;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import java.text.SimpleDateFormat;
import java.util.*;
import org.json.*;

/** Searchable, recycled history rows grouped by local date. */
final class LibraryUi {
  final MainActivity a;
  LibraryUi(MainActivity a){this.a=a;}
  void show(String key){
    boolean history=key.equals("history");
    BottomSheetDialog dialog=new BottomSheetDialog(a);
    LinearLayout body=a.chrome.sheetRoot(history?"История":"Закладки",history?"Найдите страницу по названию или адресу":"Ваши сохранённые страницы");
    EditText search=new EditText(a);search.setSingleLine();search.setHint("Поиск по названию или адресу");search.setTextColor(a.chrome.onSurface);search.setHintTextColor(a.chrome.muted);body.addView(search,new LinearLayout.LayoutParams(-1,a.dp(52)));
    ListView list=new ListView(a);list.setDivider(null);list.setEmptyView(null);
    body.addView(list,new LinearLayout.LayoutParams(-1,Math.round(a.getResources().getDisplayMetrics().heightPixels*.46f)));
    TextView empty=a.chrome.text("",14,a.chrome.muted,false);body.addView(empty);
    ArrayList<Object> rows=new ArrayList<>();
    BaseAdapter adapter=new BaseAdapter(){
      public int getCount(){return rows.size();}public Object getItem(int i){return rows.get(i);}public long getItemId(int i){return i;}
      public int getViewTypeCount(){return 2;}public int getItemViewType(int i){return rows.get(i) instanceof String?0:1;}public boolean isEnabled(int i){return rows.get(i) instanceof JSONObject;}
      public View getView(int i,View recycled,ViewGroup parent){
        Object row=rows.get(i);
        if(row instanceof String){TextView h=recycled instanceof TextView?(TextView)recycled:a.chrome.text("",13,a.chrome.primary,true);h.setText((String)row);h.setPadding(a.dp(8),a.dp(20),a.dp(8),a.dp(8));return h;}
        LinearLayout layout;
        if(recycled instanceof LinearLayout)layout=(LinearLayout)recycled;
        else{layout=new LinearLayout(a);layout.setOrientation(LinearLayout.VERTICAL);layout.setPadding(a.dp(10),a.dp(12),a.dp(10),a.dp(12));TextView title=a.chrome.text("",15,a.chrome.onSurface,true);title.setMaxLines(1);title.setEllipsize(TextUtils.TruncateAt.END);layout.addView(title);TextView url=a.chrome.text("",12,a.chrome.muted,false);url.setMaxLines(1);url.setEllipsize(TextUtils.TruncateAt.END);layout.addView(url);}
        JSONObject item=(JSONObject)row;((TextView)layout.getChildAt(0)).setText(item.optString("title",item.optString("url")));
        String when=history?new SimpleDateFormat("HH:mm",Locale.getDefault()).format(new Date(item.optLong("time")))+" · ":"";
        ((TextView)layout.getChildAt(1)).setText(when+item.optString("url"));return layout;
      }
    };
    list.setAdapter(adapter);
    Runnable render=()->{
      rows.clear();String query=search.getText().toString().toLowerCase(Locale.ROOT).trim(),previous="";JSONArray data=a.store.array(key);
      for(int i=0;i<data.length();i++){JSONObject item=data.optJSONObject(i);if(item==null||!(item.optString("title")+" "+item.optString("url")).toLowerCase(Locale.ROOT).contains(query))continue;
        if(history){long time=item.optLong("time");Calendar day=Calendar.getInstance();day.setTimeInMillis(time);Calendar yesterday=Calendar.getInstance();yesterday.add(Calendar.DATE,-1);String label=android.text.format.DateUtils.isToday(time)?"Сегодня":day.get(Calendar.YEAR)==yesterday.get(Calendar.YEAR)&&day.get(Calendar.DAY_OF_YEAR)==yesterday.get(Calendar.DAY_OF_YEAR)?"Вчера":new SimpleDateFormat("d MMMM yyyy",new Locale("ru")).format(new Date(time));if(!label.equals(previous)){rows.add(label);previous=label;}}
        rows.add(item);
      }adapter.notifyDataSetChanged();empty.setText(rows.isEmpty()?(query.isEmpty()?"Здесь пока нет страниц":"Ничего не найдено"):"Удерживайте страницу, чтобы удалить запись");
    };
    search.addTextChangedListener(new TextWatcher(){public void beforeTextChanged(CharSequence s,int start,int count,int after){}public void onTextChanged(CharSequence s,int start,int before,int count){render.run();}public void afterTextChanged(Editable s){}});
    list.setOnItemClickListener((parent,view,position,id)->{Object row=rows.get(position);if(row instanceof JSONObject){dialog.dismiss();a.newTab(((JSONObject)row).optString("url"));}});
    list.setOnItemLongClickListener((parent,view,position,id)->{Object row=rows.get(position);if(!(row instanceof JSONObject))return false;JSONObject chosen=(JSONObject)row;
      new MaterialAlertDialogBuilder(a).setTitle("Удалить запись?").setMessage(chosen.optString("title")).setNegativeButton("Отмена",null).setPositiveButton("Удалить",(d,w)->{try{JSONArray old=a.store.array(key),next=new JSONArray();for(int i=0;i<old.length();i++)if(old.optJSONObject(i)!=chosen)next.put(old.opt(i));a.store.put(key,next);render.run();}catch(Exception error){a.message(error.getMessage());}}).show();return true;});
    a.chrome.rowAction(body,R.drawable.ic_delete,"Очистить "+(history?"историю":"закладки"),()->new MaterialAlertDialogBuilder(a).setTitle("Удалить все записи?").setNegativeButton("Отмена",null).setPositiveButton("Удалить",(d,w)->{try{a.store.put(key,new JSONArray());render.run();}catch(Exception e){a.message(e.getMessage());}}).show());
    render.run();dialog.setContentView(body);dialog.show();
  }
}
