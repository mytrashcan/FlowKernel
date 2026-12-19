package dev.flowkernel;

import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSenderImpl;

import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.*;
import java.util.regex.Pattern;

record NotificationTarget(
        String source,
        String channel,
        Boolean failuresOnly,
        String url,
        String host,
        Integer port,
        String from,
        String to,
        String username,
        String password) {
    NotificationTarget {
        if (failuresOnly == null) failuresOnly = false;
        if (port == null) port = 0;
    }

    private static final Pattern ADDRESS = Pattern.compile("[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+");
    private static final HttpClient HTTP =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(4))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

    static Map<String, NotificationTarget> load(String file) {
        if (file.isBlank()) return Map.of();
        try {
            var routes = new HashMap<String, NotificationTarget>();
            var mapper =
                    JsonMapper.builder()
                            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                            .build();
            var targets =
                    mapper.readValue(Files.readAllBytes(Path.of(file)), NotificationTarget[].class);
            if (targets.length > 32) throw new IllegalArgumentException();
            for (var t : targets) {
                t.validate();
                var identity =
                        List.of(
                                t.source,
                                t.channel,
                                Boolean.toString(t.failuresOnly),
                                t.url == null ? "" : t.url,
                                t.host == null ? "" : t.host,
                                Integer.toString(t.port),
                                t.to == null ? "" : t.to);
                var id =
                        HexFormat.of()
                                .formatHex(
                                        MessageDigest.getInstance("SHA-256")
                                                .digest(mapper.writeValueAsBytes(identity)));
                if (routes.putIfAbsent(id, t) != null) throw new IllegalArgumentException();
            }
            return Map.copyOf(routes);
        } catch (Exception e) {
            throw new IllegalArgumentException("Invalid build notification configuration");
        }
    }

    @Override
    public String toString() {
        return "NotificationTarget[redacted]";
    }

    private void validate() {
        if (!source.matches("[a-z][a-z0-9_-]{0,39}")) throw new IllegalArgumentException();
        if (channel.equals("email")) {
            if (url != null
                    || !host.matches("[a-zA-Z0-9.-]+")
                    || port < 1
                    || port > 65535
                    || !ADDRESS.matcher(from).matches()
                    || !ADDRESS.matcher(to).matches()
                    || (username == null) != (password == null))
                throw new IllegalArgumentException();
            return;
        }
        if (host != null
                || port != 0
                || from != null
                || to != null
                || username != null
                || password != null) throw new IllegalArgumentException();
        var uri = URI.create(url);
        var expected =
                switch (channel) {
                    case "slack" -> "hooks.slack.com";
                    case "discord" -> "discord.com";
                    default -> throw new IllegalArgumentException();
                };
        boolean local = "http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost());
        if (uri.getUserInfo() != null
                || uri.getFragment() != null
                || uri.getQuery() != null
                || !(local
                        || ("https".equals(uri.getScheme())
                                && expected.equals(uri.getHost())
                                && uri.getPort() == -1))) throw new IllegalArgumentException();
    }

    boolean send(String text) throws IOException, InterruptedException {
        if (channel.equals("email")) {
            var sender = new JavaMailSenderImpl();
            sender.setHost(host);
            sender.setPort(port);
            sender.setUsername(username);
            sender.setPassword(password);
            var props = sender.getJavaMailProperties();
            for (var k : List.of("timeout", "connectiontimeout", "writetimeout"))
                props.setProperty("mail.smtp." + k, "5000");
            if (!host.equals("127.0.0.1")) {
                props.setProperty("mail.smtp.starttls.enable", "true");
                props.setProperty("mail.smtp.starttls.required", "true");
                props.setProperty("mail.smtp.ssl.checkserveridentity", "true");
            }
            if (username != null) props.setProperty("mail.smtp.auth", "true");
            var message = new SimpleMailMessage();
            message.setFrom(from);
            message.setTo(to);
            message.setSubject(text);
            message.setText(text);
            sender.send(message);
            return true;
        }
        var payload =
                channel.equals("slack")
                        ? Map.of("text", text)
                        : Map.of("content", text, "allowed_mentions", Map.of("parse", List.of()));
        var request =
                HttpRequest.newBuilder(URI.create(url))
                        .timeout(Duration.ofSeconds(8))
                        .header("Content-Type", "application/json")
                        .POST(
                                HttpRequest.BodyPublishers.ofByteArray(
                                        JsonMapper.shared().writeValueAsBytes(payload)))
                        .build();
        int status = HTTP.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
        return status >= 200 && status < 300;
    }
}
