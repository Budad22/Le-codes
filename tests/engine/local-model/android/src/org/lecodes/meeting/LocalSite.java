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
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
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
    private final RemoteAnalysis remote;
    private final Set<Socket> clients = ConcurrentHashMap.newKeySet();
    private final ThreadPoolExecutor pool = new ThreadPoolExecutor(4, 4, 0, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(24));

    LocalSite(File root) throws IOException {
        this.root = root.getCanonicalFile();
        RemoteAnalysis client;
        try { client = RemoteAnalysis.load(root); }
        catch (IOException missingCertificate) { client = null; }
        remote = client;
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
            Map<String, String> requestHeaders = new HashMap<>();
            for (String header = line(in, remaining); !header.isEmpty(); header = line(in, remaining)) {
                remaining -= header.length() + 2;
                int colon = header.indexOf(':');
                if (colon > 0) requestHeaders.put(header.substring(0, colon).toLowerCase(Locale.ROOT),
                    header.substring(colon + 1).trim());
            }
            if (request.length != 3) return;
            if (request[0].equals("POST") && request[1].equals(RemoteAnalysis.PATH)) {
                relay(in, socket.getOutputStream(), requestHeaders);
                return;
            }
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

    private static void jsonReply(OutputStream out, int status, byte[] body) throws IOException {
        out.write(("HTTP/1.1 " + status + (status == 200 ? " OK" : " Error") +
            "\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + body.length +
            "\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n\r\n")
            .getBytes(StandardCharsets.US_ASCII));
        out.write(body);
    }

    private static void jsonError(OutputStream out, int status, String message) throws IOException {
        jsonReply(out, status, ("{\"error\":\"" + message + "\"}").getBytes(StandardCharsets.UTF_8));
    }

    private void relay(InputStream in, OutputStream out, Map<String, String> headers) throws IOException {
        if (remote == null) {
            jsonError(out, 503, "Не настроен сертификат сервера");
            return;
        }
        String auth = headers.getOrDefault("authorization", "");
        if (!origin().equals(headers.get("origin")) || !auth.matches("Bearer [a-zA-Z0-9_-]{32,128}")) {
            jsonError(out, 403, "Проверьте ключ сервера");
            return;
        }
        int length;
        try { length = Integer.parseInt(headers.getOrDefault("content-length", "")); }
        catch (NumberFormatException invalid) { length = 0; }
        if (length <= 0 || length > RemoteAnalysis.MAX_TRANSCRIPT) {
            jsonError(out, 413, "Некорректный размер расшифровки");
            return;
        }
        byte[] body = new byte[length];
        for (int offset = 0; offset < length;) {
            int read = in.read(body, offset, length - offset);
            if (read < 0) return;
            offset += read;
        }
        RemoteAnalysis.Reply reply;
        try { reply = remote.request(auth, body); }
        catch (IOException unavailable) {
            jsonError(out, 502, "Сервер недоступен. Проверьте подключение к Tailscale");
            return;
        }
        jsonReply(out, reply.status, reply.body);
    }

    @Override public void close() {
        try { listener.close(); } catch (IOException ignored) {}
        pool.shutdownNow();
        for (Socket s : clients) try { s.close(); } catch (IOException ignored) {}
    }
}
