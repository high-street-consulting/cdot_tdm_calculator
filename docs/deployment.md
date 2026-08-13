# Deploying the TDM Calculator

**The calculator's home is CDOT's IIS servers.** Releasing a new version means
building a zip here and sending it to CDOT — see [§1](#1-release-to-cdot-iis-the-one-command),
which is the only procedure most releases need.

| Environment | URL | Host | State (as of 2026-08-13) |
|---|---|---|---|
| **Production** | https://dtdapps.codot.gov/tdm-calc/ | CDOT IIS | **Target of record.** Not yet deployed — the path returns 404 while the host itself is up, so the first production push is still ahead. |
| **Staging** | https://test.dtdapps.codot.gov/tdm-calc/ | CDOT IIS | **Live**, serving the package. Verify every release here first. |
| Interim staging | https://tdm.highstreet.work/ | High Street Cloudflare Worker | Live but **being retired** — see [§4](#4-cloudflare-worker-interim-staging-being-retired). Keep it up until production is serving. |

The calculator is a **static Vite SPA** built from this repository root. It uses
**HashRouter** (routes like `#/area`), so it needs **no server-side URL
rewriting** on any host; a plain file copy is enough. The @arcgis/core SDK loads
its own worker/WASM/i18n assets from Esri's CDN at runtime, so the build output
is just JS/CSS/images, and **no special MIME configuration** is required
anywhere.

Three base-path builds exist. Use the first one for CDOT; the other two serve the
interim hosts:

| Command | `--base` | For |
|---|---|---|
| `npm run package:iis` | `./` (relative) | **CDOT IIS — the handoff package.** Works at a site root *or* any virtual directory, no rebuild. |
| `npm run build:cf`    | `/`             | Cloudflare Worker (Static Assets) / any root-served host |
| `npm run build`       | `/cdot_tdm_calculator/` | Bitbucket Pages (served under a fixed subpath); historical |

`build` and `build:cf` emit to `dist/`; `package:iis` builds into its own staging
directory and zips it. All three stamp the git SHA + build time into the bundle,
readable at `window.__BUILD__` in the browser console — that is how you confirm
which build a given server is running.

---

## 1. Release to CDOT (IIS): the one command

```bash
npm run package:iis
# -> ../handoff/cdot-tdm-calculator_<sha>_<date>_iis.zip
```

Commit first — the script **warns if the working tree is dirty**, because a
package that can't name the commit it was built from can't be traced later. That
is the one warning not to ignore.

Do not hand-assemble the package. The script runs the normal pipeline (catalog
sync, third-party licence generation, typecheck) and then a build with the two
flags that make it an IIS artifact rather than a Cloudflare one:

- `--base=./` — **relative** asset URLs, so a single package works at the IIS
  site root *or* inside a virtual directory (`/tdm-calc/`) with no rebuild. There
  is no per-path `build:iis` variant to maintain. This is safe because the app is
  hash-routed: the document path never changes, so relative URLs always resolve.
  The one caveat is the trailing slash — see [§2](#2-what-cdot-does-with-the-zip).
- `--sourcemap false` — drops ~35 MB of maps and avoids shipping source to a
  third-party-hosted server.

It stamps `deploy/iis/README.txt` with the real commit, branch, file count and
sizes, includes `deploy/iis/web.config`, zips, and verifies the archive's
integrity. Output is ~11 MB zipped — mostly the overview video and the user-guide
PDF, which are served by the app itself rather than embedded from a third party.

### Release checklist

1. **Land and commit** the changes on `main`; `npm test` and `npm run test:e2e`
   pass. (`package:iis` typechecks but does not run the test suites.)
2. `npm run package:iis`. Note the SHA in the zip filename.
3. **Smoke-test the exact artifact**, not the dev server. The script prints a
   staging path; serve it over HTTP from a subdirectory so you exercise the same
   relative-path resolution IIS will:
   ```bash
   cd ../handoff/_stage_<sha> && python3 -m http.server 8099
   # then open http://localhost:8099/cdot-tdm-calculator-iis/   (trailing slash!)
   ```
   Check: the map draws and TAZs select, a strategy computes, **Export PDF**
   renders its project-area map, **Download CSV** downloads, and the console
   shows the expected `window.__BUILD__.sha`.
4. **Send the zip to CDOT** with a one-line note: the commit SHA, what changed,
   and "unzip and replace the contents of the existing directory." Everything
   else they need — deploy steps, the outbound-host list, licence notices — is
   inside the package as `README.txt`, so the email does not have to carry it.
5. **CDOT deploys to staging first** (`test.dtdapps.codot.gov/tdm-calc/`). Verify
   there before asking for the production push: load the URL, open the console,
   confirm `window.__BUILD__.sha` matches the SHA you sent, then repeat the
   step-3 checks against the real host.
6. **Production** (`dtdapps.codot.gov/tdm-calc/`) — same verification, same SHA
   check.
7. **Keep the zip.** The `../handoff/` directory (outside this repo) is the
   release archive; rollback is CDOT re-deploying the previous zip, so the
   previous one needs to still exist.

Delete the `_stage_<sha>` directory once you're done smoke-testing.

---

## 2. What CDOT does with the zip

This is documented for them inside the package (`README.txt`); it is repeated
here so this repo's maintainers can answer questions without unzipping.

1. Unzip and copy the **contents** of `cdot-tdm-calculator-iis/` into the site or
   virtual directory — not the folder itself, unless the app should be served
   from a path ending in `/cdot-tdm-calculator-iis/`.
2. **No URL Rewrite module needed.** HashRouter keeps routing client-side, so IIS
   only ever serves the directory itself. `web.config` deliberately contains no
   `<rewrite>` section — that module is not installed by default.
3. `web.config` (shipped in the package, source of truth
   `deploy/iis/web.config`) sets the SVG MIME type defensively, enables static
   compression, caches `/assets/*` immutably and marks `index.html` no-cache so
   updates are picked up without users clearing their cache.
4. No app pool identity, .NET runtime, database, or server-side code is required.

### The trailing slash is the one gotcha
Because assets are referenced relatively, `https://dtdapps.codot.gov/tdm-calc`
(no slash) resolves `./assets/…` one level too high and the page comes up blank,
while `…/tdm-calc/` works. IIS normally issues the directory redirect that adds
the slash, so this rarely bites — but any link **published** to users (CDOT web
page, email, PD 1601 guidance) should carry the slash. If a link without one has
to work and IIS isn't redirecting, the fix is either the IIS redirect or a
rebuild with an absolute `--base=/tdm-calc/`, which is a one-flag change here.

### Outbound access is the requirement people miss
The app fetches its map, basemap and TAZ data from Esri **at runtime, from the
end user's browser** — so the relevant policy is client/proxy egress, not the IIS
server's. If those hosts are blocked the map silently fails to draw while the rest
of the page renders, which looks like an app bug rather than a firewall rule. The
package README lists the exact hosts (`js.arcgis.com`, `basemaps.arcgis.com`,
`services.arcgis.com`, `cdot.maps.arcgis.com`, `geocode.arcgis.com`, and others).

### AGOL data layers are external and unaffected by hosting
The TAZ feature layer and vector tiles are hosted on `cdot.maps.arcgis.com` /
`services.arcgis.com` and must stay shared **public**; nothing about them changes
when the app host moves. The build contains no credentials, API keys or tokens.

---

## 3. Retiring the interim staging site

When `tdm.highstreet.work` is switched off, these still point at it and need
repointing at `https://dtdapps.codot.gov/tdm-calc/`:

- `deploy/bitbucket-redirect/index.html` — the stub left at the old Bitbucket
  Pages URL. Currently forwards to `tdm.highstreet.work`; repoint (or remove the
  Bitbucket deployment entirely) so the chain doesn't dead-end.
- `README.md`'s environment table and §4–§5 of this file — drop the interim rows
  and sections rather than leaving them to read as current.
- `wrangler.jsonc` and the Cloudflare Worker itself (plus the a11y Worker, §5),
  which can be deleted once reviews run against CDOT staging.
- Any external links CDOT or High Street have published.

The report footer needs no change: `src/components/ReportView.tsx` derives it
from the host serving the app, so an exported PDF names whichever server produced
it.

---

## 4. Cloudflare Worker (interim staging, being retired)

**URL:** https://tdm.highstreet.work/ — a custom domain bound to the Worker
`cdot-tdm-calculator-app`, in the Cloudflare-managed `highstreet.work` zone.
workers.dev is disabled for it, so there is no second public alias.

This carried the app during development and review, before CDOT's IIS
environments existed. It is **not** the long-term host: once
`test.dtdapps.codot.gov/tdm-calc` is the review environment, this Worker and its
Git integration can be deleted. Kept documented until then because it is still
the fastest way to put a branch in front of a reviewer.

It is a **Worker with Static Assets, not Cloudflare Pages** — Cloudflare's
"Connect to Git" now defaults static sites to a Worker. `wrangler.jsonc` at the
repo root is what makes it one (`assets.directory: ./dist`, SPA
`not_found_handling`); without it `wrangler deploy` has nothing to ship.

### Automated (Git integration)
Pushing to `main` on GitHub builds and deploys. The build settings live in the
Cloudflare dashboard, not in this repo:

| Setting | Value |
|---|---|
| Root directory | `/` — the app is at the repository root |
| Build command | `npm run build:cf` |
| Deploy command | `npx wrangler deploy` |
| Output directory | `./dist` |
| Build variable | `NODE_VERSION=24` |

`build:cf` sets `NODE_OPTIONS=--max-old-space-size=4096`; without it `vite build`
runs out of heap on `@arcgis/core` plus sourcemaps.

### Manual (local)
```bash
npm run build:cf
npx wrangler deploy
```
Needs `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` in the environment (or
`npx wrangler login`). The token needs **Workers Scripts: Edit** — a Pages-scoped
token is not sufficient.

Confirm which build is live by comparing the commit in `window.__BUILD__.sha`
against the short SHA you pushed.

---

## 5. Accessibility-review snapshot

**URL:** https://tdm-a11y.highstreet.work/ — a *separate* Worker
(`cdot-tdm-calculator-a11y`) so production deploys cannot move the build a
reviewer is looking at.

Frozen at the `a11y-review-*` tag / `accessibility-review-*` branch. To refresh
it, check out that ref and deploy it by name:

```bash
npm run build:cf
npx wrangler deploy --name cdot-tdm-calculator-a11y
```

Findings from a review land on the review branch, so the URL stays stable while
`main` moves. Retire this alongside §4 once reviews can be run against a CDOT
staging URL.
