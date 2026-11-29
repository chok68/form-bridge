#!/usr/bin/env bash
set -euo pipefail

container=form-bridge
image=form-bridge:current
health_url=http://127.0.0.1:8080
repo_dir=${FORM_BRIDGE_REPO_DIR:-"$HOME/form-bridge"}
deploy_key=${FORM_BRIDGE_DEPLOY_KEY:-"$HOME/.ssh/form-bridge-deploy"}
env_file=/etc/form-bridge/firebase.env

# Lock this checkout so two deployments cannot replace the same container.
cd -- "$repo_dir"
exec 9>"$(git rev-parse --git-path form-bridge-deploy.lock)"
if ! flock -n 9; then
  echo 'Another Form Bridge deployment is running.' >&2
  exit 1
fi
if [[ $(git branch --show-current) != main ]]; then
  echo 'Check out main before deploying Form Bridge.' >&2
  exit 1
fi

## Start the service. The first argument is an image reference; the rest are Docker options.
start_container() {
  local image_ref=$1
  shift
  docker run -d --name "$container" --restart unless-stopped \
    -p 127.0.0.1:8080:8080 "$@" "$image_ref" >/dev/null
}

## Wait for the viewer and Firebase configuration endpoint to respond to HTTP GET.
check_container() {
  local attempt
  # Docker may publish the port before Node listens, which can reset the first requests.
  for ((attempt = 1; attempt <= 12; attempt++)); do
    if curl -fs --max-time 2 -o /dev/null "$health_url/" &&
      curl -fs --max-time 2 -o /dev/null "$health_url/config.json"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# Fetch and build before stopping the existing service.
docker info >/dev/null
printf -v deploy_ssh 'ssh -i %q -o IdentitiesOnly=yes' "$deploy_key"
GIT_SSH_COMMAND=${GIT_SSH_COMMAND:-$deploy_ssh} git pull --ff-only origin main
docker build -t "$image" .

# Record the previous image and its Firebase setting without saving a container copy.
previous_image=
previous_env=()
if previous_image=$(docker container inspect --format '{{.Image}}' "$container" 2>/dev/null); then
  previous_config=$(docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" |
    sed -n 's/^FORM_BRIDGE_FIREBASE_CONFIG=//p')
  if [[ -n $previous_config ]]; then
    export FORM_BRIDGE_FIREBASE_CONFIG=$previous_config
    previous_env=(--env FORM_BRIDGE_FIREBASE_CONFIG)
  fi
  docker stop "$container" >/dev/null
  docker rm "$container" >/dev/null
fi

# Prefer the server's environment file for the new container, when present.
next_env=("${previous_env[@]}")
if [[ -f $env_file ]]; then
  next_env=(--env-file "$env_file")
fi
if start_container "$image" "${next_env[@]}" && check_container; then
  # Reclaim the superseded image only if it lost its tag and Docker can remove it without force.
  if [[ -n $previous_image ]] && [[ $(docker image inspect --format '{{len .RepoTags}}' "$previous_image") == 0 ]]; then
    docker image rm "$previous_image" >/dev/null || true
  fi
  echo "Form Bridge is running at $health_url."
  exit 0
fi

# Remove the failed replacement and recreate the service from the old image if available.
echo 'The new container did not pass its checks.' >&2
if docker container inspect "$container" >/dev/null 2>&1; then
  docker logs --tail 30 "$container" >&2
  docker rm -f "$container" >/dev/null
fi
if [[ -n $previous_image ]]; then
  if start_container "$previous_image" "${previous_env[@]}" && check_container; then
    echo 'The previous image is back online.' >&2
  else
    echo 'The previous image did not pass its checks.' >&2
    docker logs --tail 30 "$container" >&2 || true
  fi
fi
exit 1
