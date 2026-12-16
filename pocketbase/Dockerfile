# Isolated per-agent PocketBase runtime (amd64 on reko-5, arm64 on reko-2).
# Runs as non-root uid 1001 with read-only rootfs and strict code/data mount separation:
#   /pb/pb_data   (rw volume)  SQLite + storage
#   /pb/release   (ro volume)  versioned pb_hooks/, pb_migrations/, pb_public/
FROM alpine:3.21

ARG TARGETARCH
ARG PB_VERSION=0.40.6

LABEL org.opencontainers.image.title="agents-pocketbase" \
      io.cuby.agents.pocketbase.version="${PB_VERSION}"

RUN apk add --no-cache ca-certificates tzdata curl sqlite unzip tar \
    && set -eu; \
    case "${TARGETARCH}" in \
      amd64) sha="0e1f609158ed945f809f8a02ae012aa0427129c66ebb63c1aee76f2c0309373f" ;; \
      arm64) sha="d22c66ceb67ca92b7d767f36d826e848a276bcfa3c197ead20bf87c42208984f" ;; \
      *) echo "Unsupported PocketBase architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    url="https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_${TARGETARCH}.zip"; \
    curl -fsSL --retry 3 --connect-timeout 10 --max-time 120 "$url" -o /tmp/pb.zip; \
    echo "${sha}  /tmp/pb.zip" | sha256sum -c -; \
    unzip -q /tmp/pb.zip pocketbase -d /usr/local/bin; \
    chmod 0755 /usr/local/bin/pocketbase; \
    rm -f /tmp/pb.zip; \
    /usr/local/bin/pocketbase --version

RUN addgroup -g 1001 -S pb \
    && adduser -u 1001 -S -G pb -h /pb pb \
    && mkdir -p /pb/pb_data /pb/release \
    && chown -R pb:pb /pb

COPY --chmod=0755 entrypoint.sh /usr/local/bin/pb-entrypoint

ENV TZ=America/Mexico_City

USER pb
WORKDIR /pb
EXPOSE 8090

ENTRYPOINT ["/usr/local/bin/pb-entrypoint"]
CMD ["serve"]
