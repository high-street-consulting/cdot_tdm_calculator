# CDOT TDM Calculator — Web App

Single-page web calculator that estimates Vehicle Miles Traveled (VMT)
reduction from Transportation Demand Management strategies applied to user-
selected Traffic Analysis Zones (TAZs) in Colorado.

Vite + React 18 + TypeScript + Esri ArcGIS Maps SDK for JavaScript v5,
consuming a hosted feature layer + vector tile layer on `cdot.maps.arcgis.com`.

Hosted on **CDOT's IIS servers** as a static file copy, released by
`npm run package:iis`: staging `test.dtdapps.codot.gov/tdm-calc/` is live,
production `dtdapps.codot.gov/tdm-calc/` is not yet deployed. See
[`deployment.md`](deployment.md).

**Taking this over?** Four things carry most of the load:

1. **The app is fully static and has no backend.** No server code, no database,
   no auth. Everything it needs at runtime it fetches from public Esri/AGOL
   services in the user's browser. That is why hosting is a file copy — and why
   the failure mode to know is a client network blocking Esri (§ deployment doc).
2. **Strategy *content* is not in the app.** It lives as one YAML per strategy in
   `strategy-catalog/`, compiled to JSON and synced into `src/`. Editing a
   description, an input, or a closed-form formula is a YAML change plus
   `python build.py` — no TypeScript.
3. **Strategy *math* is pinned to a Python engine** in `methods/` by committed
   golden fixtures. If you change a formula, expect a test to fail; that is the
   design (see §1).
4. **Every source file has a header comment** saying what it is and why. The
   project layout below is the index into them.

---

## Quick start

```bash
npm install               # one-time
cp .env.example .env      # only if you want to override the default web map
npm run dev               # dev server on http://localhost:5180
```

| Script           | Purpose                                                    |
| ---------------- | ---------------------------------------------------------- |
| `npm run dev`    | Vite dev server with HMR (port **5180**, not 5173).        |
| `npm run package:iis` | **The release command.** Builds the zip CDOT hosts on IIS → `../handoff/`. See [`deployment.md`](deployment.md). |
| `npm run build`  | `tsc -b --noEmit` then `vite build` → `dist/`.             |
| `npm run build:cf` | Root-base build for the interim Cloudflare staging host. |
| `npm run preview`| Serve `dist/` locally to sanity-check the prod bundle.     |
| `npm test`       | Vitest: golden-value, DSL, combination-engine and catalog suites. |
| `npm run test:e2e` | Playwright, all engines (see [`../e2e/README.md`](../e2e/README.md)). |
| `npm run typecheck` | TypeScript check only.                                  |
| `npm run sync:catalog` | Copy the compiled strategy catalog into `src/` (runs automatically before dev/build/test). |

Port 5180 was chosen to avoid clashing with two other Vite dev servers the
maintainer was running on 5173/5174. If you change it, update both
`package.json` (`dev` script) and the `mcp__claude-in-chrome` snippets in any
test scripts.

---

## What's wired up

