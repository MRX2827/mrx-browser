package app.electron.browser;

import java.io.*;

final class Io {
  static java.util.concurrent.ThreadPoolExecutor executor(int size) {
    java.util.concurrent.ThreadPoolExecutor executor=new java.util.concurrent.ThreadPoolExecutor(size,size,15,java.util.concurrent.TimeUnit.SECONDS,new java.util.concurrent.LinkedBlockingQueue<>());
    executor.allowCoreThreadTimeOut(true);return executor;
  }

  static void copy(InputStream in, OutputStream out) throws IOException {
    byte[] b = new byte[32768];
    int n;
    while ((n = in.read(b)) != -1) if (out != null) out.write(b, 0, n);
  }

  static byte[] read(InputStream in, int max) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] b = new byte[16384];
    int n;
    while ((n = in.read(b)) != -1) {
      if (out.size() + n > max) throw new IOException("Превышен допустимый размер файла");
      out.write(b, 0, n);
    }
    return out.toByteArray();
  }
}
