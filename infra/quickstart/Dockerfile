FROM docker:28.5.2-cli@sha256:625d9431a9f54c5a2bc90f24f0e1c3d55b1349fd857dd85035f98c2c9acbdd4d AS cli
FROM eclipse-temurin:25-jre-noble@sha256:c23ceded4d8a1f59db73cd698c5be6777adc488d57e4afce4420fa4b9c963a97 AS jre
FROM golang:1.27.5-bookworm@sha256:577fa27958e99c751f628805f89d2b2082411d9a451ee3a4624dfa0972bcd1b8 AS source
WORKDIR /src
COPY source.bundle /tmp/source.bundle
RUN git init -q -b main && git fetch --quiet --update-head-ok /tmp/source.bundle HEAD:refs/heads/main && git reset --hard -q main

FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS web
WORKDIR /web
COPY --from=source /src/frontend/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY --from=source /src/frontend/ ./
RUN npm run build

FROM maven:3.9-eclipse-temurin-25@sha256:93b8a14ea2f412782e4e842651273b4d903e35cc496284f178fbbe2d67d00976 AS java
WORKDIR /build/server
COPY --from=source /src/server/ ./
COPY --from=web /web/dist/ ../frontend/dist/
RUN --mount=type=cache,target=/root/.m2 mvn -B -q -Dmaven.test.skip=true package && cp target/server-*.jar /server.jar

FROM golang:1.27.5-bookworm@sha256:577fa27958e99c751f628805f89d2b2082411d9a451ee3a4624dfa0972bcd1b8
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=jre /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk PATH="/opt/java/openjdk/bin:${PATH}" \
    GOPATH=/home/flow/go GOCACHE=/home/flow/cache GOTOOLCHAIN=local GOMAXPROCS=2 \
    FLOWKERNEL_REPO=/home/flow/src FLOWKERNEL_WORKER=/opt/flowkernel/worker \
    FLOWKERNEL_BUILDS=/var/lib/flowkernel/builds
RUN useradd --uid 10001 --create-home flow && mkdir -p /var/lib/flowkernel/builds /opt/flowkernel \
    && chown -R flow:flow /var/lib/flowkernel /opt/flowkernel
COPY --from=source --chown=10001:10001 /src/ /home/flow/src/
USER flow
WORKDIR /opt/flowkernel
RUN cd "$FLOWKERNEL_REPO/worker" && go mod download && go mod verify \
    && CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false -o "$FLOWKERNEL_WORKER" . \
    && GOPROXY=off CGO_ENABLED=0 go test -mod=readonly ./... && "$FLOWKERNEL_WORKER" inventory
COPY --from=java /server.jar ./server.jar
ENTRYPOINT ["java","-jar","/opt/flowkernel/server.jar","--flowkernel.local-workers=true"]
