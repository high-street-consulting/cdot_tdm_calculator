// Optional reference layers for the TAZ selection map.
//
// These are context only: they never feed a calculation and never intercept a
// map click (they sit below the transparent hit-test TAZ layer, and hitTest
// explicitly includes only that layer). Each one earns its place by helping the
// user answer an input the calculator actually asks for, which is the bar for
// adding more.
//
// Durability is the other bar. Every layer here is published by an institution
// that maintains it as part of its job: CDOT's enterprise GIS (the same AGOL org
// that hosts this tool's TAZ layer) or Esri's Living Atlas. No individual
// accounts, no consultant one-offs.
//
// Availability is probed once, after the map is ready, and failures are silent:
// a layer that does not load is dropped from the picker, and if none load the
// picker never appears. See probeReferenceLayers below.

import FeatureLayer from "@arcgis/core/layers/FeatureLayer";
import Extent from "@arcgis/core/geometry/Extent";
import UniqueValueRenderer from "@arcgis/core/renderers/UniqueValueRenderer";
import SimpleLineSymbol from "@arcgis/core/symbols/SimpleLineSymbol";

export interface ReferenceLayerDef {
  id: string;
  /** Picker label. Names the source, since that is what makes it trustworthy. */
  label: string;
  /** One line on what it is good for; shown as the control's title. */
  hint: string;
  url: string;
  /**
   * Optional restyle, run once after the layer loads. Without it the layer draws
   * in its service's own symbology. Failures are caught and leave that in place.
   */
  restyle?: (layer: FeatureLayer) => Promise<void>;
  /**
   * Optional fixed legend, for a layer whose renderer has too many classes to
   * list (e.g. one per agency route colour). `values` narrows each row to what
   * is in view, matched against `field`.
   */
  legend?: {
    field: string;
    items: { label: string; css: string; weight: number; values: string[] }[];
  };
}

// ── Transit lines: agency route colours, wider strokes ─────────────────────
//
// Esri's own renderer draws every bus line the same pale green at ~1pt, which
// reads faint on the basemap. GTFS publishes each route's colour
// (`route_color`, a hex string), and every Colorado route in this layer has one
// (RTD blue, the Steamboat, Fort Collins, Roaring Fork colours, ...), so lines are
// drawn in the colour riders already know. Colours too pale to read on the light
// basemap (yellow, beige, cyan) are darkened toward black, keeping their hue,
// until they reach 3:1 against the basemap's land colour (WCAG 1.4.11 non-text
// contrast). That also gives at least 3:1 on the white legend panel.

/** Modes drawn heavier, like a transit map does. */
const HEAVY_MODES = ["Light Rail", "Rail", "Subway", "Monorail", "Cable Tram", "Funicular"];
const MODE_FIELD = "esri_route_type_carto_desc";
const BUS_WIDTH_PT = 1.6;
const RAIL_WIDTH_PT = 3;
/** Slightly see-through, so a dense network (Denver) sits back from the zones. */
const LINE_OPACITY = 0.85;
/** Used for routes outside Colorado, or with no/invalid route colour. */
const FALLBACK_COLOR = "#4D4D4D";
/** Colorado, with a margin. Distinct colours are gathered within this box. */
const COLORADO_EXTENT = { xmin: -109.2, ymin: 36.9, xmax: -101.9, ymax: 41.1 };

/** Renderer key: normalised hex + mode class. Mirrors normaliseHex below. */
const TRANSIT_KEY_EXPRESSION = `
var c = Upper(Replace(Trim(DefaultValue($feature.route_color, "")), "#", ""));
var heavy = IndexOf(${JSON.stringify(HEAVY_MODES)}, $feature.${MODE_FIELD}) > -1;
return c + IIF(heavy, "|R", "|B");
`;

