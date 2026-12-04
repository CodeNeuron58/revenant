# Design Document: Lantern styles

## Overview

One plain CSS file, `apps/lantern/src/lantern.css`, imported once from `apps/lantern/src/main.tsx` with `import './lantern.css';`. Vite bundles CSS imports natively, so no dependency is added. The stylesheet targets only elements and class names the views already render. No `.tsx` view changes.

## Architecture

`main.tsx` imports `./lantern.css` next to the existing `App` import. Vite injects it at build and dev time. `App.tsx` keeps its own import of the kit's `spirit-meter.css`.

## Data Models

There is no data. The colour tokens below are the only values the stylesheet defines.

### Colours

Contrast ratios use the WCAG 2.x relative-luminance formula.

| Token | Hex | Use | Contrast vs background |
|---|---|---|---|
| Background | `#121010` | page and card background | n/a |
| Text | `#F2E8D5` | Body_Text, Control text | about 15.6:1 |
| Amber | `#FFB547` | Headings, Urgency_Word | about 10.8:1 |
| Border | `#7A6A55` | Need_Card and Control borders | about 3.5:1 (non-text, above the 3:1 guideline) |

Need_Cards and Controls keep the page background, so every ratio above holds on them too (Req 1.1–1.3).

## Components and Interfaces

### Selectors mapped to existing markup

| Selector | Rendered by | Rules | Req |
|---|---|---|---|
| `*, *::before, *::after` | all | `box-sizing: border-box` | 2.3 |
| `html, body` | `index.html` | background `#121010`, colour `#F2E8D5`, `margin: 0`, `overflow-wrap: anywhere` | 1.1, 1.2, 2.3 |
| `.lantern` | `Screen.tsx` root `div` | `display: flex; flex-direction: column; gap: 1.5rem; max-width: 40rem; margin: 0 auto; padding: 1rem` | 2.1, 2.2, 2.3 |
| `.lantern > main` | `Screen.tsx` `main` (Board, AddNeedForm, DeliveryLog, ExportButtons in that order) | `display: flex; flex-direction: column; gap: 1.5rem` | 2.1, 2.2 |
| `h1, h2, h3` | `Header.tsx` `h1`; `h2` in `Board`, `MetSection`, `AddNeedForm`, `DeliveryLog`, `ExportButtons`; `h3.need-card__title` | colour `#FFB547` | 1.3 |
| `.need-card__urgency` | `NeedCard.tsx` "Urgency: …" line | colour `#FFB547` | 1.3 |
| `.board__active, .met-section__list` | `Board.tsx`, `MetSection.tsx` `ul` | `list-style: none; padding: 0; display: flex; flex-direction: column; gap: 1rem` | 2.2 |
| `.need-card` | `NeedCard.tsx` `li` | `border: 2px solid #7A6A55; border-radius: 8px; padding: 1rem` | 3.1 |
| `button, input, select` | all Controls (already carry inline `TOUCH_TARGET` `minWidth: 44, minHeight: 44`) | `min-width: 44px; min-height: 44px; max-width: 100%; font: inherit; colour #F2E8D5; background #121010; border: 1px solid #7A6A55` | 4.1, 2.3, 1.2 |
| `.lantern-header__name-form, .add-need__field, .need-card__delivery, .need-card__raise, .need-card__steps` | `Header.tsx`, `AddNeedForm.tsx`, `NeedCard.tsx` | `display: flex; flex-wrap: wrap; gap: 0.5rem` so controls wrap instead of overflowing | 2.3 |

The kit's Spirit Meter styles (`@revenant/kit/spirit-meter.css`, imported in `App.tsx`) are left alone; the stylesheet adds no rule under `.lantern-header__meter`.

Every selector above exists in the current markup. If the implementer finds one missing, the implementer reports it and leaves the view unchanged.

Readability at 320 CSS pixels also depends on a `<meta name="viewport" content="width=device-width, initial-scale=1">` tag in `apps/lantern/index.html`. That file is outside this change; if the tag is missing, the implementer reports it instead of editing it.

## Error handling

The stylesheet has no runtime behaviour. A missing selector or viewport tag is reported, not fixed in a view.

## Testing strategy

- `corepack pnpm typecheck` from the repo root must pass.
- `corepack pnpm test --run` from the repo root must pass, including the existing `apps/lantern/src/views.test.ts` and `apps/lantern/src/import-surface.test.ts`. The relative `./lantern.css` import is not a forbidden specifier, and the view tests do not load `main.tsx`.
- No property tests: a stylesheet has no input-dependent logic to generate cases for. Contrast ratios are checked by the table above.
