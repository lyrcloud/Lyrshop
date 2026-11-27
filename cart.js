// Cart and checkout page: items, shipping quotes, order summary and Stripe checkout.
const API_BASE_URL = ["localhost", "127.0.0.1", "0.0.0.0"].includes(window.location.hostname)
  ? "http://127.0.0.1:5000"
  : "";

const cartItems = document.getElementById("cart-items");
const cartCountLabel = document.getElementById("cart-count-label");
const cartSubtotal = document.getElementById("cart-subtotal");
const shippingTotal = document.getElementById("shipping-total");
const taxTotal = document.getElementById("tax-total");
const cartTotal = document.getElementById("cart-total");
const checkoutButton = document.getElementById("checkout-button");
const checkoutStatus = document.getElementById("checkout-status");
let shippingMethodInputs = document.querySelectorAll('input[name="shipping-method"]');
const paymentMethodInputs = document.querySelectorAll('input[name="payment-method"]');
const shippingZipInput = document.getElementById("shipping-zip");
const quoteShippingButton = document.getElementById("quote-shipping-button");
const detectLocationButton = document.getElementById("detect-location-button");
const shippingRatesPanel = document.getElementById("shipping-rates");
const shippingStatus = document.getElementById("shipping-status");
const shippingCountrySelect = document.getElementById("shipping-country");
const shippingZipLabel = document.getElementById("shipping-zip-label");
const taxLabel = document.getElementById("tax-label");
const currencyNote = document.getElementById("currency-note");
const discountRow = document.getElementById("discount-row");
const giftCardRow = document.getElementById("gift-card-row");
const pointsRow = document.getElementById("points-row");
const amountDueRow = document.getElementById("amount-due-row");
const pointsToggle = document.getElementById("points-toggle");
const usePointsInput = document.getElementById("use-points");
const pointsEarn = document.getElementById("points-earn");
const COUNTRY_KEY = "lyrshopShippingCountry";
// A business quote the buyer loaded from their account page ({ id }); its prices apply while the cart matches it.
const QUOTE_KEY = "lyrshopQuote";
const DELIVERY_KEY = "lyrshopDeliveryAddress";
// The delivery address form; country and ZIP come from the shipping quote fields above it.
const deliveryFields = {
  name: document.getElementById("delivery-name"),
  address: document.getElementById("delivery-address1"),
  address2: document.getElementById("delivery-address2"),
  city: document.getElementById("delivery-city"),
  province: document.getElementById("delivery-province"),
  phone: document.getElementById("delivery-phone"),
};
const deliveryProvinceLabel = document.getElementById("delivery-province-label");
// Countries whose addresses need a state or province (the server checks the same list).
const STATE_COUNTRIES = ["US", "CA", "MX", "AU"];
// The quoted rates were for this country; they're cleared when the shopper picks another.
let quotedCountry = "US";
// The ZIP the current carrier rates were quoted for; the server re-quotes the same rates at checkout.
let quotedZip = "";
// Codes the shopper applied; the server checks them on every quote and again at checkout.
const appliedCodes = { coupon: "", gift_card: "" };
let usePoints = false;
// The server's latest price check of this exact cart, shown in place of the browser's estimate.
let serverQuote = null;
// Whether Pay with Lyrpay is switched on (from the server's quote)
let lyrpayLive = false;
let quoteRequest = 0;
let quoteTimer = null;
const PLACEHOLDER_IMAGE_URL = "logo.svg";
const MAX_CART_UNITS = 500;

const DOMESTIC_SHIPPING = {
  usps: {
    label: "USPS",
    carrier: "USPS",
    service: "USPS Ground Advantage",
    cost: 6.25,
    estimate: "3-5 business days",
  },
  ups: {
    label: "UPS",
    carrier: "UPS",
    service: "UPS Ground",
    cost: 9.5,
    estimate: "2-4 business days",
  },
  fedex: {
    label: "FedEx",
    carrier: "FedEx",
    service: "FedEx Home Delivery",
    cost: 10.25,
    estimate: "2-5 business days",
  },
};

let shippingMethods = DOMESTIC_SHIPPING;

const paymentMethods = {
  stripe: {
    label: "Stripe Checkout",
    gateway: "Stripe",
  },
};

function readStoredCart() {
  try {
    const storedCart = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    return Array.isArray(storedCart) ? storedCart : [];
  } catch (error) {
    console.warn("Stored cart is invalid, starting with an empty cart.", error);
    return [];
  }
}

let cart = readStoredCart();
let checkoutInProgress = false;
// Product details by id, for photos and links; the cart itself stores only id, name and price.
let productDetails = new Map();

function saveCart() {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  updateHeaderCounts();
}

function getSelectedRadioValue(inputs, fallback) {
  const selected = Array.from(inputs).find((input) => input.checked);
  return selected ? selected.value : fallback;
}

function shippingCountry() {
  return shippingCountrySelect?.value || "US";
}

