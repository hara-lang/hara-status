# Repository guidance

## Responsibility and authority

Hara Status publishes public build health for the `hara-lang` organization
through GitHub Pages. The authored dashboard is `site/index.html`; the Pages
workflow in `.github/workflows/pages.yml` queries public repositories and
default-branch workflow runs, writes `site/status.json`, and deploys the site.
The workflow deliberately excludes private repositories and the dashboard has
no login or application credential.

Read [README.md](README.md), `package.json`, `site/index.html`, and the
[Pages workflow](.github/workflows/pages.yml) before editing.

## Prerequisites and validation

This repository has no local build, test, package-install, or static-site
server command. Do not invent one; `package.json` contains metadata only.
For documentation or dashboard changes, run:

```sh
git diff --check
```

The normal validation and deployment are the GitHub Actions workflow:

```sh
gh workflow run pages.yml --repo hara-lang/hara-status
```

After a permitted workflow run, verify the published
[`status.hara-lang.org`](https://status.hara-lang.org/) page and its
`status.json` from GitHub/Pages. The dispatch requires Actions, Pages, and
public `hara-lang` repository-read access; a local checkout cannot reproduce
those permissions.

## Generated output and deployment

`site/status.json` is generated at workflow runtime and must not be hand-edited
or committed as source. `site/index.html` and the social image are authored
assets. `.github/workflows/pages.yml` is the sole CI and GitHub Pages
deployment authority; there is no separate application deployment.

## Limits and cleanup

Health is based only on public repositories and their latest default-branch
workflow runs. A repository without active workflows reports `unknown`, and a
missing or stale Pages deployment is an access/indexing or deployment failure,
not proof that the repository is absent. Workflow-generated status data is
ephemeral; no local reset boundary is needed.

For rollout work, follow
[hara-lang/.github](https://github.com/hara-lang/.github/blob/main/docs/connector-first-delivery.md),
name `https://github.com/greenways-ai/workspace/issues/30` as the sole Primary
issue, and use `Advances` for workspace issue #26.
