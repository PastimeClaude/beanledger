# BeanLedger

Coffee roaster production planner. Calculate batch requirements from orders.

## Overview

BeanLedger helps coffee roasters plan production:

- Import orders from CSV (ShipStation, batch exports)
- Manage roast groups (coffee families) and products (SKUs)
- Track leftovers from previous roasts
- Calculate green coffee needed and batches to roast
- Generate pick lists for packaging

## Data Model

- **Roast Group**: Coffee family with shared roast profile (e.g. "Sure Thing", "Nano Genji")
  - Batch type (standard 20.2lb, dark 19.8lb, decaf 10.73lb)
  - Roast loss percentage
  - Type (blend with components, or single origin)

- **Product**: Individual SKU with bag size (e.g. "Woodlawn Blend - 10oz")
  - Belongs to a roast group
  - Weight in pounds

- **Order**: Product + quantity

- **Leftover**: Roasted coffee remaining per group

## Workflow

1. Import orders via CSV
2. Orders aggregate by product → total pounds per roast group
3. Subtract leftovers → needed green coffee
4. Calculate batches to roast (accounting for roast loss)
5. Predict new leftovers after roast

## Tech Stack

- **Frontend**: SvelteKit 5 (with runes)
- **Backend**: SvelteKit server routes
- **Database**: PostgreSQL
- **Auth**: Session-based with scrypt password hashing
- **Testing**: Vitest unit tests for the business logic and CSV parsing; Playwright API and UI tests against a real Postgres, run in CI and before every release
- **Deployment**: Node.js 22, NixOS service

## Accounts

Signing up creates a tenant and its first **owner**. Owners invite others by
email as owner or staff from Settings → Team; staff use the planner but do not
manage accounts. Email verification, password reset, and invitations are
links sent by email, so the server needs a mail transport:

| Variable | Meaning |
|---|---|
| `MAIL_TRANSPORT` | `smtp` is required in production. In development, `console` (default, logs the message) and `file` (append to `MAIL_OUTBOX`; used by tests) are also available. |
| `SMTP_HOST` | SMTP hostname, without a URL scheme (e.g. `smtp.mailgun.org`; use the hostname for your Mailgun region). |
| `SMTP_PORT` | `587` for required STARTTLS or `465` for implicit TLS. Other ports also require STARTTLS. |
| `SMTP_USER` | SMTP login supplied by your mail provider. |
| `SMTP_PASSWORD` | SMTP password, supplied as-is without URL encoding. |
| `SMTP_URL` | Legacy alternative to the four separate fields; do not configure both. e.g. `smtps://user:pass@smtp.example.com:465` when `MAIL_TRANSPORT=smtp` |
| `MAIL_FROM` | sender address for SMTP |
| `ORIGIN` | public HTTPS origin used in emailed links; required in production, with no path, query, or credentials |
| `ADDRESS_HEADER` | the client-address header provided by a trusted reverse proxy, if used |

Failed logins are limited to 10 per 15 minutes per username and per address.
Resetting a password signs out every session for that user.
Signup requests are limited to five per address per 15 minutes, and verification
resends to five per unverified user per 15 minutes. These limits serialize
concurrent attempts in PostgreSQL. Users behind a shared address share the
signup limit.

For a hosted deployment, keep the Node listener private behind the configured
proxy, and use `ADDRESS_HEADER` only when that proxy strips or overwrites
client-supplied forwarding headers. Otherwise an attacker could spoof the
address used for rate limiting. These application limits are not a substitute
for an edge request limit or monitoring. Production account emails fail closed
if SMTP or the public HTTPS origin is missing; configure delivery before
enabling signup or account recovery. Test delivery and monitor errors.
Password reset requests return the same success response for known and unknown
addresses even if delivery fails; check server logs for delivery errors.

## Multi-Tenancy

BeanLedger supports multiple roaster companies (tenants) with complete data isolation:
- Each signup creates a new tenant
- Users belong to a tenant
- All data (roast groups, products, orders) is tenant-scoped
- Composite primary keys allow tenants to use same IDs independently

