{
  description = "Agency layer: memory-flat-wiki (the mem service for the group memory wiki)";

  # Pinned to a release tag in Ship (`refs/tags/mem-v…`).
  inputs.mem.url = "git+file:///home/wito/Projects/mem?ref=refs/heads/wito/flat-wiki";

  outputs = { self, mem, ... }: {
    layer = import ./default.nix { inherit mem; };
  };
}