| Surface              | Status      | Notes                                                       |
| -------------------- | ----------- | ----------------------------------------------------------- |
| Area picker (map)    | ✅ Working  | Click TAZ, Shift/⌘-click for multi, polygon-draw, clear, search (CO-only), optional reference layers + derived legend. |
| Strategy shop        | ✅ Working  | 26 strategies across 7 category buckets, search + category/tag sidebar filter, category glyphs. |
| Strategy detail      | ✅ Working  | Live impact preview, sliders/numbers/selects, Project-context panel with before/after values from selected TAZs, methodology accordion. |
| Cart / Results       | ✅ Working  | Combined %VMT, per-strategy + per-category rollup, CAPCOA combination + subsector caps + supersessions, GHG estimate. |
| Banner ("just added")| ✅ Working  | Auto-dismisses after 7 s, "View results" CTA.               |
| Header → home (with confirm) | ✅ Working | `ConfirmModal` (native `<dialog>`, not `window.confirm`) if there's unsaved work, plus a browser `beforeunload` guard. |
| PDF export           | ✅ Working  | `ReportView` (`#/report`) + the browser's print engine; vector text, not a rasterized screenshot. Project-area map composited onto a 2D canvas by `data/reportMap.ts`. |
| CSV export           | ✅ Working  | `data/exportCsv.ts` — project summary + per-strategy rows with configured inputs. |
| Small-screen advisory| ✅ Working  | `SmallScreenNotice` on phone widths; the app works, but it was built for desktop. |
| Accessibility audit  | 🟡 Remediated | Mobikasa WCAG 2.2 AA audit (2026-11-06) remediated on `accessibility-remediation`; basemap label contrast (#5–6) kept as a CDOT-approved exception (Light Gray Canvas, matching CDOT's maps); re-test + VPAT pending. See `docs/accessibility_remediation.md`. |

**26 strategies are live**, and 4 more sit in the catalog marked `planned` (they
are filtered out of the UI by `catalog.ts`, which keeps only
`status: "implemented"`). Counts are derived from the catalog, not hardcoded, so
this table is the only place they can go stale:

```bash
node -e "const c=require('./src/strategies/catalog.json');
  const s=c.strategies; console.log(s.length, 'total');
  console.log(s.filter(x=>x.status==='implemented').length, 'live')"
```

Which strategies exist, and their content, is owned by `strategy-catalog/` — one
YAML per strategy. Adding one is a content task plus (only if its math is not
expressible as a `compute:` block) a calc function. See the three calculation
paths in §1 below.

---

## Architecture decisions worth keeping

### 1. Three calculation paths, one dispatcher, every path pinned to Python

`src/strategies/` has zero React or ArcGIS dependencies — it is plain TypeScript
over a `TazInputs` row, returning a canonical `StrategyResult`, so it runs and
tests in a bare Node environment. **`compute.ts` is the entry point** (`computeResults`)
and dispatches each basket entry down one of three paths. Knowing which path a
strategy is on tells you where to edit it:

| Path | Math lives in | TS runner | Pinned by |
|---|---|---|---|
| **Closed-form** (most strategies) | the `compute:` block in `strategy-catalog/strategies/<id>.yaml` | `computeDsl.ts` — an evaluator, not a port | `computeDsl.test.ts` vs `compute_golden.json` |
| **Complex per-TAZ** (select switches the formula, select→constant lookups, dynamic TAZ columns) | a hand-written function in `strategies.ts`, twin of `methods/strategy_calculations.py` | `strategies.ts` | `strategies.test.ts` vs `golden.json` |
| **Cross-TAZ / aggregate** (the denominator spans the whole selection) | `parkAndRide.ts`, `aggregates.ts` (lane-mile addition) | dispatched via `aggregates.ts` | `parkAndRide.test.ts` vs `pnr_golden.json`, `laneMiles.test.ts` |

**Prefer the first path.** A `compute:` block is evaluated by two evaluators kept
behaviourally identical (`methods/strategy_compute.py` and `computeDsl.ts`), so
the math exists once and is never hand-translated. Only reach for a TS port when
the DSL genuinely can't express it — and then a golden fixture is mandatory,
because you now have two copies of the same formula.

On top of the per-strategy results, `compute.ts` applies the CAPCOA 2021
combination rules via `combineEngine.ts`: multiplicative dampening within a
purpose pool, place-type cap tiers, subsector caps, and hard supersessions (a
comprehensive commute program supersedes the individual commute measures). The
spec is `tdm_strategy_combination_spec.md`; the tests are
`combineEngine.test.ts` (arithmetic) and `compute.{combination,supersession}.test.ts`
(wiring).

#### Regenerating golden fixtures

| Fixture | Generator | Needs the private data repo? |
|---|---|---|
| `compute_golden.json` | `methods/generate_compute_golden.py` | Yes — real TAZ rows |
| `pnr_golden.json` | `methods/generate_pnr_golden.py` | Yes |
| `golden.json` | `generate_golden_fixtures.py`, **which lives in the private data repo** | Yes |

All three are committed, so the app builds and its tests pass on a bare checkout
of this repo — you only need the data repo to *re-baseline* them. Tests that must
stay runnable without it (`laneMiles.test.ts`,
`micromobilityFleetMix.test.ts`) assert behaviour independent of the TAZ dataset
instead; follow that pattern for new invariants.

### 2. Mode share: ACS where present, area-type defaults otherwise

The TS port mirrors Python's `add_imputed_mode_shares(source="auto")` 1:1
via `util.ts` → `imputedModeShare(taz)`: ACS B08301 columns when the
record is populated, `MODE_SHARE_BY_AREA_TYPE` (constants.ts) when the
Census record is suppressed (small / low-population block groups). Every
TAZ produces a computed result — no UI gating, no "requires ACS" badges.
(Python's stricter `source="acs"` mode labels those TAZs `no_acs_coverage`
rather than substituting; the app does not use that mode.)

Rationale: ACS-suppressed TAZs are typically small, rural, and contribute
little to aggregate VMT. The area-type approximation is acceptable
relative to the noise floor of the strategy estimates. Golden-value tests
in `strategies.test.ts` exercise both ACS-present and ACS-suppressed TAZs
and verify the JS port matches Python within 1e-6 / 0.5 mi/day.

### 3. Persistent map across views (no auto-fit, just preservation)

The `MapCanvas` is mounted **once** at the top of `App.tsx` inside a wrapper
that toggles `display: block | none` based on the current view. ArcGIS view,
basemap, pan/zoom, and the selection graphics layer all survive a trip into
Shop / Detail / Cart and back. The map deliberately does **not** auto-fit to
the selection — neither on click nor on view return. The user's last view
extent is the source of truth, and the persistent mount means clicking a
TAZ in the area picker never causes a pan/zoom jump.

### 4. Selection rendering uses a dedicated GraphicsLayer

We initially used `FeatureLayer.featureEffect` (saturate + dim non-selected).
The TAZ layer's base symbology is so faint that the dimmed/highlight
contrast was invisible against the basemap — users saw "selected 26 TAZs"
in the sidebar but only one highlighted on the map.

Fix: keep `featureEffect` off and draw selection geometries explicitly into a
sibling `GraphicsLayer` (`selectionLayerRef`) with a vivid blue fill +
1.5-px outline. Updated reactively whenever `selectedTazIds` changes; layer
sits above the feature layer in z-order. Always-visible, no zoom-dependent
issues.

### 5. Polygon-vertex draw, not rectangle drag

ArcGIS's `SketchViewModel.create("rectangle", { mode: "freehand" })` (drag-
to-draw) fought the default map-pan handler. Switching to
`.create("polygon", { mode: "click" })` was both more robust (no
pan-conflict) and produced a more capable UX — users click each vertex and
double-click to close, so they can grab irregular regions, not just axis-
aligned boxes.