## Development

```bash
# Start PostgreSQL
docker compose up -d

# Apply schema
cat schema.sql | docker exec -i beanledger_db psql -U beanledger

# Seed demo data (optional)
cat seed.sql | docker exec -i beanledger_db psql -U beanledger

# Install dependencies
pnpm install

# Run dev server
pnpm dev

# Run tests
pnpm test              # Unit tests, run once
pnpm test:watch        # Watch mode
pnpm test:ui           # Interactive UI
pnpm test:e2e          # Playwright against a throwaway Postgres (needs Docker)
make check             # Type-check + unit + e2e, the same gate CI runs
```

After upgrading `@playwright/test`, run `pnpm exec playwright install chromium`
once so the matching browser build is present; CI does this on every run.

### Database migrations

`pnpm migrate` serializes cooperating runners with a PostgreSQL advisory lock
and applies each migration and its history record in one transaction. Migration
SQL must be transaction-compatible: do not include transaction control or
commands such as `CREATE INDEX CONCURRENTLY` that cannot run in a transaction.
The lock does not coordinate with older versions of the runner or manual schema
changes. Stop those before migrating, and verify a database backup and restore
before applying migrations in production. The runner does not repair any schema
changes left unrecorded by an earlier failed migration.

## Getting started

Roasteries with no roast days automatically see a five-step setup guide after
signing up or signing in. It links to Settings, Catalog, CSV Formats, and creating
a roast day. Closing or completing it saves dismissal per user and roastery in
that browser. Use **Getting started** on the dashboard to reopen it anytime,
including after a roast day has been created. No database migration is needed.

## Screenshot gallery

Run `pnpm screenshots` to capture desktop and mobile views using Playwright and
an isolated, disposable Docker PostgreSQL database. The suite creates a
fictional roastery and writes the gallery to `artifacts/screenshot-site/`.
It covers the main routes, the getting-started walkthrough, and key planner,
catalog and account screens. It does not connect to production data.

The **Publish screenshot gallery** GitHub Actions workflow runs manually and
publishes that generated gallery under `/screenshots/` on GitHub Pages, preserving
the existing design gallery. GitHub lists a manually
triggered workflow after its workflow file exists on the default branch. Review
the screenshots before publishing; the site is public. Only the whitelisted
screenshots and gallery HTML are included in the generated Pages artifact.

## Recent Updates

### 2026-03-21
- ✅ **CSV Import Tracking** - Track imported orders separately from manual entries
  - Import history shows filename, timestamp, and order count
  - Delete individual imports to undo mistakes without affecting manual orders
  - Production date picker restricted to today or earlier

### 2026-03-01
- ✅ **Roast Group CRUD UI** - Create, edit, delete roast groups via Catalog modal
- ✅ **Product Edit UI** - Edit product name, weight, and roast group assignment
- ✅ **Test Suite** - Vitest with 14 passing tests covering calc.ts business logic

## Duplicate review

Catalog → Review duplicates lists matching product names (case, whitespace, and
Unicode compatibility normalized) separately from nearby coffee weights within
2 g. Only active products are included; candidates disappear once edits or
archiving remove the matching name or nearby-weight condition. Review/edit and
archive actions preserve orders; there is no automatic merge, alias redirection, or weight correction.
New products and changed names return a 409 conflict for an existing normalized
name in the same tenant. Existing duplicate records remain editable without
changing their name, so they can still be reviewed and archived.

For nearby weights that are intentional, choose **Reviewed — difference is
intentional**. Migration `020_weight_reviews.sql` stores this acknowledgement
per tenant for the exact set of product IDs and weights. It survives reloads and
other browsers; changes to a weight or the set of candidate products require review again.
It does not dismiss matching product names, alter weights, or rewrite orders.
Open **Reviewed weight differences** and select **Review again** to undo it.
Stale submissions are rejected rather than acknowledging unseen changes.

