# Accessibility Remediation: Mobikasa WCAG 2.2 AA Audit

Response log for the Mobikasa accessibility audit of the CDOT TDM Calculator. Source
material for the remediation memos and the AC-04 re-test.

| | |
|---|---|
| Audit | Mobikasa, *Accessibility Audit Report: CDOT-TDM Calculator, WCAG 2.2 AA* |
| Audit date | 2026-11-06 |
| Standard | WCAG 2.2 Level AA |
| Audit tools | aXe, Colour Contrast Analyser; NVDA, TalkBack, VoiceOver; Chrome, Safari |
| Findings | 26 (4 Critical, 16 High, 6 Low) |
| Remediation branch | `accessibility-remediation` |
| Status | 24 fixed (#16 through an equivalent keyboard method). #5–6 not fixed: CDOT-approved basemap, kept for consistency with CDOT's maps. |

The audit workbook itself is not in the repo (it is gitignored). Its "Remediation
Response" sheet carries the same responses as the table below.

## Summary

| Status | Count | Findings |
|---|---|---|
| Fixed | 23 | #1–4, #7–15, #17–26 |
| Fixed (keyboard alternative) | 1 | #16 |
| Not fixed (CDOT-approved basemap) | 2 | #5, #6 |

By severity, all 4 Critical findings (#2, #11, #16, #24) are resolved. Of the 16 High
findings, 14 are fixed and 2 (#5–6) are the basemap labels. All 6 Low findings are
fixed.

## Basemap decision (#5–6)

### What the audit found

Map labels drawn by the basemap ("Rocky Mountain Arsenal National Wildlife Refuge",
"Big Dry Creek", and similar labels across the map) are below 4.5:1 against the map
behind them (1.4.3 Contrast (Minimum)). The calculator does not draw these labels.
They come from Esri's hosted basemap service.

### What changed

The calculator's basemap is now **Esri Light Gray Canvas (vector)**, the basemap CDOT
uses in its *2050 Long Range Transportation Plan Visualizer*
(<https://experience.arcgis.com/experience/c9ec4c30351143caaa995b6ad5ce5f44>, owned by
CDOT Planning GIS). Both web maps in that experience use the same basemap:

| CDOT web map | Item | Basemap |
|---|---|---|
| Webmap - MASTER 2050 Statewide Plan | `3e91d8ac72ec44d895c8fb5c3bae151b` | Light Gray Canvas |
| WEBMAP Advancing Transportation Safety 2050 Visualizer | `428a700c4308460e930faaeb6bc5224e` | Light Gray Canvas |

Light Gray Canvas has two layers: Light Gray Base (item
`291da5eab3a0412593b66d384379f89f`) and Light Gray Reference, the labels (item
`1768e8369a214dfab4e2167d5c5f2454`). The ArcGIS Maps SDK's `gray-vector` basemap
loads the same two items, so the calculator uses that id
(`src/config/mapStyle.json`).

- **Interactive map:** Light Gray Canvas (vector), replacing World Streets Navigation.
- **Printed report map:** the raster Light Gray Base and Light Gray Reference tiles,
  with labels drawn over the selected zones (`src/data/reportMap.ts`). The report map
  is a flat image built on a 2D canvas, which needs raster tiles.
- **Transit lines:** route colours are now darkened until they reach 3:1 against the
  Light Gray land colour (#EFEFEF) rather than against white, so they keep 1.4.11
  non-text contrast on the new basemap.

### Measured label contrast

Text colours and fills come from the published Esri vector styles. The ratio is text
against the fill it sits on.

| Label type | Light Gray Canvas (now) | World Streets Navigation (before) |
|---|---|---|
| Park or refuge (e.g. Rocky Mountain Arsenal NWR, #5) | **2.3:1** (#939D8C on #E4E8E4) | 2.9:1 (#309730 on #BDF2AF) |
| Stream (e.g. Big Dry Creek, #6) | **2.1:1** (#A0A6A8 on #EFEFEF) | 4.4–4.6:1 (#436FB3 on land, by zoom) |
| Lake or reservoir | 2.2:1 (#888F91 on #CFD3D4) | |
| Point of interest | 3.4:1 (#808080 on #EFEFEF) | |
| Road name | 5.0:1 (#666666 on #EFEFEF) | |
| City or town | 10.6:1 (#353635 on #EFEFEF) | |

Light Gray Canvas labels are lower contrast than the old basemap's for the label types
the audit cited. Road, city and town labels meet 4.5:1. Park, water and
point-of-interest labels do not.

Calculator graphics on the new basemap:

| Graphic | Colour | Against #EFEFEF |
|---|---|---|
| TAZ boundary (dotted) | rgb(107,57,0) | 8.3:1 |
| Selected-zone outline | rgb(0,25,112) | 13.3:1 |
| Transit lines | agency colour, darkened as needed | at least 3:1 |

### Why this basemap

- **Consistency with CDOT.** Light Gray Canvas is the basemap in CDOT's own public
  planning maps. CDOT approved using it in the calculator knowing its labels do not
  meet 4.5:1.
- **Options we looked at.** We considered (1) treating basemap labels as incidental
  map text under 1.4.3, (2) darkening the basemap label colours at runtime, and
  (3) publishing a custom basemap style with darker labels. Options 2 and 3 would make
  the calculator's map differ from CDOT's standard basemap and would need upkeep
  whenever Esri updates the style. CDOT approved staying with its standard basemap.
- **The information is available outside the map.** The map search finds
  addresses, places and TAZ IDs. The Selected zones list in the side panel names every
  zone in the project area. Every calculation input comes from the zones, not from
  the basemap labels.

### Testing scope

The automated axe scans (`e2e/a11y.spec.ts`) exclude the map canvas
(`.esri-view-surface`). That exclusion covers these basemap labels only. Every control
on and around the map is still scanned and tested.

## Responses by finding

| # | Screen | Audit finding | WCAG | Severity | Status | Our fix |
|---|---|---|---|---|---|---|
| 1 | Calculator - Home | Content is not visible and overlaps when the browser is zoomed to 200%. | 1.4.4 Resize Text | High | Fixed | When the window is short or zoomed, the page now scrolls as a normal document instead of locking to one screen. The header wraps, navigation and Help stay visible, and the intro, map and panels stack in reading order. |
| 2 | Calculator - Home | Content overlapped when zooming browser to 400% | 1.4.10 Reflow | Critical | Fixed | Same change as #1. At 320 CSS px wide the content stacks in one column and scrolls, and the header and footer no longer sit over the main content. Checked at 320 x 256 CSS px with no horizontal scrolling. |
| 3 | After Selection Tab | Insufficient non-text contrast | 1.4.11 Non-text Contrast | High | Fixed | Pencil icon darkened to #6B6B6B (5.3:1 on white) with a thicker stroke. |
| 4 | Map Options | Insufficient color contrast | 1.4.3 Contrast (Minimum) | High | Fixed | The active Draw button kept its hover background, which put white text on a near-white fill. It now keeps its dark-blue background and white text on hover, and reports its on/off state with aria-pressed. |
| 5 | Map Options | Insufficient color contrast | 1.4.3 Contrast (Minimum) | High | Not fixed (CDOT-approved basemap) | The map now uses Esri's Light Gray Canvas, the basemap in CDOT's own 2050 Statewide Plan web maps, so the calculator matches CDOT's other public maps. CDOT approved this basemap knowing its labels do not reach 4.5:1. On Light Gray Canvas, park and refuge labels such as "Rocky Mountain Arsenal National Wildlife Refuge" measure 2.3:1. Esri hosts and styles these labels, and restyling them would mean leaving CDOT's standard basemap. The map's place information is also available outside the map: the map search finds addresses, places and TAZ IDs, and the Selected zones list names every zone in the project area. |
| 6 | Map Options | Insufficient color contrast | 1.4.3 Contrast (Minimum) | High | Not fixed (CDOT-approved basemap) | Same as #5. Stream labels such as "Big Dry Creek" measure 2.1:1 on Light Gray Canvas. |
| 7 | Select Strategies Filters & Tags | Text spacing is not adjustable with custom stylesheets | 1.4.12 Text Spacing | High | Fixed | Placeholder shortened to "Search strategies" so it fits with increased text spacing. The full description ("by name, category, tag, or methodology") is in the field's accessible label. The search box also gained a visible focus ring. |
| 8 | Results | Focus outline does not have sufficient color contrast | 1.4.11 Non-text Contrast | High | Fixed | The focus outline is white on the dark-blue Results header. Across the site, the focus ring now has a white halo so it stays visible on dark and light backgrounds. |
| 9 | Calculator - Home | Incorrect role for control | 4.1.2 Name, Role, Value | High | Fixed | "Calculator" is now a link, with aria-current="page" when it is the current page. |
| 10 | Calculator - Home | List not implemented | 1.3.1 Info and Relationships | Low | Fixed | Header navigation is now a list (ul/li) of links. |
| 11 | Calculator - Home | Hidden content is read by the screen reader | 1.3.1 Info and Relationships | Critical | Fixed | The strategy page behind the map is marked inert while the map view is open, so screen readers and the Tab key skip it. |
| 12 | Calculator - Home | Expanded change of state not announced | 4.1.2 Name, Role, Value | High | Fixed | The "Search in" menu is removed. Searches use "All", which already covers addresses, places and TAZ IDs, so the menu only narrowed the search. The menu is part of Esri's Search widget, so its markup can't be fixed from the calculator. |
| 13 | Calculator - Home | The drop down options in the "Search in" menu are not announced by screen readers when users navigate through them using the keyboard. | 4.1.2 Name, Role, Value | High | Fixed | Resolved by #12: the menu is no longer shown. |
| 14 | Calculator - Home | Status message not announced | 4.1.3 Status Messages | High | Fixed | A search with no results is now announced through a polite live region ("No results found for ..."). |
| 15 | Calculator - Home | Instructions provided for the editable spin button are not programmatically associated with the control | 3.3.2 Label or Instruction | High | Fixed | The input is linked to its unit and hint text with aria-describedby. Focus moves into the field when the editor opens and back to the pencil button when it closes. An invalid value shows an error message announced with role="alert". |
| 16 | Calculator - Home | Draw functionality is not operable using the keyboard | 2.1.1 Keyboard | Critical | Fixed (keyboard alternative) | Drawing still needs a mouse, pen or touch. Keyboard users can build and edit the same project area without it: type a TAZ ID in the map search to add a zone, use "Select zones in view" to add the zones on screen, and remove zones from a new "Selected zones" list in the side panel. The How it works text and the Draw button's description point to these options. This meets 2.1.1 through an equivalent keyboard method. |
| 17 | Calculator - Home | List not implemented | 1.3.1 Info and Relationships | Low | Fixed | The "How it works" steps now keep list semantics (role="list" on the styled ol). |
| 18 | Calculator - Home | The content under the "Start with your project" section is announced by TalkBack as a single block of information rather than as separate, structured content | 1.3.1 Info and Relationships | Low | Fixed | Removed the tabindex on the panel container, which led TalkBack to read it as one block. The unavailable "Select strategies" button now uses aria-disabled with a short reason. |
| 19 | Strategy selection | The heading structure on the page is not implemented in a logical hierarchical order. | 1.3.1 Info and Relationships | Low | Fixed | Headings from the hidden page no longer come first (see #11). On the Strategies page the H1 "Select TDM strategies" is the first heading; the filter panel titles are now labels rather than headings. |
| 20 | Strategy selection | Status message not announced | 4.1.3 Status Messages | High | Fixed | The result count is a polite live region and announces "No strategies match..." when the filters return nothing. |
| 21 | Strategy selection | The "All strategies" button does not programmatically convey its current/selected state to assistive technologies | 4.1.2 Name, Role, Value | High | Fixed | Category buttons expose the selected one with aria-pressed and sit in a group labelled "Categories". |
| 22 | Strategy selection | The category labels "AUDIENCE", "LEVER", "TRIP PURPOSE", "MODE", and "CONTEXT" visually identify and group related filter buttons | 3.3.2 Label or Instruction | High | Fixed | Tag groups are labelled groups (role="group" with aria-labelledby), so the group name (Audience, Lever, Trip purpose, Mode, Context) is announced with its chips. |
| 23 | Strategy selection | On Android, the switch control does not announce its updated state after being activated. As a result, TalkBack users may not be aware whether the switch has been turned on or off | 4.1.2 Name, Role, Value | High | Fixed | Tag chips are now native checkboxes styled as chips, so TalkBack and other screen readers announce checked and unchecked. The updated result count is also announced (#20). |
| 24 | Strategy selection > Strategy Details | Users are unable to adequately perceive, dismiss, or interact with the tooltip when it appears on hover or keyboard focus | 1.4.13 Content on Hover or Focus | Critical | Fixed | Replaced with a new tooltip that opens on hover, focus or tap, stays open while the pointer moves onto it, and closes with Esc without moving focus. The text is linked to the trigger with aria-describedby, and the tooltip stays inside the window at high zoom. |
| 25 | Strategy selection > Strategy Details | The texts "Recommended context", "When to use this strategy", "Sources", and "Constants pending confirmation" function as section headings but are not programmatically implemented as headings | 1.3.1 Info and Relationships | Low | Fixed | "Recommended context" and "When to use this strategy" are now h3 headings. "Sources" and "Constants pending confirmation" are now headings at the right level for the page. |
| 26 | Methodology | Missing data table caption | 1.3.1 Info and Relationships | Low | Fixed | Added captions to the Methodology and Data sources tables. The cap tier table also has column and row headers with scope. |

## Verification

Run on 2026-12-15 against the `accessibility-remediation` branch.

- **Unit tests** (`npm test`): 219 passed.
- **Accessibility and map regression tests** (`e2e/a11y.spec.ts`,
  `e2e/bug-map-selection.spec.ts`, `e2e/search-widget.spec.ts`) on installed Google
  Chrome and Microsoft Edge: 48 passed. These cover axe WCAG 2.2 AA scans of every
  screen, reflow at 640×512 and 320×256, the inert strategy page, the keyboard path
  for zones (#16), live-region announcements, the baseline editor, filter state, and
  tooltip dismissal.
- **Basemap:** the interactive map and the printed report map both render Light
  Gray Canvas, checked visually.

## Remaining before release

1. **AC-04: independent re-test and VPAT.** The re-test should note #5–6 as a
   CDOT-approved exception, not a regression.
2. **AC-05: CDOT Communications compliance review.**
