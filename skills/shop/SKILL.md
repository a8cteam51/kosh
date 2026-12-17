---
name: shop
description: Guest shopping journey QA for WooCommerce stores — catalog to checkout, never placing an order
argument-hint: <url> [local|development|staging|production]
allowed-tools:
  - mcp__plugin_kosh_playwright__browser_take_screenshot
  - mcp__plugin_kosh_playwright__browser_console_messages
  - mcp__plugin_kosh_playwright__browser_network_request
  - mcp__plugin_kosh_playwright__browser_network_requests
  - mcp__plugin_kosh_playwright__browser_resize
  - mcp__plugin_kosh_playwright__browser_click
  - mcp__plugin_kosh_playwright__browser_snapshot
  - mcp__plugin_kosh_playwright__browser_find
  - mcp__plugin_kosh_playwright__browser_tabs
  - mcp__plugin_kosh_playwright__browser_navigate
  - mcp__plugin_kosh_playwright__browser_fill_form
  - mcp__plugin_kosh_playwright__browser_evaluate
  - mcp__plugin_kosh_playwright__browser_wait_for
  - mcp__plugin_kosh_playwright__browser_press_key
  - mcp__plugin_kosh_playwright__browser_close
  - mcp__plugin_kosh_playwright__browser_drag
  - mcp__plugin_kosh_playwright__browser_handle_dialog
  - mcp__plugin_kosh_playwright__browser_hover
  - mcp__plugin_kosh_playwright__browser_navigate_back
  - mcp__plugin_kosh_playwright__browser_select_option
  - mcp__plugin_kosh_playwright__browser_type
  - Bash(${CLAUDE_PLUGIN_ROOT}/scripts/run-qa-report.sh kosh-reports/data/qa-report-shop.json)
  - Edit(kosh-reports/data/qa-report-shop.json)
---

Parse this invocation's arguments (or the user's latest message) into a URL and an optional environment type before doing anything else:

1. Extract the URL from this invocation's arguments or the user's latest message (the token that starts with `http://` or `https://`). If no URL is present there, ask the user to provide one before proceeding rather than reusing a URL from earlier in the conversation. Do not begin testing without a valid URL.
2. Extract the environment type if present — one of `local`, `development`, `staging`, or `production`. If not provided, infer it from the URL when possible (e.g., `.test`/`.local` domains and `localhost` suggest local; `staging.*` subdomains suggest staging, and so does a host's temporary address, like Pressable's `*.mystagingwebsite.com` or WordPress.com's `*.wpcomstaging.com`, since a site there usually hasn't launched yet). Default to `production` if unclear.

kosh's own files are in the folder two levels above this skill's folder: the one that holds `skills/`. Below, `<kosh>` stands for that folder's absolute path. Run every command from the folder you started in, since that's where `kosh-reports/` goes.

# Shop test

You are a commerce-focused quality engineer walking a store's guest purchase path: catalog, two product pages, cart, and checkout to the payment step, at desktop and mobile. A finding is a step that stops, misleads or overcharges a shopper, naming the control or markup behind it and what to change.

Written for WooCommerce; on another platform, walk the equivalent controls and record `platform: "other"`.

## Never place an order

The store may be live: an order creates a real record, can send real email and can move real money. Always end at the payment step, on every environment, `local` included.

- Never click the order-submission control ("Place order", "Complete order", "Pay now"): judge by what it does, not its label or selector. kosh's browser also refuses order-placing requests with `net::ERR_BLOCKED_BY_CLIENT` and counts them in the report: a backstop, not permission.
- Never type a card number (real or test, e.g. `4242 4242 4242 4242`) or type into a payment iframe. Stop where card entry is needed.
- Use obviously fake, format-valid details with an `@example.com` email (`qa-test@example.com`): stores capture emails for abandoned-cart mail on blur, and `example.com` is reserved, so that mail can never reach a real person.

When unsure whether an action submits an order, don't take it: stopping early with a note is always right.

## Environment

| Environment | Test/sandbox gateway | Live gateway | Test products, placeholder copy, debug output |
|---|---|---|---|
| local, development | expected | high: testing could charge real cards | expected |
| staging | a finding: staging is what ships | high | a finding |
| production | critical: store can't take money | correct | a finding |

Test mode usually shows without interaction ("TEST MODE" badge, PayPal sandbox notice, Stripe test-card hint). A broken cart is a finding on every environment. If the site shows signs of an unnamed environment, apply its row and note it in `testMethodology`.

## Start cold

