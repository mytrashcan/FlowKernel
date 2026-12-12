package dev.flowkernel;

import dev.flowkernel.rpc.*;
import io.grpc.*;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;
import io.grpc.stub.StreamObserver;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.security.MessageDigest;
import java.util.function.Supplier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@EnableScheduling
@ConditionalOnProperty(name="flowkernel.dispatch", matchIfMissing=true)
class Dispatcher extends ControlPlaneGrpc.ControlPlaneImplBase {
    private final RunQueue queue;
    private final WorkerPool pool;
    private final Server server;
    private final ProjectSecrets secrets;

    Dispatcher(RunQueue queue, WorkerPool pool, ProjectSecrets secrets, @Value("${flowkernel.grpc-port:9797}") int port,
               @Value("${FLOWKERNEL_TOKEN}") String token) {
        this.secrets = secrets;
        this.queue = queue;
        this.pool = pool;
        if (token.length()<32) throw new IllegalArgumentException("Worker token too short");
        server = NettyServerBuilder.forAddress(new InetSocketAddress("127.0.0.1",port))
            .maxInboundMessageSize(8192).addService(this).intercept(new Auth(token)).build();
    }

    private record Auth(String token) implements ServerInterceptor {
        public <A,B> ServerCall.Listener<A> interceptCall(ServerCall<A,B> call, Metadata headers,
                                                          ServerCallHandler<A,B> next) {
            String supplied = headers.get(Metadata.Key.of("authorization",Metadata.ASCII_STRING_MARSHALLER));
            if (supplied!=null && MessageDigest.isEqual(("Bearer "+token).getBytes(),supplied.getBytes()))
                return next.startCall(call,headers);
            call.close(Status.UNAUTHENTICATED,new Metadata());
            return new ServerCall.Listener<>() {};
        }
    }

    @PostConstruct void start() throws IOException { server.start(); }
    int port() { return server.getPort(); }
    @PreDestroy void stop() { server.shutdownNow(); }
    @Scheduled(fixedDelay=2000) void recover() { queue.recover(); }

    private <T> void respond(StreamObserver<T> out, Supplier<T> action) {
        try {
            out.onNext(action.get());
            out.onCompleted();
        } catch (IllegalArgumentException e) {
            out.onError(Status.INVALID_ARGUMENT.asRuntimeException());
        } catch (RuntimeException e) {
            System.getLogger("worker").log(System.Logger.Level.ERROR,"Worker request failed",e);
            out.onError(Status.INTERNAL.asRuntimeException());
        }
    }

    @Override public void poll(Node node, StreamObserver<Assignment> out) {
        respond(out, () -> pool.poll(node));
    }
    @Override public void resolveSecrets(SecretRequest request, StreamObserver<SecretValues> out) {
        respond(out, () -> secrets.resolve(request));
    }
    @Override public void heartbeat(Lease lease, StreamObserver<Ack> out) {
        respond(out, () -> Ack.newBuilder().setAccepted(pool.heartbeat(lease)).build());
    }
    @Override public void complete(Report report, StreamObserver<Ack> out) {
        respond(out, () -> Ack.newBuilder().setAccepted(pool.complete(report)).build());
    }
}
