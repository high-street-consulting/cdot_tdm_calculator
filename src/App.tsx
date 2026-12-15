// Top-level app shell.
//
// Routing: HashRouter so each view has a deep-linkable URL (#/area,
// #/strategies, #/strategies/:id, #/cart, #/report, #/methodology, #/data).
// Hash routing is a hosting decision, not a preference: the part after "#"
// never reaches the server, so no host needs rewrite rules — which is what lets
// the app drop onto CDOT's IIS as a plain file copy, with no URL Rewrite module
// and no deep-link 404s. Don't switch to BrowserRouter without reading
// docs/deployment.md first.
//
// Layout: a single <Layout> component owns all cross-route state: the
// selected TAZ ids, fetched TazInputs, the basket, the working-values
// draft, and the AGOL FeatureLayer ref. The MapView is mounted once at
// the Layout level and kept in the DOM with display:none on non-area
// routes so that pan/zoom is preserved when the user comes back. Route
// content is rendered via <Outlet> using `useOutletContext()` for the
// shared state, so adding a new route just means adding a `<Route>`.

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  HashRouter,
  Link,
  Navigate,
  NavLink,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from "react-router-dom";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer";

import type { SelectionMode } from "./components/MapView";
import { ShopBody } from "./components/ShopBody";
import { SmallScreenNotice } from "./components/SmallScreenNotice";
import { CartView } from "./components/CartView";
import { ReportView } from "./components/ReportView";
import { DetailView } from "./components/DetailView";
import { MethodologyView } from "./components/MethodologyView";
import { DataSourcesView } from "./components/DataSourcesView";
import { Footer } from "./components/Footer";
import { ConfirmModal } from "./components/ConfirmModal";
import { HelpModal } from "./components/HelpModal";
import { MapLoading } from "./components/MapLoading";
import { computeResults, type AggregatedResults, type BasketEntry } from "./strategies/compute";
import { seedDefaults, isDefaultValue } from "./strategies/defaults";
import type { TazInputs } from "./strategies/types";
import { type StrategyKey } from "./strategies/strategies";
import { isKnownStrategy } from "./strategies/registry";
import { getStrategyContext } from "./strategies/context";

// Code-split the ArcGIS map: it's by far the heaviest dependency, so keep it
// (and the data layer it queries) out of the entry bundle. The app shell +
// landing copy paint immediately; the SDK loads in parallel and the map fills
// in. queryTaz is dynamically imported in the selection effect for the same
// reason (it pulls in @arcgis/core's FeatureLayer).
const MapCanvas = lazy(() =>
  import("./components/MapView").then((m) => ({ default: m.MapCanvas })),
);

// Default/fallback maximum number of TAZs that can be in a selection at once.
// The attribute fetch chunks at 200 ids/query and the report map chunks its
// draws, so a few hundred zones is comfortably handled; we cap here so a "Draw
// area" over a large region can't silently balloon the selection.
//
// The real reason for the cap: a "Draw area" over a big region issues ONE
// spatial query to the TAZ FeatureLayer, and AGOL silently truncates the
// returned features at the layer's `maxRecordCount` (observed to be 2000).
// Capping the selection at that limit keeps the "no silent truncation"
// guarantee aligned with the service's actual behavior. We read the live
// maxRecordCount off the layer once it loads (see the effect below) and fall
// back to this value if it isn't reported.
const DEFAULT_MAX_SELECTED_TAZS = 2000;

// ─── Route → "view" mapping ─────────────────────────────────────────
// Used to drive the header active state, basket-bar crumb step, and
// whether the persistent map is visible.
export type AppView =
  | "area"
  | "shop"
  | "detail"
  | "cart"
  | "report"
  | "methodology"
  | "datasources";

function viewFromPath(pathname: string): AppView {
  if (pathname.startsWith("/strategies/")) return "detail";
  if (pathname === "/strategies") return "shop";
  if (pathname === "/cart") return "cart";
  if (pathname === "/report") return "report";
  if (pathname === "/methodology") return "methodology";
  if (pathname === "/data") return "datasources";
  // "/" (the landing), "/strategies", and anything else are the strategy list.
  // Note: "area" is NOT a route — it's derived from the map-overlay state below.
  return "shop";
}

// ─── Shared layout context ───────────────────────────────────────────
// Everything route components need access to. Provided once at the
// Layout level and consumed via useOutletContext().
interface LayoutContext {
  selectedTazIds: Set<string>;
  tazInputs: TazInputs[];
  loadingInputs: boolean;
  basket: BasketEntry[];
  workingValues: Record<string, number | string>;
  setWorkingValues: (
    update: (prev: Record<string, number | string>) => Record<string, number | string>,
  ) => void;
  /** Draft of the per-input "source / justification" notes for the strategy
      currently being edited (CMT-01); committed onto the basket entry. */
  workingNotes: Record<string, string>;
  setWorkingNotes: (
    update: (prev: Record<string, string>) => Record<string, string>,
  ) => void;
  /** Draft of the per-strategy "Project context" overrides (keyed by the
      ContextRow.overrideKey, e.g. transit_mode_share / avo / parking_price),
      in the variable's NATIVE units. Committed onto the basket entry as
      `contextOverrides`. Only feeds the calc for DSL-computed strategies. */
  workingContextOverrides: Record<string, number>;
  setWorkingContextOverrides: (
    update: (prev: Record<string, number>) => Record<string, number>,
  ) => void;
  /** Draft of the free-text "why" narrative for each context override, keyed by
      the same overrideKey. Committed onto the basket entry as `contextNotes`. */
  workingContextNotes: Record<string, string>;
  setWorkingContextNotes: (
    update: (prev: Record<string, string>) => Record<string, string>,
  ) => void;
  /** Snapshot of the system-default seed for the strategy currently being
      edited; the draft is compared against this to flag modified inputs. */
  seededDefaults: Record<string, number | string>;
  /** PROJECT-LEVEL baseline VMT override (a single project-wide value, distinct
      from the per-strategy contextOverrides). When set to a positive finite
      number it replaces the derived sum of TAZ daily_vmt, uniformly scaling all
      results (see computeResults). Null = use the derived baseline. Persists
      across navigation; cleared on reset. The editor UI is a later pass. */
  baselineVmtOverride: number | null;
  setBaselineVmtOverride: (v: number | null) => void;
  /** Free-text "why" narrative documenting the baseline VMT override for a
      PD 1601 application. Project-global; cleared on reset. */
  baselineVmtNote: string;
  setBaselineVmtNote: (v: string) => void;
  results: AggregatedResults;
  justAdded: StrategyKey | null;
  setJustAdded: (k: StrategyKey | null) => void;
  openDetail: (id: StrategyKey) => void;
  /** Open the map overlay (used by "pick a project area" affordances). */
  showMap: () => void;
  commitBasket: (id: StrategyKey, vals: Record<string, number | string>) => void;
  removeFromBasket: (id: StrategyKey) => void;
  /** Open the confirm-reset modal (CMT-03/15: "Start over" on the results page). */
  requestReset: () => void;
}

