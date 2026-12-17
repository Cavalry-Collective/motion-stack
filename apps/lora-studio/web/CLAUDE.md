# Frontend

The frontend contract — read before touching anything under `apps/lora-studio/web/`. Repo-wide rules (principles, worktree workflow, cross-app standards) live in the root `CLAUDE.md`; this file governs how the web frontend is structured. **If a stack pack is adopted (a single directory kept under `stacks/`), also read its `frontend.md` appendix before working here** — it adds the concrete bindings, and its conflict register wins over this file, for that stack only.

The frontend is organised along two axes that never blur: horizontal **layers** (what a piece of code *is* — store, service, page, component) and vertical **feature slices** (what business capability it serves). Components follow **atomic design** — see *Component structure* below.

## Project structure

Mirror this shape under `apps/lora-studio/web/src/`. It is **illustrative**: the toolchain is not yet chosen (see the root `CLAUDE.md`), so treat file extensions and framework specifics as examples, not mandates.

```
src/
  store/               # state layer — one slice per domain
  services/            # API clients — each domain mirrors a backend route group
  pages/               # screens (atomic "pages" tier) — compose organisms, no business logic
  components/
    atoms/             # smallest primitives, by type — Button, Input, Icon (on the headless lib)
    molecules/         # small compositions of atoms, by type — FormField, SearchBar, Card
    organisms/
      <feature>/       # feature-meaningful sections, grouped by feature — BidTable, SiteHeader
    templates/         # page-level layout scaffolds — the shared layout, page chrome
  i18n/                # one dictionary per language
  lib/                 # genuinely shared, side-effect-light helpers
  routes.<ext>         # the single central route registry
  tokens.<ext>         # the single design-token source
```

**Grouping is set by the tier, not by preference** (full rule in *Component structure*): `atoms/` and `molecules/` are grouped by type and shared globally — they carry no business vocabulary. `organisms/` are grouped by feature — they do. A feature's vertical slice spans `store/<feature>` + `services/<feature>` + `components/organisms/<feature>`, so it can be understood, changed, and removed as a unit. Promote code into `atoms/`/`molecules/` or `lib/` only once it is genuinely shared — never in anticipation of reuse.

## Layering

Each layer has one job, may depend only on the layers beneath it, and never reaches upward.

- **Store (`src/store/`)** — owns application state, one slice per domain. May depend on services. Never imports a page or renders anything.
- **Services (`src/services/`)** — own all data fetching and mutation; each domain mirrors a backend route group. **All network access lives here**, never in components. May depend on `lib/`. Never hold view state.
  - **API contract.** The backend endpoint contract (see *Endpoint contract* in `apps/lora-studio/api/CLAUDE.md`) is the single source of truth for request/response shapes and status codes. The service mirrors it; it never invents its own shape.
  - **Prefer a generated or shared contract artifact** (e.g. an OpenAPI/JSON-schema document the backend emits) over hand-copying when the toolchain supports it. When it doesn't, every contract change is one PR touching the backend endpoint and its mirroring service together.
  - **Validate responses against the declared shape** so a contract break surfaces as a typed error feeding the `error` state — not an undefined-field render.
- **Pages (`src/pages/`)** — compose organisms into a screen (the atomic *pages* tier). **Hold no business logic**; they wire data from store/services into components. Never fetch directly or embed reusable UI inline.
- **Templates (`src/components/templates/`)** — page-level layout scaffolds (the one shared layout, page chrome). May use organisms and primitives; hold no business logic. See *Page layout & design tokens*.
- **Organisms (`src/components/organisms/<feature>/`)** — compose atoms and molecules into a feature-meaningful section. May use `atoms/`, `molecules/`, and `lib/`. Never imported by a primitive.
- **Shared primitives (`atoms/`, `molecules/`)** — the reusable base. Depend only on the UI library and the design tokens. Never know about a feature or page.

**Every data-backed screen handles the same four states the same way: loading / error / empty / success.**

