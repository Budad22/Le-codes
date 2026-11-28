package org.lecodes.meeting;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Loopback-only server for the read-only installed web bundle. */
final class LocalSite implements Closeable {
    private final File root;
    private final ServerSocket listener;
    private final Set<Socket> clients = ConcurrentHashMap.newKeySet();
    private final ThreadPoolExecutor pool = new ThreadPoolExecutor(4, 4, 0, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(24));

    LocalSite(File root) throws IOException {
        this.root = root.getCanonicalFile();
        listener = new ServerSocket(0, 24, InetAddress.getByName("127.0.0.1"));
        new Thread(this::accept, "meeting-site").start();
    }

    String origin() { return "http://127.0.0.1:" + listener.getLocalPort(); }

    private void accept() {
        while (!listener.isClosed()) {
            try {
                Socket client = listener.accept();
                clients.add(client);
                try { pool.execute(() -> serve(client)); }
                catch (RejectedExecutionException busy) { clients.remove(client); client.close(); }
            } catch (IOException closed) { return; }
        }
    }

    private static String line(InputStream input, int limit) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (int n = 0; n < limit; n++) {
            int value = input.read();
            if (value < 0) throw new IOException("End of request");
            if (value == '\n') return bytes.toString("US-ASCII").trim();
            bytes.write(value);
        }
        throw new IOException("Headers too large");
    }

    private static String type(String name) {
        if (name.endsWith(".js") || name.endsWith(".mjs")) return "text/javascript; charset=utf-8";
        if (name.endsWith(".html")) return "text/html; charset=utf-8";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".wasm")) return "application/wasm";
        if (name.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    private void serve(Socket client) {
        try (Socket socket = client) {
            socket.setSoTimeout(5000);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            String[] request = line(in, 4096).split(" ");
            int remaining = 16384;
            for (String header = line(in, remaining); !header.isEmpty(); header = line(in, remaining)) {
                remaining -= header.length() + 2;
            }
            if (request.length != 3) return;
            String path = request[1].split("\\?", 2)[0];
            if (path.equals("/")) path = "/index.html";
            boolean allowed = path.matches("/(?:(?:assets|speech-assets)/)?[a-zA-Z0-9_.-]+") && !path.contains("..");
            File file = new File(root, allowed ? path.substring(1) : "").getCanonicalFile();
            boolean compressed = false;
            if (allowed && path.startsWith("/speech-assets/") && !file.isFile()) {
                File packed = new File(file.getPath() + ".gz").getCanonicalFile();
                if (packed.isFile() && packed.toPath().startsWith(root.toPath())) {
                    file = packed;
                    compressed = true;
                }
            }
            boolean found = allowed && file.toPath().startsWith(root.toPath()) && file.isFile();
            boolean head = request[0].equals("HEAD");
            if (!head && !request[0].equals("GET")) found = false;
            OutputStream out = socket.getOutputStream();
            String headers = "HTTP/1.1 " + (found ? "200 OK" : "404 Not Found") +
                "\r\nConnection: close\r\nContent-Length: " + (found ? file.length() : 0) +
                "\r\nContent-Type: " + type(path) + "\r\nX-Content-Type-Options: nosniff" +
                (found && compressed ? "\r\nContent-Encoding: gzip" : "") +
                "\r\nCache-Control: no-store\r\nCross-Origin-Opener-Policy: same-origin" +
                "\r\nCross-Origin-Embedder-Policy: credentialless\r\n\r\n";
            out.write(headers.getBytes(StandardCharsets.US_ASCII));
            if (found && !head) try (FileInputStream body = new FileInputStream(file)) {
                byte[] buffer = new byte[65536];
                int n;
                while ((n = body.read(buffer)) != -1) out.write(buffer, 0, n);
            }
        } catch (IOException disconnected) {
            // Navigating away from a recording can cancel an active file request.
        } finally { clients.remove(client); }
    }

    @Override public void close() {
        try { listener.close(); } catch (IOException ignored) {}
        pool.shutdownNow();
        for (Socket s : clients) try { s.close(); } catch (IOException ignored) {}
    }
}
