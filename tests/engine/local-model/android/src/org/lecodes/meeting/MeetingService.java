package org.lecodes.meeting;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import android.os.SystemClock;
import android.util.Base64;

import java.io.File;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URL;
import java.security.SecureRandom;
import java.util.concurrent.CountDownLatch;

public final class MeetingService extends Service {
    static volatile String status = "Диктофон готов к запуску.";
    static volatile String address;
    private volatile boolean stopped;
    private Process process;
    private LocalSite site;
    private Thread worker;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public synchronized int onStartCommand(Intent intent, int flags, int id) {
        if (intent != null && "stop".equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (worker != null) return START_NOT_STICKY;
        String channel = "offline-model";
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(channel, "Локальный диктофон", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MeetingActivity.class),
            PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, MeetingService.class).setAction("stop"),
            PendingIntent.FLAG_IMMUTABLE);
        startForeground(1, new Notification.Builder(this, channel)
            .setContentTitle("Диктофон для двоих").setContentText("Диктофон работает на телефоне")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentIntent(open)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Завершить", stop).setOngoing(true).build());
        status = "Открываю файлы модели…";
        worker = new Thread(this::runModel, "meeting-engine");
        worker.start();
        return START_NOT_STICKY;
    }

    private void runModel() {
        try {
            File base = getExternalFilesDir(null);
            if (base == null) throw new IOException("Недоступно хранилище приложения.");
            File web = new File(base, "web"), weights = new File(base, "weights");
            if (!new File(web, "index.html").isFile())
                throw new IOException("Установите файлы диктофона с помощью install.py.");
            if (new File(web, "remote-config.json").isFile()) {
                synchronized (this) {
                    if (stopped) return;
                    site = new LocalSite(web);
                    address = site.origin() + "/?device=1&remote=1";
                    status = "Диктофон готов. Расшифровка и саммари работают на телефоне.";
                }
                new CountDownLatch(1).await();
                return;
            }
            File first = new File(weights, "meeting-iq4-00001-of-00005.gguf");
            if (!first.isFile())
                throw new IOException("Установите файлы диктофона с помощью install.py.");
            File libraries = new File(getApplicationInfo().nativeLibraryDir);
            int port;
            try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
                port = socket.getLocalPort();
            }
            byte[] secret = new byte[24];
            new SecureRandom().nextBytes(secret);
            String key = Base64.encodeToString(secret, Base64.NO_WRAP | Base64.URL_SAFE | Base64.NO_PADDING);
            String root = "http://127.0.0.1:" + port;
            String siteOrigin;
            synchronized (this) {
                if (stopped) return;
                site = new LocalSite(web);
                siteOrigin = site.origin();
            }
            ProcessBuilder builder = new ProcessBuilder(new File(libraries, "libmeeting-server.so").toString(),
                "--host", "127.0.0.1", "--port", Integer.toString(port), "--offline", "--no-webui", "--cors-origins", siteOrigin,
                "--api-key", key, "--jinja", "--no-warmup", "-t", "3", "-c", "4096", "-b", "128", "--parallel", "1",
                "-m", first.toString(), "--lora", new File(weights, "meeting-adapter.gguf").toString(),
                "--lora", new File(weights, "meeting-verifier.gguf").toString());
            builder.directory(libraries);
            builder.environment().put("LD_LIBRARY_PATH", libraries.toString());
            builder.redirectErrorStream(true).redirectOutput(new File("/dev/null"));
            Process child;
            synchronized (this) {
                if (stopped) return;
                child = process = builder.start();
            }
            long deadline = SystemClock.elapsedRealtime() + 180000;
            while (!stopped && child.isAlive() && SystemClock.elapsedRealtime() < deadline) {
                HttpURLConnection health = (HttpURLConnection) new URL(root + "/health").openConnection();
                health.setConnectTimeout(500);
                health.setReadTimeout(1000);
                try {
                    if (health.getResponseCode() == 200) break;
                } catch (IOException warming) {
                    // The process has not opened its socket yet.
                } finally { health.disconnect(); }
                Thread.sleep(300);
            }
            if (stopped) return;
            if (!child.isAlive() || SystemClock.elapsedRealtime() >= deadline)
                throw new IOException("Не удалось загрузить модель. Проверьте установленные файлы и свободную память.");
            status = "Модель готова. Диктофон откроется в браузере.";
            address = siteOrigin + "/?device=1#engine=" + port + "&key=" + key;
            child.waitFor();
            if (!stopped) throw new IOException("Android завершил работу модели. Откройте диктофон снова.");
        } catch (IOException e) {
            status = e.getMessage();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            address = null;
            if (!stopped) stopSelf();
        }
    }

    @Override public synchronized void onDestroy() {
        stopped = true;
        address = null;
        if (process != null && process.isAlive()) process.destroyForcibly();
        if (site != null) site.close();
        if (worker != null) worker.interrupt();
        if (status.startsWith("Модель готова") || status.startsWith("Диктофон готов") ||
            status.startsWith("Открываю")) status = "Работа диктофона завершена.";
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