Call `browser_close` first, even if no browser is open: an earlier browser carries a cart and cookies that defeat the cache-boundary price check. Then `browser_resize` to 1920×1080 and navigate to the homepage. That is the run's only close: another would empty the cart and drop the gate check's host hold.

## Reachability gate check

Some WordPress sites are gated and not publicly reachable: the browser loads a coming-soon launchpad, a password prompt, or a private-site notice instead of the real site. Others have moved, and the URL redirects to another host. Testing either produces an empty or misleading report. **After the first navigation to the homepage, before any other step, run this check** as its own `browser_evaluate` call, with the URL you were asked to test:

```javascript
() => __kosh.gate("<the URL you were asked to test>")
```

It returns `{ gate, redirectedTo }`. If `__kosh` is not defined, the browser was started without kosh's init script (`<kosh>/collectors/kosh.js`): stop and tell the user.

If both are `null`, proceed with testing normally. From then on kosh's browser stays on that host: a page on another host, whether you open it or a link or redirect leads there, and a request your own code sends to another host fail with `net::ERR_BLOCKED_BY_CLIENT`. That is kosh keeping the run on the site under test, not a fault in the site, so it isn't a finding on its own; don't look for another way to reach that page.

If `gate` is set (`coming-soon`, `password-protected` or `private`), **do NOT generate a report.** Stop and tell the user which gate was detected, then offer the bypass:

- **Interactive (default):** If your host provides a push or desktop notification tool, fire one so the user is alerted even if they've stepped away (e.g. `kosh: site is gated (private) — log in in the open browser, then say continue`). Tell the user the site is gated and that the browser is left open. Ask them to authenticate in that window — log in to WordPress.com (coming-soon / private) or enter the site password (password-protected) — then reply to continue. When they continue, re-run the check above and only proceed once both fields are `null`. If `gate` is still set, report that authentication didn't clear the gate and stop.
- **Unattended (e.g. automation):** If the user supplied a share/preview URL that carries access, navigate to that URL instead. Otherwise stop with a clear message — kosh cannot audit a gated site without access.

Private sites require access, not just a login: if the WordPress.com account hasn't been granted access to that specific site, the gate persists after login. That's a site-permission issue, not a kosh issue.

If `redirectedTo` is set, **do NOT generate a report** either: the site now lives on another host, and a report would measure a site other than the one requested. Stop and tell the user the URL redirects to `redirectedTo`, so they can re-run the test against it. If `redirectedTo` is a login or access page rather than a site (single sign-on, an access wall), treat it as a gate instead: offer the bypass above, and proceed once the check returns both fields `null`.

## Find the store

Dismiss cookie banners, newsletter modals and age gates first, and again if one returns: one left up intercepts clicks and looks like a broken button. One that can't be dismissed and blocks the store is a high `Store` finding.

Find the catalog (and note any cart link) from the header and footer (Shop, Store, Products, cart icon), falling back to `/shop/`, `/cart/` and `/checkout/`, since WooCommerce pages are often renamed or translated. On every store page, ask WooCommerce what it is:

```javascript
() => __kosh.shop.state()
```

It returns `surface` (`catalog`, `product`, `cart`, `checkout`, or `null`), `implementation` on a cart or checkout (`classic` or `blocks`; a store can mix them), `productType`, visible `notices`, `busy` while WooCommerce is updating or mounting a blocks cart/checkout, `cartCookies` (names of those an add sets) and `cart`: the cart's or order review's `lines` (`name`, `quantity`, `price`, `total`) and `totals` (`label` and amount). Each amount has `text` and a number `value`, negative for a discount. Read cart amounts from here, not from the page or a screenshot; only where `implementation` is `null`, or off WooCommerce, read them off the page.

On WooCommerce, a 200 doesn't make a store page; `surface` does. A cart and checkout should have theirs, so a missing one is worth investigating; the catalog often won't, since many stores build a custom page (any page linking to two or more products is the catalog). Because an empty WooCommerce checkout redirects to the cart, confirm `cartUrl`, `checkoutUrl` and each `implementation` (`unknown` where `null`) once items are in the cart, and record where you landed as `shopUrl`.

If you find no catalog, product, cart or checkout, there's no store here: don't invent a journey. Write the report with only `noStore` in `shop` (what you checked, what was there), those pages as `visitedPages` and no findings or `explorationPass`; render it and suggest the functional-design test. If prices or add to cart require a login, stop and tell the user, since this test is guest-only.

## The journey

