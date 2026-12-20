package dev.flowkernel;

import io.grpc.TlsServerCredentials;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import javax.net.ssl.SSLSession;

final class WorkerTls {
    private final NettyServerBuilder listener;
    private final Path pins;
    private final RemoteWorkers workers;
    private final ConcurrentHashMap<String, String> outcomes = new ConcurrentHashMap<>();

    private WorkerTls(NettyServerBuilder listener, Path pins, RemoteWorkers workers) {
        this.listener = listener;
        this.pins = pins;
        this.workers = workers;
    }

    NettyServerBuilder listener() {
        return listener;
    }

    private static final String PREFIX = "urn:flowkernel:worker:";

    static WorkerTls load(String directory, RemoteWorkers workers) {
        if (directory.isEmpty() && !workers.usesTls()) return null;
        if (directory.isBlank() || !workers.usesTls())
            throw new IllegalArgumentException(
                    "FLOWKERNEL_MTLS_DIR and requireTls workers must be configured together");
        try {
            var root = Path.of(directory);
            var bind = Files.readString(root.resolve("listen")).strip().split(" ", -1);
            if (bind.length != 2) throw new IllegalArgumentException();
            var address = InetAddress.ofLiteral(bind[0]);
            int port = Integer.parseInt(bind[1]);
            if (address.isAnyLocalAddress() || address.isMulticastAddress() || port < 1)
                throw new IllegalArgumentException();
            var credentials =
                    TlsServerCredentials.newBuilder()
                            .keyManager(
                                    root.resolve("server.pem").toFile(),
                                    root.resolve("server.key").toFile())
                            .trustManager(root.resolve("clients.pem").toFile())
                            .clientAuth(TlsServerCredentials.ClientAuth.REQUIRE)
                            .build();
            var listener =
                    NettyServerBuilder.forAddress(
                            new InetSocketAddress(address, port), credentials);
            var tls = new WorkerTls(listener, root.resolve("pins"), workers);
            tls.allowed();
            return tls;
        } catch (IOException | RuntimeException ex) {
            throw new IllegalArgumentException("Invalid FLOWKERNEL_MTLS_DIR configuration", ex);
        }
    }

    // Re-read on each RPC so revocation also applies to existing HTTP/2 connections.
    private Set<String> allowed() throws IOException {
        var entries = new HashSet<String>();
        for (var line : Files.readAllLines(pins)) {
            if (line.isBlank()) continue;
            var parts = line.split(" ", -1);
            if (parts.length != 3
                    || !workers.requiresTls(parts[0])
                    || !parts[1].matches("[0-9a-f]{1,40}")
                    || !parts[2].matches("[0-9a-f]{64}")
                    || !entries.add(line)) throw new IOException("Invalid worker certificate pin");
        }
        return entries;
    }

    boolean accepts(String name, SSLSession session) {
        String serial = "unknown";
        boolean accepted = false;
        if (session == null) return false;
        try {
            var chain = session.getPeerCertificates();
            for (var certificate : chain) ((X509Certificate) certificate).checkValidity();
            var leaf = (X509Certificate) chain[0];
            serial = leaf.getSerialNumber().toString(16);
            var names = leaf.getSubjectAlternativeNames();
            if (leaf.getBasicConstraints() >= 0
                    || names == null
                    || names.size() != 1
                    || !names.iterator().next().equals(List.of(6, PREFIX + name))) return false;
            String fingerprint =
                    HexFormat.of()
                            .formatHex(
                                    MessageDigest.getInstance("SHA-256").digest(leaf.getEncoded()));
            accepted = allowed().contains(name + " " + serial + " " + fingerprint);
            return accepted;
        } catch (GeneralSecurityException | IOException | RuntimeException ex) {
            return false;
        } finally {
            String outcome = serial + (accepted ? " accepted" : " denied");
            if (!outcome.equals(outcomes.put(name, outcome))) {
                System.getLogger("workers")
                        .log(System.Logger.Level.INFO, "mTLS " + name + " " + outcome);
            }
        }
    }
}