- **An empty state is designed, not blank.** Say why there's nothing and offer the next action. The cases differ in copy and CTA: first-run ("create your first X"), no-results (offer to clear filters), access-restricted (explain the missing permission). A failed data load is an **error** state with a retry — never an empty state.

## URL routing

A route is part of the app's public contract; a file path is an implementation detail. Keep the two separate: browser URLs stay clean and human-meaningful and never expose internal build/source paths (no `/src/` or `/pages/` in the address bar).

- **One central registry.** Every route lives in a single routing config (`routes.<ext>`), registered the moment its page is created — never ship a page without its route entry. Reading `routes.<ext>` is how you audit routing; do not maintain a second route→URL list anywhere. A CI check in the spirit of the i18n key-parity check can enforce completeness.
- **Build URLs through the registry, never by hand.** Resolve links and redirects from named routes, not concatenated strings — internal structure can't leak into a URL, and renaming a route updates every link at once.
- **Shareable state lives in the URL.** State a user expects a link, refresh, or back-button to preserve — filters, active tab, page, selected record — goes in the URL (path or query), not the store.

## Design guide — the visual keystone (confirm before building UI)

The project's visual system lives in the design guide (`design/design-guide.html`): the design principles, every foundation (colour, type, spacing, layout, shape, surfaces, motion, iconography, states/focus, accessibility, content, data formatting), and the composition chapters (screen archetypes, tables & grids, forms, view states & feedback) — rendered live from the single token source (`design/tokens.css`, the seed for the app's `tokens.<ext>`). It ships with foundations only, because a template cannot know a project's components. A project hydrates it: see *Hydrating the design guide* below.

- **The guide is a gate.** For a new project or a rebrand, no screen or component work starts until the guide reflects the brand, has been reviewed in a browser, and is signed off — record the sign-off as a line in root `CLAUDE.md` **Learnings** (who confirmed, guide version/date). Once the system is established, small additions don't re-gate — but a new foundational token lands in the guide first.
- **Customise by editing tokens, not screens.** A rebrand edits the primitive token tier; the semantic tier and the whole guide re-derive from it.
- **The guide binds components without prescribing them.** Every component consumes semantic tokens, follows the guide's state ladder and focus spec, and meets its accessibility floor. Within a project, every shared primitive earns a specimen in that project's guide (see *Hydrating the design guide*). A pattern that recurs across *projects* is promoted back into the template's guide.

### Hydrating the design guide

The guide arrives as foundations and is filled in per project, in two moves.

**1. Reconcile the guide with the chosen approach.** Once *UI component approach* is settled, re-read the sections that describe how components look and behave: states & focus, shape, surfaces & elevation, motion, density, tables & grids, forms, view states. A styled kit arrives with its own answers to several of them. For each mismatch, either theme the kit onto the guide's answer or amend the guide to the kit's. This feeds the sign-off in *The guide is a gate*; it is not a second approval step.

**2. Populate *Components* with the project's real components.** As each shared primitive lands in `atoms/` or `molecules/`, add a specimen to the guide's *Components* chapter under its layer in the component hierarchy (atoms or molecules): the component rendered from the project's own tokens, with its variants and states. The guide then answers the existing-component rungs of its own reuse order ("does the app already have it?") instead of sending the reader to the code. Update the specimen in the same change that adds or alters a primitive; a specimen that has drifted from the app is worse than no specimen. Organisms are feature-specific and stay out of the guide.

**Open the guide for the user whenever either move finishes.** Launch the rendered `design/design-guide.html` in a browser and say what changed. The guide is reviewed as a rendered page, never as source or a diff — a token that resolves wrong, a specimen that has drifted, and a broken state ladder are all invisible in a diff. Do not treat a hydration or reconciliation as complete until the user has seen it.

**Review specimens zoomed, not only full-page.** A full-page capture hides glyph-level defects. Inspect each composed specimen at ~2× and judge it as a screenshot of the shipped product: icon-to-text proportion, control size against the context's density (dense toolbars use the sm control token), one type size per element class within a row, vertical centring of every inline element, and column alignment. Compare against the component set's defaults before signing off.

A stack pack may bind move 2 to a component workshop (Storybook or equivalent) rendered against the same tokens. The guide remains the single reviewable page either way.

