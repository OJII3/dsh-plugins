# Missing gh actions-lock

`gh actions-lock` is normally installed through Home Manager `programs.gh.extensions` (`pkgs.gh-actions-lock`).

- In a Home Manager-managed environment, do not run `gh extension install github/gh-actions-lock`; it is not declarative and will not persist. Ask the user to add `gh-actions-lock` to `programs.gh.extensions` and rebuild Home Manager.
- Outside Home Manager, install the extension with `gh extension install github/gh-actions-lock`.
