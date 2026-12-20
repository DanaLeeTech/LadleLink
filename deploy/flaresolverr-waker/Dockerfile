FROM flaresolverr/flaresolverr:v3.5.2@sha256:c80ae007ce2ccdcd217a12426e4f039ef763ff90738c808d38810c3e59323767

WORKDIR /app

COPY waker.py /app/waker.py

# dumb-init stays as PID 1 so orphaned Chromium processes are reaped.
# waker.py starts FlareSolverr as its child on 127.0.0.1:8192 only when needed.
ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/python", "-u", "/app/waker.py"]
CMD []