### 6. Esri Search biased and filtered to Colorado

The default World Geocoder source is biased to Colorado via
`searchExtent` (CO bounding box) + `countryCode: "USA"` applied to every
source after Search init. That's a soft bias — to make it strict, the
component also filters `suggest-complete` and `search-complete` events
client-side, dropping any result whose display text doesn't match
`/,\s*(CO|Colorado)\b/`. Trade-off: very small CO towns sharing names with
larger out-of-state cities may not surface from a single-word query
(user can add ", CO" to disambiguate). Anonymous public geocoder is used —
no API key needed for basic nav-and-pan usage.

### 7. Dirty-state navigation guards

App.tsx tracks `isDirty = selection > 0 || basket > 0 || workingValues.size > 0`.
Clicking the header logo/title or the "Calculator" nav link runs
`handleHomeNav()` which calls `window.confirm()` when dirty before resetting
state. A `beforeunload` listener attaches when dirty so the browser's native
prompt fires on tab close / refresh / back-button.

---

## Data sources

The items are owned by `reichert_cdot` on `cdot.maps.arcgis.com`, shared
**public** and delete-protected, so the app reads them anonymously.

| Item | ID | Purpose |
| ---- | -- | ------- |
| TAZ feature layer | `c5923ca9509043e5b5b85d9e7a507b1b` | Enriched per-TAZ table (36 attributes × 8,045 polygons) — queried for attributes and selection |
| TAZ vector tiles | `df319a5f8a9f48669fd7786204442600` | What the map draws; far faster than rendering the polygons client-side |

There is **no web map**. The app loads the feature layer directly and takes its
basemap, extent and symbology from `config/mapStyle.json`. A web map item existed
before the vector-tile migration; it was deleted from AGOL on 2026-07-30 and
nothing references it.

Configurable via `.env`, defaults in `src/data/agol.ts`:

