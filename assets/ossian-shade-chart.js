/**
 * "Color shades" popup on the product page (snippets/ossian-shade-chart.liquid).
 * Opens the shade chart in a native <dialog> from its own button or from the
 * "Color shades" button above the buy buttons ([data-shade-chart-trigger]); choosing a shade clicks the matching
 * swatch radio in the variant picker, which updates the variant, then closes the popup.
 */
class OssianShadeChart extends HTMLElement {
  /** @type {AbortController | undefined} */
  #abortController;

  connectedCallback() {
    this.#abortController?.abort();
    this.#abortController = new AbortController();
    const { signal } = this.#abortController;

    this.addEventListener('click', this.#handleClick, { signal });
    // The "Color shades" button above the buy buttons lives in another block of the same section
    this.closest('.shopify-section, dialog')?.addEventListener('click', this.#handleTriggerClick, { signal });
  }

  disconnectedCallback() {
    this.#abortController?.abort();
  }

  get #dialog() {
    const dialog = this.querySelector('[data-shade-chart-dialog]');
    return dialog instanceof HTMLDialogElement ? dialog : null;
  }

  /**
   * @param {Event} event
   */
  #handleTriggerClick = (event) => {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('[data-shade-chart-trigger]')) return;
    this.#open();
  };

  #open() {
    const dialog = this.#dialog;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    dialog.querySelector('.shade-chart__tile--selected')?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * @param {MouseEvent} event
   */
  #handleClick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const dialog = this.#dialog;
    if (!dialog) return;

    if (target.closest('[data-shade-chart-open]')) {
      this.#open();
      return;
    }

    if (target.closest('[data-shade-chart-close]')) {
      dialog.close();
      return;
    }

    // A click on the dialog itself (not its content) is a click on the backdrop
    if (target === dialog) {
      dialog.close();
      return;
    }

    const tile = target.closest('[data-option-value-id]');
    if (tile instanceof HTMLElement) this.#select(tile.dataset.optionValueId, dialog);
  };

  /**
   * @param {string | undefined} optionValueId
   * @param {HTMLDialogElement} dialog
   */
  #select(optionValueId, dialog) {
    if (!optionValueId) return;
    const picker = this.closest('variant-picker');
    const radio = picker?.querySelector(`input[type="radio"][data-option-value-id="${CSS.escape(optionValueId)}"]`);

    dialog.close();
    if (!(radio instanceof HTMLInputElement) || radio.checked) return;
    // A real click so the picker runs its normal change flow
    radio.click();
  }
}

if (!customElements.get('ossian-shade-chart')) {
  customElements.define('ossian-shade-chart', OssianShadeChart);
}
