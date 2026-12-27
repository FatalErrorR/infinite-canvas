FROM nginx:stable-alpine@sha256:e34b30a4e3653605a212b827a52133b54fb40b187547e5899ecd5f0cbe5f9e90
ARG REVISION
LABEL org.opencontainers.image.title="YurenAPI Infinite Canvas" \
      org.opencontainers.image.revision="$REVISION" \
      org.opencontainers.image.source="https://github.com/FatalErrorR/infinite-canvas" \
      org.opencontainers.image.licenses="MIT"

COPY nginx.conf /etc/nginx/nginx.conf
COPY dist/ /srv/canvas/
COPY LICENSE /srv/canvas/LICENSE.txt

USER nginx
EXPOSE 3000
HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1:3000/healthz || exit 1
ENTRYPOINT ["nginx", "-g", "daemon off;"]