function getCheckoutTotals() {
  const subtotal = cart.reduce((sum, item) => sum + item.price, 0);
  const shippingKey = getSelectedRadioValue(shippingMethodInputs, "usps");
  const paymentKey = getSelectedRadioValue(paymentMethodInputs, "stripe");
  const shipping = shippingMethods[shippingKey] || Object.values(shippingMethods)[0];
  const payment = paymentMethods[paymentKey] || paymentMethods.stripe;
  // Tax depends on the delivery state or country (some have none), so only the server's quote shows it.
  const tax = 0;
  // Nothing ships from an empty cart.
  const shippingCost = cart.length ? shipping.cost : 0;
  const total = subtotal + shippingCost + tax;

  return {
    subtotal,
    shipping,
    payment,
    tax,
    total,
  };
}

function getStoredZip() {
  return localStorage.getItem("lyrshopShippingZip") || "";
}

function saveStoredZip(zip) {
  localStorage.setItem("lyrshopShippingZip", zip);
}

function saveStoredLocation(location) {
  localStorage.setItem("lyrshopLocation", JSON.stringify(location));
}

function getBrowserPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation is not supported by this browser."));
      return;
    }

    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      timeout: 10000,
      maximumAge: 300000,
    });
  });
}

function normalizeShippingRate(rate) {
  const amount = Number(rate.amount);
  if (!rate.id || !Number.isFinite(amount)) return null;
  return {
    label: rate.carrier || rate.id.toUpperCase(),
    carrier: rate.carrier || rate.id.toUpperCase(),
    service: rate.service || rate.carrier || rate.id.toUpperCase(),
    cost: amount,
    was: Number(rate.was) > amount ? Number(rate.was) : null,
    offer: rate.offer || "",
    estimate: rate.estimate || "Carrier estimate unavailable",
  };
}

function renderShippingRates(selectedKey = getSelectedRadioValue(shippingMethodInputs, "usps")) {
  if (!shippingRatesPanel) return;

  shippingRatesPanel.innerHTML = Object.entries(shippingMethods).map(([key, rate], index) => `
    <label class="checkout-option">
      <input type="radio" name="shipping-method" value="${escapeHtml(key)}" ${key === selectedKey || (!selectedKey && index === 0) ? "checked" : ""} />
      <span>
        <strong>${escapeHtml(rate.carrier)}</strong>
        <small>${escapeHtml(rate.service)} | ${escapeHtml(rate.estimate)}</small>
        ${rate.offer ? `<small class="shipping-offer">${escapeHtml(rate.offer)}</small>` : ""}
      </span>
      <em>${rate.was ? `<s>${formatPrice(rate.was)}</s> ` : ""}${rate.cost ? formatPrice(rate.cost) : "Free"}</em>
    </label>
  `).join("");

  shippingMethodInputs = document.querySelectorAll('input[name="shipping-method"]');
  shippingMethodInputs.forEach((input) => input.addEventListener("change", renderCart));
}

async function quoteShippingRates() {
  if (!shippingZipInput || !shippingStatus) return;

  const zip = shippingZipInput.value.trim();
  const country = shippingCountry();
  if (!zip && country === "US") {
    shippingStatus.textContent = "Enter a ZIP code to compare USPS, UPS, and FedEx.";
    return;
  }

  if (!cart.length) {
    shippingStatus.textContent = "Add an item before quoting shipping.";
    return;
  }

  quoteShippingButton.disabled = true;
  shippingStatus.textContent = "Getting carrier quotes...";

  try {
    const response = await fetch(`${API_BASE_URL}/shipping/rates`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ destination_zip: zip, destination_country: country, items: cart }),
    });

    const json = await response.json();
    if (!response.ok) throw new Error(json.message || "Shipping quote failed");

    const rates = (json.rates || [])
      .map((rate) => [rate.id, normalizeShippingRate(rate)])
      .filter(([, rate]) => Boolean(rate));

    if (!rates.length) throw new Error("No shipping rates returned");

    const selectedKey = rates[0][0];
    shippingMethods = Object.fromEntries(rates);
    quotedCountry = country;
    quotedZip = zip;
    saveStoredZip(zip);
    renderShippingRates(selectedKey);
    renderCart();
    shippingStatus.textContent = json.live_rates
      ? "Live carrier rates loaded."
      : "Estimated carrier rates loaded. Configure carrier credentials before production.";
  } catch (error) {
    console.warn("Shipping quote failed, using default carrier rates.", error);
    renderShippingRates();
    renderCart();
    shippingStatus.textContent = "Using default carrier estimates until the backend is available.";
  } finally {
    quoteShippingButton.disabled = false;
  }
}

