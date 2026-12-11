# The egress proxy of a person's API keys (#24): mitmproxy + the agents addon. It sits on the
# sandbox network; sandboxes reach it as http://run:<token>@<this>:8080 and trust its CA.
# Dev (arm64, reko-2): just proxy build. Releases build, sign and verify it as agents-proxy (:beta).
FROM mitmproxy/mitmproxy:12.1.2

COPY --chmod=0555 entrypoint.sh /usr/local/bin/agents-proxy
COPY --chmod=0444 agents.py egress.py swap.py probe.py /opt/agents-proxy/
# --chmod applies to the directory it creates too: it must stay traversable without root's capabilities
# (the backend's «Probar conexión» runs probe.py from this image with all of them dropped).
RUN chmod 0555 /opt/agents-proxy

EXPOSE 8080
ENTRYPOINT ["agents-proxy"]