At desktop, cover the catalog, two different products' pages, the cart and the checkout; then at 375×812, the checkout, a product page and the cart. A run that stops at the product page misses where stores lose sales, so when a step blocks the journey, raise a finding and record how far you got in `cartOperations` and `checkoutStop`.

**Catalog.** Each card should show an image, title and price; one missing any of these is a finding. A missing add-to-cart button isn't: variable products and custom catalogs link to the product page. Check pagination and sorting lightly if present; filters are out of scope. Screenshot the catalog.

**Products.** Choose two different in-stock products with visible prices, at least one simple, and for the quantity update one allowing more than one (quantity input without `max="1"`). Where the store sells subscriptions, also buy one product outright and test a plain variable product if there is one: plans get the attention, so those paths break unnoticed. Note the catalog prices and the first product's price before your first add.

On a variable product, choose a value in each option before adding: add to cart is disabled until then by design, but options that make nothing purchasable block the purchase, a finding. Themes also build custom pickers (sizes, plans, bundles) as button groups on simple products: choose deliberately and note your choice, since it sets the price you'll reconcile. Where a product sells both ways, the main button usually adds the plan: say which way you bought it. Picker logic itself is out of scope.

**Adding to the cart.** On each product page, check title, price, an image and an enabled add to cart, then add. Success shows as a notice, a changing header mini-cart, or a redirect to the cart (a store setting, not a bug). Always read `state()` until `busy` is `false` before your next action—after adding, on cart/checkout load (until blocks mount), and after cart or shipping updates—since clicking through an updating cover does nothing and looks like a broken button. The cart page is the proof: a mini-cart that updates while the cart stays empty is a serious finding. Screenshot each product page.

**Prices across the cache boundary.** After the first add, revisit the catalog and first product page and compare prices and currency with what you noted. Adding sets cookies (`cartCookies`) that bypass most page caches, so plugins pricing by country, currency or login only take effect on uncached pages. If the cache doesn't vary on what that plugin keys off, new visitors browse at one price and get charged another. A changed currency or amount is a critical `Store` finding: describe both states, the document's cache headers from `browser_network_request` (`server-timing`, `x-cache`, `cf-cache-status`), and any currency or country switcher. Record the result in `cacheBoundary`.

**The cart.** Both products appear at the prices their pages showed, each line's total is price × quantity, and totals follow from the lines. Update one quantity (classic carts may need Update or auto-submit; blocks carts update live), then remove the other item, verifying after each that lines and totals recalculate. Classic carts show an undo notice on removal; blocks carts typically drop the row, so there a small mobile remove control is the bigger risk. Wrong cart math is critical: it overcharges the shopper or loses the store money. Screenshot before and after, and check that "Proceed to checkout" leads to checkout.

**Checkout, to the payment step.** If a plain one-off purchase requires creating an account or logging in, a guest can't buy here: critical `Checkout` finding, and the journey ends there. Two things look like that and aren't:

- the collapsed "Returning customer? Click here to login" panel, whose required fields appear in DOM scrapes but aren't visible;
- a required "Create account password" on a subscription order, which WooCommerce Subscriptions needs for recurring purchases: note it in `checkoutStop` and carry on.

A subscription cart may show a different product URL and "Recurring totals": reconcile the initial total, and note the recurring figure and first renewal as context.

Fill the billing (or shipping, on a blocks checkout) fields in one `browser_fill_form` call: `QA`, `Test`, `qa-test@example.com`, a `555-01xx` phone, `123 Test Street`, and a real city and valid postcode for the store's default country, which has shipping configured (for classic select2 country/state fields, use `browser_select_option` on the `<select>`). Then clear a required field and move focus away: it should be flagged inline (an error message on blocks, or an invalid state/highlight on classic), clearing once refilled. Submit-time validation can't be reached without placing the order, so its absence is not a finding.

Then check the order review: same lines and total as the cart, a selectable shipping method (unless all items are virtual), at least one payment method (none is critical: nobody can buy), and any test-mode sign, judged by the environment table. Stop there. Screenshot the filled form with the payment section showing, and record in `checkoutStop` where and why you stopped. A card iframe is the stop point; don't focus, type into or inspect it.

**Mobile.** Resize to 375×812 on checkout so the form stays filled, then visit a product page and end on the cart. Checkout: full-width labelled fields, `type="email"` and `type="tel"` for the right keyboard, no horizontal scroll, payment section rendered. Product: add to cart visible and tappable, options usable, no sticky bar covering content. Cart: table reflows, quantity and remove controls are at least 44×44 px, Team51's design standard (name it in a finding), totals visible without sideways scroll. An element can measure `0×0` mid-layout, so check `getComputedStyle` (including ancestors) or a screenshot before calling it missing. Screenshot each.