async function detectUserLocation() {
  if (!shippingStatus || !shippingZipInput || !detectLocationButton) return;

  detectLocationButton.disabled = true;
  shippingStatus.textContent = "Requesting location permission...";

  try {
    const position = await getBrowserPosition();
    const location = {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracy_meters: Math.round(position.coords.accuracy || 0),
    };

    saveStoredLocation(location);
    shippingStatus.textContent = "Finding your postal code...";

    const response = await fetch(`${API_BASE_URL}/location/reverse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(location),
    });
    const json = await response.json();

    if (!response.ok) throw new Error(json.message || "Location lookup failed");

    if (json.postal_code) {
      shippingZipInput.value = String(json.postal_code).split("-")[0];
      const place = [json.city, json.state].filter(Boolean).join(", ");
      shippingStatus.textContent = place ? `Location detected: ${place}.` : "Location detected.";
      await quoteShippingRates();
      return;
    }

    shippingStatus.textContent = `Location detected near ${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}. Enter a ZIP code to quote shipping.`;
  } catch (error) {
    console.warn("Location detection failed.", error);
    if (error.code === 1) {
      shippingStatus.textContent = "Location permission was denied. Enter a ZIP code to quote shipping.";
    } else if (error.code === 3) {
      shippingStatus.textContent = "Location lookup timed out. Enter a ZIP code to quote shipping.";
    } else {
      shippingStatus.textContent = error.message || "Location lookup failed. Enter a ZIP code to quote shipping.";
    }
  } finally {
    detectLocationButton.disabled = false;
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// One line per product and chosen options (a tee in M and in L are separate lines).
function lineKey(item) {
  return `${item.id}|${item.variant || ""}`;
}

// The cart keeps one entry per unit; show one row per line with a quantity.
function groupCart() {
  const groups = new Map();
  cart.forEach((item) => {
    const key = lineKey(item);
    const group = groups.get(key) || { ...item, key, quantity: 0 };
    group.quantity += 1;
    groups.set(key, group);
  });
  return [...groups.values()];
}

function setQuantity(key, quantity) {
  const sample = cart.find((item) => lineKey(item) === key);
  if (!sample) return;
  const others = cart.filter((item) => lineKey(item) !== key);
  // Checkout accepts up to MAX_CART_UNITS units in one order.
  const allowed = Math.min(Math.max(0, quantity), MAX_CART_UNITS - others.length);
  cart = [...others, ...Array.from({ length: allowed }, () => ({ ...sample }))];
  saveCart();
  renderCart();
}

function renderCart() {
  const groups = groupCart();
  cartCountLabel.textContent = cart.length ? `${cart.length} item${cart.length === 1 ? "" : "s"}` : "";

  if (!groups.length) {
    cartItems.innerHTML = `
      <div class="cart-empty">
        <img src="logo.svg" alt="" />
        <h2>Your cart is empty</h2>
        <p>Find something you love and it will show up here.</p>
        <a href="index.html#product-list" class="button button-primary">Start shopping</a>
      </div>`;
  } else {
    cartItems.innerHTML = groups.map((item) => {
      const details = productDetails.get(String(item.id)) || {};
      const image = details.image_url || PLACEHOLDER_IMAGE_URL;
      const link = `product.html?id=${encodeURIComponent(item.id)}`;
      return `
        <article class="cart-line" data-line-id="${escapeHtml(item.id)}" data-quantity="${item.quantity}">
          <a href="${escapeHtml(link)}" class="cart-line-image"><img src="${escapeHtml(image)}" alt="" loading="lazy" /></a>
          <div class="cart-line-info">
            <a href="${escapeHtml(link)}" class="cart-line-name">${escapeHtml(item.name)}</a>
            ${item.variant ? `<small class="cart-line-variant">${escapeHtml(item.variant)}</small>` : ""}
            ${details.brand ? `<small>${escapeHtml(details.brand)}</small>` : ""}
            <span class="cart-line-each">${formatPrice(item.price)} each</span>
            <span class="cart-line-business" hidden>Business price</span>
          </div>
          <div class="cart-line-qty" role="group" aria-label="Quantity for ${escapeHtml(item.name)}">
            <button type="button" data-qty="${escapeHtml(item.key)}" data-step="-1" aria-label="Decrease quantity">&minus;</button>
            <span>${item.quantity}</span>
            <button type="button" data-qty="${escapeHtml(item.key)}" data-step="1" aria-label="Increase quantity">+</button>
          </div>
          <strong class="cart-line-total">${formatPrice(item.price * item.quantity)}</strong>
          <button type="button" class="cart-line-remove" data-remove="${escapeHtml(item.key)}">Remove</button>
        </article>`;
    }).join("");
  }

  document.querySelectorAll(".needs-items").forEach((section) => { section.hidden = !cart.length; });
  if (!cart.length) document.getElementById("business-checkout").hidden = true;
  const steps = document.querySelectorAll(".checkout-steps li");
  steps[0].classList.toggle("is-done", cart.length > 0);
  steps[0].classList.toggle("is-current", !cart.length);
  steps[1].classList.toggle("is-current", cart.length > 0);
  checkoutButton.disabled = !cart.length || checkoutInProgress;

  serverQuote = null;
  renderTotals();
  scheduleQuote();
}

// ── Server quote: coupons, gift cards and points ───────────────────────────────
// The browser's totals are only an estimate shown while the server prices the cart; checkout uses the server's.

function shippingRequest() {
  return {
    country: shippingCountry(),
    zip: shippingMethods === DOMESTIC_SHIPPING ? "" : quotedZip,
    // Picks the state's sales tax even before carrier rates are quoted.
    tax_zip: shippingZipInput.value.trim(),
    method: getSelectedRadioValue(shippingMethodInputs, "usps"),
  };
}

function checkoutRequest() {
  return {
    items: cart.map(({ id, name, variant, options }) => ({ id, name, ...(variant ? { variant, options } : {}) })),
    shipping: shippingRequest(),
    coupon_code: appliedCodes.coupon,
    gift_card_code: appliedCodes.gift_card,
    use_points: usePoints,
    ref: readReferral(),
    ...(activeQuoteId() ? { quote_id: activeQuoteId() } : {}),
  };
}

function activeQuoteId() {
  try {
    return JSON.parse(localStorage.getItem(QUOTE_KEY) || "null")?.id || "";
  } catch (error) {
    return "";
  }
}

function dropQuote() {
  try { localStorage.removeItem(QUOTE_KEY); } catch (error) { /* storage blocked */ }
}

// ── Won auctions and accepted offers ─────────────────────────────────────────────
// Emails link to cart.html?deal=<ref>; the cart then holds exactly that item at the agreed price (the server checks it).

function renderDealNote(quote) {
  const note = document.getElementById("deal-note");
  note.hidden = !quote?.deal;
  note.textContent = quote?.deal === "auction" ? "Your winning bid is applied. Pay to complete your purchase."
    : quote?.deal === "offer" ? "Your accepted offer price is applied. Pay to complete your purchase."
      : quote?.deal === "watcher" ? "The seller's offer price is applied. Pay to complete your purchase." : "";
}

async function loadDeal() {
  const params = new URLSearchParams(window.location.search);
  const ref = params.get("deal");
  if (!ref) return;
  if (!getCurrentUser()?.token) {
    try { localStorage.setItem("lyrshopAuthReturnTo", `cart.html?deal=${encodeURIComponent(ref)}`); } catch (error) { /* ignore */ }
    window.location.href = "auth.html";
    return;
  }
  try {
    const { deal } = await authApi(`/market/deals/${encodeURIComponent(ref)}`);
    if (deal.status !== "quoted") {
      setCheckoutState(deal.status === "paid" ? "You've already paid for this item." : "This purchase has expired.");
      return;
    }
    // One cart entry per unit, like the product page adds them.
    const items = deal.lines.flatMap((line) => Array.from({ length: line.quantity }, () => ({
      id: line.id, name: line.name, price: line.price,
      ...(line.variant ? { variant: line.variant, options: Object.fromEntries(line.variant.split(" · ").map((part) => part.split(": "))) } : {}),
    })));
    localStorage.setItem(CART_KEY, JSON.stringify(items));
    localStorage.setItem(QUOTE_KEY, JSON.stringify({ id: deal.ref }));
    cart = readStoredCart();
    renderCart();
    loadProductDetails();
    scheduleQuote();
  } catch (error) {
    setCheckoutState(error.message);
  } finally {
    params.delete("deal");
    history.replaceState(null, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}`);
  }
}