**Never-violate gates** (the named guide chapter is canonical):

1. Every colour, size, space, and duration resolves to a semantic token — a hex or px literal in a screen is a defect (guide → *Tokens*).
2. Pick the screen archetype before building any screen — its zones, page rhythm, and width are fixed, never re-derived per page (guide → *Screen archetypes*).
3. Surfaces follow the ladder: no card-like container inside another; separate in order whitespace → background shift → border → divider (guide → *Surfaces & elevation*). Nested surfaces and border rules live in guide → *Shape*.
4. Reuse first: archetype → documented pattern → existing organism/molecule/atom → extend a component → generate from a component library against these tokens → only then new, with the PR recording why nothing fit (guide → *Components*).
5. One density app-wide, set at the token layer — never mixed within a page (guide → *Screen archetypes*).
6. Tables, forms, and view states follow the composition patterns — the pattern outranks the component library's defaults (guide → *Tables & grids*, *Forms*, *View states & feedback*). A working table ships the standard kit (search, sort, column filters, pagination, column customisation, selection) by default; dropping a capability is the recorded decision.

**Existing screens are the baseline for tweak work.** Before changing an existing screen, inspect the current implementation in the affected state and viewport, using the running app or the review context already supplied with the request. Treat the request as a delta, not permission to redesign: preserve its layout, hierarchy, spacing, typography, component variants, copy, states, and responsive behaviour unless the request explicitly changes them. A tweak never re-derives the screen from the design guide or its original mockup; the existing app is the reference.

## UI component approach (decide with the user before building UI)

How much of the component layer the project writes is a Day-1 decision, and it belongs to the user. **Ask before the first screen or component is built; never pick silently.** When the user has no preference, record option 2 (the copy-in set) as the default. Record the answer as a line in root `CLAUDE.md` **Learnings**: which option, one sentence of reasoning, the date. Then reconcile the design guide with the answer and get it accepted before screen work starts (*Hydrating the design guide* above).

**This project: option 1.** Radix primitives wrapped as `atoms/` and `molecules/`, with `cva` variants over the project's tokens and `lucide-react` icons. It has been in use since the first screens were built; confirmed by the user on 2026-10-25.

Three options:

1. **Headless primitives with an own styled layer.** Unstyled behavioural primitives (Radix or equivalent) wrapped as `atoms/` that map the project's tokens. It suits a project that wants to own every line of its styled layer rather than start from generated files.
2. **Copy-in component set — the default when the user has no preference.** A generator (shadcn/ui or an equivalent port for the stack) writes headless-plus-styling files into `atoms/`, which the project then owns and edits. Same dependencies as option 1, with the code written for you. The design guide's semantic tier already uses shadcn's theme vocabulary (`design/tokens.css`), so generated components consume the project's tokens without renaming. The web stack packs default to this option. The wechat pack names no UI foundation, so on that stack the Day-1 decision picks one explicitly.
3. **Styled component kit.** A themed library (MUI, Mantine, Chakra, Ant) supplies finished components. It suits an internal or admin tool where shipping speed outranks brand fidelity, or a project with no bespoke design guide.

**The deciding question is how far the project's design guide sits from the kit's defaults.** A styled kit ships its own colour ramp, spacing scale, and component appearance. Where the guide is close to those, option 3 removes real work. Where the guide is bespoke, the project overrides the kit on every screen, which is more work than writing the styled layer and harder to review. Measure rather than assume: a hand-written `atoms/` tier usually runs a few hundred lines in total, well under the size of a single feature's organisms.

Whichever option is chosen:

- **Take behaviour from a library and write only the appearance.** Focus management, keyboard handling, widget ARIA, table state, and date and timezone maths come from a library (root `CLAUDE.md` → *Don't reinvent existing solutions*). Spacing, colour, and variants come from the project's tokens.
- **Never mix two foundations.** One library owns a given widget; a second library for the same widget is a defect.
- **The design guide still gates the work.** A styled kit is themed onto the project's tokens; it is never accepted at its own defaults.
- **Options 1 and 2 leave *Component structure* as written.** Option 3 substitutes the kit for the headless foundation named there, keeps the atomic tiers and the DRY gate unchanged, and is a deviation from the adopted stack pack's UI binding — say so in the same Learnings line.

**Add a specialised library when a need is behavioural and hard, whichever option is in force.** A headless table library once a table needs sort, filter, pagination, column visibility, or selection (the standard kit in *Design guide* gate 6). A date library at the first formatting or timezone need. Neither depends on the choice above.

## Page layout & design tokens

Two things make every screen feel like one product: a single shared layout and a single token source. A page author composes the layout and reaches for tokens — and never re-decides spacing, colour, or navigation.

**Primary form factor:** `desktop-first` — internal tool, used at a desk; still holds at the 320 px responsive baseline (*Responsive layout* below). This choice drives the default navigation pattern and which furniture the shared layout carries.

**One shared layout.** Every page builds on the shared layout components: header/navigation, page chrome, gutters, background, and the navigation pattern for the declared form factor. The page provides content; the layout owns the frame — never hand-roll a page shell. The layout owns every clearance and inset: fixed/sticky chrome reserves its space through one clearance token (composed once with its safe-area inset), and top-spacing variants are a prop the layout offers — a page picks one, never re-derives the padding.

**Layouts are responsive by default** — content reflows without horizontal scroll or clipping across the declared viewport range; no fixed pixel widths that break it.

**One token source, three tiers.** All spacing, colour, typography, radius, and elevation come from the single token source, never hardcoded per page:

1. **Primitive tokens** — raw, context-free values (`--red-400`, `--space-3`).
2. **Semantic tokens** — primitives mapped to meaning (`--background`, `--gutter-screen`, `--header-clearance`); colour roles follow shadcn/ui's theme vocabulary so copy-in components consume these tokens without renaming (guide → *Tokens*). Components reference these (plus form-factor tokens such as `--bottom-nav-clearance` only when mobile is the primary form factor).
3. **Component tokens** — per-component overrides, only where genuinely needed.

Pages and components consume **semantic** tokens; they never reach past them to a raw primitive. In `src/styles/globals.css` the semantic roles live in `:root` under their design-guide names and are mapped into Tailwind's namespaces by `@theme inline` — `inline` is load-bearing, because it emits `var(--card)` into the utility instead of baking the light value, which is what lets the dark block retheme every screen by overriding one variable. Note `--accent` is shadcn's accent, the quiet hover/selected surface; the CTA is `--primary`.

**A token's committed value must match its documented scale.** Check the token file against its declared scale, in the spirit of the i18n key-parity check.

## Responsive layout

These rules keep the "responsive by default" promise, whatever the primary form factor. Fix each failure with a primitive or token applied once — never a per-page tweak. (Concrete idioms per CSS toolchain: the active stack pack.)

- **Author from the smallest supported width up.** The floor is WCAG Reflow: no sideways scroll or lost content at **320 CSS px**, and the layout survives **200% text zoom**.
- **Prefer intrinsic sizing; breakpoints last.** Fluid type/space and self-wrapping grids adapt between breakpoints; a reusable component adapts to its container's width, not the viewport's. Add a viewport breakpoint only for a real page-level layout change.
- **No horizontal overflow at the minimum width.** Atomic values (phone numbers, IDs, amounts) never wrap mid-token — bake no-wrap into the shared inline-value primitive. Long free text wraps or truncates, never pushes width (a flex/grid child needs `min-width: 0` to shrink). Wide tables and code blocks scroll inside their own box, never the page.
- **Reserve space for fixed/sticky chrome with one semantic token** (`--header-clearance`), applied by the shared layout — never re-measured per page.
- **Size full-bleed sections to content, not the viewport** — a content-driven min-height plus vertical padding, never `100vh`. Where something must truly fill the viewport prefer `svh` over `vh`, and `dvh` only to deliberately track the browser chrome.
- **Treat configurable copy as variable-length.** Any admin/CMS-editable string must survive a one-word and a three-line value without clipping or colliding with chrome; balance headings by default.
- **Multi-field rows collapse to full-width below the breakpoint,** each field keeping a min-width that leaves its content legible.
- **Adapt by disclosure, never by hiding meaning** — if navigation doesn't fit, collapse it into a menu; don't drop destinations or actions on small screens.

## Navigation chrome, overlays & scroll

Persistent chrome (a bottom nav, a sticky header), overlays, and client-side route changes recur as rework in an SPA — fix each at the root, not per screen.

- **Render overlays and fixed chrome in a top-level portal** — an ancestor's `transform` or low `z-index` otherwise drags or buries them (fixed bars sliding with page transitions; sheets rendering under the nav).
- **Reset or restore scroll in an effect keyed on the actual route/view change,** not at the navigation call; a keep-alive surface has one explicit scroll owner. Otherwise a newly-shown view inherits the previous one's scroll offset.
- **Global-nav visibility is a denylist of chrome-less routes, not an allowlist** — a new screen keeps the nav by default; only auth/legal/full-screen-editor routes opt out.
- **Under the soft keyboard, a flex column scrolls — it does not squeeze:** the scroll region is `overflow-y: auto`; non-shrinkable panels are `flex-shrink: 0`. Otherwise panels collapse to a clipped sliver when the keyboard opens.

## Visual quality bar

Tokens say where values come from; this says which values are good. Checkable per screen:

- **Type.** One modular type scale in the token source; at most 2 font families, ~4 sizes and ~2 weights per screen; body copy capped at ~60–75ch. A new size is a new scale step in tokens, not a one-off value in a component.
- **Spacing.** Every margin/padding/gap resolves to a step on the spacing scale. If the scale can't express it, fix the scale, not the instance.
- **Hierarchy.** Exactly one primary (filled) action per view; everything else is secondary/tertiary. One H1 per page; heading levels nest in order and never skip.
- **Colour.** Semantic intent tokens for meaning (success/warning/destructive/info), always paired with text or an icon — never colour alone. Limit tinted surfaces so the single primary CTA stays the most prominent element.
- **Alignment & density.** Content aligns to the shared layout's grid and gutters — no per-screen one-off gutters. Density follows the declared primary form factor and stays consistent within a view.

## Interaction feedback & perceived performance

- **Every actionable control shows its state from tokens.** Pressed/active, focus-visible, and disabled states live on the shared `atoms/`/`molecules/` primitives, not per page. Hover is a pointer-device affordance; on touch, the pressed state carries the feedback — never leave a tap without visible response. Surface the UI foundation's focus-visible; don't suppress it.
- **In-flight feedback stays on the control that triggered the action.** Disable the control and show an inline busy indicator there — never blank the whole screen for a local action. Full-screen/section loading is for a screen's initial data fetch only (the `loading` state above).
- **Prefer optimistic updates for low-risk mutations** (toggles, reorders, favourites) with rollback and an error message on failure; reserve blocking spinners for genuinely blocking waits.
- **Initial content load uses skeletons that match the final layout;** short indeterminate waits use a spinner. Don't layout-shift from spinner to content.
- **Render everything the screen already has; skeleton only what is genuinely still due.** A skeleton is for a value no one has read yet — never for text the app can already produce. In practice that means the page header, section headings, tab and step labels, table column headings, toolbars, field labels, and any value already held in a parent's data all draw immediately, and the placeholder shrinks to the rows or figures still in flight. Two failure modes to check for by name: **skeletoning the known** (a step title that comes from the URL through the dictionary, a section heading fixed by the route) and **asserting the unknown** (rendering `items.length` as "0 images", or a status badge that reads "generating" or "failed" because the fetch hasn't landed). Both are defects. Ask of every placeholder: *if this request never returned, is this box the only honest thing to draw here?*
- **Avoid indicator flicker:** delay a busy indicator ~150 ms and keep it visible a small minimum once shown; debounce live search/filter input ~250 ms. Defaults a project may tune, not magic numbers.
- **Move focus deliberately after a navigational or destructive action** — to the next logical element, the confirmation, or back to the trigger after a modal closes — so keyboard and screen-reader users aren't dropped at the top of the document.