function useLayout(): LayoutContext {
  return useOutletContext<LayoutContext>();
}

// ─── App entry ───────────────────────────────────────────────────────
export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<Layout />}>
          {/* "/" is the canonical landing (clean URL, no redirect). */}
          <Route index element={<ShopRoute />} />
          {/* "/strategies" kept as an alias for old links / bookmarks. */}
          <Route path="/strategies" element={<ShopRoute />} />
          <Route path="/strategies/:id" element={<DetailRoute />} />
          <Route path="/cart" element={<CartRoute />} />
          <Route path="/report" element={<ReportRoute />} />
          <Route path="/methodology" element={<MethodologyView />} />
          <Route path="/data" element={<DataSourcesView />} />
          {/* The map is a toggled overlay, not a route; old /area links and any
              unknown path land on the clean root. */}
          <Route path="/area" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}

// ─── Layout ───────────────────────────────────────────────────────────
// Owns all shared state. Renders the chrome (header, basket-bar, footer)
// and the persistent map. The active route's content goes through
// <Outlet> below the map-host.
function Layout() {
  const location = useLocation();
  const navigate = useNavigate();
  // The map is a visibility-toggled overlay layered over the strategy flow —
  // NOT a route — so toggling it never unmounts the strategy list/detail
  // underneath (scroll + working state survive). `mapOpen` drives the overlay
  // and the "area" step presentation.
  const [mapOpen, setMapOpen] = useState(true);
  const routeView = viewFromPath(location.pathname);
  const view: AppView = mapOpen ? "area" : routeView;
  // Full doc pages (Methodology / Data / Report) are never behind the map.
  useEffect(() => {
    if (
      routeView === "methodology" ||
      routeView === "datasources" ||
      routeView === "report"
    ) {
      setMapOpen(false);
    }
  }, [routeView]);

  // Per-view document title (2.4.2): a single-page app must update the title as
  // the view changes so each screen is distinguishable in history, tabs, and to
  // screen-reader users on navigation. Uses the effective `view` (so an open map
  // overlay reads as "Area selection").
  useEffect(() => {
    const VIEW_TITLES: Record<AppView, string> = {
      area: "Area selection",
      shop: "Select strategies",
      detail: "Strategy details",
      cart: "Results",
      report: "Report",
      methodology: "Methodology",
      datasources: "Data sources",
    };
    document.title = `${VIEW_TITLES[view]} · CDOT TDM Calculator`;
  }, [view]);

  // On a short viewport (e.g. 200% / 400% browser zoom) the shell releases its
  // one-screen lock and the document scrolls instead (see "Document-scroll
  // mode" in mobile.css, WCAG 1.4.4 / 1.4.10). Each view then shares the
  // window's scroll position, so start every view at the top. A no-op in the
  // normal locked layout, where the window never scrolls.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, location.pathname]);

  // While the map overlay is up, the strategy flow underneath stays mounted
  // (state + scroll survive) but must not be reachable: `inert` removes it from
  // the tab order AND the accessibility tree, so screen readers don't read the
  // hidden strategy list and its headings (1.3.1, audit #11/#19). Set through
  // the DOM because React 18 doesn't know the attribute.
  const outletRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    outletRef.current?.toggleAttribute("inert", view === "area");
  }, [view]);

  const [selectedTazIds, setSelectedTazIds] = useState<Set<string>>(new Set());
  // True when the last selection action would have pushed the selection past
  // the effective cap (maxSelectedTazs), so we capped it and dropped the
  // overflow. Surfaced as a
  // dismissible warning banner (distinct from inputsError) so the user knows
  // some zones weren't added instead of the app silently swallowing them.
  const [selectionCapped, setSelectionCapped] = useState(false);
  const [tazInputs, setTazInputs] = useState<TazInputs[]>([]);
  const [tazLayer, setTazLayer] = useState<FeatureLayer | null>(null);
  // Effective selection cap. Defaults to DEFAULT_MAX_SELECTED_TAZS and is
  // updated to the TAZ FeatureLayer's real query maxRecordCount once the layer
  // loads, so the cap self-corrects if CDOT changes the service.
  const [maxSelectedTazs, setMaxSelectedTazs] = useState(DEFAULT_MAX_SELECTED_TAZS);
  const [basket, setBasket] = useState<BasketEntry[]>([]);
  const [workingValues, setWorkingValues] = useState<Record<string, number | string>>({});
  // Draft of the per-input source/justification notes for the strategy
  // currently open in the detail view (CMT-01). Seeded empty for a fresh
  // strategy, or from the basket entry's inputNotes when editing one.
  const [workingNotes, setWorkingNotes] = useState<Record<string, string>>({});
  // Draft of the per-strategy "Project context" overrides for the strategy
  // currently open in the detail view, keyed by ContextRow.overrideKey and
  // stored in the variable's NATIVE units (the same units dslRow feeds the
  // calc). Seeded from the basket entry's contextOverrides when editing, or
  // empty for a fresh strategy; committed onto the entry in commitBasket.
  const [workingContextOverrides, setWorkingContextOverrides] = useState<
    Record<string, number>
  >({});
  // Draft of the free-text "why" narrative for each context override, keyed by
  // the same overrideKey (mirrors workingNotes for inputs).
  const [workingContextNotes, setWorkingContextNotes] = useState<
    Record<string, string>
  >({});
  // The system-default seed for the strategy currently open in the detail
  // view, captured in openDetail. DetailView compares the draft against this
  // to flag which inputs have been modified from default (UI-06).
  const [seededDefaults, setSeededDefaults] = useState<Record<string, number | string>>({});
  // PROJECT-LEVEL baseline VMT override + its "why" narrative. Project-global
  // (NOT per basket entry), so it lives in Layout state and is threaded into the
  // computeResults useMemo below. Defaults to no override; cleared on reset. The
  // editor/display UI is a later pass — this is just the state + wiring.
  const [baselineVmtOverride, setBaselineVmtOverride] = useState<number | null>(null);
  const [baselineVmtNote, setBaselineVmtNote] = useState<string>("");
  const [loadingInputs, setLoadingInputs] = useState(false);
  // True when the TAZ-attribute fetch failed after retries. Surfaced as a
  // banner so a failed load is visible instead of silently zeroing the results.
  const [inputsError, setInputsError] = useState(false);
  // Bumped by the "Retry" button to re-run the fetch.
  const [inputsReloadKey, setInputsReloadKey] = useState(0);
  const retryInputs = useCallback(() => setInputsReloadKey((k) => k + 1), []);
  const [justAdded, setJustAdded] = useState<StrategyKey | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  // Pull TAZ attributes from AGOL whenever the selection changes. The query is
  // chunked and can flake transiently, which used to leave tazInputs empty and
  // silently zero the results. Retry a few times, and on hard failure surface a
  // visible error (with a Retry) instead of a misleading 0.
  useEffect(() => {
    if (selectedTazIds.size === 0) {
      setTazInputs([]);
      setInputsError(false);
      return;
    }
    let cancelled = false;
    setLoadingInputs(true);
    setInputsError(false);
    void (async () => {
      const attempts = 3;
      for (let i = 0; i < attempts; i++) {
        try {
          const { queryTazInputs } = await import("./data/queryTaz");
          const rows = await queryTazInputs(selectedTazIds, tazLayer);
          if (cancelled) return;
          setTazInputs(rows);
          setInputsError(false);
          setLoadingInputs(false);
          return;
        } catch (e) {
          console.error(`queryTazInputs failed (attempt ${i + 1}/${attempts}):`, e);
          if (cancelled) return;
          if (i < attempts - 1) await new Promise((r) => setTimeout(r, 700 * (i + 1)));
        }
      }
      if (cancelled) return;
      // All attempts failed: clear stale rows (so results don't show a wrong
      // number for this selection) and surface the error.
      setTazInputs([]);
      setInputsError(true);
      setLoadingInputs(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedTazIds, tazLayer, inputsReloadKey]);

  const results = useMemo(
    () => computeResults(basket, tazInputs, { baselineVmtOverride }),
    [basket, tazInputs, baselineVmtOverride],
  );

  // Derive the effective selection cap from the TAZ FeatureLayer's real query
  // maxRecordCount. A "Draw area" spatial query is silently truncated by AGOL
  // at this limit, so aligning the cap to it keeps the "no silent truncation"
  // guarantee honest, and self-corrects if CDOT changes the service. capabilities
  // only populate after the layer loads, so ensure it's loaded first, then read
  // capabilities.query.maxRecordCount (falling back to sourceJSON). Keep the
  // DEFAULT_MAX_SELECTED_TAZS default if the layer doesn't report a positive
  // number.
  useEffect(() => {
    if (!tazLayer) return;
    let cancelled = false;
    void (async () => {
      try {
        if (!tazLayer.loaded) await tazLayer.load();
      } catch {
        // Load failure: keep the default cap.
        return;
      }
      if (cancelled) return;
      const fromCaps = tazLayer.capabilities?.query?.maxRecordCount;
      const fromSource = (tazLayer.sourceJSON as { maxRecordCount?: number } | undefined)
        ?.maxRecordCount;
      const max = typeof fromCaps === "number" && fromCaps > 0 ? fromCaps : fromSource;
      if (typeof max === "number" && max > 0) {
        setMaxSelectedTazs(max);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tazLayer]);

  const handleSelectionChange = useCallback(
    (ids: string[], mode: SelectionMode) => {
      // Tracks whether this action had to drop zones to stay within the cap, so
      // we can raise the warning banner outside the state updater (no side
      // effects inside setState).
      let capped = false;
      setSelectedTazIds((prev) => {
        // "replace" (plain click / clear) never grows the selection beyond what
        // was drawn/clicked, but a replace with more ids than the cap (unlikely
        // today) is still bounded for safety.
        if (mode === "replace") {
          if (ids.length === 1 && prev.size === 1 && prev.has(ids[0])) {
            return new Set();
          }
          if (ids.length > maxSelectedTazs) {
            capped = true;
            return new Set(ids.slice(0, maxSelectedTazs));
          }
          return new Set(ids);
        }
        // "add" (draw area / shift-drag) and "toggle" (shift-click) both grow
        // the selection: stop adding once we reach the cap and flag the drop.
        const next = new Set(prev);
        for (const id of ids) {
          if (mode === "toggle" && next.has(id)) {
            next.delete(id);
            continue;
          }
          if (next.has(id)) continue;
          if (next.size >= maxSelectedTazs) {
            capped = true;
            continue;
          }
          next.add(id);
        }
        return next;
      });
      // Only surface the banner when we actually dropped zones. Once the user
      // frees up room (removes zones) and a later action fits, this stays false.
      if (capped) setSelectionCapped(true);
    },
    [maxSelectedTazs],
  );

  // A "Draw area" query truncated server-side at the layer's maxRecordCount: the
  // drawn area covered more zones than the service returns at once, and the
  // dropped ids never reach handleSelectionChange's count check, so raise the
  // same warning banner directly from this signal.
  const handleSelectionTruncated = useCallback(() => {
    setSelectionCapped(true);
  }, []);

  // Auto-clear the "selection capped" banner once the selection is comfortably
  // back below the cap (e.g. the user removed zones), and always after ~6s so a
  // stale notice doesn't linger. The banner is also manually dismissible.
  useEffect(() => {
    if (!selectionCapped) return;
    if (selectedTazIds.size < maxSelectedTazs) {
      setSelectionCapped(false);
      return;
    }
    const t = setTimeout(() => setSelectionCapped(false), 6000);
    return () => clearTimeout(t);
  }, [selectionCapped, selectedTazIds, maxSelectedTazs]);

  // Opening the detail view: seed the working-values draft from either
  // the basket entry (if already configured) or the system-default seed
  // (static catalog defaults + TAZ-derived overrides). Either way capture the
  // seed snapshot in `seededDefaults` so DetailView can flag modified inputs;
  // for an existing entry we reuse the snapshot taken when it was first
  // configured (recomputing as a fallback for entries that predate the
  // snapshot). Then navigate to /strategies/:id.
  const openDetail = useCallback(
    (id: StrategyKey) => {
      const existing = basket.find((b) => b.id === id);
      if (existing) {
        setWorkingValues({ ...existing.values });
        setWorkingNotes({ ...(existing.inputNotes ?? {}) });
        setWorkingContextOverrides({ ...(existing.contextOverrides ?? {}) });
        setWorkingContextNotes({ ...(existing.contextNotes ?? {}) });
        setSeededDefaults(existing.seededDefaults ?? seedDefaults(id, tazInputs));
      } else {
        const seed = seedDefaults(id, tazInputs);
        setWorkingValues({ ...seed });
        setWorkingNotes({});
        setWorkingContextOverrides({});
        setWorkingContextNotes({});
        setSeededDefaults(seed);
      }
      navigate(`/strategies/${id}`);
    },
    [basket, tazInputs, navigate],
  );

  // Commit the working-values draft to the basket and bounce back to
  // the strategies list with the just-added banner. Persist the seed snapshot
  // alongside the values so the "modified from default" provenance survives the
  // round trip and is available to the cart/report/CSV exports.
  const commitBasket = useCallback(
    (id: StrategyKey, vals: Record<string, number | string>) => {
      // Keep only non-empty notes, and only for inputs that actually differ
      // from the seed: a justification only makes sense for a modified value
      // (CMT-01). Drop the field entirely when there's nothing to record.
      const notes: Record<string, string> = {};
      for (const [key, note] of Object.entries(workingNotes)) {
        const text = note.trim();
        if (text && !isDefaultValue(vals[key], seededDefaults[key])) {
          notes[key] = text;
        }
      }

      // Per-strategy "Project context" overrides. Persist any override that
      // differs from the row's data-derived baseline (rawValue), for BOTH
      // DSL-computed and hand-written (registry) strategies — their calc paths
      // both honor contextOverrides (see computeStrategyRows), and registry
      // strategies such as Transit Service Frequency Increase DO render the
      // override affordance. Drop no-op overrides so an untouched value doesn't
      // read as user-supplied. Keep a note only when it annotates a surviving
      // override and has non-empty text.
      const contextOverrides: Record<string, number> = {};
      const contextNotes: Record<string, string> = {};
      {
        // Baseline (rawValue) per overrideKey, from the un-overridden rows.
        const baselines: Record<string, number> = {};
        for (const row of getStrategyContext(id, tazInputs, vals)) {
          if (row.overrideKey && typeof row.rawValue === "number") {
            baselines[row.overrideKey] = row.rawValue;
          }
        }
        for (const [key, ov] of Object.entries(workingContextOverrides)) {
          if (typeof ov !== "number" || !Number.isFinite(ov)) continue;
          const base = baselines[key];
          // Tolerant compare so a re-entered value equal to the baseline (or
          // float drift from display↔native scaling) isn't stored as a change.
          if (typeof base === "number" && Math.abs(ov - base) < 1e-9) continue;
          contextOverrides[key] = ov;
        }
        for (const [key, note] of Object.entries(workingContextNotes)) {
          const text = note.trim();
          if (text && contextOverrides[key] !== undefined) {
            contextNotes[key] = text;
          }
        }
      }

      setBasket((prev) => {
        const idx = prev.findIndex((b) => b.id === id);
        const entry: BasketEntry = {
          id,
          values: { ...vals },
          seededDefaults: { ...seededDefaults },
          ...(Object.keys(notes).length > 0 ? { inputNotes: notes } : {}),
          ...(Object.keys(contextOverrides).length > 0
            ? { contextOverrides }
            : {}),
          ...(Object.keys(contextNotes).length > 0 ? { contextNotes } : {}),
        };
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = entry;
          return next;
        }
        return [...prev, entry];
      });
      setJustAdded(id);
      navigate("/");
    },
    [
      navigate,
      seededDefaults,
      workingNotes,
      workingContextOverrides,
      workingContextNotes,
      tazInputs,
    ],
  );

  const removeFromBasket = useCallback((id: StrategyKey) => {
    setBasket((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const isDirty =
    selectedTazIds.size > 0 ||
    basket.length > 0 ||
    Object.keys(workingValues).length > 0;

  function resetAll() {
    setSelectedTazIds(new Set());
    setTazInputs([]);
    setBasket([]);
    setWorkingValues({});
    setWorkingNotes({});
    setWorkingContextOverrides({});
    setWorkingContextNotes({});
    setBaselineVmtOverride(null);
    setBaselineVmtNote("");
    setJustAdded(null);
    navigate("/");
    setMapOpen(true);
  }

  // Open the confirm-reset modal: the discoverable "Start over" affordance on
  // the results page routes through the same modal as the header logo (CMT-03/15).
  const requestReset = useCallback(() => setConfirmResetOpen(true), []);

  // Open the map overlay. If we're on a full doc page, return to the calculator
  // first so closing the map reveals strategy content, not the doc page.
  const openMap = useCallback(() => {
    if (
      routeView === "methodology" ||
      routeView === "datasources" ||
      routeView === "report"
    ) {
      navigate("/");
    }
    setMapOpen(true);
  }, [routeView, navigate]);
  const closeMap = useCallback(() => setMapOpen(false), []);

  function handleHomeNav() {
    if (!isDirty && mapOpen) return;
    if (isDirty) {
      setConfirmResetOpen(true);
      return;
    }
    resetAll();
  }

  const ctx: LayoutContext = {
    selectedTazIds,
    tazInputs,
    loadingInputs,
    basket,
    workingValues,
    setWorkingValues,
    workingNotes,
    setWorkingNotes,
    workingContextOverrides,
    setWorkingContextOverrides,
    workingContextNotes,
    setWorkingContextNotes,
    seededDefaults,
    baselineVmtOverride,
    setBaselineVmtOverride,
    baselineVmtNote,
    setBaselineVmtNote,
    results,
    justAdded,
    setJustAdded,
    openDetail,
    showMap: openMap,
    commitBasket,
    removeFromBasket,
    requestReset,
  };

  return (
    <div className="shop-app">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <Header onHomeNav={handleHomeNav} view={view} onCalculator={openMap} />
      {/* Status message (4.1.3): the results totals recompute as the user
          selects zones, adds strategies, and edits inputs. The visible metrics
          strip is not a live region, so announce a concise summary politely for
          screen-reader users when the results change. */}
      <div className="sr-only" role="status" aria-live="polite">
        {basket.length > 0
          ? `Package ${
              results.total_pct_vmt_reduction >= 0 ? "reduces" : "increases"
            } VMT by ${Math.abs(results.total_pct_vmt_reduction * 100).toFixed(
              2,
            )} percent, about ${Math.abs(
              (results.total_daily_vmt_reduction * 365) / 1e6,
            ).toFixed(2)} million miles per year, across ${
              selectedTazIds.size
            } zone${selectedTazIds.size === 1 ? "" : "s"}.`
          : ""}
      </div>
      <BasketBar
        view={view}
        openMap={openMap}
        closeMap={closeMap}
        tazCount={selectedTazIds.size}
        basketCount={basket.length}
        totalPct={results.total_pct_vmt_reduction * 100}
        annualVMT={results.total_daily_vmt_reduction * 365}
        baselineVmt={results.baseline_vmt}
        baselineOverridden={baselineVmtOverride != null}
        canReset={selectedTazIds.size > 0 || basket.length > 0}
        onReset={requestReset}
      />

      {/* Banner slot (grid row 3). Always rendered, even when empty: the footer
          is pinned to a numbered row, so a conditional banner appearing as a
          direct child of .shop-app shifted <main> down on top of it. */}
      <div className="app-banners">
      <SmallScreenNotice />

      {inputsError && selectedTazIds.size > 0 && (
        <div className="inputs-error-banner" role="alert">
          <span>
            ⚠ Couldn't load area data for the selected TAZ
            {selectedTazIds.size === 1 ? "" : "s"}. Baseline VMT and results may be
            incomplete.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-neutral"
            onClick={retryInputs}
            disabled={loadingInputs}
          >
            {loadingInputs ? "Retrying…" : "Retry"}
          </button>
        </div>
      )}

      {selectionCapped && (
        <div className="selection-cap-banner" role="status">
          <span>
            ⚠ You can select up to {maxSelectedTazs} zones. Some zones weren't
            added. Draw a smaller area, or remove zones to change your selection.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-neutral"
            onClick={() => setSelectionCapped(false)}
            aria-label="Dismiss"
          >
            Dismiss
          </button>
        </div>
      )}
      </div>

      <main
        id="main-content"
        className="shop-main-region"
        data-view={view}
        tabIndex={-1}
      >
        {/* Strategy flow content — ALWAYS mounted. The map overlay below layers
            on top of it, so toggling the map never unmounts the list/detail:
            scroll position and working state survive. Made `inert` while the
            map is open (effect above). */}
        <div className="route-outlet" ref={outletRef}>
          <Outlet context={ctx} />
        </div>

        {/* Map overlay: the area panel + the persistent map. Shown on top when
            the map is open (data-view="area"). The map stays in the DOM when
            hidden so pan/zoom and the selection layer survive. */}
        <div className="map-overlay">
          <AreaPanel
            selectedCount={selectedTazIds.size}
            selectedIds={selectedTazIds}
            onRemoveZone={(id) => handleSelectionChange([id], "toggle")}
            baselineVmt={results.baseline_vmt}
            derivedBaseline={tazInputs.reduce(
              (acc, t) => acc + (Number.isFinite(t.daily_vmt) ? t.daily_vmt : 0),
              0,
            )}
            override={baselineVmtOverride}
            setOverride={setBaselineVmtOverride}
            note={baselineVmtNote}
            setNote={setBaselineVmtNote}
            onSelectStrategies={() => {
              setMapOpen(false);
              navigate("/");
            }}
          />
          <div className="map-host">
            <div className="map">
              <Suspense fallback={<MapLoading />}>
                <MapCanvas
                  selectedTazIds={selectedTazIds}
                  onSelectionChange={handleSelectionChange}
                  onSelectionTruncated={handleSelectionTruncated}
                  onTazLayerReady={setTazLayer}
                />
              </Suspense>
            </div>
          </div>
        </div>
      </main>

      <Footer />

      <ConfirmModal
        open={confirmResetOpen}
        title="Start a new project?"
        body="Your selected TAZs, configured strategies, and current results will be cleared. This cannot be undone."
        confirmLabel="Start over"
        cancelLabel="Keep working"
        variant="danger"
        onConfirm={() => {
          setConfirmResetOpen(false);
          resetAll();
        }}
        onCancel={() => setConfirmResetOpen(false)}
      />
    </div>
  );
}

// ─── Header ──────────────────────────────────────────────────────────
function Header({
  onHomeNav,
  view,
  onCalculator,
}: {
  onHomeNav: () => void;
  view: AppView;
  /** Show the map overlay (the calculator's entry view). */
  onCalculator: () => void;
}) {
  const isCalculator =
    view === "area" || view === "shop" || view === "detail" || view === "cart";
  const location = useLocation();
  const [helpOpen, setHelpOpen] = useState(false);
  return (
    <header className="hdr">
      <button
        type="button"
        className="hdr-home"
        onClick={onHomeNav}
        title="Start a new project"
      >
        <img src={`${import.meta.env.BASE_URL}cdot_logo.png`} alt="CDOT" />
        <span className="hdr-sep" />
        <span className="hdr-title">
          TDM Calculator
          <span className="sub">Estimate VMT reduction for Colorado projects</span>
        </span>
      </button>
      <span className="hdr-sep" />
      {/* A list of links (1.3.1 / 4.1.2, audit #9/#10). role="list" because
          Safari/VoiceOver drops list semantics from a list-style:none list. */}
      <nav className="hdr-nav" aria-label="Main">
        <ul role="list">
          <li>
            {/* "Calculator" is navigation, so it's a link. Its href is the
                calculator page (the current route when already in the flow);
                the click handler opens the map overlay, which has no URL of
                its own, and returns from a doc page to "/". */}
            <Link
              to={isCalculator ? location.pathname : "/"}
              className={isCalculator ? "active" : ""}
              aria-current={isCalculator ? "page" : undefined}
              onClick={(e) => {
                e.preventDefault();
                onCalculator();
              }}
            >
              Calculator
            </Link>
          </li>
          <li>
            <NavLink
              to="/methodology"
              className={({ isActive }) => (isActive ? "active" : "")}
              aria-current={view === "methodology" ? "page" : undefined}
            >
              Methodology
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/data"
              className={({ isActive }) => (isActive ? "active" : "")}
              aria-current={view === "datasources" ? "page" : undefined}
            >
              Data sources
            </NavLink>
          </li>
        </ul>
      </nav>
      <div className="hdr-spacer" />
      <button
        type="button"
        className="hdr-help"
        onClick={() => setHelpOpen(true)}
        aria-haspopup="dialog"
        title="Help & resources"
      >
        <span className="hdr-help-q" aria-hidden="true">?</span>
        <span className="hdr-help-label">Help</span>
      </button>
      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </header>
  );
}

// ─── Basket bar (workflow steps + totals) ────────────────────────────
function BasketBar(props: {
  view: AppView;
  /** Show the map overlay (Area step). */
  openMap: () => void;
  /** Hide the map overlay, revealing the strategy flow underneath. */
  closeMap: () => void;
  tazCount: number;
  basketCount: number;
  totalPct: number;
  annualVMT: number;
  baselineVmt: number;
  /** Whether the project baseline VMT has been overridden; drives a subtle
      "(edited)" marker on the BASELINE VMT metric. */
  baselineOverridden: boolean;
  /** Whether there's anything to reset (a selection or a non-empty basket).
      Drives whether the header "Start over" control is shown. */
  canReset: boolean;
  /** Open the confirm-reset modal (shared with the header logo). */
  onReset: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  // Remember the last strategies-flow location — the list, or the specific
  // strategy detail the user was configuring — so the "Strategy selection" step
  // returns them exactly where they left off after a detour to the map (the
  // config draft itself already persists at the AppLayout level). BasketBar is
  // mounted in the persistent layout, so this ref survives route changes.
  const lastStrategiesPath = useRef("/");
  useEffect(() => {
    if (location.pathname === "/" || location.pathname.startsWith("/strategies")) {
      lastStrategiesPath.current = location.pathname;
    }
  }, [location.pathname]);
  const step =
    props.view === "area"
      ? 1
      : props.view === "shop" || props.view === "detail"
      ? 2
      : props.view === "cart"
      ? 3
      : 0;

  // Results are "ready" (and the (3) Results tab becomes a call-to-action)
  // once the basket has at least one strategy (mirrors the old "View results"
  // button's enabled condition). This is also the tab's click-enabled gate.
  const resultsReady = props.basketCount > 0;

  // Sliding active-indicator bar: a single underline that rests beneath the
  // active step and follows the cursor to whichever step is hovered, snapping
  // back to the active one on mouse-out. activeIndex/hoverIndex are 0-based
  // (step 1→0, 2→1, 3→2); step 0 (non-workflow view) parks off-screen.
  const activeIndex = step - 1;
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const crumbRef = useRef<HTMLElement | null>(null);
  const stepRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  const targetIndex = hoverIndex ?? activeIndex;
  // Measure the target step relative to the .crumb container and position the
  // bar. Re-run when the target changes or when a tab's width could change
  // (the cart badge appears/updates on the Results tab).
  useLayoutEffect(() => {
    function measure() {
      const el = stepRefs.current[targetIndex];
      const crumb = crumbRef.current;
      if (!el || !crumb) {
        setIndicator(null);
        return;
      }
      setIndicator({ left: el.offsetLeft, width: el.offsetWidth });
    }
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [targetIndex, props.basketCount]);

  // Flash the totals once, the first time a selection populates them, so the
  // eye lands on the project-area figures (which replaced the old left-panel
  // "Selection" summary).
  const [flashTotals, setFlashTotals] = useState(false);
  const flashedRef = useRef(false);
  const prevTazRef = useRef(props.tazCount);
  useEffect(() => {
    const prev = prevTazRef.current;
    prevTazRef.current = props.tazCount;
    if (!flashedRef.current && prev === 0 && props.tazCount > 0) {
      flashedRef.current = true;
      setFlashTotals(true);
    }
  }, [props.tazCount]);

  return (
    // role="region" + label puts the workflow steps and project metrics inside a
    // landmark, so the totals strip is no longer orphaned outside all landmarks.
    <div className="basket-bar" role="region" aria-label="Project steps and totals">
      <nav
        className="crumb"
        aria-label="Workflow steps"
        ref={crumbRef}
        onMouseLeave={() => setHoverIndex(null)}
      >
        <button
          type="button"
          ref={(el) => {
            stepRefs.current[0] = el;
          }}
          className={`step ${step > 1 ? "done" : ""} ${step === 1 ? "active" : ""}`}
          aria-current={step === 1 ? "step" : undefined}
          onMouseEnter={() => setHoverIndex(0)}
          onClick={props.openMap}
        >
          <span className="n">1</span> Area selection
        </button>
        <span className="sep" aria-hidden="true">›</span>
        <button
          type="button"
          ref={(el) => {
            stepRefs.current[1] = el;
          }}
          className={`step ${step > 2 ? "done" : ""} ${step === 2 ? "active" : ""}`}
          aria-current={step === 2 ? "step" : undefined}
          onMouseEnter={() => setHoverIndex(1)}
          onClick={() => {
            props.closeMap();
            // From a strategy detail, step UP to the strategies list. From
            // elsewhere (the map/area or results), return to where the user left
            // off in the strategy flow (the list, or the detail they were
            // configuring).
            navigate(
              props.view === "detail" ? "/strategies" : lastStrategiesPath.current,
            );
          }}
        >
          <span className="n">2</span> Strategy selection
        </button>
        <span className="sep" aria-hidden="true">›</span>
        <button
          type="button"
          ref={(el) => {
            stepRefs.current[2] = el;
          }}
          className={`step ${step === 3 ? "active" : ""} ${
            resultsReady && step !== 3 ? "ready" : ""
          }`}
          aria-current={step === 3 ? "step" : undefined}
          disabled={!resultsReady}
          onMouseEnter={() => setHoverIndex(2)}
          onClick={() => {
            if (!resultsReady) return;
            props.closeMap();
            navigate("/cart");
          }}
        >
          <span className="n">3</span> Results
          {props.basketCount > 0 && (
            <span
              className="cart-badge"
              aria-label={`${props.basketCount} ${
                props.basketCount === 1 ? "strategy" : "strategies"
              } in your basket`}
            >
              {/* Inline shopping-basket glyph (no icon lib): single-color,
                  currentColor, ~15px so it inherits the tab's text color and
                  reads clearly on both the orange ready-fill and the normal step
                  background. Immediately followed by the count so it says "N
                  items in your basket" rather than a second step number. */}
              <svg
                className="cart-icon"
                viewBox="0 0 24 24"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="m15 11-1 9" />
                <path d="m19 11-4-7" />
                <path d="M2 11h20" />
                <path d="m3.5 11 1.6 7.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6l1.6-7.4" />
                <path d="M4.5 15.5h15" />
                <path d="m5 11 4-7" />
                <path d="m9 11 1 9" />
              </svg>
              <span className="cart-count">{props.basketCount}</span>
            </span>
          )}
        </button>
        {/* Single sliding active-indicator bar: rests under the active step and
            follows the cursor to whichever step is hovered (see BasketBar JS).
            Hidden until measured, and when no workflow step is active. */}
        {indicator && targetIndex >= 0 && (
          <span
            className="tab-indicator"
            aria-hidden="true"
            /* Inset 12px on each side to match the step's horizontal padding,
               preserving the old bar's under-the-text span. */
            style={{ left: indicator.left + 12, width: Math.max(0, indicator.width - 24) }}
          />
        )}
      </nav>
      <div
        className={`totals${flashTotals ? " flash-once" : ""}`}
        onAnimationEnd={() => setFlashTotals(false)}
      >
        <div>
          <div className="lab">Project area</div>
          <div className="val">
            {props.tazCount.toLocaleString()}
            <span className="u">TAZ</span>
          </div>
        </div>
        <div>
          <div className="lab">
            Baseline VMT
            {props.baselineOverridden && (
              <span
                className="baseline-edited-tag"
                title="Baseline VMT overridden"
              >
                (edited)
              </span>
            )}
          </div>
          <div className="val">
            {(props.baselineVmt / 1000).toLocaleString("en-US", { maximumFractionDigits: 0 })}
            <span className="u">thousand mi/day</span>
          </div>
        </div>
        <div>
          <div className="lab">Basket impact</div>
          {/* Sign-aware: a positive total is a reduction (green, "−"); a
              negative net (e.g. an induced/road-capacity strategy dominating)
              reads as an increase (warn, "+"), CMT-06/08. */}
          <div className={`val ${props.totalPct >= 0 ? "green" : "warn"}`}>
            {props.totalPct >= 0 ? "−" : "+"}{Math.abs(props.totalPct).toFixed(2)}
            <span className="u">% VMT</span>
          </div>
        </div>
        <div>
          <div className="lab">Annual {props.annualVMT >= 0 ? "reduction" : "increase"}</div>
          <div className="val">
            {props.annualVMT >= 0 ? "" : "+"}{(Math.abs(props.annualVMT) / 1e6).toFixed(2)}
            <span className="u">million mi/yr</span>
          </div>
        </div>
      </div>
      {props.canReset ? (
        <button
          type="button"
          className="start-over"
          onClick={props.onReset}
          title="Clear the selection and strategies to start a new project"
        >
          Start over
        </button>
      ) : (
        // Keep the grid's 4th column occupied so the metrics strip stays put
        // whether or not there's anything to reset.
        <span className="start-over-placeholder" aria-hidden="true" />
      )}
    </div>
  );
}

// ─── Route components ────────────────────────────────────────────────

// The area step's left panel. Rendered inside the map overlay (NOT via the
// router Outlet), so it takes its data as props instead of useLayout().
function AreaPanel({
  selectedCount,
  selectedIds,
  onRemoveZone,
  baselineVmt,
  derivedBaseline,
  override,
  setOverride,
  note,
  setNote,
  onSelectStrategies,
}: {
  selectedCount: number;
  selectedIds: Set<string>;
  onRemoveZone: (id: string) => void;
  baselineVmt: number;
  derivedBaseline: number;
  override: number | null;
  setOverride: (v: number | null) => void;
  note: string;
  setNote: (v: string) => void;
  onSelectStrategies: () => void;
}) {
  return (
    // Not focusable itself: a focusable container makes TalkBack read the whole
    // panel as one block (1.3.1, audit #18). Keyboard users can still scroll
    // it where it scrolls (narrow viewports): the CTA below is always
    // focusable (aria-disabled, not disabled), and arrow / Page keys on a
    // focused button scroll its nearest scrolling ancestor.
    <div className="area-panel">
      <div className="area-intro">
        <h1>Start with your project area</h1>
        <p className="lede">
          The TDM Calculator estimates how much driving, vehicle miles traveled
          (VMT), that transportation demand management (TDM) strategies could
          reduce. Use it to screen strategies and produce defensible,
          source-backed estimates for plans and grant applications.
        </p>

        <h2 className="overline">How it works</h2>
        {/* role="list": Safari/VoiceOver drops list semantics from a
            list-style:none list (audit #17). */}
        <ol className="how-steps" role="list">
          <li>
            <b>Area:</b> Select the traffic analysis zone (TAZ) shapes
            coinciding with your project location: click a TAZ to select it,
            <b> Shift-click</b> to add or remove others, or use <b>Draw area</b>{" "}
            to grab a whole region. With a keyboard, type a TAZ ID in the map
            search, or move the map and use <b>Select zones in view</b>.
          </li>
          <li>
            <b>Strategies:</b> Add TDM strategies to a package and adjust each
            one to fit your project.
          </li>
          <li>
            <b>Results:</b> See the combined VMT reduction, broken out by
            strategy, with methodology you can cite.
          </li>
        </ol>
      </div>

      {selectedCount > 0 && (
        <SelectedZones ids={selectedIds} onRemove={onRemoveZone} />
      )}

      {selectedCount > 0 && (
        <BaselineVmtCard
          baselineVmt={baselineVmt}
          derivedBaseline={derivedBaseline}
          override={override}
          setOverride={setOverride}
          note={note}
          setNote={setNote}
        />
      )}

      {/* The CTA holds only the button so that on narrow viewports it can become
          a sticky footer inside this scrolling panel (see mobile.css) without
          dragging the four-line source note along with it. The note stays after
          it in the DOM to keep the desktop button-then-note reading order;
          mobile.css reorders the CTA below the note there. */}
      <div className="cta">
        {/* aria-disabled rather than disabled: the button stays in the tab
            order, so keyboard and screen-reader users can find it and hear why
            it isn't available yet (and can scroll the panel from it). */}
        <button
          type="button"
          className="btn-next"
          aria-disabled={selectedCount === 0 ? "true" : undefined}
          aria-describedby={selectedCount === 0 ? "btn-next-why" : undefined}
          onClick={() => {
            if (selectedCount > 0) onSelectStrategies();
          }}
        >
          Select strategies →
        </button>
        {selectedCount === 0 && (
          <span id="btn-next-why" className="sr-only">
            Select at least one zone first.
          </span>
        )}
      </div>
      <p className="source-note">
        The calculator pre-fills baseline VMT, mode share, and density for the
        selection. Baseline data aggregates automatically from the Colorado
        Statewide Activity-Based Travel Model (StateFocus), the U.S. Census ACS,
        and CDOT public layers.
      </p>
    </div>
  );
}

// ─── Selected zones list (area step) ─────────────────────────────────
// A collapsed "N zones selected" disclosure listing each selected TAZ with a
// Remove button. It completes the keyboard path for building a project area
// (2.1.1, audit #16): zones are ADDED by keyboard through the map search (TAZ
// ID) or "Select zones in view", and this is where one is REMOVED (otherwise
// only possible with Shift-click or "Clear selection").
function SelectedZones({
  ids,
  onRemove,
}: {
  ids: Set<string>;
  onRemove: (id: string) => void;
}) {
  const sorted = useMemo(
    () => [...ids].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b)),
    [ids],
  );
  const [status, setStatus] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  // After a removal the button that had focus is gone: move focus to the
  // Remove button now at the same position (or the last one, or the summary).
  const refocusIndex = useRef<number | null>(null);
  useEffect(() => {
    const i = refocusIndex.current;
    if (i == null) return;
    refocusIndex.current = null;
    const buttons = listRef.current?.querySelectorAll("button");
    const target = buttons && buttons.length ? buttons[Math.min(i, buttons.length - 1)] : null;
    (target ?? summaryRef.current)?.focus();
  }, [sorted]);

  const n = sorted.length;
  return (
    <details className="zone-list">
      <summary ref={summaryRef}>
        {n} zone{n === 1 ? "" : "s"} selected
      </summary>
      <ul ref={listRef} role="list">
        {sorted.map((id, i) => (
          <li key={id}>
            <span>TAZ {id}</span>
            <button
              type="button"
              className="link-btn"
              aria-label={`Remove TAZ ${id}`}
              onClick={() => {
                refocusIndex.current = i;
                setStatus(`Removed TAZ ${id}. ${n - 1} zone${n - 1 === 1 ? "" : "s"} selected.`);
                onRemove(id);
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <div className="sr-only" role="status" aria-live="polite">
        {status}
      </div>
    </details>
  );
}

// ─── Project baseline VMT override card (area step) ──────────────────
// A compact "Project baseline VMT" control in the area rail. Shows the current
// baseline VMT (which already reflects any override) and a subtle pencil
// affordance that reveals a numeric input (NATIVE units = daily VMT, mi/day,
// no conversion) seeded from the current override if set, else the DERIVED
// baseline (sum of tazInputs[].daily_vmt), plus a strongly-encouraged "why"
// narrative. Mirrors the per-strategy context-override editor's visual language
// (pencil trigger, value box, narrative, "Modified" chip, reset-to-baseline).
function BaselineVmtCard({
  baselineVmt,
  derivedBaseline,
  override,
  setOverride,
  note,
  setNote,
}: {
  baselineVmt: number;
  derivedBaseline: number;
  override: number | null;
  setOverride: (v: number | null) => void;
  note: string;
  setNote: (v: string) => void;
}) {
  const isOverridden = override != null;
  // Editor opens automatically when an override is already set (so editing it
  // is one glance), else on clicking the pencil.
  const [open, setOpen] = useState(isOverridden);
  // Seed the edit box from the current override when set, else the derived
  // baseline. Kept as a string so the field can be cleared while typing.
  const seed = isOverridden ? override : derivedBaseline;
  const [draft, setDraft] = useState<string>(() =>
    Number.isFinite(seed) ? String(Math.round(seed)) : "",
  );

  const missingNarrative = isOverridden && note.trim().length === 0;
  // A typed value that can't be used (≤ 0 or not a number). It's not stored,
  // so say so instead of silently keeping the previous value (3.3.1).
  const draftNum = Number(draft);
  const draftInvalid = draft.trim() !== "" && (!Number.isFinite(draftNum) || draftNum <= 0);

  // Focus follows the editor: into the field when the pencil opens it, back
  // to the pencil when Cancel / Reset closes it, so keyboard focus isn't
  // dropped onto <body> when the control that had it disappears.
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"input" | "trigger" | null>(null);
  useEffect(() => {
    if (focusAfter.current === "input" && open) inputRef.current?.focus();
    if (focusAfter.current === "trigger" && !open) triggerRef.current?.focus();
    focusAfter.current = null;
  }, [open]);
  const openEditor = () => {
    focusAfter.current = "input";
    setOpen(true);
  };
  const closeEditor = () => {
    focusAfter.current = "trigger";
    setOpen(false);
  };
  const fmt = (n: number) =>
    Number.isFinite(n)
      ? Math.round(n).toLocaleString("en-US")
      : "–";

  function commitDraft(raw: string) {
    setDraft(raw);
    if (raw.trim() === "") return; // don't store an empty/NaN override mid-edit
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) return;
    setOverride(v);
  }

  function handleReset() {
    setOverride(null);
    setNote("");
    setDraft(Number.isFinite(derivedBaseline) ? String(Math.round(derivedBaseline)) : "");
    closeEditor();
  }

  return (
    <div className={`baseline-card${isOverridden ? " is-overridden" : ""}`}>
      <div className="baseline-head">
        <span className="baseline-label">
          Project baseline VMT
          {isOverridden && <span className="baseline-chip">Modified</span>}
        </span>
        {!open && (
          <button
            ref={triggerRef}
            type="button"
            className="baseline-ov-trigger"
            onClick={openEditor}
            aria-label="Override the project baseline VMT"
            title="Override baseline VMT"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
              focusable="false"
            >
              <path
                d="M11.5 1.8a1.4 1.4 0 0 1 2 2L5 12.3l-2.7.7.7-2.7 8.5-8.5Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>
      <div className="baseline-value">
        {fmt(baselineVmt)}
        <span className="baseline-unit">mi/day</span>
      </div>
      {/* Reference line: only shown once an override is active, so it explains
          what the (now overridden) headline replaced. When no override is set,
          the headline already IS the modeled baseline, so showing this would be
          redundant. */}
      {isOverridden && (
        <div className="baseline-modeled-ref">
          Modeled baseline (from your TAZs): {fmt(derivedBaseline)} mi/day
        </div>
      )}

      {open && (
        <div className="baseline-ov-edit">
          <label htmlFor="baseline-ov-input" className="baseline-ov-edit-label">
            Your project-specific baseline VMT
          </label>
          <div className="baseline-ov-field">
            {/* The unit, the hint and any error are tied to the field so
                they're read with it (3.3.2, audit #15). */}
            <input
              ref={inputRef}
              id="baseline-ov-input"
              type="number"
              className="baseline-ov-input"
              value={draft}
              step={100}
              min={0}
              aria-describedby={`baseline-ov-unit baseline-ov-hint${draftInvalid ? " baseline-ov-error" : ""}`}
              aria-invalid={draftInvalid || undefined}
              onChange={(e) => commitDraft(e.target.value)}
            />
            <span id="baseline-ov-unit" className="baseline-ov-unit">mi/day</span>
          </div>
          {draftInvalid && (
            <p id="baseline-ov-error" className="baseline-ov-error" role="alert">
              Enter a number greater than 0. The baseline still uses{" "}
              {fmt(baselineVmt)} mi/day.
            </p>
          )}
          <p id="baseline-ov-hint" className="baseline-ov-hint">
            Replaces the modeled baseline of {fmt(derivedBaseline)} mi/day. The
            value above updates as you type.
          </p>

          <label htmlFor="baseline-ov-note" className="baseline-ov-note-label">
            Why are you overriding the baseline?
          </label>
          <textarea
            id="baseline-ov-note"
            className="baseline-ov-note"
            rows={2}
            placeholder="e.g. based on a new subdivision currently under development, or a recent local study"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {missingNarrative && (
            <div className="baseline-ov-warn" role="status">
              Add a short justification so this override is defensible in a grant
              application.
            </div>
          )}

          <div className="baseline-ov-actions">
            {isOverridden ? (
              <button
                type="button"
                className="baseline-ov-reset"
                onClick={handleReset}
              >
                Reset to modeled baseline
              </button>
            ) : (
              <button
                type="button"
                className="baseline-ov-cancel"
                onClick={closeEditor}
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ShopRoute() {
  const navigate = useNavigate();
  const { basket, selectedTazIds, justAdded, setJustAdded, openDetail, showMap } =
    useLayout();
  return (
    <ShopBody
      basket={basket}
      openDetail={openDetail}
      selectedCount={selectedTazIds.size}
      justAdded={justAdded}
      onDismissJustAdded={() => setJustAdded(null)}
      onViewResults={() => {
        setJustAdded(null);
        navigate("/cart");
      }}
      onPickArea={showMap}
    />
  );
}

function DetailRoute() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const {
    basket,
    workingValues,
    setWorkingValues,
    workingNotes,
    setWorkingNotes,
    workingContextOverrides,
    setWorkingContextOverrides,
    workingContextNotes,
    setWorkingContextNotes,
    seededDefaults,
    tazInputs,
    results,
    baselineVmtOverride,
    commitBasket,
    removeFromBasket,
    showMap,
  } = useLayout();

  // Unknown strategy id in URL → bounce back to the shop. Validate against the
  // catalog (isKnownStrategy), NOT STRATEGY_REGISTRY: the registry holds only
  // the code-backed strategies; closed-form (compute-block) ones are live too.
  if (!id || !isKnownStrategy(id)) {
    return <Navigate to="/" replace />;
  }
  const strategyId = id as StrategyKey;

  return (
    <DetailView
      strategyId={strategyId}
      values={workingValues}
      setValues={setWorkingValues}
      notes={workingNotes}
      setNotes={setWorkingNotes}
      contextOverrides={workingContextOverrides}
      setContextOverrides={setWorkingContextOverrides}
      contextNotes={workingContextNotes}
      setContextNotes={setWorkingContextNotes}
      seededDefaults={seededDefaults}
      inBasket={basket.some((b) => b.id === strategyId)}
      tazInputs={tazInputs}
      baselineVmt={results.baseline_vmt}
      baselineVmtOverride={baselineVmtOverride}
      onPickArea={showMap}
      onBack={() => navigate("/")}
      onAdd={() => commitBasket(strategyId, workingValues)}
      onRemove={() => {
        removeFromBasket(strategyId);
        navigate("/");
      }}
    />
  );
}

function CartRoute() {
  const navigate = useNavigate();
  const {
    basket,
    results,
    tazInputs,
    selectedTazIds,
    baselineVmtOverride,
    baselineVmtNote,
    openDetail,
    removeFromBasket,
  } = useLayout();
  return (
    <CartView
      basket={basket}
      results={results}
      tazCount={selectedTazIds.size}
      tazInputs={tazInputs}
      baselineVmtOverride={baselineVmtOverride}
      baselineVmtNote={baselineVmtNote}
      onEdit={(id) => openDetail(id)}
      onRemove={(id) => removeFromBasket(id)}
      onBrowse={() => navigate("/")}
      onExportPdf={() => navigate("/report")}
    />
  );
}

function ReportRoute() {
  const navigate = useNavigate();
  const {
    basket,
    results,
    tazInputs,
    selectedTazIds,
    baselineVmtOverride,
    baselineVmtNote,
  } = useLayout();
  return (
    <ReportView
      basket={basket}
      results={results}
      tazInputs={tazInputs}
      tazIds={[...selectedTazIds]}
      baselineVmtOverride={baselineVmtOverride}
      baselineVmtNote={baselineVmtNote}
      onBack={() => navigate("/cart")}
    />
  );
}