// Approved business accounts: an applied quote, ordering on invoice (net terms) and asking for a quote.
function renderBusinessCheckout(quote) {
  const box = document.getElementById("business-checkout");
  const business = quote?.buyer_type === "business";
  box.hidden = !business || !cart.length;
  if (!business) return;
  const note = document.getElementById("business-quote-note");
  note.hidden = !quote.quote_id && !quote.errors?.quote;
  note.innerHTML = quote.quote_id
    ? `Quote prices applied. <button type="button" class="link-button" id="drop-quote">Use regular prices</button>`
    : escapeHtml(quote.errors?.quote || "");
  const terms = quote.net_terms;
  const invoice = document.getElementById("invoice-button");
  invoice.hidden = !terms;
  invoice.textContent = terms ? `Place order on invoice (net ${terms.days})` : "";
  const invoiceNote = document.getElementById("invoice-note");
  invoiceNote.hidden = !terms;
  invoiceNote.textContent = terms ? `We ship now and email the invoice; pay within ${terms.days} days. Credit limit ${formatPrice(terms.credit_limit)}.` : "";
  document.getElementById("quote-request").hidden = Boolean(quote.quote_id);
}

async function requestQuote() {
  const status = document.getElementById("quote-request-status");
  const user = getCurrentUser();
  if (!user) {
    window.location.href = "auth.html";
    return;
  }
  status.textContent = "Sending…";
  try {
    const response = await fetch(`${API_BASE_URL}/business/quotes`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        items: cart.map(({ id, name, variant }) => ({ id, name, ...(variant ? { variant } : {}) })),
        note: document.getElementById("quote-note").value,
        country: shippingCountry(),
      }),
    });
    const json = await response.json().catch(() => ({}));
    status.textContent = response.ok
      ? "Quote requested. We'll email you, and it will appear under Quotes in your account."
      : json.message || "Couldn't send the quote request.";
  } catch (error) {
    status.textContent = "We couldn't reach Lyrshop. Check your connection and try again.";
  }
}

