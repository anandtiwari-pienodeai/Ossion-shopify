// @ts-check

/**
 * Sends Ossion-specific interactions to Google Analytics 4.
 *
 * The Google & YouTube app owns the Google tag and all standard store events (page_view, view_item,
 * add_to_cart, begin_checkout, purchase...). This file adds only what the app cannot see and reuses the
 * tag the app loads: it never loads or configures gtag.js itself, so nothing is counted twice.
 *
 * Any component can report an event by dispatching a bubbling CustomEvent:
 *   new CustomEvent('ossion:track', { bubbles: true, detail: { name: 'my_event', params: { ... } } })
 * Never pass personal data (names, emails, phone numbers): Google Analytics forbids it.
 *
 * Debug mode logs events in the console and shows them in GA4's DebugView. It is always on for the local dev
 * server; elsewhere add ?ga_debug=1 to a page URL (kept for the browser tab, ?ga_debug=0 turns it off).
 */
(() => {
  const script = document.currentScript;
  const measurementId = script?.dataset.measurementId?.trim();
  if (!measurementId || window.Shopify?.designMode) return;

  const debug = isDebugging();
  const TAG_CHECK_INTERVAL = 500;
  const TAG_CHECK_LIMIT = debug ? 4 : 40;

  // Google's shared queue. Created here so it can be inspected before the app's tag loads.
  window.dataLayer = window.dataLayer || [];

  /** @type {[string, Record<string, unknown>][]} */
  let queue = [];
  let checks = 0;
  let isTagMissing = false;
  /** @type {number | undefined} */
  let timer;

  function isDebugging() {
    if (['127.0.0.1', 'localhost'].includes(window.location.hostname)) return true;
    const requested = new URLSearchParams(window.location.search).get('ga_debug');
    try {
      if (requested !== null) sessionStorage.setItem('ossion-ga-debug', requested);
      return sessionStorage.getItem('ossion-ga-debug') === '1';
    } catch {
      return requested === '1';
    }
  }

  const isTagReady = () => Boolean(window.google_tag_manager?.[measurementId]);

  /** Shopify returns false only where the visitor must consent and has not. */
  const isAllowed = () => window.Shopify?.customerPrivacy?.analyticsProcessingAllowed?.() !== false;

  // gtag.js only understands an Arguments object, so this must stay a regular function.
  function gtag() {
    window.dataLayer.push(arguments);
  }

  /**
   * @param {string} name
   * @param {Record<string, unknown>} params
   */
  function send(name, params) {
    if (!isAllowed()) return;
    // @ts-ignore gtag reads `arguments`.
    gtag('event', name, { ...params, send_to: measurementId, ...(debug && { debug_mode: true }) });
  }

  function flush() {
    const isLastCheck = checks + 1 >= TAG_CHECK_LIMIT;
    // While debugging, show events in dataLayer even when there is no tag to send them.
    if (isTagReady() || (debug && isLastCheck)) {
      if (!isTagReady()) {
        isTagMissing = true;
        console.warn('[ossion-analytics] No Google tag on this page: events are not sent to Google.');
      }
      const pending = queue;
      queue = [];
      timer = undefined;
      for (const [name, params] of pending) send(name, params);
      return;
    }
    checks += 1;
    // The app is not connected, or the tag is blocked: stop checking until the next event.
    timer = checks < TAG_CHECK_LIMIT ? window.setTimeout(flush, TAG_CHECK_INTERVAL) : undefined;
    if (timer === undefined) queue = [];
  }

  /**
   * @param {string} name
   * @param {Record<string, unknown>} [params]
   */
  function track(name, params = {}) {
    const filled = Object.fromEntries(
      Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '')
    );
    if (debug) console.info('[ossion-analytics]', name, filled);

    if (isTagReady() || isTagMissing) {
      send(name, filled);
      return;
    }
    queue.push([name, filled]);
    if (timer === undefined) {
      checks = 0;
      timer = window.setTimeout(flush, TAG_CHECK_INTERVAL);
    }
  }

  // Look for the tag right away while debugging, so clicks show in dataLayer without a delay.
  if (debug) timer = window.setTimeout(flush, TAG_CHECK_INTERVAL);

  /** @param {Element} element */
  const locationOf = (element) =>
    element.closest('footer, .shopify-section-group-footer-group')
      ? 'footer'
      : element.closest('header, .shopify-section-group-header-group')
        ? 'header'
        : 'content';

  /* ---------- Components ---------- */

  document.addEventListener('ossion:track', (event) => {
    const { name, params } = /** @type {CustomEvent} */ (event).detail ?? {};
    if (name) track(name, params);
  });

  document.addEventListener('ossion-quiz:track', (event) => {
    const { name, category, question, answer, step, product, position } = /** @type {CustomEvent} */ (event).detail ?? {};
    // Fires together with quiz_started, which already carries the category.
    if (!name || name === 'quiz_category_selected') return;
    track(name, {
      quiz_category: category,
      quiz_question: question,
      quiz_answer: answer,
      quiz_step: step,
      quiz_product: product,
      quiz_position: position,
    });
  });

  /* ---------- Cart drawer: replaces the cart page, so the app never sees a cart view ---------- */

  document.addEventListener(
    'dialog:open',
    async (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('cart-drawer-component')) return;
      try {
        const response = await fetch(`${window.Shopify?.routes?.root ?? '/'}cart.js`, {
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) return;
        const cart = await response.json();
        if (!cart.item_count) return;
        track('view_cart', {
          currency: cart.currency,
          value: cart.total_price / 100,
          item_count: cart.item_count,
        });
      } catch {
        // Analytics must never break the cart.
      }
    },
    true
  );

  /* ---------- Clicks ---------- */

  const PROMOTION_SECTIONS =
    '.hero-carousel__slide, .otb-image__media, .marine-banner, [class*="bpillars__"], .ossian-science, .explore-cat__media-link, .explore-cat__viewall';

  /**
   * "shopify-section-template--123__ossian_best_sellers_AbC123" becomes "ossian_best_sellers".
   * @param {Element} element
   */
  function sectionNameOf(element) {
    if (element.closest('[data-ossian-search]')) return 'search_popup';
    const id = element.closest('.shopify-section')?.id ?? '';
    return (
      id
        .replace(/^shopify-section-/, '')
        .replace(/^.*?__/, '')
        // Shopify's random suffix has a digit or capital; real words such as "_banner" must stay.
        .replace(/_(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{6}$/, '') || undefined
    );
  }

  /** @param {Element | null} element */
  const textOf = (element) =>
    (element?.getAttribute('aria-label') || element?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100);

  /**
   * Buttons that are not links.
   * @param {Element} target
   * @returns {boolean} Whether the click was one of them
   */
  function trackButton(target) {
    const wishlist = target.closest('.ossian-pdp-wish-btn[data-product-id], .resource-card__wishlist-btn, [data-search-wishlist]');
    if (wishlist instanceof HTMLElement) {
      // Read the state after the button's own handler has toggled it: removals are not counted.
      window.setTimeout(() => {
        const added =
          wishlist.getAttribute('aria-pressed') === 'true' || /wish(list)?-btn--active/.test(wishlist.className);
        if (!added) return;
        track('add_to_wishlist', {
          product_id: wishlist.dataset.productId ?? wishlist.dataset.searchWishlist,
          product_name: textOf(wishlist).replace(/^Add (.*) to wishlist$/i, '$1'),
          list_name: sectionNameOf(wishlist),
        });
      });
      return true;
    }

    if (target.closest('[data-product-share]')) {
      track('share', { method: 'product_page', content_type: 'product', item_id: window.location.pathname });
      return true;
    }

    if (target.closest('[data-shade-chart-open], [data-shade-chart-trigger]')) {
      track('shade_chart_open', { page: window.location.pathname });
      return true;
    }

    const shade = target.closest('[data-shade-chart-dialog] [data-option-value-id]');
    if (shade) {
      track('shade_selected', { shade: textOf(shade), page: window.location.pathname });
      return true;
    }

    const tab = target.closest('.pdp-tabs__nav-btn');
    if (tab) {
      track('product_tab_view', { tab_name: textOf(tab), page: window.location.pathname });
      return true;
    }

    return false;
  }

  /**
   * Links to products, banners and marketplaces.
   * @param {HTMLAnchorElement} link
   */
  function trackLink(link) {
    if (link.matches('.ossian-available__logo')) {
      if (link.origin !== window.location.origin) track('marketplace_click', { marketplace: textOf(link) });
      return;
    }

    if (link.matches(PROMOTION_SECTIONS) || link.closest(PROMOTION_SECTIONS)) {
      track('select_promotion', {
        promotion_name: textOf(link) || link.pathname,
        creative_slot: sectionNameOf(link),
        destination: link.pathname,
      });
      return;
    }

    // The quiz reports its own product clicks; cart links are not a product list.
    if (link.closest('ossian-quiz, cart-drawer-component, header')) return;
    const handle = link.origin === window.location.origin && link.pathname.match(/\/products\/([^/]+)\/?$/)?.[1];
    if (!handle || (link.pathname === window.location.pathname && link.hash)) return;

    const searchInput = document.querySelector('[data-ossian-search] input[type="search"], [data-ossian-search] input[name="q"]');
    const listName = sectionNameOf(link);
    track('product_click', {
      product_handle: decodeURIComponent(handle),
      list_name: listName,
      search_term:
        listName === 'search_popup' && searchInput instanceof HTMLInputElement ? searchInput.value.trim() : undefined,
    });
  }

  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element)) return;
      if (trackButton(event.target)) return;

      const element = event.target.closest('a[href], [data-oba-copy]');
      if (!element) return;

      const url = element instanceof HTMLAnchorElement ? element.href : '';
      const isWhatsApp = /^https?:\/\/(wa\.me|(api|web)\.whatsapp\.com)\//.test(url);

      if (element.closest('[data-oba-share]')) {
        const method = element.hasAttribute('data-oba-copy')
          ? 'copy_link'
          : isWhatsApp
            ? 'whatsapp'
            : new URL(url).hostname.replace('www.', '').split('.')[0];
        track('share', { method, content_type: 'article', item_id: window.location.pathname });
        return;
      }

      // The enquiry popup's own WhatsApp link re-sends a lead that is already counted.
      if (element.closest('salon-enquiry-component')) return;

      const method = url.startsWith('tel:')
        ? 'phone'
        : url.startsWith('mailto:')
          ? 'email'
          : isWhatsApp
            ? 'whatsapp'
            : null;
      if (method) track('contact_click', { method, link_location: locationOf(element) });
      else if (element instanceof HTMLAnchorElement) trackLink(element);
    },
    true
  );

  /* ---------- Collection filters and sorting ---------- */

  document.addEventListener(
    'change',
    (event) => {
      const input = event.target;
      if (input instanceof HTMLSelectElement && input.name === 'sort_by') {
        track('sort_products', { sort_by: input.value, page: window.location.pathname });
        return;
      }
      if (!(input instanceof HTMLInputElement) || !input.name.startsWith('filter.')) return;
      if (input.type === 'checkbox' && !input.checked) return;

      const label = input.closest('label')?.querySelector('[class*="filter-option-label"]')?.textContent?.trim();
      track('filter_products', {
        filter_name: input.name.replace(/^filter\.(v|p)\./, ''),
        filter_value: label || input.value,
        page: window.location.pathname,
      });
    },
    true
  );

  /* ---------- Add to cart failures, e.g. not enough stock ---------- */

  document.addEventListener('cart:error', (event) => {
    const message = /** @type {CustomEvent} */ (event).detail?.data?.message;
    track('add_to_cart_error', { error_message: String(message ?? '').slice(0, 100), page: window.location.pathname });
  });

  /* ---------- Shopify forms: reload the page with a *_posted flag once accepted ---------- */

  const navigation = performance.getEntriesByType('navigation')[0];
  const isFreshVisit = !(navigation instanceof PerformanceNavigationTiming) || navigation.type === 'navigate';
  if (isFreshVisit) {
    const query = new URLSearchParams(window.location.search);
    if (query.get('customer_posted') === 'true') {
      track('newsletter_signup', { method: 'email', form_page: window.location.pathname });
    }
    if (query.get('contact_posted') === 'true') {
      track('generate_lead', { lead_source: 'contact_form', form_page: window.location.pathname });
    }
  }
})();
