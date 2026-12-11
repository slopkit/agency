{
  description = "Agency layer: memory-flat-wiki (the mem service for the group memory wiki)";

  # Pinned to a release tag in Ship (`refs/tags/mem-v…`).
  inputs.mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.4.1";

  outputs = { self, mem, ... }: {
    layer = import ./default.nix { inherit mem; };
  };
}