```env
VITE_PORTAL_URL=https://cdot.maps.arcgis.com
VITE_TAZ_LAYER_URL=...                # used by data/queryTaz.ts
VITE_VTL_ITEM_ID=...                  # used by components/MapView.tsx
```

The enriched layer is produced by `publish_enriched_taz.py` **in the private data
repository** — not here. It runs `prepare_taz()`, writes the joined table to
GeoJSON, and publishes it to AGOL. GeoJSON specifically (not the SDK's shapefile
path) because shapefile field names are capped at 10 characters, which would
mangle the long descriptive columns (`length_weighted_auto_op_cost_pk`,
`acs_drove_alone_share`, …).

That script reads the `TAZ_FIELDS` array out of `src/data/queryTaz.ts` and
publishes exactly those attributes, so **the hosted layer cannot drift from what
the app queries**. Point it at a checkout of this repo with
`export TDM_APP_DIR=/path/to/cdot-tdm-calculator`. Consequence for app work:
adding a field to `TAZ_FIELDS` needs a republish from the data repo before the
app can read it.

Republishing creates new items each time (idempotent on title); delete the old
ones in AGOL first or edit the title constant. Nothing about the layer changes
when the app's own hosting moves.

---

## Project layout

Every file below carries a header comment explaining what it is and why it is
that way — read the header before the code. This map is the index.

```
index.html                Favicons + #root mount.
package.json              Scripts + dependency pins.
vite.config.ts            React plugin + Vitest config. Holds no `base`: that is
                          passed per host on the build command line.
playwright.config.ts      E2E engines/projects; starts the dev server itself.
wrangler.jsonc            Interim Cloudflare staging only; not used for IIS.
tsconfig.json             TS strict mode + bundler resolution.
public/                   Served verbatim: favicons, cdot_logo.png, category
                          icons, overview video + captions, user guide PDF,
                          THIRD-PARTY-LICENSES.txt (generated).
deploy/iis/               web.config + README.txt that ship inside the release zip.
scripts/                  package-iis.mjs (the release), sync-catalog.mjs,
                          generate-third-party-licenses.mjs.
src/
├── main.tsx              ReactDOM root; stylesheet order; build stamp.
├── App.tsx               Shell: HashRouter routes, all cross-route state,
│                         persistent map mount, dirty-state guards.
├── components/
│   ├── MapView.tsx       `MapCanvas`: ArcGIS view, TAZ selection, Search, Sketch.
│   ├── MapLoading.tsx    Branded map loading overlay (dependency-free).
│   ├── ReferenceLayers.tsx  Optional context-layer picker for the map.
│   ├── ReferenceLegend.tsx  Legend derived from each layer's own renderer.
│   ├── ShopBody.tsx      Strategy picker: category/tag sidebar + grid.
│   ├── DetailView.tsx    Configure a strategy: inputs, live impact, context,
│   │                     methodology accordion.
│   ├── CartView.tsx      Results: contributions, caps, GHG, export buttons.
│   ├── ReportView.tsx    Printable PDF report (#/report) + window.print().
│   ├── MethodologyView.tsx  Methodology page, rendered from the TS constants.
│   ├── DataSourcesView.tsx  Data-provenance page.
│   ├── HelpModal.tsx     Help modal: overview video, transcript, user guide.
│   ├── ConfirmModal.tsx  Native <dialog> confirm, replaces window.confirm.
│   ├── SmallScreenNotice.tsx  Phone-width advisory.
│   ├── CategoryIcon.tsx  Category glyphs, masked from public/icons/.
│   ├── Markdown.tsx      Dependency-free renderer for catalog prose.
│   └── Footer.tsx        App-wide footer.
├── config/
│   ├── mapStyle.json     Basemap, initial view, symbology — edit here to restyle.
│   └── mapStyle.ts       Typed loader for the above.
├── data/
│   ├── agol.ts           The AGOL item ids / layer URLs, env-overridable.
│   ├── queryTaz.ts       Fetches TAZ attributes. `TAZ_FIELDS` is the contract
│   │                     the private publish script reads.
│   ├── referenceLayers.ts  Which optional context layers exist, and probing.
│   ├── reportMap.ts      Static project-area map for the report (2D canvas).
│   └── exportCsv.ts      CSV export.
├── hooks/
│   └── useIsNarrowViewport.ts  Shared matchMedia subscription.
├── strategies/           Pure TS, no React/ArcGIS. See §1 for the three paths.
│   ├── compute.ts        computeResults: the dispatcher + aggregation.
│   ├── computeDsl.ts     Evaluator for the YAML `compute:` DSL.
│   ├── strategies.ts     Hand-ported complex per-TAZ functions.
│   ├── parkAndRide.ts    Cross-TAZ Park-and-Ride port.
│   ├── aggregates.ts     Cross-TAZ dispatch + lane-mile addition.
│   ├── combineEngine.ts  CAPCOA combination, cap tiers, place types.
│   ├── catalog.ts        Adapts the compiled catalog onto StrategyMeta.
│   ├── catalog.json      Synced from strategy-catalog/ (generated).
│   ├── registry.ts       Shared UI types + derived CATEGORIES/STRATEGIES.
│   ├── context.ts        "Project context" fact rows per strategy.
│   ├── defaults.ts       TAZ-derived input defaults.
│   ├── constants.ts      Elasticities + behavioural defaults (canonical copy).
│   ├── ghg.ts            GHG factor + cars-off-road conversion.
│   ├── types.ts          TazInputs, StrategyResult, TripPurpose.
│   ├── util.ts           VMT bases, imputed inputs, buildResult, formatters.
│   ├── *.test.ts         Golden + invariant suites (see §1).
│   └── __fixtures__/     Committed golden fixtures.
└── styles/               colors_and_type.css (Calcite tokens) → brand.css →
                          app.css → shop.css/report.css → mobile.css → print.css.
                          Import order in main.tsx is load-bearing.
```

