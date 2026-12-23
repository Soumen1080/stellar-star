# Stellar Star development backlog

60 issues in three groups. Issues 01–17 follow the order of [the repair report](repiar.md). Issues 18–22 cover the current trip and demo flows. Issues 23–60 define [Trips View](#trips-view).

Each estimate is for one developer and includes implementation and focused tests. It excludes external approvals and waiting for travel suppliers. File paths are relative to the repository root. A plus sign before a path marks a proposed new file. The file lists identify the main implementation and test locations. The numbers are local to this document.

## Repair report follow-up

The November report is historical. The current tree already includes several fixes. Reproduce each reported failure first, keep working fixes, and add the missing regression coverage. If coverage already exists, record the passing check in the report and close that item.

### 01. Verify that middleware lets the homepage load on a clean start

The nonce generator now uses Web Crypto. Start the app without a build cache and request the homepage twice through middleware. Check for successful responses, distinct nonces and a matching script policy for each response. Keep Node-only imports out of the middleware dependency tree.

A visitor can receive a page that looks complete even when the browser has blocked the scripts needed to connect a wallet. Cover that failure by loading the actual page in a browser, waiting for hydration and opening the mobile navigation. Capture policy violations from the browser so a failed interaction can be traced to a blocked resource.

Compare each response header with the nonce attached to an executable script in that same document. Run the comparison against two independent page loads to catch accidental reuse through caching. Include a normal navigation to the sign-in screen and check that the page remains interactive. If compilation fails, preserve the import trace in the test output. This will help the next developer identify which dependency introduced an incompatible runtime requirement.

**Files** — `middleware.ts`, `lib/security/csp.ts`, +`e2e/middleware-startup.spec.ts`

**Estimate** — 1 day

### 02. Exercise webhook creation, test delivery and deletion together

Run the three handlers against a controlled delivery target. Cover invalid input, a failed delivery and deletion of an existing webhook. Verify that a successful deletion records one mutation audit entry and that test delivery cannot expose the signing secret.

A developer integrating a webhook needs to know whether a failed test means that registration failed or that the receiving service was unreachable. Give the test receiver a predictable response for each scenario and capture the events it receives. Use a synthetic payload so the test can run without any customer data or external network access.

Register a destination, send a sample event, then repeat delivery against a receiver that returns a temporary error. Check the registration remains available for another attempt and that the response explains the delivery outcome. Delete the registration and verify it disappears from the owner's list and cannot receive further test events. Finally, repeat the deletion using the original retry key and inspect the stored records for duplicate effects or sensitive response fields.

**Files** — `app/api/v1/webhooks/route.ts`, `app/api/v1/webhooks/test/route.ts`, `app/api/v1/webhooks/[id]/route.ts`, `__tests__/api/webhooks.test.ts`

**Estimate** — 2 days

### 03. Return predictable errors for invalid retry keys

The middleware now imports the shared key validator. Exercise it through an authorized trip creation request with absent, short, malformed and valid keys. Invalid keys should return a client error before any write. A valid key should reach the handler.

A traveler might submit the same trip twice when a mobile connection drops just after the server saves the first request. A retry key lets the service recognize those attempts as one operation. The test needs a valid credential with permission to create trips and a valid trip body so that an unrelated authorization or validation error cannot make the test pass.

Use a table of cases covering a missing header, seven characters, an internal space, an oversized value and valid values at both length limits. Check that missing and malformed keys produce distinguishable error codes. Observe calls to the trip repository and the mutation handler directly. Neither should run for rejected input. For accepted input, confirm that the handler receives the original key unchanged and creates one trip.

**Files** — `lib/api/middleware.ts`, `lib/idempotency/route.ts`, `__tests__/api/middleware.test.ts`

**Estimate** — 1 day

### 04. Make every write route safe to retry

Compare the mutation routes with the idempotency policy. Classify each write, document intentional exemptions and test simultaneous submissions for expenses, token changes and account deletion. Reusing a key with different input must fail. Keep one-time secrets out of stored responses.

Start with an inventory of the methods each route exports. For each operation, identify what a second execution could change, including background jobs and notifications. Some operations can safely repeat because the database already enforces a unique result. Others need a durable record that binds the caller, request key and normalized input to the original outcome.

Exercise the difficult case where a write succeeds but the connection closes before the response reaches the client. Submit the same request again and inspect both the response and the underlying rows. Repeat with two callers using the same key to verify account isolation. Add a coverage check that names any newly introduced write route missing a policy decision, along with the method the developer needs to classify.

**Files** — `lib/idempotency/policy.ts`, `lib/idempotency/route.ts`, `__tests__/security/requiredIdempotencyKeys.test.ts`, `__tests__/security/atomicIdempotency.test.ts`

**Estimate** — 3–5 days

### 05. Give invitation failures a useful recovery path

Map invalid, expired, revoked and exhausted invitations to stable public errors. Present the appropriate next step on the join page. Retry with the same key after a validation failure and a transient failure, checking that successful membership is created only once.

A traveler following an old link should know whether to ask the organizer for another invitation, switch wallets or try again later. Define the message and recovery action for each outcome without disclosing the identities of group members. Keep the original invitation available during a temporary network failure so the traveler can retry without searching for the link again.

Create test invitations with controlled expiration times and usage limits. Submit two claims for the final available use and verify the winning membership and remaining use count agree. Simulate a connection loss after the winning claim commits, then retry from the same wallet. The traveler should land in the existing trip with the same member identity. Confirm that unexpected database failures still produce a service error that operators can investigate.

**Files** — `app/api/invitations/claim/route.ts`, `app/join/[token]/page.tsx`, `__tests__/api/invitationsRoutes.test.ts`

**Estimate** — 2 days

### 06. Test the complete SQL installer on a blank database

Run the one-shot setup against a disposable instance with the expected Supabase roles and extensions. Stop on the first SQL error and report the failing statement location. Catch unresolved merge markers before execution and verify that the final schema is installed.

A contributor following the installation guide should be able to reach a usable database on the first attempt. Build the test environment from documented prerequisites and use an isolated database name for each run. Include the same role permissions that an ordinary installation expects so that missing grants and ownership errors become visible during setup.

After execution, perform a small set of behavioral checks. Create a disposable user and trip, verify access from the owning wallet and confirm a second wallet cannot read the private row. Call a function installed near the end of the script to detect partial execution. Exercise the failure reporter with a deliberately invalid fixture and verify it identifies the relevant statement without printing connection credentials. Publish the results alongside the installation job in CI.

**Files** — `supabase-setup.sql`, +`scripts/check-clean-install.mjs`, `.github/workflows/ci.yml`

**Estimate** — 2–3 days

### 07. Keep fresh installations and upgraded databases equivalent

Generate the migration portion of the installer in manifest order while preserving setup prerequisites. Compare tables, functions, grants and policies after both installation paths. Include retention cleanup and reconciliation claims, which are now present in the setup SQL.

An operator can provision a new environment with the setup script while another environment receives each migration individually. Both environments need to enforce the same access rules and support the same application queries. Build the comparison using two disposable databases with identical platform prerequisites. Install one from the generated script and upgrade the other from a representative earlier release containing sample records.

Normalize generated identifiers and ordering before comparing schema descriptions. Preserve meaningful differences such as function signatures, permissions and default values. Report each mismatch with the migration that introduced the object where possible. Run a retention cleanup and claim a reconciliation job on both sides to demonstrate equivalent behavior. Regenerate the script twice from unchanged inputs and verify the second run produces no file differences.

**Files** — +`scripts/generate-setup.mjs`, `supabase-setup.sql`, `migrations/manifest.json`, `__tests__/database/schemaDrift.test.ts`

**Estimate** — 3–4 days

### 08. Protect migration order and immutable identities

Validate the declared total against the file set and check sequences, unique IDs and checksums. Exercise two historical migrations with the same numeric prefix. Both must run in order exactly once, and a changed historical checksum must stop the upgrade.

The upgrade ledger needs to distinguish files that share a display version. Build a small fixture with two such files that create different objects, followed by a third migration that depends on both. Change the directory listing order to confirm that the manifest determines execution. Interrupt an upgrade after the first commit and verify that resuming applies only the remaining entries.

Provide separate validation cases for a missing file, an unlisted file, a duplicated identifier and a gap in the expected sequence. Each failure should name the conflicting entry and explain how to correct the manifest before any database changes begin. Document the process for adding a corrective migration when an existing release contains a mistake. Preserve the identity and checksum of every migration that operators may already have applied.

**Files** — `migrations/manifest.json`, `scripts/migrate.mjs`, +`__tests__/database/manifestIntegrity.test.ts`

**Estimate** — 2 days

### 09. Detect missing maintenance schedules before deployment

Cleanup and reconciliation now appear in the deployment configuration. Compare required jobs with their routes, expected cadence and supported HTTP methods. Test rejection of unauthenticated invocations and document how to find the last successful run of each worker.

A scheduled route can exist in the application while its deployment schedule points to a retired path. Build a small inventory that links each required job to its purpose, expected frequency, authentication mechanism and evidence of completion. Compare that inventory with the actual scheduler configuration during continuous integration and identify the job by name when a discrepancy appears.

Exercise the cleanup and reconciliation handlers with simulated scheduler requests. Check missing and invalid credentials as well as a valid invocation against disposable data. Record how an operator can distinguish a successful run with no work from a job that never started. Include an example of a missed run and explain the safe recovery procedure, including how to check for an already running worker before starting another attempt.

**Files** — `vercel.json`, `docs/RUNBOOK.md`, +`__tests__/security/scheduledJobs.test.ts`

**Estimate** — 1–2 days

### 10. Test reconciliation deadlines and worker ownership

Check the authenticated wallet scope and batch limit separately from the worker ID and clock. Use a controlled clock to expire a lease during processing. A replacement worker should finish the job without recording a second settlement.

A settlement may still be awaiting verification when a worker approaches its execution deadline. Set up a queue containing several eligible jobs and one belonging to another account. Advance the test clock after the first result is recorded and verify the worker stops accepting new work while enough time remains to release or finish its current claim.

Simulate a stalled worker returning after another worker has acquired the expired lease. Attempt to commit both results in reverse order and check that the current owner controls the final state. Inspect the payment history, retry count and queue status after both attempts complete. Keep request authorization assertions separate from the timing scenarios so a failure clearly identifies whether it concerns account selection, lease management or the deadline calculation.

**Files** — `app/api/settlement/reconciliation-worker/route.ts`, `lib/settlement/reconciliationWorker.ts`, `__tests__/security/reconciliationWorkerAuth.test.ts`, `__tests__/settlement/reconciliationWorker.test.ts`

**Estimate** — 2–3 days

### 11. Make Stellar asset configuration reproducible

Build the asset registry from an explicit configuration snapshot. Test default and custom issuers, JSON and comma-separated lists, malformed entries and network mismatches. Confirm the asset shown before signing matches the issuer used to build the payment.

Two assets can share a display code while belonging to different issuers. A traveler selecting an asset by name must be able to recognize the intended issuer before approving a transfer. Prepare separate configuration fixtures for each supported network and include two entries that deliberately share a code. Check how the registry resolves an exact match and reports ambiguous input.

Run each fixture in isolation so a previous import cannot influence the results. Describe when configuration becomes fixed for a browser build and which changes require a rebuild. Use a simulated transaction builder to inspect the selected asset without submitting anything to Stellar. When an override is invalid, surface the affected setting and a useful correction while keeping unrelated configuration values out of the error message.

**Files** — `lib/config/publicEnv.ts`, `lib/stellar/assets.ts`, `__tests__/stellar/assets.test.ts`

**Estimate** — 2 days

### 12. Align local and continuous integration runtimes

Select a Node release within the project's declared range and use the package manager version from the manifest. Make local setup and CI report version mismatches before installation. Verify the documented setup on a clean checkout.

Developers should be able to reproduce a failing build with the same tool versions that produced it in continuous integration. Compare the package manifest, workflow setup steps and README commands. Choose one source for the selected runtime version and make the remaining setup steps reference it wherever practical. Include instructions that work for both Windows contributors and developers using a Unix shell.

Test the setup on an empty dependency directory with the committed lockfile. Record the resolved Node and package manager versions, install dependencies and run a representative unit test and production compilation. Repeat the version check with an unsupported runtime to verify the message identifies the expected range and tells the developer how to switch. Ensure the supported installation leaves the committed dependency graph unchanged.

**Files** — `package.json`, +`.nvmrc`, `.github/workflows/ci.yml`, `README.md`

**Estimate** — 1 day

### 13. Restore reliable TypeScript lint checks

Inspect the installed ESLint, Next configuration, TypeScript parser and plugin peer requirements. Align incompatible versions and regenerate the lockfile where needed. Confirm that a clean install resolves all configured rules and catches a deliberately invalid fixture.

Start by collecting the effective lint configuration for a React component, a server route and a Jest test. These files can receive different parser settings and rule sets. Capture the installed dependency tree so the team can tell whether an unknown rule comes from a missing plugin, an incompatible version or a configuration that applies to the wrong files.

Apply the smallest compatible dependency change and review which packages moved in the lockfile. Run the same checks after a clean installation in CI. Include a positive fixture that follows project conventions and a negative fixture that violates the previously unresolved rule. Confirm the reported diagnostic includes the expected file and line. Document any intentional changes to the rule set so future upgrades can preserve the project's existing coverage.

**Files** — `package.json`, `package-lock.json`, `eslint.config.mjs`, `.github/workflows/ci.yml`

**Estimate** — 1–2 days

### 14. Verify build tools and receipt scanning after installation

Identify which dependency setup scripts the build and OCR flows need. Document a narrow installation policy and run smoke checks for compilation, module resolution and recognition of a sample receipt. Report missing assets with a recovery command.

Receipt recognition depends on browser assets that can be absent even when the application starts successfully. Trace the preparation script from installed packages to the files served by the app. Identify the worker, language data and runtime files required for the supported OCR path. Explain which stage prepares each file and how a contributor can verify that preparation completed successfully.

Run the smoke test with a small synthetic receipt containing a known merchant name and total. Block external downloads during recognition to reveal accidental dependencies on a remote fallback. In a disposable fixture, omit one required file and verify the error identifies it before a user waits through a failed scan. Confirm the documented recovery step restores recognition without granting installation privileges to unrelated dependencies.

**Files** — `scripts/prepare-ocr-assets.mjs`, `scripts/smoke-receipt-ocr.mjs`, `.github/workflows/ci.yml`, `README.md`

**Estimate** — 2 days

### 15. Remove obsolete indirect dependencies safely

Trace the parents of the deprecated packages named in the report. Upgrade compatible parents in small groups, inspect lockfile changes and compare production dependency audits. Record any remaining dependency, its owner and the upgrade blocking its removal.

A dependency warning can appear in several branches of the package tree even when the application never imports that library directly. Group each occurrence by the direct dependency that introduced it and identify whether the package is shipped to users, used during builds or limited to tests. This distinction helps reviewers decide which upgrades deserve immediate attention and which require a planned migration.

For each candidate upgrade, record the old and new versions, the warnings it resolves and the behavior most likely to change. Exercise the relevant tooling, including test discovery and browser builds where appropriate. Compare fresh installations before and after the change. If the package registry cannot provide an audit result, report the check as incomplete and retain the dependency evidence for a later run.

**Files** — `package.json`, `package-lock.json`, +`docs/DEPENDENCY_MAINTENANCE.md`

**Estimate** — 2–3 days

### 16. Prevent stale form and payment state after changes

Exercise a locale change during expense entry, a pending transaction update and repeated provider health refreshes. Correct stale hook dependencies where reproduced and stabilize callbacks that cause polling to restart. Verify each change updates the UI without duplicate requests.

Start with a partially completed expense in one locale and switch to another locale that uses different decimal separators. Confirm that the amount retains its original value, validation uses the current locale and a later submission uses the latest member list. Repeat with a correction dialog open to ensure the action targets the expense currently displayed.

For payment recovery, supply a pending transaction, replace its hash while the view remains mounted and resolve the earlier lookup last. The screen should continue tracking the replacement transaction. Count polling subscriptions before and after rerenders and verify cleanup when the component unmounts. Apply the same technique to provider health refreshes. Keep each test focused on the visible result and request count so it remains useful when the underlying hooks are reorganized.

**Files** — `hooks/useExpenseForm.ts`, `hooks/usePayment.ts`, `context/ExpenseContext.tsx`, `components/developer/ProviderHealthDashboard.tsx`, `__tests__/hooks/useExpenseFormCurrency.test.tsx`

**Estimate** — 2–3 days

### 17. Validate trip and expense payloads before saving

Replace unchecked request and database casts with validated structures for member IDs, split weights, monetary strings and response rows. Test malformed nested input and missing columns. Return field-level errors before invalid values enter calculations.

Start with examples of valid API requests and the database rows they produce. Document which fields are required, which can be omitted and which may be explicitly empty. Check that a payer belongs to the provided member list, that member identifiers are unique and that each split mode receives the inputs it needs. Preserve monetary precision when parsing decimal strings.

Add fixtures for a positive amount with too many decimal places, a missing payer, a duplicate member and an unsupported split mode. Confirm that each response identifies the field a client needs to correct and that no partial record survives rejection. Test database responses separately by returning an incomplete row from a fake repository. Surface an internal mapping error without sending raw database contents back to the caller.

**Files** — `app/api/v1/trips/route.ts`, `app/api/v1/expenses/route.ts`, `lib/api/data.ts`, +`lib/api/validators.ts`, `__tests__/api/v1_endpoints.test.ts`

**Estimate** — 3 days

## Current trip and demo flows

### 18. Preserve trip dates, recurring rules and permissions on creation

The trip form submits these fields, but the page builds a smaller object that drops them. Carry the values through creation, persistence and reload. Check a dated trip with recurring expenses and a restricted invitation setting, plus a basic trip with no optional fields.

A group organizer may spend several minutes planning a trip, only to find the details missing when another member opens it. Trace a complete form submission through the page handler, the trip provider and the database mapping in both directions. Preserve calendar dates as entered, keep recurring rules associated with the correct members and distinguish an explicitly disabled permission from an omitted setting.

Create a test trip spanning a month boundary with two members and one recurring expense. Give the organizer permission to invite people while restricting that action for other members. Reload from the stored row and compare the displayed details with the original form. Include a trip created by an earlier application version to verify that missing optional values still receive appropriate defaults without overwriting saved choices.

**Files** — `app/trips/page.tsx`, `components/trips/TripForm.tsx`, `lib/supabase/queries.ts`, `__tests__/components/trips/TripsPage.test.tsx`

**Estimate** — 2 days

### 19. Let demo users create and reopen private trips

Provide a tab-local trip collection alongside demo expenses. Support creation, editing, search and deletion without a wallet. Open a saved trip by ID after refresh and clear demo trips on exit or real sign-in. Verify no demo write reaches Supabase.

A developer testing the itinerary screen should be able to start from an empty dashboard, create a group and immediately open the resulting card. Give each local trip a stable identifier and retain its members, dates and preferences for the lifetime of the demo. Reuse the normal form validation so mistakes are visible during development.

Keep the collection separate from wallet caches and offline synchronization. When browser storage is unavailable, preserve navigation in memory and tell the developer that a refresh will clear the sample data. Test renaming a trip while a search filter is active, deleting the currently selected trip and returning to an old bookmark. Show a clear recovery link for a missing record. Verify that leaving the demo removes the collection even with a wallet already connected.

**Files** — +`components/auth/DemoTrips.tsx`, `components/auth/DevelopmentDemo.tsx`, `hooks/useTrip.ts`, `__tests__/auth/DevelopmentDemo.test.tsx`

**Estimate** — 2–3 days

### 20. Link demo expenses to their trips

Use the local trip collection from issue 19 to attach new bills, update totals and render the printable summary. Remove stale references when a bill is deleted. Test that retrying an attachment never counts a bill twice and that unrelated trips stay unchanged.

Consider a group that creates two sample trips and records lunch from the first trip's expense tab. The bill should appear once in the general expense list and once in that trip's breakdown. The second trip should keep its original total. Use a single expense record and reference it by its identifier so changing the amount updates every view consistently.

Exercise the flow with unequal shares and expenses in different settlement assets. Compare each asset total across the trip card, detailed breakdown and printable summary. Simulate a refresh between saving the expense and recording the link, then retry the attachment. Provide a clear recovery action if the target trip disappeared in the meantime. Confirm that removing the bill also removes its contribution from every displayed total.

**Files** — `components/auth/DemoExpenses.tsx`, +`components/auth/DemoTrips.tsx`, `app/trips/[id]/page.tsx`, `app/trips/[id]/summary/page.tsx`, +`e2e/demo-trips.spec.ts`

**Estimate** — 2 days

### 21. Make the demo boundary clear on every screen

Review wallet, receipt, invitation, payment and account actions while demo mode is active. Give unavailable actions a short explanation and an exit option. Verify that a connected wallet cannot be prompted to sign from a demo expense and that production ignores stored demo flags.

A developer can enter the demo with a browser wallet already installed and connected. The interface should identify the active mode wherever a financial or account action is offered. Review the controls inside expanded cards, menus and dialogs as well as the main navigation. Keep ordinary exploration available and explain how to return to a real account when a requested operation requires one.

Run browser tests with a simulated wallet that records connection and signing requests. Attempt a payment, a pool deposit, a private receipt upload and an account deletion from the demo. Verify the protected operations never reach a wallet or server mutation. Then exit, sign in through the normal test flow and confirm the controls recover their usual behavior without carrying over sample records.

**Files** — `components/auth/DevelopmentDemo.tsx`, `components/expenses/ExpenseCard.tsx`, `components/wallet/ConnectWalletButton.tsx`, `app/privacy/page.tsx`, +`e2e/demo-boundaries.spec.ts`

**Estimate** — 3 days

### 22. Explain wallet challenge failures and provide recovery

Distinguish missing server configuration, rate limiting, network failure and a declined signature. Show a safe message and the appropriate retry or reconnect action. Keep the entered display name after a recoverable error and offer demo entry only in development.

The current challenge failure can leave a traveler unsure whether the wallet, the account name or the service caused the problem. Define a small set of public error codes that the form can translate into specific guidance. When a service asks the client to wait, show when retry becomes available. When the traveler cancels a signature, allow another attempt without implying that account creation succeeded.

Test a failed challenge followed by a successful retry with the same display name. Switch wallets while the first request is outstanding and ensure a late response cannot sign in the previous account. Disable duplicate submissions while waiting and restore keyboard focus to the relevant action after failure. Keep diagnostic details such as server configuration values and challenge contents out of visible error messages.

**Files** — `app/api/auth/challenge/route.ts`, `context/AuthContext.tsx`, `app/auth/page.tsx`, `components/auth/AuthAccountForm.tsx`, `__tests__/auth/challengeVerify.test.ts`

**Estimate** — 2–3 days

## Trips View

### Product concept

A visitor opens **Trips View**, browses photos and short summaries, then selects a card to see the full destination and itinerary. Anyone can explore published places without connecting a wallet. **My Trips** stays private and continues to hold group expenses, members and personal travel plans.

Each expanded card has a **Trips with Us** section. A traveler selects a departure and party size, sees what the team will arrange, reviews the service fee and submits a request. The proposed first release uses staff-reviewed bookings. Staff verify supplier availability and hold places before inviting payment. A booking is confirmed only after the supplier reservation and payment are verified. The traveler can then add the itinerary to a private trip.

**Illustrative quote** — Two travelers at 100 XLM each, plus a 5% management fee on the 200 XLM subtotal, gives a 10 XLM fee and a 210 XLM total. This example assumes no other charges. The operator still needs to choose the actual fee, supported currency, supplier terms, payment provider and refund policy before accepting live bookings.

**Implementation conventions** — For every new API route, update `lib/auth/routeCatalog.ts` and classify writes in `lib/idempotency/policy.ts`. For each schema change, update `migrations/manifest.json`, the consolidated setup SQL and generated database types. Migration numbers below are provisional until assigned in sequence.

### Destination library

#### 23. Add a public Trips View entry alongside My Trips

Create the `/trips-view` route and add clearly distinct navigation links for discovery and personal groups. Make the library reachable from the landing page, mobile menu and dashboard. Verify a signed-out visitor can open it while a private trip still requires membership.

A first-time visitor looking for places to travel should be able to discover the library before deciding whether to create an account. Use a short navigation label and a supporting description that clearly explains the difference between browsing destinations and organizing an existing group. Preserve current private trip links so saved bookmarks and invitation flows keep their expected destinations.

Test the navigation as a guest, a signed-in traveler and a developer using demo mode. From each entry point, open the library, choose a destination and return to the previous page. Check menu behavior on narrow screens, active link styling and keyboard focus after the mobile menu closes. Include the translated labels in the existing locale system and confirm that longer translations remain readable alongside the sign-in and account controls.

**Files** — +`app/trips-view/page.tsx`, `components/layout/Header.tsx`, `data/dashboard.ts`, `components/dashboard/DashboardNav.tsx`, `lib/i18n/translations.ts`

**Estimate** — 2 days

#### 24. Model destinations, packages and departures separately

Give each place a stable ID, readable slug, region, summary and publication status. Attach multiple itineraries to one place and multiple dated departures to each itinerary. Define uniqueness, date and capacity constraints. Keep private group IDs, travelers and wallet addresses out of catalog records.

For example, one mountain destination might offer a weekend walk and a longer guided trek. Both packages can share the same place description and photographs while having different itineraries, prices and departure schedules. Editing the weekend package should leave the trek unchanged. Closing one departure should still allow visitors to discover the others.

Define relationships that make these operations explicit and prevent a departure from pointing to a missing package. Store local travel dates separately from deadlines that represent precise moments. Add fixtures for an unpublished destination with a complete package, a published place with no upcoming dates and a package referenced by an existing booking. Check that archiving prevents new sales while preserving the historical information needed to explain an earlier reservation to the traveler.

**Files** — +`types/catalog.ts`, +`migrations/0033_destination_catalog.sql`, +`__tests__/database/destinationCatalog.test.ts`

**Estimate** — 3–4 days

#### 25. Prepare a realistic sample destination collection

Create fictional development examples covering a city break, mountain trek, beach stay and multi-stop tour. Include several packages for one place, a sold-out date and a place without upcoming departures. Make repeat imports safe and prevent examples from entering the live booking inventory.

Design the collection so a reviewer can exercise the most important interface states without preparing a database by hand. Give each sample a memorable name, a distinct cover image, a short description and an itinerary that matches its duration. Include long place names, an optional activity and one departure with exactly enough spaces for a family of four.

Use a controlled reference date when generating departures so tests remain meaningful throughout the year. Assign predictable identifiers and document which example demonstrates each scenario. Run the import twice and compare the number of places, packages and departures. Verify that updating a sample description leaves unrelated records untouched. Provide a way to restore the original examples for another demonstration and make the importer reject a live environment before attempting a write.

**Files** — +`data/demoDestinations.ts`, +`scripts/seed-trip-catalog.ts`, +`__tests__/catalog/seed.test.ts`

**Estimate** — 2 days

#### 26. Give editors a draft and publishing workflow

Build a staff-only editor for destination descriptions, packages and day plans. Preview unpublished versions, validate required content before publishing and preserve the last public version during edits. Reject conflicting simultaneous edits and record who published or archived a destination.

An editor should be able to improve a published itinerary over several sessions without exposing unfinished copy to visitors. Show the saved draft, the version currently visible to travelers and a preview of the pending changes. Highlight missing requirements such as an empty summary, invalid package duration or absent image description. Link each validation message to the field that needs attention.

Have two editors open the same draft. Save one version, then attempt to save a conflicting version from the other session. Preserve the second editor's text and offer a comparison before overwriting anything. Test publication with an editor who lacks publishing permission and verify the server rejects the action. After an authorized release, refresh the public listing and detail page together so their descriptions and images agree.

**Files** — +`app/manage/destinations/page.tsx`, +`components/catalog/DestinationEditor.tsx`, +`app/api/manage/destinations/route.ts`, +`lib/catalog/publishing.ts`, `lib/audit/privilegedAudit.ts`

**Estimate** — 4–5 days

#### 27. Manage cover images and destination galleries

Let editors upload approved images, select a cover crop, reorder the gallery and supply alt text and credit. Validate file contents and size, remove location metadata and generate responsive variants. A failed replacement must preserve the published image.

A wide landscape image can look attractive on the detail page while cutting off the main landmark in a narrow card. Provide side by side previews for both layouts and let an editor adjust the focal point. Keep the original credit, usage permission and text alternative associated with the image when its position in the gallery changes.

Stage replacements until the required variants have been generated and validated. Test an interrupted upload, an unsupported image and a file whose extension disagrees with its contents. Give the editor a specific recovery step for each failure and retain any unsaved caption. When a cover is removed, require another cover or show the agreed fallback. Verify that replacing one destination's image cannot remove a file still referenced by another published destination.

**Files** — +`components/catalog/ImageManager.tsx`, +`app/api/manage/destinations/[id]/images/route.ts`, +`lib/catalog/images.ts`, +`migrations/0034_catalog_media.sql`

**Estimate** — 3–4 days

#### 28. Serve a public catalog with a strict published-only response

Return a small list projection for cards and a richer detail response for a single slug. Enforce visibility in the database and server query. Verify that unpublished slugs return a consistent unavailable response and that public results exclude staff notes, supplier costs and private trip data.

Design the list response around the information visible on a card so loading a page of results does not download every itinerary and gallery. Define the exact public fields, pagination metadata and behavior when a published destination has no current departures. Fetch full descriptions and activity schedules only when a traveler opens an individual place.

Create fixtures containing distinctive private values in staff notes, unpublished revisions and supplier records. Inspect the serialized responses for those values across list, search and detail requests. Include a test that withdraws a previously published destination after its page has been cached. Verify both the detail route and the next list request respect the withdrawal. Keep the original booking history accessible through the authenticated booking service for travelers who purchased the package earlier.

**Files** — +`app/api/destinations/route.ts`, +`app/api/destinations/[slug]/route.ts`, +`lib/catalog/queries.ts`, +`__tests__/api/publicDestinations.test.ts`

**Estimate** — 3 days

#### 29. Build responsive destination cards with useful summaries

Show a cover image, place and region, a two-line introduction, typical duration and the lowest available price per person. Label the currency and whether the price includes mandatory fees. Give each card one clear link and a fallback for missing images or unavailable prices.

A visitor comparing destinations should be able to tell at a glance where each trip goes, how long it lasts and whether it fits their budget. Give these details a consistent position across the grid. Use an accurate starting price derived from a bookable departure and make the price basis visible without requiring a hover interaction.

Preview cards with unusually long translated names, a short summary, a missing cover and multiple package lengths. Check that the grid remains readable at large text sizes and that the cover keeps its aspect ratio during loading. A keyboard user should hear a meaningful link name and reach any separate save control independently. Verify that saving a card never opens its detail page and that opening the card by keyboard follows the same destination as tapping it.

**Files** — +`components/catalog/DestinationCard.tsx`, +`components/catalog/DestinationGrid.tsx`, +`app/trips-view/page.tsx`, +`__tests__/catalog/DestinationCard.test.tsx`

**Estimate** — 2–3 days

#### 30. Search places by name, region and alternate spelling

Index published names, aliases and regions. Normalize accents and spacing and rank exact place matches above description matches. Cancel outdated searches when typing quickly. Verify that an alias finds the same card without duplicating it in the results.

Travelers may know a local name, an alternative spelling or only the region where they want to go. Store editorial aliases with the destination and use the same normalization rules when indexing and reading a search term. Preserve the original display spelling in the results. Give visitors a clear way to remove the search while keeping other selected filters.

Build a test collection where one place matches a term exactly, another includes it in an alias and a third mentions it only in the itinerary. Check the ranking across multiple result pages. Simulate a slow response to an earlier query and a fast response to the final query. The final text must determine the visible results and count. Ensure a withdrawn destination disappears from suggestions as well as the main grid.

**Files** — +`components/catalog/DestinationSearch.tsx`, +`hooks/useDestinationSearch.ts`, +`lib/catalog/search.ts`, +`migrations/0035_destination_search.sql`

**Estimate** — 3 days

#### 31. Filter and sort trips by feasible travel options

Combine departure window, party size, budget, duration and activity. Require one departure to satisfy all selected constraints, so a cheap date and a different available date cannot produce a false match. Offer price, duration and next-departure sorting with a stable tie-breaker.

Consider a family of four searching for a weekend trip within a fixed budget. A destination has a cheap Saturday departure with two seats and a more expensive Sunday departure with six. The result should appear only if the Sunday departure meets the family's budget and dates. Use the qualifying option to calculate the price shown on the card and its position in the ordered list.

Specify whether the budget represents the whole party or each traveler and use that definition across the filter controls, results and detail page. Test inclusive date boundaries, an exact budget match and two destinations with the same price. Keep selected filters visible when no places match and offer a way to relax one constraint without losing the rest of the search.

**Files** — +`components/catalog/CatalogFilters.tsx`, +`lib/catalog/filters.ts`, +`lib/catalog/queries.ts`, +`__tests__/catalog/filters.test.ts`

**Estimate** — 3–4 days

#### 32. Preserve browsing position across long result lists

Implement cursor pagination with a keyboard-accessible Load more control. Store shareable search and filter values in the URL. Restore loaded pages, scroll position and focus on the original card after Back. Handle a removed card by focusing the nearest remaining result.

A traveler may compare several places near the bottom of a long list. Returning from the first detail page should leave the next candidate within reach. Keep enough navigation state to identify the last card, the pages already loaded and the active sort order. Keep personal details and internal service credentials out of shared URLs.

Use an example with repeated prices and at least three result pages. Insert a new destination while the visitor is browsing and verify that loading another page does not repeat an existing card. Change a filter while an older page request is outstanding and reject any results belonging to the previous search. Check browser Back and Forward on a phone and with a keyboard. Announce the number of newly loaded destinations without moving focus unexpectedly.

**Files** — +`hooks/useCatalogResults.ts`, +`components/catalog/DestinationGrid.tsx`, +`app/api/destinations/route.ts`, +`e2e/catalog-navigation.spec.ts`

**Estimate** — 3 days

#### 33. Handle slow, empty and interrupted library loads

Reserve image space during loading, distinguish an empty library from zero filter matches and let visitors retry a failed page without discarding earlier cards. Show when results are stale and recheck availability before offering an active booking action.

A visitor on an unreliable mobile connection should still be able to read the destination summaries that have already loaded. Place a retry action beside the failed operation. If the first request fails, explain how to try again from the beginning. If another page fails, keep the initial results visible and preserve the active search and scrolling position.

Simulate a slow first response, a timeout halfway through pagination and a successful retry following reconnection. Ensure a late response cannot replace a newer search or add duplicate cards. Check screen reader announcements for loading progress and recovery. When a previous response contains an outdated starting price, explain that the team must verify the current amount before checkout. Test that a failed refresh never silently treats cached seat counts as guaranteed availability.

**Files** — +`app/trips-view/loading.tsx`, +`app/trips-view/error.tsx`, +`components/catalog/CatalogResults.tsx`, +`hooks/useCatalogResults.ts`

**Estimate** — 2 days

#### 34. Let visitors save and compare a shortlist

Save destination IDs locally without requiring an account. Compare up to three places by duration, earliest date, total price for the selected party and included services. Revalidate prices when opening the comparison and explain when a saved place has been withdrawn.

A shortlist helps a group move from general inspiration to a practical choice. Give each card an independent save control with a clear selected state. Display the number of saved places and offer a comparison layout that keeps equivalent information aligned. On small screens, let the traveler move between options while keeping the row labels and party size visible.

Handle a fourth selection by explaining how to replace one of the existing comparison choices. Keep the full saved collection intact until the visitor deliberately removes an item. Test opening the shortlist after a price change, a sold-out departure and an archived listing. If browser storage is blocked, permit an in-memory list and explain its lifetime. Provide an accessible clear action and verify it removes only shortlist data from the browser.

**Files** — +`hooks/useDestinationShortlist.ts`, +`components/catalog/ShortlistButton.tsx`, +`app/trips-view/compare/page.tsx`, +`__tests__/catalog/shortlist.test.tsx`

**Estimate** — 3 days

### Open a card and explore the trip

#### 35. Open each card as a shareable destination detail page

Route each card to `/trips-view/[slug]`. Expand the short introduction into a full overview with highlights, location, travel season and practical information. Generate titles and social previews from published content and provide a useful return link when a destination is archived.

A traveler may arrive through a message from a friend with no previous browsing history. Make the destination name, summary, main photograph and available packages understandable on their own. Provide a visible link to the library and preserve the original search context for visitors who arrived from a filtered list. Include direct links to the itinerary and booking section for longer pages.

Check that pasting the address into a fresh browser session opens the same published place without wallet authentication. Test an invalid slug, an archived destination and a temporary service outage independently so each visitor receives an appropriate next step. Inspect the metadata returned before hydration to confirm that link previews match the selected destination. Exclude unpublished photographs, internal descriptions and traveler information from every preview field.

**Files** — +`app/trips-view/[slug]/page.tsx`, +`app/trips-view/[slug]/not-found.tsx`, +`components/catalog/DestinationOverview.tsx`

**Estimate** — 2–3 days

#### 36. Add an accessible photo viewer to the expanded card

Open full-size images with captions and credits. Support touch swipes, arrow keys, Escape and focus restoration. Load the cover first and defer off-screen photos. Check that a broken image or a single-photo gallery leaves the detail page usable.

Opening the gallery should start from the photograph the visitor selected. Present its position in the collection, a concise description and visible controls for moving in either direction. Keep focus inside the viewer while it is open and return it to the correct thumbnail after closing. Respect reduced motion preferences and provide button alternatives for gestures.

Exercise the viewer with a portrait photo, a wide landscape, an unusually long caption and a missing high resolution image. Verify a readable fallback appears without losing the current position. Inspect network requests during the initial page load to ensure visitors who never open the viewer avoid downloading every large file. Rotate a phone with the viewer open and confirm that the close control, image credit and navigation remain visible and usable.

**Files** — +`components/catalog/DestinationGallery.tsx`, +`app/trips-view/[slug]/page.tsx`, +`e2e/destination-gallery.spec.ts`

**Estimate** — 2 days

#### 37. Show package choices and a day-by-day itinerary

Let travelers switch between package lengths without losing the destination overview. Show each day's stops, approximate travel time, accommodation, meals, activity intensity and accessibility notes. Mark optional activities and their extra cost. Keep the selected package consistent with the booking panel.

For a coastal destination, offer a short stay and an extended route that adds an island excursion. Selecting the longer route should update the day headings, included transport, meal plan and available departure dates together. Clearly identify days that involve an early start, a long walk or an overnight transfer so travelers can judge whether the route suits their group.

When someone changes packages after choosing a date, retain the party size and revalidate the departure. Explain any invalidated selections before asking for a new choice. Check that an optional excursion is charged only after the traveler selects it and that the review screen reflects the same choice. Test a single day package, a multiday route and a day with several stops using keyboard navigation and a narrow screen.

**Files** — +`components/catalog/PackageSelector.tsx`, +`components/catalog/DayItinerary.tsx`, +`types/catalog.ts`, +`app/trips-view/[slug]/page.tsx`

**Estimate** — 3 days

#### 38. Explain the managed service in Trips with Us

Place a clearly titled section on every expanded card. Describe what the team arranges, what travelers handle themselves, inclusions, exclusions, support hours and cancellation terms. Explain the management fee and distinguish requesting a place from receiving confirmation. Offer an inquiry when dates are unavailable.

Give the traveler a concrete example of the service being offered for the selected package. For a guided weekend, the team might coordinate the hotel, local transfers and a guide while the traveler arranges travel to the meeting point. Draw the description from the package information so a visitor can distinguish included arrangements from optional upgrades and personal expenses.

Show how the fee is calculated and what happens after the traveler submits a request. Explain when staff will contact them, when payment becomes due and which event confirms the reservation. Provide a contact option that carries the destination and package into an inquiry without requiring the traveler to type them again. Verify that changing the package updates all terms and that visitors can read the cancellation conditions before sharing contact details.

**Files** — +`components/catalog/TripsWithUs.tsx`, +`app/trips-view/[slug]/page.tsx`, +`content/help/managed-trips.md`, +`components/catalog/PackageTerms.tsx`

**Estimate** — 2–3 days

#### 39. Show live departures and remaining places

Display start and end dates in destination time, booking deadlines, party limits and remaining places. Distinguish sold out, closed and temporarily unavailable dates. Refresh when the tab regains focus and offer a nearby departure if the selected date fills.

A traveler viewing a destination from another time zone needs to know which local day the trip begins and exactly when requests close. Display the destination time zone alongside any deadline that could be misread. Show how many travelers can still be accommodated when reliable inventory is available and give a clear explanation when the requested group is too large.

Use a controlled clock to move across the booking cutoff while the detail page stays open. Simulate another party reserving the last places in a second browser. Keep the original selection visible long enough to explain the change and let the visitor choose an alternative without reentering the party size. Confirm that a temporary inventory service failure leads to a retry option and leaves the departure unavailable for new commitments until verified.

**Files** — +`components/catalog/DeparturePicker.tsx`, +`app/api/destinations/[slug]/departures/route.ts`, +`lib/catalog/availability.ts`, +`__tests__/catalog/availability.test.ts`

**Estimate** — 3 days

### Trips with Us — fees, requests and checkout

#### 40. Configure versioned management fees and package prices

Give authorized operators a pricing editor with effective dates, currency, base price per person and either a flat fee per booking or a percentage of the subtotal. Reject invalid amounts and overlapping active rules. Preview the effect of a change and retain historical versions for accepted quotes.

An operator preparing a seasonal promotion needs to know which departures will use the new rule and how much a group will pay. Include a preview for one traveler and a larger party to show the difference between a flat management charge and a percentage. Clearly define which optional extras contribute to the fee calculation and when the effective period begins in the selected time zone.

Create a future rule while the current rule remains active. Generate quotes immediately before and after the transition and inspect their stored versions. Verify that a change to the new rule leaves an already accepted booking unchanged. Record the operator, previous value, new value and reason for each price change. Check that unauthorized staff cannot activate a draft or alter historical amounts.

**Files** — +`app/manage/pricing/page.tsx`, +`app/api/manage/pricing/route.ts`, +`lib/bookings/feeRules.ts`, +`migrations/0036_booking_pricing.sql`

**Estimate** — 3–4 days

#### 41. Calculate an itemized, expiring quote on the server

Resolve the departure, party size, add-ons and applicable pricing version from stored data. Use exact arithmetic for the subtotal, management fee, mandatory charges and final total. Return a quote ID, currency, expiry and cancellation terms. Test the 210 XLM example, rounding boundaries and a changed client total.

A quote should let the traveler reproduce the calculation from the figures on screen. Describe the order in which the service multiplies the base price, adds selected extras and calculates any management fee. Define the rounding step for each supported currency and ensure that each displayed line contributes exactly its shown amount to the final total.

Generate a quote for a party of two, then change the group size and request a second quote. Verify the first quote keeps its original inputs and can never authorize the larger party. Advance the clock beyond expiration and offer a refreshed quote that highlights changed amounts. Test an unavailable departure and a retired pricing rule while a traveler is reviewing the page. Both cases should provide a clear next step without initiating payment.

**Files** — +`app/api/bookings/quote/route.ts`, +`lib/bookings/quote.ts`, `lib/money/money.ts`, +`__tests__/bookings/quote.test.ts`

**Estimate** — 3 days

#### 42. Define booking states and who can change them

Persist the requester, departure, party size, accepted quote snapshot and status history. Define transitions from requested through supplier review, awaiting payment and confirmation, plus decline, expiry, cancellation and refund paths. Reject unauthorized or out-of-order changes and retain the actor, time and reason.

Travelers and staff need a consistent answer to whether a trip is being reviewed, ready for payment or fully reserved. Define the actions available to each role at every stage and the evidence required before moving forward. For example, an operator can request payment after recording a supplier reservation, while confirmation requires a verified payment and a valid seat allocation.

Represent changes as dated events linked to the booking and its previous version. Test two simultaneous operations where a traveler asks to cancel just as an operator approves the request. Only a permitted transition from the latest state should succeed. Return the updated booking and explain why the competing action needs review. Verify the history can reconstruct the sequence without exposing confidential supplier information in traveler-facing messages.

**Files** — +`types/booking.ts`, +`lib/bookings/transitions.ts`, +`migrations/0037_managed_bookings.sql`, +`__tests__/bookings/transitions.test.ts`

**Estimate** — 3–4 days

#### 43. Reserve the last available places without overbooking

Create a time-limited hold during supplier review using an atomic capacity check. Convert a valid hold to confirmed seats once, release it on expiry or rejection and support staff inventory adjustments. Race two parties for the last seat and verify only one succeeds. Reject a capacity reduction below existing commitments.

Model availability as a calculation over published capacity, confirmed seats and unexpired holds. A party requesting three places should receive all three together or an explanation that the remaining capacity is insufficient. Include the hold deadline in the staff view and identify the specific reservation that consumes each group of seats.

Test the expiry worker and the confirmation process attempting to update the same hold at the same instant. Verify that a seat cannot become available again after confirmation and that repeating an expiry operation cannot increase capacity twice. Include an interrupted review where a supplier never responds. Staff should be able to see when those places return to inventory and contact the traveler with alternatives. Compare the final public count against the underlying reservations after each scenario.

**Files** — +`migrations/0038_departure_holds.sql`, +`lib/bookings/holds.ts`, +`app/api/bookings/expire-holds/route.ts`, +`app/manage/departures/page.tsx`, `vercel.json`, +`__tests__/database/bookingCapacity.test.ts`

**Estimate** — 4–5 days

#### 44. Resume a booking after wallet sign-in

Allow public browsing and price previews. When a visitor starts a real request, preserve only the package, date and party size through authentication. Return to a validated local booking route and recheck price and availability. Handle a canceled wallet prompt without losing the selection.

A visitor who spends time comparing departures should arrive back at the selected option after signing in. Store a short-lived selection for the current tab and associate it with the intended destination. Use a recognized internal route to reconstruct the booking page. Reject unexpected destinations and fall back to the library when the saved information is missing or unusable.

Exercise the flow with an existing account and a wallet that requires registration. Cancel the first signing attempt, retry and confirm that only one booking form opens. Change the available seats during authentication and verify that the traveler receives an explanation and alternative dates on return. Clear the pending selection after successful restoration or explicit abandonment so a later visit to the sign-in screen cannot reopen an unrelated request.

**Files** — +`app/trips-view/[slug]/book/page.tsx`, +`lib/bookings/returnPath.ts`, `app/auth/page.tsx`, +`e2e/booking-sign-in.spec.ts`

**Estimate** — 2–3 days

#### 45. Collect traveler details and accommodation preferences

Ask for the lead traveler's contact details, party count and only the names or preferences required for the chosen package. Make accessibility requests optional and explain who receives them. Validate limits on both client and server and keep personal information out of URLs and analytics.

A lead traveler booking for a group should only encounter fields that matter for that particular departure. Explain why each required detail is needed and whether it will be shared with an accommodation or transport supplier. Support international names and contact formats, and provide a clear preference for travelers who want to discuss a requirement privately with staff.

Test increasing and decreasing the number of travelers after some fields have been completed. Retain the remaining entries in their original order and request confirmation before discarding a completed entry. Show errors beside the relevant traveler and provide a keyboard-accessible summary linking to each problem. Confirm that rejected submissions preserve valid entries for correction. Inspect request logs, browser history and analytics events for accidental copies of the supplied personal information.

**Files** — +`components/bookings/TravelerForm.tsx`, +`lib/bookings/validateTravelers.ts`, +`types/booking.ts`, +`__tests__/bookings/TravelerForm.test.tsx`

**Estimate** — 3 days

#### 46. Review the complete price and terms before requesting a trip

Present dates, travelers, included services, optional extras, fee basis, fee amount, other charges and the total together. Show the refund treatment of each charge. Require explicit acceptance of the displayed terms. If the quote changes, highlight the difference and require fresh acceptance.

Give travelers a final opportunity to correct mistakes before the request reaches staff. Provide edit links for the selected package, date, party size and extras. Returning from an edit should restore the review position, recalculate affected lines and clear acceptance if the price or terms changed. Show any payment due later separately from the amount due at submission.

Use an example where a traveler removes an optional excursion and a second example where an operator changes a percentage fee while the page is open. Compare the previous and updated totals and identify which line changed. Prevent submission with an expired quote even if the browser still shows the earlier total. Verify that the saved request identifies the precise terms version and quote that the traveler reviewed and accepted.

**Files** — +`components/bookings/BookingReview.tsx`, +`components/bookings/PriceBreakdown.tsx`, +`app/trips-view/[slug]/book/page.tsx`, +`__tests__/bookings/BookingReview.test.tsx`

**Estimate** — 2–3 days

#### 47. Submit a booking request exactly once

Verify the signed-in requester, validate the accepted quote and recheck the departure. Save the request, terms version and initial history together. Return a reference and a clear pending-review message. Duplicate clicks and retries after a lost response must return the original request and create one staff task.

A traveler on a train may lose connectivity immediately after pressing the request button. Generate one retry key for that submission and retain it while the outcome is uncertain. Provide a progress indicator and let the traveler check the existing result before attempting another request. Start a fresh submission only when the traveler deliberately changes the booking details or begins a separate booking.

Simulate a lost response after the database commits and send the same request from two open views. Inspect the saved booking, history, staff assignment queue and acknowledgment event for duplicates. Reject an attempt to reuse the same key with another quote. Check the behavior when an operator withdraws the departure during submission and give the traveler a path back to available dates without losing unrelated preferences.

**Files** — +`app/api/bookings/route.ts`, +`lib/bookings/repository.ts`, +`hooks/useBookingRequest.ts`, `lib/idempotency/route.ts`, +`__tests__/api/bookingRequests.test.ts`

**Estimate** — 3–4 days

#### 48. Invite payment only for an approved reservation

After supplier approval, present a payment deadline and the accepted total. Create a payment intent scoped to the booking, owner, amount, currency and active hold. Implement a sandbox adapter first and keep live checkout disabled until configured. Reopening checkout must reuse an outstanding intent.

A traveler returning from a payment invitation should see the booking reference, the approved dates and a breakdown identical to the accepted quote. Show the remaining payment window and any instructions needed to complete checkout. If the supplier changes the amount or the reservation expires, return the traveler to review before starting another payment attempt.

Use a test provider to simulate approval, abandonment and an interrupted handoff. Open checkout in two tabs and verify both resolve to the same active payment attempt. Restrict retrieval to the account that owns the booking. Keep provider credentials on the server and store only the identifiers required for later verification. Check that leaving the checkout page does not change the booking to confirmed or trigger a second payment invitation.

**Files** — +`components/bookings/BookingCheckout.tsx`, +`app/api/bookings/[id]/checkout/route.ts`, +`lib/bookings/paymentProvider.ts`, +`migrations/0039_booking_payments.sql`, `lib/config/serverEnv.ts`

**Estimate** — 4–5 days

#### 49. Verify payments and reconcile ambiguous outcomes

Verify provider notifications and match the transaction to the expected booking, recipient, amount and currency. Handle duplicate, delayed and out-of-order events. Route a payment received after hold expiry to staff review. Test that a browser success redirect alone cannot confirm a booking.

A payment provider may send confirmation before the traveler returns to the application, or it may deliver the same event several times. Store a stable event identifier and process each verified result once. When a notification is incomplete, retrieve the transaction status from the configured provider and keep the booking in a visible pending state until the evidence agrees.

Test an incorrect currency, a mismatched amount, a previously processed event and a successful payment followed by an older pending event. Check that a settled payment cannot move backward because messages arrived in the wrong order. Provide staff with a queue of unresolved discrepancies that includes the booking reference, last verification time and next recommended action. Ensure recovery never starts a second charge for the same payment attempt.

**Files** — +`app/api/bookings/payment-events/route.ts`, +`lib/bookings/reconcilePayment.ts`, +`app/api/bookings/reconcile/route.ts`, `vercel.json`, +`__tests__/bookings/paymentEvents.test.ts`

**Estimate** — 4–5 days

#### 50. Issue a confirmation and downloadable receipt

Confirm only when the supplier reference, verified payment and seat allocation agree. Generate an owner-only receipt showing the booking reference, dates, package, service fee and paid total. A retry must reproduce the same receipt. Keep supplier-only notes and other travelers' private details off the document.

The confirmation screen should answer practical questions about when to arrive, where to meet the team and how to contact the organizer. Keep those instructions together with the booking reference and a link to the latest itinerary. Give the downloadable document a predictable name and a print layout that remains readable for long package names and several itemized charges.

Test the case where the payment succeeds while the supplier reservation is still being verified. Show a pending explanation and support contact until all confirmation conditions are met. Once issued, preserve the original receipt even if the operator later changes a public package price. Display later refunds as separate adjustments with their own dates and references. Verify that receipt downloads require the correct account even when someone shares the document URL.

**Files** — +`lib/bookings/confirm.ts`, +`app/bookings/[id]/confirmation/page.tsx`, +`app/api/bookings/[id]/receipt/route.ts`, +`components/bookings/BookingReceipt.tsx`

**Estimate** — 3 days

### Traveler accounts and staff operations

#### 51. Add My Bookings and a traveler status timeline

List upcoming, past, pending and canceled bookings for the signed-in owner. Show the next required action, payment deadline, latest update, help contact and receipt link on each detail page. Test that changing the booking ID or switching wallets cannot display another person's reservation.

A traveler returning after several days should immediately see which booking requires attention and which is ready for travel. Order upcoming departures by date and highlight time-sensitive requests such as an alternative awaiting approval. Show a plain description of what the team is doing when the next step belongs to staff. Keep canceled reservations accessible for refund tracking.

Open the list with no reservations, several active reservations and enough past trips to require pagination. Verify that selecting a status filter and opening a receipt preserves the original list position on return. Simulate switching wallets while a detail request is still loading and discard the previous response. Check that staff-only notes and supplier contacts never appear in the history sent to the traveler, including after a rejected booking change.

**Files** — +`app/bookings/page.tsx`, +`app/bookings/[id]/page.tsx`, +`app/api/bookings/[id]/route.ts`, +`components/bookings/BookingTimeline.tsx`, `data/dashboard.ts`

**Estimate** — 3–4 days

#### 52. Build the team's booking work queue

Give authorized staff a queue filtered by departure, stage, assigned operator and deadline. Highlight requests awaiting supplier contact, expiring holds and unresolved payments. Support assignment with a conflict warning when two operators claim the same request. Mask contact details in list results.

An operator starting a shift should be able to identify the most urgent unresolved requests, claim one and understand what the previous operator has already done. Provide a view of unassigned work and a separate view of the operator's active cases. Explain the priority of each urgent item using its actual deadline and local departure time.

Open one case in two staff sessions and assign it from both. Show the successful assignment immediately and give the second operator the current owner and last update. Verify that refreshing a filtered queue retains the selected filters and never exposes records outside the operator's permissions. Record handoffs and changes of ownership in the booking history. Include an empty queue, a temporarily unavailable service and a case that expires during review in the test scenarios.

**Files** — +`app/manage/bookings/page.tsx`, +`components/bookings/OperationsQueue.tsx`, +`app/api/manage/bookings/route.ts`, +`lib/bookings/staffAccess.ts`, `lib/support/redact.ts`

**Estimate** — 4 days

#### 53. Coordinate suppliers and handle unavailable departures

Let assigned staff record supplier outreach, reservation references, deadlines and internal notes. Approve a held option, decline with an explanation or propose another date and price. Require traveler acceptance of any substitute before payment. Keep a dated history of the decision.

An operator reviewing a hotel package may discover that the original room type is unavailable. Support a structured alternative containing the new room, revised itinerary if needed, updated total and response deadline. Present the original and proposed arrangements together so the traveler can assess the differences. Keep confidential supplier pricing and internal correspondence in the staff view.

Test an accepted offer, a declined offer and an offer that expires before the traveler responds. Recheck capacity when a new option is selected and release the earlier hold according to the recorded supplier decision. Prevent payment against a superseded proposal and retain the reason for the change. Verify that a delayed response to an earlier offer cannot silently replace a newer agreement or erase the history of supplier communications.

**Files** — +`app/manage/bookings/[id]/page.tsx`, +`app/api/manage/bookings/[id]/review/route.ts`, +`lib/bookings/supplierReview.ts`, +`components/bookings/AlternativeOffer.tsx`

**Estimate** — 4–5 days

#### 54. Preview and request a cancellation

Calculate a cancellation preview from the policy version accepted at booking and the departure's local cutoff. Show the refundable trip cost, retained management fee if applicable, other deductions and expected refund. Require confirmation, record the reason and coordinate seat release with supplier cancellation.

A traveler considering cancellation should be able to review the financial consequences before taking any action. Show the exact cutoff date and time, the amount already paid and the expected amount returned. Explain whether supplier confirmation is required and how the traveler can track the outcome. Allow the traveler to leave the preview without changing the reservation.

Test a request made immediately before and immediately after a policy deadline. Include a case where the deadline passes while the confirmation dialog is open. Refresh the calculation and ask for acceptance again if the deductions change. Simulate duplicate submissions and verify that the team receives one cancellation request. Keep inventory reserved until the supplier outcome permits release and show a distinct pending status while that decision is outstanding.

**Files** — +`components/bookings/CancelBooking.tsx`, +`app/api/bookings/[id]/cancel/route.ts`, +`lib/bookings/cancellation.ts`, +`__tests__/bookings/cancellation.test.ts`

**Estimate** — 3–4 days

#### 55. Process refunds and reconcile management-fee revenue

Record gross collections, supplier commitments, service fees and refund adjustments separately. Require approval for policy exceptions. Handle partial refunds and failed provider calls without paying twice. Give staff a per-departure report that reconciles the original charge, returned funds and retained fee.

Use the sample booking with a total charge of 210 XLM. If its agreed cancellation policy returns the entire base price and retains the management fee, the records should explain the 200 XLM refund and the remaining 10 XLM. Add another example in which the fee is returned so the calculation clearly follows the accepted policy.

Track each refund attempt with a unique reference and the amount still eligible for return. Simulate a provider timeout after processing a refund and check the original transaction before issuing another instruction. Prevent concurrent adjustments from exceeding the amount collected. Give finance staff a way to trace report totals back to individual transactions, including failed attempts and approved exceptions. Keep currency totals separate and verify that exported figures match the booking history.

**Files** — +`migrations/0040_booking_ledger.sql`, +`lib/bookings/refunds.ts`, +`app/api/manage/bookings/[id]/refund/route.ts`, +`app/manage/bookings/finance/page.tsx`, `lib/support/dualControl.ts`

**Estimate** — 4–5 days

#### 56. Deliver booking updates and route traveler inquiries to staff

Connect the inquiry action in issue 38 to a staff inbox. Send acknowledgment, approval, payment deadline, confirmation, change and refund updates through the transactional outbox. Use one delivery key per event and recipient. Retry failures and show undelivered messages to operators without exposing private details in previews.

A visitor interested in an unavailable date should be able to ask about future departures and receive a reference for the inquiry. Attach the selected destination, preferred dates and reply channel with permission from the visitor. Let staff see whether an inquiry has already received an answer and associate it with a later booking when the traveler chooses to proceed.

For confirmed bookings, compose each update from the latest authorized record. Suppress an obsolete payment reminder if a cancellation has already been accepted. Test an unavailable delivery service followed by recovery, including a repeated worker run and an event delivered after a more recent status change. Keep sensitive details behind an authenticated link. Show staff the delivery outcome and provide a controlled way to resend an important message.

**Files** — +`app/api/booking-inquiries/route.ts`, +`app/manage/inquiries/page.tsx`, +`lib/bookings/notifications.ts`, `lib/outbox/dispatcher.ts`, +`__tests__/bookings/notifications.test.ts`

**Estimate** — 3–4 days

#### 57. Turn a confirmed booking into a private My Trips workspace

Offer Add to My Trips after confirmation. Copy approved itinerary stops and dates into a new or selected authorized workspace. Keep booking references private by default and exclude traveler contacts, supplier notes and payment details. Repeating the import should reuse the link and preserve personal edits.

After booking a guided trip, a traveler may want to organize personal activities and split extra meals with friends. Offer a preview of the dates and itinerary entries that will be copied. If the traveler chooses an existing group, check permission to edit the workspace and identify any scheduling conflicts before saving. Explain which details will become visible to other members.

Import an itinerary twice, add a personal activity between imports and verify the activity survives. Test a subsequent schedule change from the organizer and allow the owner to review the differences before updating shared entries. Keep the booking charge separate from shared expenses unless the traveler explicitly records a bill. Confirm that a group member can see the imported schedule without gaining access to the original reservation or receipt.

**Files** — +`components/bookings/AddToMyTrips.tsx`, +`app/api/bookings/[id]/import/route.ts`, +`lib/bookings/importItinerary.ts`, `lib/workspace/privacy.ts`, `types/workspace.ts`

**Estimate** — 3–4 days

#### 58. Protect traveler data through export, retention and deletion

Define visibility and retention for contact details, accommodation requests, supplier references and financial records. Limit staff access by role, audit sensitive reads and include permitted records in account export. Test deletion with an active trip, a pending refund and a completed booking using the approved retention rules.

Create a field inventory that identifies the purpose of each stored traveler detail, the people who need it and the event that starts its retention period. Include copies in notifications, audit entries, support views and exported documents. Give operators a clear way to identify which records remain necessary for an unresolved case and when those records can be reviewed again.

Use synthetic travelers with distinguishable contact details to exercise account export. Confirm that the requesting traveler receives their permitted information without exposing another guest's private preferences. Simulate an interrupted deletion and verify a resumed job completes pending steps without restoring information already removed. Check that retained financial evidence contains only the fields required by the approved policy. Document how staff can verify completion without opening the original sensitive record.

**Files** — +`lib/bookings/privacy.ts`, `app/api/account/export/route.ts`, `lib/privacy/accountDeletionStateMachine.ts`, `docs/PRIVACY.md`, +`__tests__/bookings/privacy.test.ts`

**Estimate** — 4 days

#### 59. Make Trips View bookable in the development demo

Use the fictional catalog and tab-local booking records to simulate quote acceptance, supplier review, payment success, rejection and cancellation. Label simulated receipts clearly. Reset on exit and on real sign-in. Verify that demo actions never reserve real inventory, send messages, prompt a signature or contact a live payment provider.

Give the developer a choice of realistic outcomes at the point where staff or a payment provider would normally respond. For example, a weekend departure can receive approval, a mountain trip can offer an alternative date and a sold-out departure can reject the request. Keep each simulated status visible in My Bookings and preserve it across refreshes within the same tab.

Run the entire demonstration in a browser with no wallet installed, then repeat with a connected test wallet. Record network requests throughout both runs and check for unintended booking writes or payment calls. Verify that an interrupted demonstration reopens at the correct step. After exiting, confirm all fictional bookings and receipts disappear while ordinary wallet data remains unchanged. Include a production build check that verifies the simulation controls are inaccessible.

**Files** — `components/auth/DevelopmentDemo.tsx`, +`components/auth/DemoBookings.tsx`, +`data/demoDestinations.ts`, +`hooks/useBookingRequest.ts`, +`e2e/demo-bookings.spec.ts`

**Estimate** — 3–4 days

#### 60. Test the full journey and prepare a staged release

Run mobile, desktop and keyboard journeys from a public card to a confirmed booking, receipt and private trip. Cover sold-out dates, changed fees, duplicate submissions, late payment, cancellation and refund. Check translated labels and narrow screens. Document how to pause new requests while preserving existing bookings, support access and reconciliation.

Prepare a repeatable release exercise with fictional inventory, two traveler accounts, an operator and a sandbox payment provider. Ask one traveler to complete a booking while the other competes for the final seat. Follow both outcomes through the staff queue, traveler timeline and financial report. Record the expected messages, inventory counts and payment records so the team can investigate discrepancies quickly.

Release the public catalog independently from the ability to accept reservations. Test disabling checkout while a payment is already being verified and confirm that the existing payment still reaches a safe outcome. Assign responsibility for reviewing failed notifications, expired holds and unresolved refunds during the initial rollout. Include a recovery checklist that describes how operators verify outstanding bookings before accepting new requests again.

**Files** — +`e2e/trips-view.spec.ts`, +`e2e/managed-bookings.spec.ts`, `playwright.config.ts`, `lib/config/serverEnv.ts`, `.env.local.example`, +`docs/TRIPS_VIEW_RELEASE.md`

**Estimate** — 4–5 days