Packaging entry explains that bags may share a size. Stock starts at 0; enter
your actual count when known. Different named bags can share a
whole-gram size. Reusing the same size and name (case-insensitive, ignoring outer
spaces), including an archived bag, returns 409 without changing stock. Inventory
corrections still use the existing stock editor. These are review candidates, not
proof that different coffees or bags are interchangeable. This first iteration
does not implement product merging, historical normalization, or an archived-bag
restoration UI. Name checking is application-level; the existing database exact
name constraint remains, but case/whitespace variants created concurrently are
not yet constrained at database level and remain visible in review.

## Browser workflow regression

`tests/e2e/roaster-workflow.spec.ts` drives the real UI through sign-in, batch and
bag inventory setup, product creation, custom CSV column mapping, an unmatched
product, importing orders, roast completion, and product archival. It checks
persisted order quantities and inventory independently through read-only API
requests. Inventory reversal remains covered by separate API tests. Only initial account
creation is fixture setup; business records are created through UI interactions.

Run this journey with Docker available:

```sh
pnpm test:e2e tests/e2e/roaster-workflow.spec.ts
```

The runner uses disposable PostgreSQL on port 5433 and the app on port 4173;
it does not touch the local development database on 5432. The existing CI job
runs it automatically with the rest of the suite on main pushes and pull requests.
Named steps and five screenshot attachments make failures and visual review easier.
Failures retain Playwright traces, screenshots, and browser video; CI uploads
`playwright-report` and `test-results` for seven days. Generated artifacts remain
outside source control.

To retain video of a successful run for later tutorial exploration:

```sh
E2E_VIDEO=1 pnpm test:e2e tests/e2e/roaster-workflow.spec.ts
```

Videos and attachments are in `test-results`. This is fast test footage, not a
finished tutorial: there is no narration, captioning, or presentation pacing yet.
Named steps can serve as chapters for a separate recording mode later.

## Product packaging assignments

Migration `016_product_packaging.sql` adds a tenant-scoped product-to-packaging
foreign key and three modes. Existing products are `legacy`: their whole-gram
weight matching remains unchanged until reviewed. `tracked` selects one bag
inventory item per sold unit, independently of coffee weight. `untracked` is an
explicit bulk/no-bag choice and never falls back to weight matching.

Catalog create/edit, Add New Product, and unmatched CSV product creation expose
this choice. Catalog labels legacy products “Needs review” and displays selected
bags, including archived bags that need reassignment. Create packaging inventory
first when no bags are available. Coffee weights and names are not rewritten.

For API compatibility, POST without either packaging field still creates a
legacy product; PUT omitting both preserves its existing assignment. New clients
should send `packaging_mode: "tracked"` with `packaging_type_id`, or
`packaging_mode: "untracked"` with a null ID. Invalid, inactive, and cross-tenant
choices return the same client error. The database also enforces tenant ownership.

Projections and completion share the same resolver. Assignment changes apply to
open orders. Completed-day and date-range consumption use `packaging_usage`, not
current product assignments. Reopening reverses the original committed usage;
subsequent completion uses the current assignment. Completion fails if an ordered
tracked product points to archived packaging. Legacy unmatched products retain
the previous behavior and are reported as unresolved for open days.

Deployment requires the normal migration before serving the updated application.
No historical inventory repair or automatic reassignment is performed. Existing
untracked/missing-bag details were not snapshotted, so completed reports cannot
reconstruct them reliably; the recorded consumption remains authoritative. Bag
labels remain current catalog labels, and historical coffee-weight calculations
still depend on product data. Migration `018_packaging_variants.sql` replaces
the one-bag-per-size constraint
with uniqueness by tenant, size, and normalized label. Existing bag IDs, product
assignments, and usage history are preserved. For example, a house 12 oz bag and
a cafe 12 oz bag can have separate inventory and explicit product assignments.
Legacy size matching resolves only when exactly one active bag fits; ambiguous
orders appear unresolved and block day completion until assigned in Catalog.

