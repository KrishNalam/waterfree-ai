# Sourced by test scripts. vitest 5 needs Node >= 22.12 (require(esm)); if PATH's node is older, prefer nvm's newest v22.x.
if ! node -e 'const[a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)' 2>/dev/null; then
  for d in "$HOME"/.nvm/versions/node/v22.*/bin; do [[ -x "$d/node" ]] && NODE_BIN="$d"; done
  [[ -n "${NODE_BIN:-}" ]] && export PATH="$NODE_BIN:$PATH"
fi
