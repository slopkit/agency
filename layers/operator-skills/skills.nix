# Pinned skills from gitlab.techtailors.net/slopkit/skills.
#
# This copy lives in the layer tree because `rig publish` archives a layer as a
# self-contained flake: an import of `../slopkit-skills` escapes the archive.
# The other write-tech layer carries a byte-identical copy; the
# `layer-flake-archives` test fails if the two pins drift.
{ pkgs }:
let
  rev = "3c64b673008d41a740695c6696ceaa55180ab935";
  hash = "sha256-/H5D2FJ9kJongzVbu6AmirJIh5fs2lPHTJMBQwEKLxY=";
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