---

## Known issues / follow-ups

- **`geoid` BigInt warning.** The TAZ layer's `geoid` column is a 12-digit
  block-group FIPS published as a numeric (max ≈ 1e12, well within
  `Number.MAX_SAFE_INTEGER ≈ 9e15`). Esri's SDK emits an informational
  warning on every load. Re-publishing with `geoid` cast to string before
  the GeoJSON write would silence it.
- **"Failed to load web map" first-load warning.** The SDK occasionally
  logs this even though the WebMap subsequently loads fine. The
  `MapCanvas` effect's poll-and-retry loop recovers without user action.
  Source unclear; doesn't block functionality.
- **AGOL sharing scope.** Both items are shared `public`, which is what lets the
  app read them with no sign-in. They must stay public for the IIS deployment to
  work; if CDOT ever wants them private, the calculator would need an auth
  surface it does not currently have. Switching scopes is a publish-script
  argument, but it is not a no-op for the app.
- **Stale compiled `.js` shadowing `.tsx`.** Earlier builds with
  `tsc -b` (without `--noEmit`) wrote sibling `.js` files into `src/`
  that vite then served instead of the live `.tsx` source. The build
  script now uses `tsc -b --noEmit`. If you ever see HMR stop reflecting
  edits, check for and delete any `src/**/*.js`.
- **Accessibility.** Mobikasa's WCAG 2.2 AA audit (2026-11-06) is remediated;
  re-test + VPAT are still required pre-release (AC-04). Patterns to keep:
  short viewports (200%/400% zoom) switch to a document-scroll layout
  (`mobile.css`, "Document-scroll mode"); the strategy outlet is `inert`
  behind the map; info cues use `<InfoTip>` (hoverable, Esc-dismissable);
  the Esri Search source menu is hidden and the search is pinned to "All".
  The basemap is Esri Light Gray Canvas to match CDOT's own maps; its label
  contrast (#5–6) is a CDOT-approved exception. Response log:
  `docs/accessibility_remediation.md`.

---

## Useful one-liners

```bash
npm run typecheck            # fastest pre-commit check
npm test                     # unit + golden suites (fast, no network)
npm run test:e2e -- smoke    # is the harness healthy? needs network for AGOL
npm run package:iis          # build the release zip for CDOT  (see deployment.md)
cd strategy-catalog && python build.py   # recompile after editing a strategy YAML

# Which strategies are live, from the catalog rather than from memory
node -e "const s=require('./src/strategies/catalog.json').strategies;
  console.log(s.filter(x=>x.status==='implemented').map(x=>x.id).join('\n'))"
```

Regenerating `golden.json` and republishing the AGOL layer both need the private
data repository; those commands live there, not here.