function authHeaders() {
  const token = getCurrentUser()?.token;
  return { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function scheduleQuote() {
  window.clearTimeout(quoteTimer);
  if (!cart.length) return;
  quoteTimer = window.setTimeout(fetchQuote, 250);
}

async function fetchQuote() {
  const request = ++quoteRequest;
  try {
    const response = await fetch(`${API_BASE_URL}/checkout/quote`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(checkoutRequest()),
    });
    if (!(response.headers.get("Content-Type") || "").includes("application/json")) return;
    const json = await response.json();
    if (request !== quoteRequest) return;
    if (!response.ok) {
      setCheckoutState(json.message || "");
      return;
    }
    serverQuote = json;
    lyrpayLive = Boolean(json.lyrpay);
    renderLyrpay();
    if (json.errors?.quote) dropQuote();
    renderBusinessCheckout(json);
    renderDealNote(json);
    renderCodeStatus("coupon", json.errors?.coupon, json.coupon && `${json.coupon.code} applied${json.coupon.description ? `: ${json.coupon.description}` : ""}.`);
    renderCodeStatus("gift_card", json.errors?.gift_card,
      json.gift_card && `Gift card ${json.gift_card.code} applied. ${formatPrice(json.gift_card.remaining_after)} will be left on it.`);
    renderTotals();
  } catch (error) {
    console.warn("Checkout quote unavailable; showing the browser's estimate.", error);
  }
}

function codeForm(kind) {
  return document.querySelector(`.code-form[data-code-kind="${kind}"]`);
}

function renderCodeStatus(kind, error, appliedText) {
  const form = codeForm(kind);
  const status = form.querySelector(".code-status");
  const input = form.querySelector("input");
  const button = form.querySelector("button");
  if (error) appliedCodes[kind] = "";
  const applied = Boolean(appliedCodes[kind] && appliedText);
  input.disabled = applied;
  button.textContent = applied ? "Remove" : "Apply";
  status.classList.toggle("is-error", Boolean(error));
  status.textContent = error || (applied ? appliedText : "");
}

function renderTotals() {
  const estimate = getCheckoutTotals();
  const quote = serverQuote;
  const money = quote
    ? { subtotal: quote.subtotal, discount: quote.discount_total, shipping: quote.shipping_total, tax: quote.tax_total,
        total: quote.total, giftCard: quote.gift_card_applied, points: quote.points_value, due: quote.amount_due }
    : { subtotal: estimate.subtotal, discount: 0, shipping: cart.length ? estimate.shipping.cost : 0, tax: estimate.tax,
        total: estimate.total, giftCard: 0, points: 0, due: estimate.total };
  cartSubtotal.textContent = formatPrice(money.subtotal);
  shippingTotal.textContent = formatPrice(money.shipping);
  // Abroad, VAT/GST is an estimate the carrier collects on delivery; it isn't part of the total.
  const onDelivery = quote?.tax_info?.due_on_delivery;
  taxTotal.textContent = formatPrice(onDelivery ?? money.tax);
  cartTotal.textContent = formatPrice(money.total);
  discountRow.hidden = !(money.discount > 0);
  document.getElementById("discount-label").textContent = quote?.coupon ? `Coupon ${quote.coupon.code}` : "Coupon";
  document.getElementById("discount-total").textContent = `−${formatPrice(money.discount)}`;
  giftCardRow.hidden = !(money.giftCard > 0);
  document.getElementById("gift-card-total").textContent = `−${formatPrice(money.giftCard)}`;
  pointsRow.hidden = !(money.points > 0);
  document.getElementById("points-label").textContent = quote ? `${quote.points_redeemed.toLocaleString()} points` : "Points";
  document.getElementById("points-total").textContent = `−${formatPrice(money.points)}`;
  amountDueRow.hidden = money.due === money.total;
  document.getElementById("amount-due").textContent = formatPrice(money.due);
  checkoutButton.textContent = checkoutInProgress ? checkoutButton.textContent
    : quote && cart.length && money.due === 0 ? "Place order" : cardLabel();

  const signedIn = Boolean(getCurrentUser());
  const available = quote?.points_available || 0;
  pointsToggle.hidden = !signedIn || available <= 0;
  usePointsInput.checked = usePoints;
  document.getElementById("points-toggle-text").textContent =
    `Use my ${available.toLocaleString()} points (worth ${formatPrice(quote?.points_available_value || 0)})`;
  pointsEarn.hidden = !quote || !quote.points_earned;
  pointsEarn.textContent = quote
    ? (signedIn ? `You'll earn ${quote.points_earned.toLocaleString()} points with this order.`
      : `Sign in to earn ${quote.points_earned.toLocaleString()} points with this order.`)
    : "";
  renderCurrencyNote({ total: money.due });
  renderBusinessPricing(quote);
}

// Approved business accounts get wholesale tier prices from the server's quote; show them on each line.
function renderBusinessPricing(quote) {
  const prices = new Map((quote?.items || []).map((item) => [String(item.id), item.price]));
  cartItems.querySelectorAll(".cart-line[data-line-id]").forEach((line) => {
    const sample = cart.find((item) => String(item.id) === line.dataset.lineId);
    const price = prices.get(line.dataset.lineId) ?? sample?.price ?? 0;
    const business = Boolean(quote) && quote.buyer_type === "business" && sample && price < sample.price;
    line.querySelector(".cart-line-each").textContent = `${formatPrice(price)} each`;
    line.querySelector(".cart-line-total").textContent = formatPrice(price * Number(line.dataset.quantity));
    line.querySelector(".cart-line-business").hidden = !business;
  });
  const savings = document.getElementById("business-savings");
  savings.hidden = !(quote?.wholesale_savings > 0);
  savings.textContent = quote?.wholesale_savings > 0 ? `Business pricing saved you ${formatPrice(quote.wholesale_savings)}.` : "";
}

function renderCurrencyNote(totals) {
  // Tax-free places (no sales tax or VAT, or a tax-exempt business) get no tax line at all, just a short note.
  const tax = serverQuote?.tax_info;
  document.getElementById("tax-row").hidden = !tax || tax.tax_free;
  if (tax) {
    const place = tax.place || (tax.country && LyrLocale.countryName(tax.country));
    taxLabel.textContent = tax.tax_name
      ? `Estimated ${tax.tax_name} (${place}, ${Number((tax.rate * 100).toFixed(3))}%), due on delivery`
      : tax.label;
  }
  const notes = [];
  if (LyrLocale.isLocalCurrency()) {
    notes.push(`Prices are shown in ${LyrLocale.currency()} at today's rate. Stripe charges in ${LyrLocale.currency()} where it supports it; otherwise you pay ${LyrLocale.formatUsd(totals.total)} USD.`);
  }
  if (tax?.note) notes.push(tax.note);
  currencyNote.textContent = notes.join(" ");
  currencyNote.hidden = !notes.length || !cart.length;
}

function setCheckoutState(message, inProgress = false) {
  checkoutInProgress = inProgress;
  if (checkoutStatus) checkoutStatus.textContent = message || "";
  if (checkoutButton) {
    checkoutButton.disabled = inProgress || !cart.length;
    checkoutButton.textContent = inProgress ? "Starting checkout..." : cardLabel();
  }
}

async function loadProductDetails() {
  const ids = [...new Set(cart.map((item) => String(item.id)))];
  if (!ids.length) return;
  try {
    // Regional prices follow the ship-to country, the same way checkout prices them. Only the cart's listings.
    const response = await fetch(shopperProductsUrl(API_BASE_URL, shippingCountry(), `ids=${ids.map(encodeURIComponent).join(",")}`));
    if (!response.ok) return;
    const json = await response.json();
    productDetails = new Map((json.products || []).map((product) => [String(product.id), product]));
    // Cart prices follow the listing, so a sales-calendar discount reaches items already in the cart and ends with it.
    let repriced = false;
    cart.forEach((item) => {
      const product = productDetails.get(String(item.id));
      const { price } = product ? listingPrices(product) : {};
      if (price > 0 && price !== item.price) {
        item.price = price;
        repriced = true;
      }
    });
    if (repriced) saveCart();
    renderCart();
  } catch (error) {
    console.warn("Product details unavailable; showing the cart without photos.", error);
  }
}

// ── Delivery address ──────────────────────────────────────────────────────────

function deliveryAddress() {
  const address = Object.fromEntries(Object.entries(deliveryFields).map(([key, input]) => [key, input.value.trim()]));
  return { ...address, zip: shippingZipInput.value.trim(), country_code: shippingCountry() };
}

function saveDeliveryDraft() {
  const { zip, country_code, ...draft } = deliveryAddress();
  try { localStorage.setItem(DELIVERY_KEY, JSON.stringify(draft)); } catch { /* storage blocked */ }
}

function loadDeliveryDraft() {
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem(DELIVERY_KEY) || "{}") || {}; } catch { /* storage blocked */ }
  const user = getCurrentUser() || {};
  draft = { name: user.name || "", phone: user.phone || "", ...Object.fromEntries(Object.entries(draft).filter(([, v]) => v)) };
  Object.entries(deliveryFields).forEach(([key, input]) => { if (!input.value) input.value = String(draft[key] || ""); });
}