## TODO

### Core Features
- [x] CSV import tracking and selective deletion
- [ ] Batch size overrides per tenant
- [ ] Production date history/archive
- [ ] Edit/delete orders UI
- [ ] CSV export for pick lists
- [ ] Multiple production dates view

### Reports & Analytics
- [ ] Roast schedule timeline
- [ ] Green coffee inventory tracking
- [ ] Historical production metrics
- [ ] Cost tracking per roast

### Auth & User Management
- [x] User roles (owner, staff)
- [x] Email verification
- [x] Password reset flow
- [x] Expired-session cleanup
- [x] Invite team members
- [ ] Session renewal

### Technical
- [x] Migration scripts for schema changes
- [ ] Database backup/restore
- [ ] Error monitoring
- [ ] Performance optimization for large catalogs
- [ ] Mobile responsive design improvements
- [ ] Additional test coverage (API endpoints, CSV parsing)

## License

MIT

### SMTP configuration example

Install these settings in the server's private environment file, alongside the
existing application settings. Do not commit credentials to Git. Use your mail
provider's SMTP credentials, not its API key.

```dotenv
MAIL_TRANSPORT=smtp
SMTP_HOST=smtp.mailgun.org
SMTP_PORT=587
SMTP_USER=postmaster@mg.beanledger.coffee
SMTP_PASSWORD="replace-with-private-smtp-password"
MAIL_FROM="BeanLedger <hello@mg.beanledger.coffee>"
ORIGIN=https://beanledger.coffee
```

All four separate SMTP fields are required together. Remove `SMTP_URL` when
switching to them. Passwords are passed directly to Nodemailer; quote/escape them
as required by your environment-file loader, not as a URL. Port 465 uses implicit
TLS; other ports require STARTTLS and fail if the server cannot upgrade. Existing
`SMTP_URL` deployments keep their current behavior. Local `console` and `file`
transports are unchanged. This configures delivery only; creating provider
credentials and verifying a sender domain remain operator setup tasks.

## CSV name cleanup rules (spike)

In Catalog → CSV Formats, upload a sample and map the name/quantity columns,
then add optional **Name cleanup rules**. One JSON-style double-quoted pattern
per line, for example:

```text
"Grind: Whole Bean"
"appstle-selected-selling-plan: {number}"
```

Rules remove matching text from the resolved product name. Text and spaces match
exactly and case-sensitively. The only placeholder is `{number}`, matching a
complete sequence of ASCII digits, not a decimal. Each rule may contain one
placeholder and must include nonblank literal text. There are no wildcard or
regex operators; punctuation such as `.*` is literal. Escape an embedded quote
as `\"`. Unknown braces, malformed quoting and
empty rules are rejected. Limits: 20 rules, 300 characters per decoded pattern.

Rules run in listed order after column/template expansion and before aggregation
and product matching. All occurrences are removed; changed names have whitespace
collapsed and trimmed. Other punctuation remains literal, so include unwanted
separators in the pattern. Unchanged names retain their existing behavior.
Quantities are never modified. If cleanup empties any otherwise valid product
name, preview/import fails with its CSV record number; no orders are inserted.

The editor shows original/cleaned names before grouping and the resulting import
output. The import preview also shows changed names. Clearing rules and saving
turns cleanup off for future uploads. Existing orders and catalog names are not
rewritten. Rules live in the tenant-scoped format JSON; no schema migration or
new dependency is required. Formats without rules retain their existing behavior.
Legacy auto-detection has no saved cleanup rules.

These examples are synthetic; the roaster's original attached CSV was not
available in the shared chat. This spike has no row exclusion, editable names,
automatic rule inference, or catch-all wildcard. A numeric-only placeholder does
not recognize arbitrary alphanumeric IDs.

Validation:
`pnpm test`, `pnpm check`, `pnpm build:ci`, and
`CI=1 pnpm test:e2e csv-name-rules.spec.ts` (disposable local PostgreSQL).

