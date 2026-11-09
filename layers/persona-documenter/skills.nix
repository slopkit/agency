# Pinned skills from gitlab.techtailors.net/slopkit/skills.
#
# This copy lives in the layer tree because `rig publish` archives a layer as a
# self-contained flake: an import of `../slopkit-skills` escapes the archive.
# The other write-tech layer carries a byte-identical copy; the
# `layer-flake-archives` test fails if the two pins drift.
{ pkgs }:
let
  rev = "fb7390a375e9c73f1292ed15b9e632225e8b7acf";
  hash = "sha256-jSog9kaoIhHfzHh2vz+H7F2wxqWt2+ZJW2HOFL3Ejfs=";
  src = pkgs.fetchgit {
    url = "https://gitlab.techtailors.net/slopkit/skills.git";
    inherit rev hash;
  };
in
{
  inherit src rev hash;

  skill = name: {
    inherit name;
    path = src + "/skills/${name}";
  };
}
