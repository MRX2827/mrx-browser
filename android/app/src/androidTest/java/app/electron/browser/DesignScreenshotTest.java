package app.electron.browser;

import static org.junit.Assert.*;

import android.content.*;
import android.graphics.*;
import android.os.*;
import android.view.PixelCopy;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.*;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class DesignScreenshotTest {
  @Test
  public void captureMaterialHomeAndSheets() throws Exception {
    var i = InstrumentationRegistry.getInstrumentation();
    Context c = i.getTargetContext();
    MainActivity a =
        (MainActivity)
            i.startActivitySync(
                new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    try {
      Thread.sleep(2400);
      assertNotNull(a.current);
      capture(a, "design-home.png");
      i.runOnMainSync(() -> a.chrome.menu());
      Thread.sleep(700);
      captureScreen(c, "design-menu.png");
      i.runOnMainSync(() -> {
        a.chrome.lastSheet.dismiss();
        a.newTab(null);
        a.chrome.tabs();
      });
      Thread.sleep(800);
      captureScreen(c, "design-tabs.png");
      i.runOnMainSync(() -> a.chrome.lastSheet.dismiss());
    } finally {
      i.runOnMainSync(a::finish);
    }
  }

  static void capture(MainActivity a, String name) throws Exception {
    var i = InstrumentationRegistry.getInstrumentation();
    CountDownLatch l = new CountDownLatch(1);
    AtomicInteger status = new AtomicInteger(-1);
    Bitmap b =
        Bitmap.createBitmap(
            a.getWindow().getDecorView().getWidth(),
            a.getWindow().getDecorView().getHeight(),
            Bitmap.Config.ARGB_8888);
    i.runOnMainSync(() ->
        PixelCopy.request(
            a.getWindow(),
            b,
            n -> {
              status.set(n);
              l.countDown();
            },
            new Handler(Looper.getMainLooper())));
    assertTrue(l.await(10, TimeUnit.SECONDS));
    assertEquals(PixelCopy.SUCCESS, status.get());
    try (OutputStream out = new FileOutputStream(new File(a.getFilesDir(), name))) {
      b.compress(Bitmap.CompressFormat.PNG, 100, out);
    }
    b.recycle();
  }

  static void captureScreen(Context c, String name) throws Exception {
    Bitmap b = InstrumentationRegistry.getInstrumentation().getUiAutomation().takeScreenshot();
    assertNotNull(b);
    try (OutputStream out = new FileOutputStream(new File(c.getFilesDir(), name))) {
      b.compress(Bitmap.CompressFormat.PNG, 100, out);
    }
    b.recycle();
  }
}