function normaliseHex(v: unknown): string | null {
  const c = String(v ?? "").trim().replace(/^#/, "").toUpperCase();
  return /^[0-9A-F]{6}$/.test(c) ? c : null;
}

function luminance([r, g, b]: number[]): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Land fill of the Light Gray Canvas basemap (config/mapStyle.json). */
const BASEMAP_LAND_RGB = [0xef, 0xef, 0xef];

/** The route colour, darkened (same hue) until it has 3:1 contrast on the basemap. */
export function legibleRouteColor(hex: string): string {
  let rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const land = luminance(BASEMAP_LAND_RGB) + 0.05;
  for (let i = 0; i < 30 && land / (luminance(rgb) + 0.05) < 3; i++) {
    rgb = rgb.map((v) => Math.floor(v * 0.9));
  }
  return `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

async function restyleTransit(layer: FeatureLayer): Promise<void> {
  const q = layer.createQuery();
  q.geometry = new Extent({ ...COLORADO_EXTENT, spatialReference: { wkid: 4326 } });
  q.outFields = ["route_color"];
  q.returnDistinctValues = true;
  q.returnGeometry = false;
  const res = await layer.queryFeatures(q);
  const colors = new Set<string>();
  for (const f of res.features) {
    const c = normaliseHex(f.attributes?.route_color);
    if (c) colors.add(c);
  }
  if (colors.size === 0) throw new Error("no route colours found");

  const line = (color: string, width: number) =>
    new SimpleLineSymbol({ color, width, cap: "round", join: "round" });
  const uniqueValueInfos = [...colors].flatMap((c) => {
    const color = legibleRouteColor(c);
    return [
      { value: `${c}|B`, symbol: line(color, BUS_WIDTH_PT) },
      { value: `${c}|R`, symbol: line(color, RAIL_WIDTH_PT) },
    ];
  });
  layer.opacity = LINE_OPACITY;
  layer.renderer = new UniqueValueRenderer({
    valueExpression: TRANSIT_KEY_EXPRESSION,
    uniqueValueInfos,
    defaultSymbol: line(FALLBACK_COLOR, BUS_WIDTH_PT),
  });
}

export const REFERENCE_LAYERS: ReferenceLayerDef[] = [
  {
    id: "transit_lines_esri",
    label: "Transit Lines (Esri)",
    hint: "World Transit Lines by Modality, from Esri's Living Atlas.",
    url: "https://services6.arcgis.com/4J5SL9a8ALg9oNpW/arcgis/rest/services/Transit_Lines_by_Modality_RC1/FeatureServer/0",
    restyle: restyleTransit,
    legend: {
      field: MODE_FIELD,
      items: [
        { label: "Rail and light rail", css: "#4D4D4D", weight: 4, values: HEAVY_MODES },
        { label: "Bus and other", css: "#4D4D4D", weight: 2, values: ["Bus", "Trolleybus", "School Bus", "Ferry", "Aerial Lift"] },
      ],
    },
  },
];

/**
 * Build the (unloaded) layer for a definition.
 *
 * No `renderer` is set here: a layer draws with its service's own symbology
 * unless its definition supplies `restyle` (run after load, in
 * probeReferenceLayers).
 */
function buildLayer(def: ReferenceLayerDef): FeatureLayer {
  return new FeatureLayer({
    url: def.url,
    id: `ref-${def.id}`,
    title: def.label,
    // Off until the user asks for it: no tile or query traffic on load, and the
    // map looks exactly as it did before this feature existed.
    visible: false,
    // Reference context must not be clickable or selectable.
    popupEnabled: false,
    legendEnabled: false,
    listMode: "hide",
  });
}

export interface ProbedReferenceLayer {
  def: ReferenceLayerDef;
  layer: FeatureLayer;
}

/**
 * Load each reference layer's metadata and return only the ones that answered.
 *
 * Silent by design: an unreachable, deleted, or newly-private layer resolves to
 * "not available" and is simply absent from the picker. A `console.debug` is
 * left behind for anyone diagnosing a missing layer, but nothing surfaces to the
 * user, and one bad layer never affects the others.
 */
export async function probeReferenceLayers(): Promise<ProbedReferenceLayer[]> {
  const results = await Promise.all(
    REFERENCE_LAYERS.map(async (def) => {
      const layer = buildLayer(def);
      try {
        await layer.load();
        if (def.restyle) {
          // Keep the service's own symbology if the restyle can't complete.
          await def.restyle(layer).catch((e) =>
            console.debug(`reference layer restyle failed, using service style: ${def.id}`, e),
          );
        }
        return { def, layer };
      } catch (e) {
        console.debug(`reference layer unavailable, skipping: ${def.id}`, e);
        try {
          layer.destroy();
        } catch {
          /* already disposed */
        }
        return null;
      }
    }),
  );
  return results.filter((r): r is ProbedReferenceLayer => r !== null);
}
