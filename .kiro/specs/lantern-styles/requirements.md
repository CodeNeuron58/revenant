# Requirements Document

## Introduction

Lantern renders unstyled today. This spec adds one stylesheet that gives the existing single screen a dark, readable, phone-friendly look. No view markup or behaviour changes.

## Glossary

- **Lantern_Stylesheet**: the file `apps/lantern/src/lantern.css`.
- **Lantern_Screen**: the page Lantern renders: header, Needs board, add-need form, delivery log and export buttons.
- **Need_Card**: the `li.need-card` element rendered for one need.
- **Control**: any `button`, `input` or `select` element on the Lantern_Screen.
- **Heading**: any `h1`, `h2` or `h3` element on the Lantern_Screen.
- **Urgency_Word**: the `p.need-card__urgency` text on a Need_Card.
- **Body_Text**: text on the Lantern_Screen that is not a Heading or an Urgency_Word.

## Requirements

### Requirement 1: Colours

**User Story:** As a volunteer reading the board at night, I want light text on a dark page, so that the board is easy to read and calm on the eyes.

#### Acceptance Criteria

1. THE Lantern_Stylesheet SHALL set a near-black page background colour.
2. THE Lantern_Stylesheet SHALL set a warm off-white colour for Body_Text with a contrast ratio of at least 4.5:1 against the page background.
3. THE Lantern_Stylesheet SHALL set an amber colour for every Heading and Urgency_Word with a contrast ratio of at least 4.5:1 against the page background.

### Requirement 2: Layout

**User Story:** As a volunteer on a phone, I want every part of the screen in one column, so that I can scroll down without zooming or panning.

#### Acceptance Criteria

1. THE Lantern_Stylesheet SHALL stack the header, Needs board, add-need form, delivery log and export buttons in one column in their rendered order.
2. THE Lantern_Stylesheet SHALL place vertical space of at least 16 CSS pixels between adjacent parts of the Lantern_Screen listed in criterion 2.1.
3. WHILE the viewport is 320 CSS pixels wide, THE Lantern_Screen SHALL render without horizontal scrolling.

### Requirement 3: Need cards

**User Story:** As a coordinator, I want each need to stand apart, so that I can tell needs apart at a glance.

#### Acceptance Criteria

1. THE Lantern_Stylesheet SHALL draw a visible border around every Need_Card.

### Requirement 4: Touch targets

**User Story:** As a volunteer wearing gloves, I want large controls, so that I can tap them reliably.

#### Acceptance Criteria

1. THE Lantern_Stylesheet SHALL keep every Control at least 44 by 44 CSS pixels.

### Requirement 5: Scope

**User Story:** As a maintainer, I want the change confined to styling, so that no behaviour or dependency changes.

#### Acceptance Criteria

1. THE Lantern app SHALL import the Lantern_Stylesheet exactly once, from `apps/lantern/src/main.tsx`.
2. THE Lantern app SHALL build with the dependencies already listed in its `package.json`.
3. THE change SHALL modify only `apps/lantern/src/lantern.css` and `apps/lantern/src/main.tsx`.
