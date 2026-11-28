package org.lecodes.meeting;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import org.json.JSONException;
import org.json.JSONObject;

/** Sends transcript requests to the single server trusted by this build. */
final class RemoteAnalysis {
    static final String PATH = "/v1/meeting/disagreements";
    static final int MAX_TRANSCRIPT = 512 * 1024;
    private final URL endpoint;
    private final SSLContext tls;

    static RemoteAnalysis load(File root) throws IOException {
        File certificate = new File(root, "remote-cert.pem");
        if (!certificate.isFile()) return null;
        try {
            JSONObject config = new JSONObject(new String(Files.readAllBytes(new File(root, "remote-config.json").toPath()),
                StandardCharsets.UTF_8));
            String origin = config.getString("origin");
            if (!config.optBoolean("pinned") || !origin.matches("https://100\\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.\\d{1,3}\\.\\d{1,3}:\\d{1,5}")) {
                throw new IOException("Invalid remote analysis origin");
            }
            KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
            store.load(null, null);
            try (FileInputStream source = new FileInputStream(certificate)) {
                store.setCertificateEntry("meeting", CertificateFactory.getInstance("X.509").generateCertificate(source));
            }
            TrustManagerFactory trusts = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            trusts.init(store);
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, trusts.getTrustManagers(), null);
            return new RemoteAnalysis(new URL(origin + PATH), context);
        } catch (GeneralSecurityException | JSONException invalid) {
            throw new IOException("Unable to load the trusted server certificate", invalid);
        }
    }

    private RemoteAnalysis(URL endpoint, SSLContext tls) {
        this.endpoint = endpoint;
        this.tls = tls;
    }

    static final class Reply {
        final int status;
        final byte[] body;
        Reply(int status, byte[] body) { this.status = status; this.body = body; }
    }

    Reply request(String authorization, byte[] body) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) endpoint.openConnection();
        try {
            connection.setSSLSocketFactory(tls.getSocketFactory());
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(310000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Authorization", authorization);
            connection.setFixedLengthStreamingMode(body.length);
            connection.setDoOutput(true);
            try (java.io.OutputStream request = connection.getOutputStream()) { request.write(body); }
            int status = connection.getResponseCode();
            if (status >= 300 && status < 400) throw new IOException("Unexpected redirect");
            try (InputStream source = status < 400 ? connection.getInputStream() : connection.getErrorStream()) {
                ByteArrayOutputStream reply = new ByteArrayOutputStream();
                if (source != null) {
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = source.read(buffer)) != -1) {
                        if (reply.size() + count > 1024 * 1024) throw new IOException("Server response too large");
                        reply.write(buffer, 0, count);
                    }
                }
                return new Reply(status, reply.toByteArray());
            }
        } finally {
            connection.disconnect();
        }
    }
}