## Bundles and subscription lineups

Catalog → Bundles creates an import mapping for a bundle's incoming CSV name
(case-insensitive, ignoring outer spaces). Keep that name distinct from product
names and import aliases; ambiguous names block bundle imports. Bundle names,
contents mode and quantity meaning are established at creation. Archive/restore
keeps history; use a new bundle for a different kind of offering.

- **Fixed** contents suit sampler packs. Choose existing products and a quantity
  for each, so every component uses its own coffee weight and packaging assignment.
- **Rotating** contents use distinct single-origin roast groups in ordered slots.
  The production date selects a lineup by its inclusive start and end dates.
  New rotating bundles have a start date and a repeat interval in days, weeks or
  months. Current and Next calculate dates from that anchor (October 1 every two
  weeks gives November 26–December 9, then December 10–23). Monthly schedules
  clamp to month end without drifting from the original day. Existing bundles
  without a schedule retain calendar half-month defaults. Saved lineup dates
  stay authoritative, including after changing the rotation schedule. Contents
  must still be assigned and saved for each window before importing.
  Edit either window's dates as needed;
  **Saved lineup** opens existing windows, including older ones.
  Ranges for the same bundle cannot overlap. The editor's current date uses UTC.
- **Quantity means bags:** each original subscription record takes one bag from
  each of the first N slots. Two records of quantity 2 become two bags of slot 1
  and two of slot 2. They are never combined into a four-slot subscription.
- **Quantity means packs:** multiply every component by the CSV quantity.
  Two three-product sample packs produce two bags of each product.

Configure a saved CSV format for bundles. Cleanup rules run before bundle name
matching, bundle expansion runs before ordinary-row aggregation. Subscription
exports must preserve one original row per subscription: already aggregated bag
counts cannot reveal which assortments were ordered. Only product components
are supported, not nested bundles or automatic coffee allocation.

The import screen previews the parent records and expanded products. Missing
lineups, archived/unavailable components, invalid bag counts and conflicting
names block confirmation of the whole import. If contents change after preview,
confirmation returns 409 and requires a new preview. For exports that already
include component products, choose **Already expanded — ignore bundle parent
lines**. This excludes configured parent names and imports the supplied products;
it does not reconstruct bundle packing or history. Choose the mode explicitly
based on the export structure—BeanLedger cannot infer whether a separate coffee
line belongs to a bundle or is an additional purchase.

Every contents save appends a revision, including its date range. The newest
revision replaces the previous range for future imports; existing imports retain
their selections. There is no lock workflow. Lineup edits warn how many imported
source lines retain earlier selections, and older revisions remain visible. Imported-coffee history shows bag quantities and last
production dates; these are not shipment confirmations. Recent-selection warnings
look at coffee roast groups in the previous two cycles, including saved selections
that were not imported. No stock forecasts or customer-level repeat tracking are
inferred.

Imports save a parent record with its original CSV record number, quantity,
selected revision, and component name/weight snapshots. Expanded orders reference
that record and participate in normal roast calculations and packaging consumption.
The Pick List includes bundle packing last when bundle orders exist. Uncheck
**Show bundle packing** to omit it; its bags remain included in normal totals. The source identifier is an internal CSV-line identity,
not a Shopify order/customer ID. Editing a lineup never remaps existing orders.
Individual bundle component edits/removals are blocked: delete the source import
and reimport corrected contents. Adding a manual product creates/updates a separate
ordinary order. Existing catalog-edit behavior still applies to planner calculations;
this feature does not freeze all historical product or packaging catalog metadata.

Migration **017_bundles.sql** adds bundle definitions, append-only lineup revisions,
imported parent records and a nullable order link. Existing orders are unchanged.
Run the normal migration before serving this application. Tenant-scoped foreign
keys keep revisions/imports/expanded orders together; deleting an import or roast
day removes its bundle import records. No production migration is performed by
the migration-free `pnpm build:ci` or the disposable-database test suite.
`pnpm dev` and `pnpm build` do run migrations against their configured database.

