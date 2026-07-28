# Hara Status

Public build health for Hara repositories, published through GitHub Pages.

The scheduled Pages workflow queries the public `hara-lang` repositories and
their latest default-branch workflow runs every five minutes. It deliberately
does not read or display private repositories, and has no user login or
application credentials.

## Publish

Enable **Settings → Pages → Build and deployment → GitHub Actions** in the
repository. The workflow deploys the dashboard to the repository's Pages URL.