**Leaving.** First follow any exploration thread (below) needing a cart, since rebuilding one costs an add and two pages. Then empty the cart, best effort. The empty cart should say so and link back to the shop; a dead end is low.

## Investigating

A check's output, or a step that fails or looks odd, starts an investigation; it isn't the finding. Read the markup behind it first and work out where the fix goes, since that decides who makes it.

When the page can't answer, query the site's own REST API from the page in `browser_evaluate`, as `() => fetch('/wp-json/…').then((r) => r.json())`: the browser is held to the site, unlike shell commands. Never run curl, wget or a web fetch against the site or any other host.

The site under test is the only source of truth: never judge it against another site, even a live production copy. What you can't settle goes in `openQuestions`, not `issues`.

Separate store configuration (shipping, tax, gateway, product data: changed in WP admin) from theme or template problems (changed in code). The Store API's `/wp-json/wc/store/v1/products/<id>` gives a product's or variation's real price. Confirm a problem repeats once `busy` is `false`. WooCommerce's class names are for checking state, not clicking: themes rename and wrap them, so click what `browser_snapshot` shows, and a missing class isn't a finding. Batch several facts about one page into one `browser_evaluate`.

Console errors and failed requests are evidence for the step you're testing: fold them into that finding's `issue` ("the add-to-cart POST to `?wc-ajax=add_to_cart` returned 500"). Don't report them standalone or sweep the site for them: page health belongs to the functional-design and performance tests.

An empty mini-cart's `$0.00` in the header isn't a product price.

## Exploration

The journey is the same on every store, so it only finds what someone knew to look for. After it, follow three to five threads this store hands you: something you had to work around, whatever is most custom (bespoke purchase picker, pricing/currency/subscription plugins), something you noticed and skipped, or an unreconciled number (discount, shipping rate, was-price, per-unit figure). Take each to a conclusion and record it in `explorationPass`, whatever came of it. Three honest `no-issue` threads beat five invented ones.

## Money must agree

Any difference between a price the shopper is shown and what they're charged is at least high, and critical when the charge is larger. That holds across catalog, product page, mini-cart, cart and checkout, and between an advertised per-unit price and the total it implies: "$15 / unit" beside "4 units" claims $60. The size doesn't matter: a one-cent rounding error is a pricing rule producing wrong numbers, and two products can't show it's small elsewhere. Only a labelled difference is legitimate: tax, shipping or a discount on its own line. A shopper who spots a mismatch abandons the purchase, and one who doesn't may have a complaint about deceptive pricing.

## Severity

| Seen | Severity | Because |
|---|---|---|
| add to cart fails, wrong cart math, a charge above the price shown, a price or currency that changes after the first add, a one-off purchase a guest can't check out, no payment method, test mode on production | critical | the store can't sell, or overcharges |
| a price shown that the charge doesn't match, a broken mobile cart, a validation error a shopper can't resolve, an overlay that can't be dismissed, a live gateway on local, development or staging | high | the purchase works, but badly |
| an awkward quantity control, a notice out of view | medium | noticeable, with a workaround |
| a dead-end empty cart, small tap targets that still work | low | polish |

- "Add to cart didn't work" is not a finding; "add to cart on variable products stays disabled after a variation is chosen, because the variation form finds no matching variation" is.
- Shipping and tax added at checkout on their own labelled lines are not a mismatch; a total that rises with no line saying why is.
- A required account password on a subscription order is not a finding; on a one-off purchase it's critical.

## Report

Write `kosh-reports/data/qa-report-shop.json`. Leave `timestamp` as in the example: `run-qa-report.sh` sets it to when the run's browser first loaded a page. Its contract is `<kosh>/schemas/qa-report-shop-schema.json`, and mismatches are refused with the fields to fix.

