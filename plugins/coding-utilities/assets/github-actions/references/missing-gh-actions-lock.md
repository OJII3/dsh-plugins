# Missing gh actions-lock

`gh actions-lock` is normally installed through Home Manager `programs.gh.extensions` (`pkgs.gh-actions-lock`).

If it is missing, run it once from nixpkgs without installing it:

```sh
nix run nixpkgs#gh-actions-lock -- <args>
```

For example, `nix run nixpkgs#gh-actions-lock -- --relock`. To use it repeatedly in the current shell, enter `nix shell nixpkgs#gh-actions-lock` and run `gh-actions-lock <args>`.

- Under Home Manager, do not run `gh extension install github/gh-actions-lock`; it is not declarative and will not persist. To install it permanently, add `gh-actions-lock` to `programs.gh.extensions` and rebuild Home Manager.
- Outside Home Manager, install the extension with `gh extension install github/gh-actions-lock`.
