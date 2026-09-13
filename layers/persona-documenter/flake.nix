{
  description = "kit layer: persona-documenter — Barbara plus pinned write-tech skills";
  outputs = { self, ... }: {
    kitLayers.persona-documenter = import ./default.nix;
    kitLayerMeta.persona-documenter = {
      name = "persona-documenter";
      description = "Barbara (documenter) prompt and slopkit write-tech skills (pinned fetchgit).";
      depends = [ "agency" ];
    };
  };
}