## Forms

- **Validation timing.** No field error before the user has interacted with that field. Validate a field on blur after first interaction, and the whole form on submit. Once a field shows an error, re-validate it on change so the error clears the moment it's fixed. Never error-shout on first keystroke.
- **Error placement & a11y.** Each field's error is inline, adjacent to the field, associated via `aria-describedby`, and conveyed by more than colour. On a failed submit, move focus to the first invalid field.
- **Destructive actions.** An explicit confirm step that names the consequence ("Delete 3 invoices?"). Irreversible/high-risk actions require deliberate confirmation (typed value or equivalent), never a bare button.
- **Unsaved-changes guard.** Warn before discarding meaningful unsaved edits — on in-app route changes and browser unload/refresh. Don't prompt for trivial inputs (e.g. a search box).
- **Submit handling.** Disable the submit control while in flight and prevent re-submission; surface progress through the shared loading/error/success convention, not a per-form one.

## Microcopy & content

- **Capitalization is uniform.** One convention project-wide; default to sentence case for all UI text except proper nouns.
- **Action labels are verb-first and specific.** "Save changes", "Delete invoice", "Send invite" — not "OK", "Submit", or "Yes".
- **Error copy is user-facing and actionable.** What happened, why if known, what to do next. Blame-free; never exposes stack traces, status codes, internal identifiers, or raw exception text. (Distinct from the backend's error mapping; this governs what the user reads.)
- **Empty/loading/success copy is concise and human** — this governs the wording of the four states.
- **Keep user-facing copy centralized and reviewable** — in the i18n dictionaries (multilingual) or one strings module (single-language). No hardcoded display literals in components. (Planned-screen copy still comes from the design mockups; these rules govern the microcopy agents would otherwise invent — errors, empties, confirmations, labels.)

## Component structure — atomic design

Consistency comes from reuse, not per-screen discipline. Every component sits in one of five atomic tiers, built over the UI foundation chosen in *UI component approach*. The foundation is a dependency, not a folder, and it is never skipped: it solves focus management, keyboard handling, and widget-level ARIA for the components routed through it (not page-level a11y; see *Accessibility baseline*). Under options 1 and 2 that foundation is an unstyled headless library; under option 3 it is the styled kit.

1. **Atoms** (`components/atoms/`) — the smallest primitives, each mapping the project's tokens onto the foundation: `<Button>`, `<Input>`, `<Icon>`, `<Label>`.
2. **Molecules** (`components/molecules/`) — small, still-generic compositions of atoms: `<FormField>` (label + input + error), `<SearchBar>`, `<Card>`.
3. **Organisms** (`components/organisms/<feature>/`) — larger, feature-meaningful sections: `<BidTable>`, `<RegistrationForm>`, `<SiteHeader>`.
4. **Templates** (`components/templates/`) — page-level layout scaffolds without real data: the one shared layout, page chrome.
5. **Pages** (`src/pages/`) — a template filled with real data; holds no business logic (see *Layering*).

**Grouping is decided by the tier, not by taste:** atoms and molecules are grouped by type and live globally — no business vocabulary (a "billing button" is a smell). Organisms are grouped by feature — they carry domain meaning, so the removable-slice property lives there (mirroring the backend's `shared/` + `modules/<feature>/` shape). The test is business meaning: speaks the business's language → organism; doesn't → atom or molecule.

**The DRY gate — the UI must be *actually* DRY:**

- **Reuse components and compositions.** Before adding or changing a UI action, search the same feature and then the app for the most comparable existing instance of that action or composition. Reusing the same atom is not sufficient: in comparable contexts, also match placement, density, label shape, loading/disabled behaviour, and responsive treatment. If the new instance deliberately differs, record the contextual reason.
- **One owner at the second comparable instance.** When the same semantic composition appears twice in comparable contexts, give it one implementation in the same change: reuse or extend the owning molecule/organism, or extract one at the appropriate tier. Share a coherent interaction, not merely a bundle of matching classes. If the contexts require meaningfully different behaviour, keep them separate and document the distinction.
- **Never build a one-off.** Every header, button, input, modal, table, or icon button is the shared organism/primitive — never hand-rolled. Wrap from the start, even before a component is widely reused, so a later token/behaviour change lands everywhere at once.
- **No feature-specific atoms or molecules.** Genuinely generic → global `molecules/`; carries business meaning → organism. Nothing in between — this one rule stops the shared tiers re-fragmenting per feature.
- **Audit for duplication periodically** (in the spirit of the i18n key-parity check): two components that render the same thing are a defect to merge.

## Accessibility baseline

Non-negotiable. The UI library covers a11y only for widgets routed through it; everything below is the page author's responsibility.

- **Colour contrast.** Semantic colour tokens meet WCAG 2.1 AA against their intended background — 4.5:1 body text, 3:1 large text and UI/graphical boundaries. A constraint on the token set.
- **Keyboard operability.** Every interactive element is keyboard-reachable and operable; keep a visible focus indicator — never remove the outline without a token-based replacement.
- **Focus management.** Logical focus order; modals trap focus and restore it to the trigger on close.
- **Labels & alt text.** All inputs have associated labels; icon-only controls have an accessible name. Images carry alt text or are explicitly marked decorative.
- **Structure.** One H1 per page, no skipped heading levels, correct landmark regions.
- **Motion.** Honour `prefers-reduced-motion`; never convey essential feedback by motion alone.
- **State announcement.** Never by colour alone; announce dynamic updates via a live region or managed focus.
- **Touch targets** ~44×44px minimum on touch-primary form factors (tied to the declared form factor; not mandated for desktop-primary tools).
- **Reflow & zoom.** The 320 CSS px / 200% zoom floor from *Responsive layout* (WCAG 1.4.10 / 1.4.4). Content that genuinely needs two-dimensional layout (data tables, maps) scrolls inside its own box, not the page.

An automated a11y check (axe/lighthouse-style) belongs in CI alongside lint/test/build — but automation is the floor; it catches only a fraction of these rules.

## Internationalisation (if multilingual)

One language is the **reference**; every other language stays in exact parity with it.

- Dictionaries live under `src/i18n/`, one per language.
- **Add every new key to every language file in the same change** — never let dictionaries drift.
- **Run a key-parity check in CI** that fails on any key missing from a locale *or* present in a locale but absent from the reference. Both directions are drift.
- **Name keys by meaning, not location** (`order.confirm_button`, not `page3.btn`), so a key survives a redesign.

## Coding standards

- **Never reimplement what the UI library already gives you.** Typography, buttons, inputs, and the like are built on the library chosen in *UI component approach*, wrapped through the shared `atoms/`/`molecules/` tier — never hand-rolled. A bespoke `<Button>` duplicating the library's is the canonical mistake: it fragments styling, drops the accessibility the library solved, and drifts over time.
- **Cross-cutting concerns belong in shared hooks/services.** Wrap repeated API/auth/error-reporting plumbing once and reuse it; don't copy it into every page.
- **Don't accumulate one-off helpers in `src/lib/`.** Co-locate a helper with its only caller until reuse actually appears; `lib/` is for genuinely shared, side-effect-light code.
- **Use libraries instead of hand-rolling — especially for dates.** See *Don't reinvent existing solutions* in the root `CLAUDE.md` Principles (the canonical statement of this rule).
- **One shared formatting helper for dates, numbers, and currency** — locale and timezone pinned; never inline per-component formatting.

Security baseline:

- **No secrets in the bundle.** The SPA bundle ships to the client fully readable; anything secret stays server-side, behind a backend endpoint that holds the credential.
- **Treat rendered data as untrusted.** Rely on the framework's default escaping and never bypass it (no raw-HTML injection with unsanitised input).
- **Auth tokens live in one place** — the one agreed store/service (see *Layering*), never scattered across components or hand-read from storage in views. The default transport is an HTTP-only cookie set by the backend (see its *Security baseline*); never keep session tokens in `localStorage` unless the active stack pack registers otherwise.
- **Security response headers are part of the app.** The backend *Security baseline*'s header rule (hardening headers + CSP, shipped report-only first, then promoted to enforcing) applies at this app's framework header layer. Frontend-specific bar: allow-list only the origins the app actually loads; never fall back to `unsafe-inline`/`*` to silence a report.

## Versioning / build identity

A deployed SPA is cached, so a user can sit on a stale bundle indefinitely after a release. The running build must be identifiable and updatable:

- **Make the version visible.** Render an unobtrusive `v<version>` tag (e.g. the login footer), sourced from `apps/lora-studio/web/package.json` at build time. Bump the version on every release (semver).
- **Give users a way off a stale bundle.** Detect when the running build differs from the deployed one (poll a build-stamped `version.json`, or react to a new service worker), then show a dismissible "Refresh to update" banner. Let the user choose when to reload; never force a reload that could interrupt work.

## Cross-app conventions

These bind the frontend to the backend's cross-cutting machinery. All three live in shared hooks/services (see *Coding standards*), never per screen.

- **Correlation id is never discarded.** The backend returns a correlation id on every response (`x-correlation-id` header; errors also carry `error.correlationId` — the envelope is pinned in *Error responses*, `apps/lora-studio/api/CLAUDE.md`). The shared error path reads it from a failed response, shows it unobtrusively in the error UI ("Error reference: `<id>`") for a server (5xx) or unexpected failure so it can be quoted in a support report, leaves it off a refused request (4xx) whose message already says what to change, and attaches it to client-side error/telemetry reports.
- **Session & auth UX.** One shared services-layer interceptor handles auth responses — no page implements its own 401 redirect. On **401**: send to login, preserve the requested URL, return there after sign-in. On **403**: render the shared "forbidden" state — don't bounce to login. Guard against redirect loops (never redirect the login route itself; cap repeats). On sign-out, clear client/store state so no stale authenticated data lingers. Token/session refresh is one shared concern, not per request.
- **Analytics & events (if the project ships product analytics).** Emit through a single shared service/hook, never inline in components. Event names follow a documented by-meaning taxonomy (`order.checkout_started`, not `page3.click`), so events survive a redesign. A UI story that emits analytics names its key events in the spec. Stay vendor-agnostic; don't pin an analytics SDK.

## Testing

- **Store slices & `lib/` helpers** — plain unit tests.
- **Services** — network mocked at the edge: assert request shape and response/error mapping, never by stubbing internal methods.
- **Organisms** — test behaviour, not markup. Test the four states (loading/error/empty/success) once in the shared state components. In e2e tests, cover a screen's error and empty states as variants of its user flow (root *Testing*).
- **No broad DOM snapshots.** Snapshot the data a component receives, not its rendered output — markup snapshots lock in structure and produce noise on every refactor.
- **At least one automated check runs at a narrow viewport.** Run the e2e suite (or a representative subset) at the minimum supported width as well as the primary — a suite pinned to one desktop width is how mobile-layout regressions ship. (Concrete mechanism: the active stack pack.)

## Verifying a change

Run it; don't infer from reading the code.

- **A new screen's initial build is verified against its `design/` mockup** — render it and look (a screenshot or equivalent). No mockup? Sketch the screen in the feature's spec and get it approved there first — never invent UI for a non-trivial new screen silently. Later iterations verify against the running app, not the mockup. (Full loop + mockup inventory: `design/README.md`.)
- Start the dev server and load the touched screen.
- For a tweak to an existing screen, reuse the running screen or supplied review capture as the baseline; no separate before/after capture is required. Confirm the requested delta is present and unrelated visual structure is unchanged.
- Force all four states to render (loading/error/empty/success) — don't just read the code.
- One keyboard-only pass: tab order sane, focus visible, Esc/Enter work on any modal or dialog.
- Exercise the screen at the declared primary form factor, **and at ~320 px and 200% zoom** — confirm nothing overflows, clips, or forces horizontal scroll, and fixed chrome doesn't overlap content (force it; don't infer safety from the classes).
- **State what you observed** (which states you exercised, what you saw), not just that you ran it.