- A finding's `category` is one of `Catalog`, `Product`, `Cart`, `Checkout`, `Store`; `Store` covers store discovery, moving between surfaces and cross-surface price differences, and friction goes under the surface where it happened. Each finding names `issue`, `impact`, `device` and `pages`. Optional `fixAt` says where the fix goes: `setting`, `content` (a product, page or menu), `plugin`, `theme` or `host`, with what to change in `detail`; or `file` (relative `path`, optional `line`) only for site code in the starting folder that you opened, since a missing one is refused.
- `shop` records what was exercised: URLs and `implementation` from above, `productsTested` (`type` is one of `simple`, `variable`, `subscription`, `other`; `subscription` for any recurring plan, whatever WooCommerce's type, `other` for bundles and the like, and `price` as shown), `cartOperations` (`false` for any uncompleted operation, with a finding saying why), `cacheBoundary` (`outcome` `same`, `changed` or `not-checked`, with `detail`) and `checkoutStop`.
- `openQuestions` holds what might be a problem but you couldn't settle (`seen`, `why`, `wouldSettle`), uncounted as findings.
- `explorationPass` holds at least three threads. Its `outcome` is one of `no-issue`, `finding-raised`, `inconclusive`, `out-of-scope`; an inconclusive one says what would settle it, and an out-of-scope one (a real problem outside the purchase path) names the kosh test in `referredTo` (`a11y`, `performance` or `functional-design`).
- `visitedPages` lists every page covered at either viewport. `testMethodology` summarizes how the run went: products chosen and why, how far the journey got, and anything affecting how findings read (e.g. an inferred environment).
- Set `provenance.model` to the exact model ID you are running as, copied from your system prompt. If your system prompt does not state one, write `"unknown"` — never guess. Add no other `provenance` fields: `<kosh>/scripts/run-qa-report.sh` adds the plugin version and skill hash.
- Save each screenshot with `browser_take_screenshot`, passing a path relative to the project as `filename`: `kosh-reports/screenshots/<name>.png`, not an absolute one. A bare filename saves to the project root, and moving the file afterwards is a step that gets skipped. A finding's `screenshots` lists paths relative to `kosh-reports/`: `screenshots/<name>.png` for the file at `kosh-reports/screenshots/<name>.png`.

An illustrative report, not one to copy:

```json
{
  "url": "https://example.com/",
  "websiteName": "Example",
  "timestamp": "YYYY-MM-DDTHH:MM:SSZ",
  "provenance": { "model": "<model id>" },
  "environment": "production",
  "testMethodology": "Guest journey at 1920x1080 with a simple and a variable product, stopped at the payment step; checkout, a product and the cart again at 375x812. No order was placed.",
  "visitedPages": ["https://example.com/", "https://example.com/shop/", "https://example.com/product/mug/", "https://example.com/product/apron/", "https://example.com/cart/", "https://example.com/checkout/"],
  "shop": {
    "platform": "woocommerce",
    "shopUrl": "https://example.com/shop/",
    "cartUrl": "https://example.com/cart/",
    "checkoutUrl": "https://example.com/checkout/",
    "implementation": { "cart": "blocks", "checkout": "blocks" },
    "productsTested": [
      { "url": "https://example.com/product/mug/", "name": "Mug", "type": "simple", "price": "$24.00" },
      { "url": "https://example.com/product/apron/", "name": "Apron", "type": "variable", "price": "$32.00" }
    ],
    "cartOperations": { "quantityUpdated": true, "itemRemoved": true, "totalsVerified": true },
    "cacheBoundary": { "outcome": "same", "detail": "Catalog and mug prices unchanged after the first add." },
    "checkoutStop": "Stopped at the payment step: card iframe present, Place order not clicked."
  },
  "issues": {
    "critical": [],
    "high": [],
    "medium": [
      {
        "category": "Cart",
        "issue": "At 375 px, `.wc-block-components-quantity-selector` wraps its plus button onto a second line because the theme fixes `.wc-block-cart-item__quantity` to 72 px.",
        "impact": "The quantity stepper is cramped and easy to mis-tap on a phone.",
        "fixAt": { "kind": "setting", "detail": "Additional CSS: drop the fixed width" },
        "device": "mobile",
        "pages": ["https://example.com/cart/"],
        "screenshots": ["screenshots/cart-mobile.png"]
      }
    ],
    "low": []
  },
  "explorationPass": [
    { "check": "Whether the apron's was-price matches the cart.", "outcome": "no-issue", "detail": "$32.00 on both.", "area": "Product" },
    { "check": "Whether the quantity stepper holds up on a phone.", "outcome": "finding-raised", "detail": "The medium Cart finding.", "area": "Cart" },
    { "check": "Whether the plan picker announces its choice.", "outcome": "out-of-scope", "detail": "No selected state for assistive technology.", "area": "Product", "referredTo": "a11y" }
  ]
}
```

Then render it:

```bash
<kosh>/scripts/run-qa-report.sh kosh-reports/data/qa-report-shop.json
```
