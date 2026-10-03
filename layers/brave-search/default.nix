# Brave Search: web_search secret, egress, and skill.
{ lib, layers, pkgs, ... }:
{
  description = "Brave Search API: BRAVE_API_KEY secret, egress allow, and search skill.";

  secrets = {
    BRAVE_API_KEY = {
      description = "Brave Search API subscription token";
      required = true;
      secret = true;
    };
  };

  sandbox = {
    network.allow = [
      { domain = "api.search.brave.com"; }
      { domain = "*.brave.com"; }
    ];
  };

  skills = [
    {
      name = "brave-search";
      path = ./SKILL.md;
    }
  ];
}
