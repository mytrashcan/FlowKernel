FROM docker:28.5.2-cli@sha256:625d9431a9f54c5a2bc90f24f0e1c3d55b1349fd857dd85035f98c2c9acbdd4d AS cli
FROM eclipse-temurin:25-jre-noble@sha256:c23ceded4d8a1f59db73cd698c5be6777adc488d57e4afce4420fa4b9c963a97 AS jre
FROM golang:1.27.5-bookworm@sha256:577fa27958e99c751f628805f89d2b2082411d9a451ee3a4624dfa0972bcd1b8
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=jre /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk PATH="/opt/java/openjdk/bin:${PATH}" \
    GOPATH=/home/flow/go GOCACHE=/home/flow/cache GOTOOLCHAIN=local GOMAXPROCS=2 \
    FLOWKERNEL_REPO=/home/flow/src FLOWKERNEL_WORKER=/opt/flowkernel/worker \
    FLOWKERNEL_BUILDS=/var/lib/flowkernel/builds
RUN useradd --uid 10001 --create-home flow && mkdir -p /var/lib/flowkernel/builds && chown -R flow:flow /var/lib/flowkernel \
    && command -v git && command -v curl && docker --version && java -version
WORKDIR /opt/flowkernel
COPY --chmod=0555 worker-linux-arm64 worker
COPY --chmod=0444 server.jar source.bundle ./
USER flow
RUN git clone --quiet --branch main /opt/flowkernel/source.bundle "$FLOWKERNEL_REPO" \
    && cd "$FLOWKERNEL_REPO/worker" && go mod download && go mod verify \
    && "$FLOWKERNEL_WORKER" prepare go . \
    && GOPROXY=off CGO_ENABLED=0 go test -mod=readonly ./... && "$FLOWKERNEL_WORKER" inventory
ENTRYPOINT ["java","-jar","/opt/flowkernel/server.jar","--flowkernel.local-workers=true"]
