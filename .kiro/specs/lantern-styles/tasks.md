# Implementation Plan: Lantern styles

## Overview

Add one stylesheet to Lantern and import it once. Styling only; no view markup or behaviour changes.

## Tasks

- [x] 1. Add the Lantern stylesheet
  - Do not change packages/kit, the sync server, or Exquisite Corpse. Do not commit docs/kiro-journal.md. Do not push.
  - Create apps/lantern/src/lantern.css and import it once from apps/lantern/src/main.tsx.
  - The page background is near-black, the text is warm off-white, and headings and urgency words use amber (values and selectors in design.md).
  - Stack the header, board, add-need form, delivery log, and export buttons in one column with space between them.
  - Each need is a card with a visible border.
  - Buttons and inputs stay at least 44 by 44 pixels.
  - The page must be readable on a phone without horizontal scrolling.
  - Do not add a new dependency.
  - Only lantern.css and main.tsx change. Do not change any view's markup or behaviour; style what the views already render. If a required selector does not exist in the markup, report it instead of editing a view.
  - From the repo root run corepack pnpm typecheck and then corepack pnpm test --run as two separate commands. If either fails, stop.
  - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 3.1, 4.1, 5.1, 5.2, 5.3_

## Notes

- design.md lists the hex values, their contrast ratios, and the existing selectors the stylesheet targets.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] }
  ]
}
```
