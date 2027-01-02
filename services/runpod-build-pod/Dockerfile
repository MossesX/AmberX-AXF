# The build pod (runpod-step-runner@1): a RunPod CPU pod that runs build steps the way the VPS runs them.
#
# Build context is the repo root; Dockerfile.dockerignore beside this file lets in only this folder and the model
# policy, so no env file, login, key or data can reach the image:
#   docker build -f services/runpod-build-pod/Dockerfile -t axf-build-pod:latest .
#
# The image holds tools and the runner only. No key, token or sign-in is baked in, declared or defaulted here: the
# pipeline hands each step its keys in the start call (README.md), the pod's own token (AXF_POD_TOKEN) is set on the
# pod when it is made, and the repo is fetched when the pod starts (start.sh).
FROM node:22-bookworm-slim

# Links the ghcr.io package to the repo (its page, its permissions). Published by .github/workflows/runpod-build-pod.yml
# under the name and stable tag in image.json.
LABEL org.opencontainers.image.source="https://github.com/MossesX/AmberX-AXF" \
      org.opencontainers.image.description="AmberX AXF build pod: runs build steps on a RunPod CPU pod (runpod-step-runner@1)"

ARG CLAUDE_CODE_VERSION=latest
ARG WITH_BROWSER=1

# What a headless step uses: git, gh, python for the server tests, ripgrep/jq for the tools, procps + util-linux for
# the process groups and the mirror lock, tini so orphans are reaped.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git gnupg jq procps python3 python3-pip python3-venv \
      ripgrep tini util-linux openssh-client xz-utils \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

# Headless Claude Code. It signs in with the key the step is given (CLAUDE_CODE_OAUTH_TOKEN), never one baked in.
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force && rm -rf /tmp/* /root/.npm

# Chromium for the click-through tests a step runs (Playwright). WITH_BROWSER=0 makes a smaller image without it.
# npm's and node's caches (/tmp/node-compile-cache, /root/.npm) go in the same layer: nothing of the build is left.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN if [ "$WITH_BROWSER" = "1" ]; then npx -y playwright@1 install --with-deps chromium && npm cache clean --force && rm -rf /var/lib/apt/lists/*; fi \
 && rm -rf /tmp/* /root/.npm

# One user per slot, all in axf-steps for the shared repo mirror. How many slots a pod runs comes from its power
# (runner.mjs slotsFor: cores and memory), at most MAX_SLOTS (16), so there are 16 users; a small pod uses the first
# few. The runner runs as root only to start each step as its slot's user, so no step can read another's environment
# or folder.
RUN groupadd -r axf-steps \
 && for n in $(seq 1 16); do useradd -m -r -s /bin/bash -G axf-steps "axf-slot$n"; done \
 && install -d -m 0711 /work /work/steps \
 && install -d -m 2775 -g axf-steps /work/mirrors

WORKDIR /opt/axf-pod
COPY framework/schemas/model-policy.json framework/schemas/model-policy.json
COPY services/runpod-build-pod/runner.mjs services/runpod-build-pod/step.sh services/runpod-build-pod/askpass.sh services/runpod-build-pod/start.sh services/runpod-build-pod/
RUN chmod 0755 services/runpod-build-pod/*.sh

ENV AXF_POD_WORK=/work AXF_POD_PORT=7300
EXPOSE 7300
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["bash", "/opt/axf-pod/services/runpod-build-pod/start.sh"]