// The first missing field (focused, with a message), or "" when the address can go to checkout.
function deliveryProblem() {
  const address = deliveryAddress();
  const needsState = STATE_COUNTRIES.includes(address.country_code);
  const checks = [
    [deliveryFields.name, address.name, "your full name"],
    [deliveryFields.address, address.address, "your street address"],
    [deliveryFields.city, address.city, "your city"],
    [deliveryFields.province, !needsState || address.province, address.country_code === "US" ? "your state" : "your state or province"],
    [shippingZipInput, address.country_code !== "US" || address.zip, "your ZIP code"],
    [deliveryFields.phone, address.phone.replace(/\D/g, "").length >= 7, "a phone number the courier can reach"],
  ];
  const missing = checks.find(([, ok]) => !ok);
  if (!missing) return "";
  missing[0].focus();
  return `Add ${missing[2]} to the delivery address.`;
}

function syncDeliveryFields() {
  const country = shippingCountry();
  deliveryProvinceLabel.textContent = country === "US" ? "State" : STATE_COUNTRIES.includes(country) ? "State / province" : "Region (optional)";
  deliveryFields.province.placeholder = country === "US" ? "NY" : "";
  deliveryFields.province.required = STATE_COUNTRIES.includes(country);
}

Object.values(deliveryFields).forEach((input) => input.addEventListener("input", saveDeliveryDraft));

