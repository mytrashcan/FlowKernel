package dev.flowkernel;

import com.google.protobuf.ByteString;

import dev.flowkernel.rpc.*;

import io.grpc.stub.StreamObserver;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.TimeUnit;

@Service
class WorkerFiles {
    static final int ARTIFACT_CHUNK_BYTES = 1024 * 1024;
    private final JdbcTemplate db;
    private final Path repo, storage;

    WorkerFiles(
            JdbcTemplate db,
            @Value("${FLOWKERNEL_REPO}") String repo,
            @Value("${FLOWKERNEL_BUILDS}") String storage) {
        this.db = db;
        this.repo = Path.of(repo).toAbsolutePath();
        this.storage = Path.of(storage).toAbsolutePath();
    }

    private record Checkout(String source, String module, String revision, boolean docker) {}

    private Checkout checkout(Lease lease, boolean lock) {
        return db
                .query(
                        """
                        SELECT source_id,module_dir,revision,image<>'' FROM ci_build b JOIN job_run r ON r.id=b.run_id
                        WHERE r.id=? AND r.worker_name=? AND b.target_platform IS NOT NULL
                          AND (b.target_worker IS NULL OR b.target_worker=r.worker_name) AND r.lease_token=?
                          AND r.status='RUNNING' AND r.lease_until>clock_timestamp()
                        """
                                + (lock ? " FOR UPDATE OF r" : ""),
                        (rs, i) ->
                                new Checkout(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getBoolean(4)),
                        lease.getId(),
                        lease.getWorker(),
                        UUID.fromString(lease.getToken()))
                .stream()
                .findFirst()
                .orElseThrow(IllegalArgumentException::new);
    }

