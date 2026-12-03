# Pinned skills from gitlab.techtailors.net/slopkit/skills.
#
# This copy lives in the layer tree because `rig publish` archives a layer as a
# self-contained flake: an import of `../slopkit-skills` escapes the archive.
# The other layers that mount slopkit skills carry a byte-identical copy; the
# `layer-flake-archives` test fails if the two pins drift.
{ pkgs }:
let
  rev = "6b419f0f611c44926587d93acf11028a4c7d2d88";
  hash = "sha256-yXAgk9M++QA2owopaVHT2X5d3B/hXkT/zfDnfxc73F0=";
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
