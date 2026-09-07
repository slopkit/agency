{
  description = "kit layer: agency — secrets, network, and @slopkit/agency";
  outputs = { self, ... }: {
    kitLayers.agency = import ./default.nix;
    kitLayerMeta.agency = {
      name = "agency";
      description = "Agency toolkit: GitLab host/token, Flue DB, model keys, @slopkit/agency. No MCP.";
      depends = [ "flue" "git" ];
    };
  };
}
