# Pinned skills from gitlab.techtailors.net/slopkit/skills.
#
# This copy lives in the layer tree because `rig publish` archives a layer as a
# self-contained flake: an import of `../slopkit-skills` escapes the archive.
# The other layers that mount slopkit skills carry a byte-identical copy; the
# `layer-flake-archives` test fails if the two pins drift.
{ pkgs }:
let
  rev = "6fbf44e9f5ed4569392261cff7ba357b5e25739e";
  hash = "sha256-7IUDVJknPqJGcs0J0/bbsnocWOaIoPCvpwhXMkHZ4Cc=";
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