Migration **019_lineup_date_ranges.sql** adds revision date ranges and backfills
existing half-month lineups. The stable `cycle_start` key identifies a lineup even
when its dates change. Deploy both **018** and **019** with this feedback update:
run `pnpm migrate` against the intended database before serving the new app.

Validation: `pnpm test`, `pnpm check`, `pnpm build:ci`, and
`CI=1 pnpm test:e2e`. Bundle-specific browser/API coverage is in
`tests/e2e/bundles.spec.ts`; date/expansion tests are in `src/lib/bundles.test.ts`.

## Catalog feedback workflows

- **Aliases:** select individual rows or all visible search results, then archive
  or permanently delete the selection. Failed rows stay selected for retry;
  successful rows refresh. Archiving disables future matching without deleting
  the alias.
- **Information popovers:** use the information buttons for explanations in
  Catalog, bundles, CSV imports, and packaging. Open with click or keyboard;
  dismiss with Escape, the close button, or an outside click.
- **Product creation:** new products and roast groups use generated internal IDs.
  Existing IDs containing spaces or Unicode remain valid references. Duplicate
  product names return a useful conflict message, including when the existing
  product is archived; form values remain available for correction.

`tests/e2e/feedback-workflows.spec.ts` covers duplicate archival, alias bulk
actions and retry, help keyboard access, same-size packaging consumption and
reversal, custom lineup dates, and the reported BEAN BOX Elder Falla product
creation path with a legacy roast-group ID. Run it with:

```sh
CI=1 pnpm test:e2e feedback-workflows.spec.ts
```


## Feedback follow-up: bundles and printed pick lists

Bundle slots are cards with coffee weight and packaging details. **Filter by bag
size** narrows the available product choices without changing existing selections
or product weights. Already-selected single-origin roast groups are unavailable
in other rotating slots. The picker shows saved-lineup usage and recent-selection
warnings; each changed slot reports the imported source lines and bags that keep
an earlier coffee. Past lineups show the latest saved selection per window;
expand revisions to see earlier selections and their import counts. These are
imported selections, not verified shipments. No lock or green-stock forecasting
has been added.

The pick list follows the supplied print design:

1. Batch Pick List starts first and ends before the package section.
2. Package Size Summary and Package Pick Lists stay in the same section. Blends
   come first, then single origins; coffees are alphabetical within each type.
   Products default to largest actual coffee weight first, with a name-sort option.
3. Bundle Pick List starts on a new page, last, with one block per original CSV
   line, preserved contents, quantities, weights, and source filename when available.

Print headers repeat the roast date, and page footers include page numbers.
Long sections continue onto additional pages without clipping. Group headings
carry totals, rows have checkboxes, and the grand total counts distinct products
rather than order lines. Bundle contents are included in the package totals once.
The bundle section uses imported snapshots; ordinary product rows retain the
existing current-catalog calculation behavior.

Follow-up requires migration **020** before serving the updated app. Browser/API
coverage is in `tests/e2e/feedback-followup.spec.ts`, including failure/retry,
tenant isolation, review persistence/undo, same-size bags at zero stock, slot
warnings, preserved imports, and short/long print PDF artifacts.

### Product selection and external picking

Product selectors in manual orders, bundle slots, aliases and CSV mapping use
one searchable dropdown. Search matches word prefixes in product names, roast
groups and packaging labels, plus package sizes (for example, “Danche 10oz”).
Use arrow keys and Enter to select, or Escape to close without changing the choice.

In Catalog product creation/editing or CSV product creation, select **Exclude
from printed product pick lists (keep roast totals)** for products picked
externally, such as Trade orders. These products still contribute to roasting,
the Batch Pick List and packaging consumption. They are omitted from Package
Size Summary, Package Pick Lists and bundle packing components. Partially
external bundles identify that only the remaining components appear; wholly
external bundles are omitted. The current product setting controls printing.

