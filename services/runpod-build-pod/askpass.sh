#!/bin/sh
# GIT_ASKPASS for one step (runpod-step-runner@1). It holds no key: it answers git with the token the runner put in
# this step's own environment (AXF_GIT_TOKEN), which only the step's processes have and which ends with the step.
case "$1" in
  Username*) printf '%s\n' "${AXF_GIT_USER:-x-access-token}" ;;
  *) printf '%s\n' "${AXF_GIT_TOKEN:-}" ;;
esac
