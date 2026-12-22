package dev.flowkernel;

import dev.flowkernel.rpc.*;

import io.grpc.*;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;
import io.grpc.stub.StreamObserver;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.security.MessageDigest;
import java.util.function.Supplier;

@Component
@EnableScheduling
@ConditionalOnProperty(name = "flowkernel.dispatch", matchIfMissing = true)
class Dispatcher extends ControlPlaneGrpc.ControlPlaneImplBase {
    private static final Context.Key<RemoteWorkers.Entry> REMOTE = Context.key("remote-worker");
    private final RunQueue queue;
    private final WorkerPool pool;
    private final Server server;
    private final Server direct;
    private final ProjectSecrets secrets;

    Dispatcher(RunQueue queue, WorkerPool pool, ProjectSecrets secrets, int port, String token) {
        this(queue, pool, secrets, port, token, false, "");
    }

    @org.springframework.beans.factory.annotation.Autowired
    Dispatcher(
            RunQueue queue,
            WorkerPool pool,
            ProjectSecrets secrets,
            @Value("${flowkernel.grpc-port:9797}") int port,
            @Value("${FLOWKERNEL_TOKEN}") String token,
            @Value("${FLOWKERNEL_CONTAINER_GRPC:false}") boolean containerGrpc,
            @Value("${FLOWKERNEL_MTLS_DIR:}") String tlsDirectory) {
        this.secrets = secrets;
        this.queue = queue;
        this.pool = pool;
        if (token.length() < 32) throw new IllegalArgumentException("Worker token too short");
        if (pool.remotes().authenticate(token) != null)
            throw new IllegalArgumentException("Worker tokens must be distinct");
        if (containerGrpc && !pool.remotes().enabled())
            throw new IllegalArgumentException("Container gRPC requires configured remote workers");
        var tls = WorkerTls.load(tlsDirectory, pool.remotes());
        direct =
                tls == null
                        ? null
                        : tls.listener()
                                .maxInboundMessageSize(WorkerFiles.ARTIFACT_CHUNK_BYTES + 8 * 1024)
                                .addService(this)
                                .intercept(new Auth(token, pool.remotes(), tls))
                                .build();
        server =
                NettyServerBuilder.forAddress(
                                new InetSocketAddress(
                                        containerGrpc ? "0.0.0.0" : "127.0.0.1", port))
                        .maxInboundMessageSize(WorkerFiles.ARTIFACT_CHUNK_BYTES + 8 * 1024)
                        .addService(this)
                        .intercept(new Auth(token, pool.remotes(), null))
                        .build();
    }

    private record Auth(String token, RemoteWorkers workers, WorkerTls tls)
            implements ServerInterceptor {
        public <A, B> ServerCall.Listener<A> interceptCall(
                ServerCall<A, B> call, Metadata headers, ServerCallHandler<A, B> next) {
            String supplied =
                    headers.get(Metadata.Key.of("authorization", Metadata.ASCII_STRING_MARSHALLER));
            if (tls == null
                    && supplied != null
                    && MessageDigest.isEqual(("Bearer " + token).getBytes(), supplied.getBytes()))
                return next.startCall(call, headers);
            if (supplied != null && supplied.startsWith("Bearer ")) {
                var entry = workers.authenticate(supplied.substring(7));
                if (entry != null
                        && (tls == null
                                ? !entry.requireTls()
                                : entry.requireTls()
                                        && tls.accepts(
                                                entry.name(),
                                                call.getAttributes()
                                                        .get(Grpc.TRANSPORT_ATTR_SSL_SESSION))))
                    return Contexts.interceptCall(
                            Context.current().withValue(REMOTE, entry), call, headers, next);
            }
            call.close(Status.UNAUTHENTICATED, new Metadata());
            return new ServerCall.Listener<>() {};
        }
    }

    @PostConstruct
    void start() throws IOException {
        try {
            server.start();
            if (direct != null) direct.start();
        } catch (IOException | RuntimeException ex) {
            stop();
            throw ex;
        }
    }

    int port() {
        return server.getPort();
    }

    @PreDestroy
    void stop() {
        if (direct != null) direct.shutdownNow();
        server.shutdownNow();
    }

    @Scheduled(fixedDelay = 10000)
    void cleanUploads() {
        pool.files().cleanUploads();
    }

    @Scheduled(fixedDelay = 2000)
    void recover() {
        queue.recover();
    }

    private <T> void respond(StreamObserver<T> out, Supplier<T> action) {
        try {
            out.onNext(action.get());
            out.onCompleted();
        } catch (IllegalArgumentException e) {
            out.onError(Status.INVALID_ARGUMENT.asRuntimeException());
        } catch (RuntimeException e) {
            System.getLogger("worker").log(System.Logger.Level.ERROR, "Worker request failed", e);
            out.onError(Status.INTERNAL.asRuntimeException());
        }
    }

    @Override
    public void poll(Node node, StreamObserver<Assignment> out) {
        respond(out, () -> pool.poll(node, REMOTE.get()));
    }

    private boolean authorized(Lease lease, StreamObserver<?> out, boolean remoteOnly) {
        var entry = REMOTE.get();
        if (entry != null
                ? entry.name().equals(lease.getWorker())
                : !remoteOnly && !pool.remotes().configured(lease.getWorker())) return true;
        out.onError(Status.PERMISSION_DENIED.asRuntimeException());
        return false;
    }

    @Override
    public void snapshot(Lease lease, StreamObserver<Block> out) {
        if (!authorized(lease, out, true)) return;
        try {
            pool.files().snapshot(lease, out);
        } catch (IllegalArgumentException ex) {
            out.onError(Status.INVALID_ARGUMENT.asRuntimeException());
        } catch (RuntimeException ex) {
            out.onError(Status.INTERNAL.asRuntimeException());
        }
    }

    @Override
    public void upload(UploadChunk chunk, StreamObserver<Ack> out) {
        if (!authorized(chunk.getLease(), out, true)) return;
        respond(
                out,
                () -> {
                    pool.files().upload(chunk);
                    var ack = Ack.newBuilder().setAccepted(true);
                    if (chunk.getKind() == UploadChunk.Kind.ARTIFACT)
                        ack.setArtifactChunkBytes(WorkerFiles.ARTIFACT_CHUNK_BYTES);
                    return ack.build();
                });
    }

    @Override
    public void resolveSecrets(SecretRequest request, StreamObserver<SecretValues> out) {
        if (!authorized(request.getLease(), out, false)) return;
        respond(out, () -> secrets.resolve(request));
    }

    @Override
    public void heartbeat(Lease lease, StreamObserver<Ack> out) {
        if (!authorized(lease, out, false)) return;
        respond(out, () -> Ack.newBuilder().setAccepted(pool.heartbeat(lease)).build());
    }

    @Override
    public void complete(Report report, StreamObserver<Ack> out) {
        if (!authorized(report.getLease(), out, false)) return;
        respond(out, () -> Ack.newBuilder().setAccepted(pool.complete(report)).build());
    }
}