    void snapshot(Lease lease, StreamObserver<Block> out) {
        var source = checkout(lease, false);
        Path dir =
                source.source().equals(GitSources.LOCAL)
                        ? repo
                        : storage.resolve(".git-cache").resolve("repo-" + source.source() + ".git");
        String tree =
                source.revision() + (source.module().equals(".") ? "" : ":" + source.module());
        var builder =
                new ProcessBuilder("git", "-C", dir.toString(), "archive", "--format=tar", tree)
                        .redirectError(ProcessBuilder.Redirect.DISCARD);
        builder.environment()
                .keySet()
                .removeIf(
                        k ->
                                k.startsWith("GIT_")
                                        || k.startsWith("FLOWKERNEL_")
                                        || k.startsWith("SPRING_"));
        try {
            Process git = builder.start();
            java.util.concurrent.CompletableFuture.delayedExecutor(60, TimeUnit.SECONDS)
                    .execute(
                            () -> {
                                if (git.isAlive()) git.destroyForcibly();
                            });
            try (var input = git.getInputStream()) {
                int total = 0;
                while (true) {
                    byte[] bytes = input.readNBytes(128 * 1024);
                    if (bytes.length == 0) break;
                    total += bytes.length;
                    if (total > 40 * 1024 * 1024 || io.grpc.Context.current().isCancelled())
                        throw new IllegalArgumentException();
                    out.onNext(Block.newBuilder().setData(ByteString.copyFrom(bytes)).build());
                }
                if (git.waitFor() != 0) throw new IllegalArgumentException();
            } finally {
                if (git.isAlive()) git.destroyForcibly();
            }
            out.onCompleted();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    // Keep a durable marker until a terminal DB record tells us whether to retain the file.
    // A process crash during transfer must not leave an untracked 64 MiB partial upload.
    void cleanUploads() {
        Path markers = storage.resolve(".uploads");
        if (!Files.isDirectory(markers, LinkOption.NOFOLLOW_LINKS)) return;
        try (var paths = Files.newDirectoryStream(markers)) {
            for (var marker : paths) {
                try {
                    cleanUpload(marker);
                } catch (IOException e) {
                    // Leave the marker for retry without blocking other terminal uploads.
                    System.getLogger("worker")
                            .log(
                                    System.Logger.Level.WARNING,
                                    "Upload cleanup deferred for run " + marker.getFileName());
                }
            }
        } catch (IOException e) {
            System.getLogger("worker")
                    .log(System.Logger.Level.WARNING, "Could not clean unfinished uploads", e);
        }
    }

    private void cleanUpload(Path marker) throws IOException {
        String id = marker.getFileName().toString();
        if (!id.matches("[1-9][0-9]{0,17}")) return;
        var rows =
                db.queryForList(
                        """
                        SELECT image,sha256 FROM ci_build JOIN job_run ON id=run_id
                        WHERE id=? AND target_platform IS NOT NULL AND finished_at IS NOT NULL
                        """,
                        Long.parseLong(id));
        if (rows.isEmpty()) return;
        var row = rows.getFirst();
        var dir = storage.resolve(id);
        if (row.get("sha256") == null && Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS))
            Files.deleteIfExists(
                    dir.resolve("".equals(row.get("image")) ? Builds.FILE : "artifact.bin"));
        Files.deleteIfExists(marker);
    }

    @Transactional
    public void upload(UploadChunk chunk) {
        Lease lease = chunk.getLease();
        var source = checkout(lease, true);
        long limit;
        String file;
        switch (chunk.getKind()) {
            case LOG -> {
                file = "build.log";
                limit = 513 * 1024;
            }
            case STEPS -> {
                file = "steps.json";
                limit = 64 * 1024;
            }
            case ARTIFACT -> {
                file = source.docker() ? "artifact.bin" : Builds.FILE;
                limit = 64L * 1024 * 1024;
            }
            default -> throw new IllegalArgumentException();
        }
        int length = chunk.getData().size();
        int chunkLimit =
                chunk.getKind() == UploadChunk.Kind.ARTIFACT ? ARTIFACT_CHUNK_BYTES : 256 * 1024;
        if (length == 0
                || length > chunkLimit
                || chunk.getOffset() < 0
                || chunk.getOffset() > limit - length) throw new IllegalArgumentException();
        try {
            String id = Long.toString(lease.getId());
            var dir = Files.createDirectories(storage.resolve(id));
            if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS))
                throw new IllegalArgumentException();
            if (chunk.getKind() == UploadChunk.Kind.ARTIFACT && chunk.getOffset() == 0) {
                Path markers = Files.createDirectories(storage.resolve(".uploads"));
                if (!Files.isDirectory(markers, LinkOption.NOFOLLOW_LINKS))
                    throw new IllegalArgumentException();
                Files.write(
                        markers.resolve(id),
                        new byte[0],
                        LinkOption.NOFOLLOW_LINKS,
                        StandardOpenOption.CREATE,
                        StandardOpenOption.WRITE);
            }
            if (chunk.getKind() == UploadChunk.Kind.STEPS) {
                if (chunk.getOffset() != 0) throw new IllegalArgumentException();
                Path steps = dir.resolve(file);
                if (Files.exists(steps, LinkOption.NOFOLLOW_LINKS)) {
                    if (Files.isRegularFile(steps, LinkOption.NOFOLLOW_LINKS)
                            && Files.size(steps) == length
                            && Arrays.equals(
                                    Files.readAllBytes(steps), chunk.getData().toByteArray()))
                        return;
                    throw new IllegalArgumentException();
                }
                Path tmp = Files.createTempFile(dir, "steps-", ".tmp");
                try {
                    Files.write(tmp, chunk.getData().toByteArray());
                    Files.move(tmp, dir.resolve(file), StandardCopyOption.ATOMIC_MOVE);
                } finally {
                    Files.deleteIfExists(tmp);
                }
                return;
            }
            try (var channel =
                    Files.newByteChannel(
                            dir.resolve(file),
                            StandardOpenOption.CREATE,
                            StandardOpenOption.WRITE,
                            StandardOpenOption.READ,
                            LinkOption.NOFOLLOW_LINKS)) {
                // An acknowledgement may be lost after the last chunk reached disk.
                if (channel.size() == chunk.getOffset() + length) {
                    channel.position(chunk.getOffset());
                    var previous = java.nio.ByteBuffer.allocate(length);
                    while (previous.hasRemaining())
                        if (channel.read(previous) < 0) throw new EOFException();
                    if (previous.flip().equals(chunk.getData().asReadOnlyByteBuffer())) return;
                    throw new IllegalArgumentException();
                }
                if (channel.size() != chunk.getOffset()) throw new IllegalArgumentException();
                channel.position(chunk.getOffset());
                var buf = chunk.getData().asReadOnlyByteBuffer();
                while (buf.hasRemaining()) channel.write(buf);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    void verify(Report report, boolean docker) {
        Path file =
                storage.resolve(Long.toString(report.getLease().getId()))
                        .resolve(docker ? "artifact.bin" : Builds.FILE);
        try {
            var hash = MessageDigest.getInstance("SHA-256");
            try (var in =
                    new DigestInputStream(
                            Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS), hash)) {
                if (in.transferTo(OutputStream.nullOutputStream()) != report.getArtifactSize()
                        || !HexFormat.of().formatHex(hash.digest()).equals(report.getSha256()))
                    throw new IllegalArgumentException();
            }
        } catch (IOException | NoSuchAlgorithmException e) {
            throw new IllegalArgumentException();
        }
    }
}
