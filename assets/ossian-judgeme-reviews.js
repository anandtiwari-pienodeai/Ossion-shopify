/**
 * <ossian-judgeme-reviews> — connects the PDP reviews section to Judge.me.
 *
 * 1. When the section carries Judge.me review markup (<template data-opr-source>,
 *    from the judgeme.widget product metafield), each Judge.me review is turned into
 *    a card using the section's own skeleton (<template data-opr-card>), and the
 *    star breakdown bars are filled. If the markup can't be read, Judge.me's own
 *    list is shown instead so reviews never disappear.
 * 2. "Write a review" opens a form that posts to Judge.me's public review endpoint
 *    (form-encoded, so the browser sends it without a CORS preflight).
 */
const JUDGEME_REVIEWS_URL = 'https://judge.me/api/v1/reviews';

class OssianJudgemeReviews extends HTMLElement {
  /** @type {AbortController | undefined} */
  #abort;

  connectedCallback() {
    this.#abort?.abort();
    this.#abort = new AbortController();
    const { signal } = this.#abort;

    if (this.dataset.source === 'judgeme' && !this.dataset.rendered) {
      this.dataset.rendered = 'true';
      this.#renderJudgemeReviews(signal);
    }

    const writeButton = this.querySelector('[data-opr-write]');
    const dialog = this.querySelector('[data-opr-dialog]');
    const form = this.querySelector('[data-opr-form]');
    if (writeButton instanceof HTMLButtonElement && dialog instanceof HTMLDialogElement && form instanceof HTMLFormElement) {
      writeButton.hidden = false;
      writeButton.addEventListener('click', () => this.#openDialog(), { signal });
      for (const button of form.querySelectorAll('[data-opr-cancel]')) {
        button.addEventListener('click', () => dialog.close(), { signal });
      }
      // A click on the dialog box itself (not its content) is a backdrop click
      dialog.addEventListener('click', (event) => event.target === dialog && dialog.close(), { signal });
      dialog.addEventListener('close', () => writeButton.focus(), { signal });
      form.addEventListener('submit', (event) => this.#submit(event), { signal });
    }
  }

  disconnectedCallback() {
    this.#abort?.abort();
  }

  /* ---------- Reading Judge.me reviews ---------- */

  /** @param {AbortSignal} signal */
  async #renderJudgemeReviews(signal) {
    const source = this.querySelector('template[data-opr-source]');
    const skeleton = this.querySelector('template[data-opr-card]');
    const track = this.querySelector('[data-opr-track]');
    if (!(source instanceof HTMLTemplateElement) || !(skeleton instanceof HTMLTemplateElement) || !track) return;

    // Saved markup first; current Judge.me installs leave it empty, so then ask the widget API
    let markup = source.content;
    if (!markup.querySelector('.jdgm-rev')) {
      track.setAttribute('aria-busy', 'true');
      markup = (await this.#fetchWidget(signal)) ?? markup;
      track.removeAttribute('aria-busy');
      if (signal.aborted) return;
    }

    const reviews = [...markup.querySelectorAll('.jdgm-rev')].map((node) => this.#readReview(node));
    const usable = reviews.filter((review) => review.rating > 0 && (review.body || review.title));

    if (usable.length === 0) {
      // Nothing readable: show Judge.me's own list if there is one, else drop the empty carousel
      const wrap = track.closest('.opr__carousel-wrap');
      if (markup.querySelector('.jdgm-rev-widg')) {
        const fallback = document.createElement('div');
        fallback.className = 'opr__jdgm-fallback';
        fallback.append(markup.cloneNode(true));
        wrap?.replaceWith(fallback);
      } else {
        wrap?.remove();
      }
      return;
    }

    for (const review of usable) track.append(this.#buildCard(skeleton, review));
    this.#fillBars(markup, usable);
    // Let the carousel recalculate its arrows now that it has cards
    window.dispatchEvent(new Event('resize'));
  }

  /**
   * Judge.me widget API (public token): returns the product's review widget markup.
   * @param {AbortSignal} signal
   * @returns {Promise<DocumentFragment | null>}
   */
  async #fetchWidget(signal) {
    const { shopDomain, productHandle, publicToken } = this.dataset;
    if (!shopDomain || !productHandle || !publicToken) return null;

    const url = new URL('https://judge.me/api/v1/widgets/product_review');
    url.search = new URLSearchParams({
      api_token: publicToken,
      shop_domain: shopDomain,
      handle: productHandle,
      per_page: '20',
      // Judge.me caches this response without varying on Origin, so a copy cached for
      // another address (preview, myshopify.com, custom domain) fails CORS. Keying the
      // URL by origin gives each address its own cached copy.
      origin: window.location.origin,
    }).toString();

    try {
      const response = await fetch(url, { signal });
      if (!response.ok) return null;
      const text = await response.text();
      let html = text;
      try {
        const data = JSON.parse(text);
        html = typeof data?.widget === 'string' ? data.widget : '';
      } catch {
        // Plain HTML response
      }
      const template = document.createElement('template');
      template.innerHTML = html; // parsed inert: template content never runs scripts or loads images
      return template.content;
    } catch {
      return null;
    }
  }

  /** @param {Element} node */
  #readReview(node) {
    const text = (selector) => node.querySelector(selector)?.textContent?.trim() ?? '';
    const ratingNode = node.querySelector('[data-score]');
    const timestamp = node.querySelector('.jdgm-rev__timestamp');
    const picture = node.querySelector('.jdgm-rev__pic-img, .jdgm-rev__pics img');

    return {
      author: text('.jdgm-rev__author') || 'Verified Buyer',
      rating: Math.round(Number(ratingNode?.getAttribute('data-score') ?? 0)),
      date: timestamp?.getAttribute('data-content') ?? timestamp?.textContent?.trim() ?? '',
      title: text('.jdgm-rev__title'),
      body: text('.jdgm-rev__body'),
      verified:
        node.getAttribute('data-verified-buyer') === 'true' || node.querySelector('.jdgm-rev__buyer-badge') !== null,
      image: picture?.getAttribute('data-src') || picture?.getAttribute('src') || '',
    };
  }

  /**
   * @param {HTMLTemplateElement} skeleton
   * @param {{ author: string, rating: number, date: string, title: string, body: string, verified: boolean, image: string }} review
   */
  #buildCard(skeleton, review) {
    const fragment = /** @type {DocumentFragment} */ (skeleton.content.cloneNode(true));
    const field = (name) => fragment.querySelector(`[data-field="${name}"]`);

    const setText = (name, value) => {
      const element = field(name);
      if (!element) return;
      if (value) element.textContent = value;
      else element.remove();
    };

    setText('initial', review.author.charAt(0).toUpperCase());
    setText('author', review.author);
    setText('date', this.#formatDate(review.date));
    setText('title', review.title);
    setText('body', review.body);

    const verified = field('verified');
    if (verified instanceof HTMLElement) verified.hidden = !review.verified;

    const stars = field('stars');
    if (stars) {
      stars.setAttribute('aria-label', `${review.rating} out of 5 stars`);
      for (const star of stars.querySelectorAll('[data-star]')) {
        star.classList.toggle('opr__star--empty', Number(star.getAttribute('data-star')) > review.rating);
      }
    }

    const media = field('media');
    const image = media?.querySelector('img');
    if (media instanceof HTMLElement && image && review.image.startsWith('https://')) {
      image.src = review.image;
      image.alt = review.title;
      media.hidden = false;
    } else {
      media?.remove();
    }

    return fragment;
  }

  /** @param {string} value */
  #formatDate(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return value;
    // Day-first ("12 Aug 2026") to match the cards rendered by Liquid
    const lang = document.documentElement.lang || 'en';
    return date.toLocaleDateString(lang.startsWith('en') ? 'en-GB' : lang, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  /**
   * Star breakdown: Judge.me's histogram when present (covers every review),
   * otherwise counted from the reviews in the markup.
   * @param {DocumentFragment} source
   * @param {{ rating: number }[]} reviews
   */
  #fillBars(source, reviews) {
    const bars = this.querySelector('[data-opr-bars]');
    if (!(bars instanceof HTMLElement)) return;

    /** @type {Record<number, number>} */
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const histogram = source.querySelectorAll('.jdgm-histogram__row[data-rating]');

    if (histogram.length > 0) {
      for (const row of histogram) {
        const rating = Number(row.getAttribute('data-rating'));
        const frequency = Number(row.getAttribute('data-frequency') ?? row.querySelector('.jdgm-histogram__frequency')?.textContent ?? 0);
        if (rating in counts && Number.isFinite(frequency)) counts[rating] = frequency;
      }
    } else {
      for (const { rating } of reviews) if (rating in counts) counts[rating] += 1;
    }

    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
    if (total === 0) return;

    for (const row of bars.querySelectorAll('[data-opr-bar]')) {
      const count = counts[Number(row.getAttribute('data-opr-bar'))] ?? 0;
      const fill = row.querySelector('.opr__bar-fill');
      const label = row.querySelector('.opr__bar-count');
      if (fill instanceof HTMLElement) fill.style.width = `${Math.round((count / total) * 100)}%`;
      if (label) label.textContent = String(count);
    }
    bars.hidden = false;
  }

  /* ---------- Writing a review ---------- */

  #openDialog() {
    const dialog = this.querySelector('[data-opr-dialog]');
    if (!(dialog instanceof HTMLDialogElement) || dialog.open) return;

    const status = dialog.querySelector('[data-opr-status]');
    if (status) status.textContent = '';
    dialog.showModal();
    dialog.querySelector('input[name="rating"]')?.focus();
    this.#track('review_form_open');
  }

  /**
   * Reports to assets/ossion-analytics.js. Never pass the reviewer's name or email.
   * @param {string} name
   * @param {Record<string, unknown>} [params]
   */
  #track(name, params = {}) {
    const detail = { name, params: { page: window.location.pathname, ...params } };
    this.dispatchEvent(new CustomEvent('ossion:track', { bubbles: true, detail }));
  }