async function checkout({ byInvoice = false, lyrpay = false } = {}) {
  if (!cart.length || checkoutInProgress) return;
  const user = getCurrentUser();

  if (!user) {
    localStorage.setItem("lyrshopAuthReturnTo", "cart.html");
    window.location.href = "auth.html";
    return;
  }

  const problem = deliveryProblem();
  if (problem) {
    setCheckoutState(problem);
    return;
  }

  setCheckoutState("Starting checkout...", true);
  let result;
  try {
    // The server prices the cart, applies codes and points, saves the order and opens Stripe for what's left.
    const response = await fetch(`${API_BASE_URL}/checkout/session`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        ...checkoutRequest(),
        ...(byInvoice ? { pay_by_invoice: true } : {}),
        ...(lyrpay ? { payment_method: "lyrpay" } : {}),
        delivery_address: deliveryAddress(),
        display_currency: LyrLocale.currency(),
        success_url: `${window.location.origin}/dashboard.html`,
        cancel_url: `${window.location.origin}/cart.html`,
      }),
    });
    result = await response.json().catch(() => ({}));
    if (!response.ok) {
      setCheckoutState(response.status === 401 ? "Please sign in again to check out." : (result.message || "Checkout failed. Please try again."));
      scheduleQuote();
      return;
    }
  } catch (error) {
    console.warn("Checkout failed.", error);
    setCheckoutState("We couldn't reach checkout. Check your connection and try again.");
    return;
  }

  saveOrderForCurrentUser(result.order);
  dropQuote();
  cart = [];
  appliedCodes.coupon = "";
  appliedCodes.gift_card = "";
  usePoints = false;
  saveCart();
  renderCart();
  if (result.invoiced) {
    setCheckoutState("Order placed on invoice. Taking you to your invoice...", true);
    setTimeout(() => { window.location.href = `invoice.html?id=${encodeURIComponent(result.order.id)}`; }, 1200);
    return;
  }
  if (result.paid) {
    setCheckoutState("Order placed and paid with your gift card and points. Taking you to your orders...", true);
    setTimeout(() => { window.location.href = "dashboard.html"; }, 1500);
    return;
  }
  if (result.lyrpay && result.checkout_url) {
    setCheckoutState("Taking you to Lyrpay to pay from your balance...", true);
    window.location.href = result.checkout_url;
    return;
  }
  if (result.stripe_configured && result.checkout_url) {
    setCheckoutState("Redirecting to Stripe...", true);
    window.location.href = result.checkout_url;
    return;
  }
  setCheckoutState("Order placed! Stripe payments are not configured — redirecting to your orders...");
  setTimeout(() => { window.location.href = "dashboard.html"; }, 2000);
}

function renderCheckoutAccount() {
  const user = getCurrentUser();
  const link = document.getElementById("account-link");
  link.textContent = user ? `Hi, ${String(user.name || "there").split(" ")[0]}` : "Sign in";
  link.href = user ? "dashboard.html" : "auth.html";
}

cartItems.addEventListener("click", (event) => {
  const step = event.target.closest("[data-qty]");
  if (step) {
    const current = cart.filter((item) => lineKey(item) === step.dataset.qty).length;
    setQuantity(step.dataset.qty, current + Number(step.dataset.step));
    return;
  }
  const remove = event.target.closest("[data-remove]");
  if (remove) setQuantity(remove.dataset.remove, 0);
});

// Another tab changed the cart (e.g. added an item); show it here too.
window.addEventListener("storage", (event) => {
  if (event.key !== CART_KEY) return;
  cart = readStoredCart();
  renderCart();
});

checkoutButton.addEventListener("click", () => checkout());
document.getElementById("invoice-button").addEventListener("click", () => checkout({ byInvoice: true }));
document.getElementById("quote-request-button").addEventListener("click", requestQuote);
document.getElementById("business-quote-note").addEventListener("click", (event) => {
  if (event.target.id !== "drop-quote") return;
  dropQuote();
  scheduleQuote();
});
quoteShippingButton.addEventListener("click", quoteShippingRates);
detectLocationButton.addEventListener("click", detectUserLocation);
paymentMethodInputs.forEach((input) => input.addEventListener("change", renderCart));

function initShippingCountry() {
  shippingCountrySelect.innerHTML = LyrLocale.countryOptions()
    .map(({ code, name }) => `<option value="${code}">${escapeHtml(name)}</option>`)
    .join("");
  let saved = null;
  try { saved = localStorage.getItem(COUNTRY_KEY); } catch { /* storage blocked */ }
  shippingCountrySelect.value = saved || LyrLocale.country() || "US";
  if (!shippingCountrySelect.value) shippingCountrySelect.value = "US";
  syncCountryFields();
}

// US addresses use a ZIP code; elsewhere the postal code is optional for an estimate.
function syncCountryFields() {
  const isUs = shippingCountry() === "US";
  shippingZipLabel.textContent = isUs ? "Delivery ZIP code" : "Postal code (optional)";
  shippingZipInput.placeholder = isUs ? "10001" : "";
  shippingZipInput.inputMode = isUs ? "numeric" : "text";
  detectLocationButton.hidden = !isUs;
  syncDeliveryFields();
}

// A new ZIP can change the state's sales tax, or make the order tax-free.
shippingZipInput.addEventListener("input", scheduleQuote);