Migration `021_bundle_schedules_and_pick_lists.sql` adds optional bundle schedule
fields and the product inclusion flag. Existing products remain included and
existing bundle dates and imported selections are preserved.

## Pre-roast and post-roast blends

Roast groups can define up to five blend components whose percentages total
100%. Pre-roast blends retain their existing calculations; optional green
components add a per-batch and daily scoop sheet to the Batch Pick List.

Post-roast blends roast each component separately and combine them by roasted
weight. Blended leftover is deducted first, followed by each component's own
leftover. Each component can override roast loss and rounds up to whole batches
using the blend's batch size. Extra output becomes component leftover. Component
names are independent of single-origin roast groups, even when names match.

The planner, Batch Pick List and finish-day dialog show component rows. Review
the leftover fields when finishing: existing entered amounts take precedence over
predictions, so confirm the actual amount remaining. Component IDs preserve
leftover associations across edits. Migration `022_blend_methods.sql` adds the
blend method and component-specific leftover keys; existing groups default to
pre-roast and existing leftover rows remain group-level.

The visual refresh uses shared branding and authentication layouts, square
controls, and a joined workspace toolbar. Reports no longer includes the
“Units by coffee weight” section; package-size information remains on pick lists.
Information buttons have spacing above and below, and help popup descriptions
are separated from their close controls.


### Bundle lineup workspace

The Bundles tab lists subscriptions and sampler packs beside their Current/Next
lineups. New rotating bundles offer weekly, every-two-weeks, and monthly cadences.
Existing custom and legacy schedules are preserved when renaming a bundle; choosing
a cadence explicitly changes defaults for future unsaved lineups. Saved lineup dates
and imported product snapshots remain unchanged. Past lineups indicate historical
selections, not shipment confirmation.

Product dropdowns float above scrolling dialogs and retain size/packaging details.
Search continues to match product names, roast groups, packaging, and bag sizes.
Sign-in, sign-out, invitations, and email verification refresh the shared account
state immediately. This update requires no additional database migration.


### Dynamic batches and packaging forecasts

Batch sizes can be fixed or dynamic (minimum/maximum green weight). Dynamic
batches split demand evenly using the fewest batches that fit a legal rounded
weight. Rounding applies to both limits: a maximum of 10.5 lb with a 1 lb
increment permits at most 10 lb per batch. Ranges with no legal rounded weight
are rejected, including when changing the roastery-wide rounding increment.
Post-roast blend scale-up is shown on the plan and carried into blended leftovers.
Existing batch sizes remain fixed. Startup migrations 023 and 024 add the batch
settings and per-roastery low-stock threshold.

Packaging forecasts estimate weeks remaining from completed usage over up to
8 weeks. Positive stock with no usage history has no forecast; zero or negative
projected stock always reports zero weeks and warns, even without history.
Forecasts are estimates, not supplier lead-time guarantees.

Bundles have Active/Archived views. Unused bundles can be deleted; bundles with
retained import lines must be archived to preserve orders. Archived source bundles
are identified on the roast plan. Deleting import history can make a bundle
eligible for deletion again.

### Roast day dates

BeanLedger has no workspace time zone setting. Use the roastery’s time zone
on the device running the planner. New days, the planner without a date,
bundle schedules and packaging forecasts use the browser’s local calendar.
An explicitly chosen date stays fixed. API clients should pass their local
YYYY-MM-DD as `today` to the bundles and packaging endpoints. Both default
to UTC when the client supplies no date.

### CSV upload limits

Files and pasted CSV accept up to 2 MiB (2,097,152 UTF-8 bytes) before
trimming. Preview and confirmation each allow 5 MiB (5,242,880 bytes)
for the complete JSON body, including escaping, mappings and metadata.
Split larger imports into batches with a header in each file.

Run the Node adapter with `BODY_SIZE_LIMIT=5M` and allow at least that
much request data in the reverse proxy. The adapter setting affects all
routes. Its default of 512 KiB can reject imports before validation.