  /** @param {SubmitEvent} event */
  async #submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;

    const status = form.querySelector('[data-opr-status]');
    const submit = form.querySelector('[data-opr-submit]');
    const say = (message, state) => {
      if (!status) return;
      status.textContent = message;
      status.setAttribute('data-state', state);
    };

    const data = new FormData(form);
    const rating = Number(data.get('rating'));
    const name = String(data.get('name') ?? '').trim();
    const email = String(data.get('email') ?? '').trim();
    const body = String(data.get('body') ?? '').trim();
    const emailInput = form.querySelector('input[name="email"]');
    const emailValid = emailInput instanceof HTMLInputElement && emailInput.validity.valid;

    if (!rating || !name || !email || !emailValid || !body) {
      say(form.dataset.msgMissing ?? '', 'error');
      return;
    }

    const params = new URLSearchParams({
      shop_domain: form.dataset.shopDomain ?? '',
      platform: 'shopify',
      id: form.dataset.productId ?? '',
      name,
      email,
      rating: String(rating),
      title: String(data.get('title') ?? '').trim(),
      body,
    });

    if (submit instanceof HTMLButtonElement) submit.disabled = true;
    say(form.dataset.msgSubmitting ?? '', 'pending');

    try {
      const response = await fetch(JUDGEME_REVIEWS_URL, { method: 'POST', body: params, signal: this.#abort?.signal });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        throw new Error(detail?.message ?? `HTTP ${response.status}`);
      }
      this.#track('review_submitted', { rating });
      form.reset();
      say(form.dataset.msgSuccess ?? '', 'success');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      const detail = error instanceof Error && !error.message.startsWith('HTTP') ? ` (${error.message})` : '';
      say(`${form.dataset.msgError ?? ''}${detail}`, 'error');
    } finally {
      if (submit instanceof HTMLButtonElement) submit.disabled = false;
    }
  }
}

if (!customElements.get('ossian-judgeme-reviews')) {
  customElements.define('ossian-judgeme-reviews', OssianJudgemeReviews);
}