shippingCountrySelect.addEventListener("change", () => {
  try { localStorage.setItem(COUNTRY_KEY, shippingCountry()); } catch { /* storage blocked */ }
  syncCountryFields();
  if (shippingCountry() !== quotedCountry) {
    quotedCountry = shippingCountry();
    quotedZip = "";
    loadProductDetails();
    if (shippingCountry() === "US") {
      shippingMethods = DOMESTIC_SHIPPING;
      renderShippingRates();
      shippingStatus.textContent = "Enter a ZIP code to compare USPS, UPS, and FedEx.";
    } else {
      shippingRatesPanel.innerHTML = "";
      quoteShippingRates();
    }
  }
  renderCart();
});

// Prices re-render when the visitor's currency is detected or changed.
// Pay with Lyrpay: once the server says Lyrpay is on (the quote's "lyrpay"), everyone can pay from their Lyrpay
// balance on lyrpay.com. Until then, shoppers whose currency Stripe can't take can join its early access.
const STRIPE_CURRENCIES = new Set(("USD AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL "
  + "BSD BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CVE CZK DJF DKK DOP DZD EGP ETB EUR FJD FKP GBP GEL GIP GMD GNF GTQ GYD "
  + "HKD HNL HTG HUF IDR ILS INR ISK JMD JOD JPY KES KGS KHR KMF KRW KWD KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK "
  + "MNT MOP MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD "
  + "SCR SEK SGD SHP SLE SOS SRD STD SZL THB TJS TND TOP TRY TTD TWD TZS UAH UGX UYU UZS VND VUV WST XAF XCD XOF XPF YER "
  + "ZAR ZMW").split(" "));
const lyrpayBox = document.getElementById("lyrpay-checkout");
const lyrpayEmail = document.getElementById("lyrpay-email");
const lyrpayStatus = document.getElementById("lyrpay-status");

// Lyrpay is the Lyr apps' default way to pay: while it's on, its button leads and the card checkout is the alternative
function cardLabel() {
  return lyrpayLive ? "Or pay by card" : "Checkout with Stripe";
}

function renderLyrpay() {
  const currency = LyrLocale.currency();
  const lyrpayButton = document.getElementById("lyrpay-button");
  lyrpayButton.classList.toggle("button-primary", lyrpayLive);
  lyrpayButton.classList.toggle("google-button", !lyrpayLive);
  checkoutButton.classList.toggle("button-primary", !lyrpayLive);
  checkoutButton.classList.toggle("button-secondary", lyrpayLive);
  if (!checkoutInProgress && checkoutButton.textContent !== "Place order") checkoutButton.textContent = cardLabel();
  if (lyrpayLive) {
    lyrpayBox.hidden = !cart.length;
    document.getElementById("lyrpay-note").textContent =
      "Pay from your Lyrpay balance: approve it in one tap on lyrpay.com, with no card fees. Your Lyr account works there, and refunds go straight back to your balance.";
    lyrpayEmail.hidden = true;
    return;
  }
  lyrpayBox.hidden = STRIPE_CURRENCIES.has(currency);
  if (lyrpayBox.hidden) return;
  document.getElementById("lyrpay-note").textContent =
    `Stripe can't take payments in ${currency} yet. Lyrpay, our own payment service, will. Join in one click and we'll tell you when it's ready.`;
  lyrpayEmail.hidden = Boolean(getCurrentUser());
}

document.getElementById("lyrpay-button").addEventListener("click", async (event) => {
  if (lyrpayLive) {
    checkout({ lyrpay: true });
    return;
  }
  const button = event.currentTarget;
  if (!getCurrentUser() && !lyrpayEmail.value.trim()) {
    lyrpayStatus.textContent = "Enter your email to join Lyrpay.";
    lyrpayEmail.focus();
    return;
  }
  button.disabled = true;
  try {
    const { message } = await postAuthApi("/auth/lyrpay", {
      currency: LyrLocale.currency(), country: shippingCountrySelect.value, email: lyrpayEmail.value.trim(),
    });
    lyrpayStatus.textContent = message;
  } catch (error) {
    lyrpayStatus.textContent = error.message;
    button.disabled = false;
  }
});

renderLyrpay();

LyrLocale.onChange(() => {
  renderLyrpay();
  renderShippingRates();
  renderCart();
});

document.querySelectorAll(".code-form").forEach((form) => form.addEventListener("submit", (event) => {
  event.preventDefault();
  const kind = form.dataset.codeKind;
  const input = form.querySelector("input");
  if (appliedCodes[kind]) {
    appliedCodes[kind] = "";
    input.value = "";
    renderCodeStatus(kind, "", "");
  } else {
    appliedCodes[kind] = input.value.trim().toUpperCase();
    if (!appliedCodes[kind]) return;
    form.querySelector(".code-status").textContent = "Checking...";
  }
  serverQuote = null;
  renderTotals();
  fetchQuote();
}));

usePointsInput.addEventListener("change", () => {
  usePoints = usePointsInput.checked;
  fetchQuote();
});

initShippingCountry();
shippingZipInput.value = getStoredZip();
renderCheckoutAccount();
loadDeliveryDraft();
renderShippingRates();
renderCart();
loadProductDetails();
if (shippingCountry() !== "US" && cart.length) quoteShippingRates();
loadDeal();

// The 11.11 coupon note shows while SINGLES11 is valid (through November 12, 2026).
if (new Date() < new Date("2026-11-13T00:00:00Z")) document.getElementById("singles-day-note")?.removeAttribute("hidden");
