package dev.flowkernel;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.TimeUnit;

/** Operator-owned SSH destination. The forced command selects the remote service and path. */
record RemoteTarget(
        String host, int port, String user, String identity, String knownHosts, String slot) {
    void validate() {
        if (host == null
                || !host.matches("[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}")
                || port < 1
                || port > 65535
                || user == null
                || !user.matches("[a-z_][a-z0-9_-]{0,31}")
                || slot == null
                || !slot.matches("[a-z][a-z0-9_-]{0,63}"))
            throw new IllegalArgumentException("Invalid SSH destination");
        for (String value : List.of(identity, knownHosts)) {
            if (!value.matches("/[a-zA-Z0-9_./-]+") || !Files.isRegularFile(Path.of(value)))
                throw new IllegalArgumentException("Invalid SSH file");
        }
    }

    void send(long id, boolean restore, String sha, String previous, Path file) throws IOException {
        String header =
                "fk1 "
                        + slot
                        + " "
                        + id
                        + " "
                        + (restore ? "restore" : "apply")
                        + " "
                        + sha
                        + " "
                        + (previous == null ? "-" : previous);
        var builder =
                new ProcessBuilder(
                                "ssh",
                                "-F",
                                "/dev/null",
                                "-T",
                                "-oBatchMode=yes",
                                "-oIdentitiesOnly=yes",
                                "-oIdentityAgent=none",
                                "-oStrictHostKeyChecking=yes",
                                "-oGlobalKnownHostsFile=/dev/null",
                                "-oUserKnownHostsFile=" + knownHosts,
                                "-oConnectTimeout=5",
                                "-i",
                                identity,
                                "-p",
                                Integer.toString(port),
                                user + "@" + host,
                                header)
                        .redirectInput(
                                restore && previous == null
                                        ? Path.of("/dev/null").toFile()
                                        : file.toFile())
                        .redirectError(ProcessBuilder.Redirect.DISCARD);
        var process = builder.start();
        try (var output = process.getInputStream()) {
            if (!process.waitFor(55, TimeUnit.SECONDS)
                    || process.exitValue() != 0
                    || !new String(output.readNBytes(256), StandardCharsets.US_ASCII)
                            .equals("ok " + header + "\n"))
                throw new IOException("Remote deployment was not acknowledged");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("Interrupted SSH deployment", e);
        } finally {
            process.destroyForcibly();
        }
    }
}
