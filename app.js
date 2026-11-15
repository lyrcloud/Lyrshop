const API_BASE_URL = ["localhost", "127.0.0.1", "0.0.0.0"].includes(window.location.hostname)
  ? "http://127.0.0.1:5000"
  : "";
// The whole catalog comes back in one reply (about 300 listings); a cold API start can take several seconds.
const PRODUCT_REQUEST_TIMEOUT_MS = 12000;

const productList = document.getElementById("product-list");
const searchForm = document.getElementById("search-form");
const categoryMenuButton = document.getElementById("category-menu-button");
const categoryMenuPanel = document.getElementById("category-menu-panel");
let navItems = document.querySelectorAll(".nav-item");
let categoryShortcuts = document.querySelectorAll(".category-shortcut");
const accountLink = document.getElementById("account-link");
const STOREFRONT_CATEGORIES_KEY = "lyrshopCategories";
const defaultStorefrontCategories = LYRSHOP_DEFAULT_CATEGORIES;

const PLACEHOLDER_IMAGE_URL = "logo.svg";

function readStoredCart() {
  try {
    const storedCart = JSON.parse(localStorage.getItem("shopCart") || "[]");
    return Array.isArray(storedCart) ? storedCart : [];
  } catch (error) {
    console.warn("Stored cart is invalid, starting with an empty cart.", error);
    return [];
  }
}

let cart = readStoredCart();
let allProducts = [];
const pageParams = new URLSearchParams(window.location.search);
let activeCategory = pageParams.get("category") || "All";
let activeSubcategory = pageParams.get("subcategory") || "";
let searchQuery = pageParams.get("search") || "";
// "deals" lists Seasonal Sales & Events; "brands" lists All Brands. Empty is the normal category listing.
let activeView = pageParams.get("view") || "";
let activeBrand = pageParams.get("brand") || "";
let activeEvent = pageParams.get("event") || "";
const DEFAULT_SORT = "nearby";
let activeSort = pageParams.get("sort") || DEFAULT_SORT;
// The last search's outcome (corrections, close matches, price words) for the results heading.
let searchOutcome = null;
// "country" or "region" keeps only items listed near the shopper; empty shows everywhere.
let activeNear = pageParams.get("near") || "";
// eBay-style filters: condition group (new, open_box, refurbished, used, for_parts) and buying format.
let activeCondition = pageParams.get("condition") || "";
let activeFormat = pageParams.get("format") || "";
let productsLoaded = false;
let searchBox = null;

// Products uploaded before upload times were recorded have no created_at and sort after newer ones.
const byNewest = (a, b) => b.created_at - a.created_at;
// Trending products picked for the shopper's country rank with items from that country, even when they ship from abroad.
const localRank = (product) => Math.max(product.nearby, product.market_pick ? 3 : 0);
// Best for the shopper's location: how near it is, how much shoppers there favour it (their sports, festivals, food,
// climate and plugs: cricket in India and Australia, American football and basketball in North America, soccer in
// Europe and Latin America, the same idea in every category) and how well its price suits their country.
// A taste that isn't followed there (cricket in the US, NFL in India) is left out of browsing altogether (see
// shownWhileBrowsing); searching for it, or opening its own subcategory, still finds it, ranked by the same score.
const localScore = (product) =>
  localRank(product) + product.local_fit * (product.local_fit < 0 ? 6 : 2) + product.price_fit;

// Listings for a sport, festival or plug that isn't followed where the shopper is (local_fit -0.4) only appear when
// they ask for them: a search, their own subcategory or the watchlist.
// Out-of-season goods score a little less (-0.3, sandals in a northern winter) and stay, only lower down.
const shownWhileBrowsing = (product) => product.local_fit > -0.35;

const SORTS = {
  // While searching: how well each listing matches the words, then the shopper's place (see getFilteredProducts).
  relevance: { label: "Best match", compare: null },
  // Like a local marketplace: nearest first, then the prices that suit the shopper's country, then newest.
  nearby: { label: "Best for your location", compare: (a, b) => localScore(b) - localScore(a) || byNewest(a, b) },
  latest: { label: "Latest uploads", compare: byNewest },
  trending: { label: "Trending", compare: (a, b) => b.trending - a.trending || b.market_pick - a.market_pick || byNewest(a, b) },
  featured: { label: "Featured", compare: null },
  "price-asc": { label: "Price: low to high", compare: (a, b) => a.price - b.price },
  "price-desc": { label: "Price: high to low", compare: (a, b) => b.price - a.price },
  discount: { label: "Biggest discount", compare: (a, b) => getDiscountPercent(b.original_price, b.price) - getDiscountPercent(a.original_price, a.price) },
  name: { label: "Name: A to Z", compare: (a, b) => a.name.localeCompare(b.name) },
  ending: { label: "Auctions: ending soonest", compare: (a, b) => auctionEnd(a) - auctionEnd(b) || byNewest(a, b) },
};

function saveCart() {
  localStorage.setItem("shopCart", JSON.stringify(cart));
  updateHeaderCounts();
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function readStorefrontCategories() {
  if (!localStorage.getItem(STOREFRONT_CATEGORIES_KEY)) return defaultStorefrontCategories;
  try {
    const categories = JSON.parse(localStorage.getItem(STOREFRONT_CATEGORIES_KEY) || "[]");
    return Array.isArray(categories) ? normalizeCategories(categories) : defaultStorefrontCategories;
  } catch (error) {
    console.warn("Stored categories are invalid, using defaults.", error);
    return defaultStorefrontCategories;
  }
}

function normalizeCategories(categories) {
  return categories.map((category) => {
    const fallback = defaultStorefrontCategories.find((item) => item.name === category.name) || {};
    return {
      ...category,
      label: category.label || category.name,
      image_url: category.image_url || fallback.image_url || "",
      subcategories: Array.isArray(category.subcategories)
        ? category.subcategories.filter(Boolean)
        : (fallback.subcategories || []),
    };
  });
}

function updateNavActive() {
  navItems.forEach((item) => {
    item.classList.toggle("active", activeView
      ? item.dataset.view === activeView
      : !item.dataset.view && item.dataset.category === activeCategory);
  });
}

function setActiveCategory(categoryName, subcategory = "") {
  activeCategory = categoryName || "All";
  activeSubcategory = subcategory;
  activeView = "";
  activeBrand = "";
  activeEvent = "";
  searchBox?.setCategory(activeCategory === "All" ? "" : activeCategory);
  updateNavActive();
  refreshListing();
}

function setActiveView(view) {
  activeView = view;
  activeCategory = "All";
  activeSubcategory = "";
  activeBrand = "";
  activeEvent = "";
  updateNavActive();
  refreshListing();
}

// Mega menus show the first few subcategories per group; "See all" opens the whole category.
const CATEGORY_MENU_SUBCATEGORY_LIMIT = 6;

function renderCategoryMenu(categories) {
  if (!categoryMenuPanel) return;

  categoryMenuPanel.innerHTML = `
    <div class="category-menu-grid">
      ${categories.map((category) => `
        <section class="category-menu-group">
          <button type="button" class="category-menu-heading" data-menu-category="${escapeHtml(category.name)}">${escapeHtml(category.label)}</button>
          <div>
            ${(category.subcategories || []).slice(0, CATEGORY_MENU_SUBCATEGORY_LIMIT).map((subcategory) => `
              <button type="button" class="category-menu-link" data-menu-category="${escapeHtml(category.name)}" data-menu-subcategory="${escapeHtml(subcategory)}">${escapeHtml(subcategory)}</button>
            `).join("")}
            ${(category.subcategories || []).length > CATEGORY_MENU_SUBCATEGORY_LIMIT ? `
              <button type="button" class="category-menu-link category-menu-more" data-menu-category="${escapeHtml(category.name)}">See all ${escapeHtml(category.label)}</button>
            ` : ""}
          </div>
        </section>
      `).join("")}
    </div>
  `;
}

function renderStorefrontCategories() {
  const categories = readStorefrontCategories();
  const showcase = document.querySelector(".category-showcase");

  if (showcase) {
    showcase.innerHTML = categories.filter((category) => category.featured !== false).map((category) => `
      <a href="#product-list" class="category-shortcut" data-shortcut-category="${escapeHtml(category.name)}">
        <span class="shortcut-image">${shortcutPicture(category)}</span>
        <strong>${escapeHtml(category.label)}</strong>
      </a>
    `).join("");
    categoryShortcuts = document.querySelectorAll(".category-shortcut");
  }


  renderCategoryMenu(categories);
}

// Categories without a stock photo show one of their own listings, or their icon until the catalog has one.
function categoryPhoto(name) {
  const product = allProducts.find((p) => p.category === name && shownWhileBrowsing(p) && p.image_url && p.image_url !== PLACEHOLDER_IMAGE_URL);
  return product ? product.image_url : "";
}

function shortcutPicture(category) {
  const photo = category.image_url || categoryPhoto(category.name);
  if (photo) return `<img src="${escapeHtml(photo)}" alt="" />`;
  const icon = category.icon || defaultStorefrontCategories.find((item) => item.name === category.name)?.icon || category.label.slice(0, 1);
  return `<span class="shortcut-icon" data-photo-for="${escapeHtml(category.name)}" aria-hidden="true">${escapeHtml(icon)}</span>`;
}

function fillCategoryPhotos() {
  document.querySelectorAll(".shortcut-icon[data-photo-for]").forEach((icon) => {
    const photo = categoryPhoto(icon.dataset.photoFor);
    if (photo) icon.outerHTML = `<img src="${escapeHtml(photo)}" alt="" />`;
  });
}

function getFilteredProducts() {
  let filtered = allProducts;

  if (activeCategory !== "All") {
    filtered = filtered.filter((p) => p.category === activeCategory);
  }

  if (activeSubcategory) {
    filtered = filtered.filter((p) => !p.subcategory || p.subcategory === activeSubcategory);
  }

  if (activeView === "watchlist") {
    filtered = filtered.filter((p) => isWatched(p.id));
  }

  if (activeView === "deals") {
    filtered = filtered.filter(isOnSale);
    if (activeEvent) filtered = filtered.filter((p) => (p.sale_event || "") === activeEvent);
  }

  if (activeBrand) {
    filtered = filtered.filter((p) => (p.brand || "").toLowerCase() === activeBrand.toLowerCase());
  }

  if (activeNear) {
    const minimum = activeNear === "country" ? 3 : 2;
    filtered = filtered.filter((p) => p.nearby >= minimum);
  }

  if (activeCondition) {
    filtered = filtered.filter((p) => conditionGroup(p) === activeCondition);
  }

  if (activeFormat) {
    filtered = filtered.filter((p) => activeFormat === "auction" ? auctionLive(p)
      : activeFormat === "offers" ? Boolean(p.best_offer?.enabled) : !isAuctionListing(p));
  }

  if (!searchQuery.trim() && !activeSubcategory && activeView !== "watchlist") {
    filtered = filtered.filter(shownWhileBrowsing);
  }

  searchOutcome = null;
  if (searchQuery.trim()) {
    const found = searchProducts(filtered, searchQuery, { all: allProducts });
    const scores = new Map(found.results.map((r) => [r.product.id, r.score]));
    // What the stores found for this very search counts as a match even when its card text doesn't say the words.
    const query = searchQuery.trim().toLowerCase();
    filtered.forEach((p) => { if (p.sourced_for === query && !scores.has(p.id)) scores.set(p.id, 1); });
    filtered = filtered.filter((p) => scores.has(p.id));
    searchOutcome = { ...found, scores };
    // "Best match" (and the default sort while searching) ranks by how well each listing matches, then by the
    // shopper's place; the other sorts keep their own order.
    if (activeSort === "relevance" || activeSort === DEFAULT_SORT) {
      return [...filtered].sort((a, b) => scores.get(b.id) - scores.get(a.id) || localScore(b) - localScore(a)
        || b.trending - a.trending || byNewest(a, b));
    }
  }

  const sort = SORTS[activeSort === "relevance" ? DEFAULT_SORT : activeSort] || SORTS[DEFAULT_SORT];
  return sort.compare ? [...filtered].sort(sort.compare) : filtered;
}

// Live auctions first, soonest ending; everything else after.
function auctionEnd(product) {
  return auctionLive(product) ? Number(product.auction.ends_at) : Number.MAX_SAFE_INTEGER;
}

const CONDITION_FILTER_LABELS = { new: "New", open_box: "Open box", refurbished: "Refurbished", used: "Used", for_parts: "For parts" };
const FORMAT_FILTER_LABELS = { auction: "Auction", fixed: "Buy It Now", offers: "Accepts offers" };

function isOnSale(product) {
  return product.original_price > product.price;
}

function countBy(products, key) {
  const counts = new Map();
  products.forEach((product) => {
    const value = (product[key] || "").trim();
    if (value) counts.set(value, (counts.get(value) || 0) + 1);
  });
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function renderChips(entries, selected, allLabel, dataKey, emptyText) {
  if (!entries.length) return `<p class="listing-empty">${emptyText}</p>`;
  return `
    <button type="button" class="filter-chip ${selected ? "" : "active"}" data-${dataKey}="">${allLabel}</button>
    ${entries.map(([value]) => `
      <button type="button" class="filter-chip ${value === selected ? "active" : ""}" data-${dataKey}="${escapeHtml(value)}">
        ${escapeHtml(value)}
      </button>
    `).join("")}
  `;
}

// Sets the listing heading and, for the deals/brands views, the event or brand chips above the grid.
function renderListingControls() {
  const heading = document.getElementById("listing-title");
  const subheading = document.getElementById("listing-subtitle");
  const filters = document.getElementById("listing-filters");
  if (!heading || !filters) return;

  if (activeView === "watchlist") {
    heading.textContent = "Your Watchlist";
    subheading.textContent = "Items you saved with the heart button";
    filters.innerHTML = "";
  } else if (activeView === "deals") {
    heading.textContent = "Seasonal Sales & Events";
    subheading.textContent = "Marked-down items from current sales and events";
    filters.innerHTML = renderChips(countBy(allProducts.filter(isOnSale), "sale_event"), activeEvent,
      "All deals", "event", "Sale events will appear here as sellers add them.");
  } else if (activeView === "brands") {
    heading.textContent = activeBrand ? activeBrand : "All Brands";
    subheading.textContent = activeBrand ? `Everything from ${activeBrand}` : "Shop by brand, A to Z";
    filters.innerHTML = renderChips(countBy(allProducts, "brand"), activeBrand,
      "All brands", "brand", "Brands will appear here as sellers add them.");
  } else if (searchQuery) {
    heading.textContent = `Results for "${searchQuery}"`;
    const outcome = searchOutcome || {};
    const parsed = outcome.parsed || {};
    // Price words are in the shopper's currency; formatPrice takes USD.
    const shown = (amount) => formatPrice(amount / (LyrLocale.toLocal ? LyrLocale.toLocal(1) : 1));
    const price = parsed.min != null && parsed.max != null ? `priced ${shown(parsed.min)}–${shown(parsed.max)}`
      : parsed.max != null ? `up to ${shown(parsed.max)}` : parsed.min != null ? `from ${shown(parsed.min)}` : "";
    subheading.textContent = [
      parsed.corrected ? `Showing results for "${parsed.corrected}"` : "",
      outcome.relaxed ? "No listing has every word, so these are the closest matches" : "",
      price ? `Only items ${price}` : "",
    ].filter(Boolean).join(" · ") || "Best matches first";
    filters.innerHTML = "";
  } else if (activeCategory !== "All") {
    heading.textContent = categoryLabel(activeCategory);
    subheading.textContent = activeSubcategory || "Everything in this category";
    filters.innerHTML = "";
  } else {
    heading.textContent = "";
    subheading.textContent = "";
    filters.innerHTML = "";
  }
  // The plain home listing has no heading; searches, categories and views keep theirs.
  heading.closest(".deals-header").hidden = !heading.textContent;
  filters.hidden = !filters.innerHTML;
  renderListingToolbar();
}

function categoryLabel(name) {
  return readStorefrontCategories().find((category) => category.name === name)?.label || name;
}

// Removable chips for each active filter, and the sort menu. Shoppers don't see how many items the store has.
function renderListingToolbar() {
  const active = document.getElementById("active-filters");
  const sortSelect = document.getElementById("sort-select");
  if (!active || !sortSelect) return;

  const chips = [
    searchQuery && { key: "search", label: `"${searchQuery}"` },
    activeCategory !== "All" && { key: "category", label: categoryLabel(activeCategory) },
    activeSubcategory && { key: "subcategory", label: activeSubcategory },
    activeBrand && { key: "brand", label: activeBrand },
    activeEvent && { key: "event", label: activeEvent },
    activeNear && { key: "near", label: activeNear === "country" ? "In your country" : "In your region" },
    activeCondition && { key: "condition", label: CONDITION_FILTER_LABELS[activeCondition] || activeCondition },
    activeFormat && { key: "format", label: FORMAT_FILTER_LABELS[activeFormat] || activeFormat },
  ].filter(Boolean);
  const signedIn = Boolean(getCurrentUser());
  document.querySelectorAll(".listing-toolbar .sort-control").forEach((control) => { control.hidden = !signedIn; });
  active.closest(".listing-toolbar").hidden = !signedIn && !chips.length;
  active.innerHTML = chips.map((chip) => `
    <button type="button" class="active-filter" data-clear="${chip.key}" aria-label="Remove filter ${escapeHtml(chip.label)}">
      ${escapeHtml(chip.label)} <span aria-hidden="true">&times;</span>
    </button>`).join("")
    + (chips.length > 1 ? `<button type="button" class="active-filter-reset" data-clear="all">Clear all</button>` : "");
  sortSelect.value = SORTS[activeSort] ? activeSort : DEFAULT_SORT;
  const nearSelect = document.getElementById("near-select");
  if (nearSelect) nearSelect.value = activeNear;
  const conditionSelect = document.getElementById("condition-select");
  if (conditionSelect) conditionSelect.value = activeCondition;
  const formatSelect = document.getElementById("format-select");
  if (formatSelect) formatSelect.value = activeFormat;
}

function clearFilter(key) {
  if (key === "search" || key === "all") { searchQuery = ""; searchBox?.setQuery(""); }
  if (key === "category" || key === "all") { activeCategory = "All"; activeSubcategory = ""; searchBox?.setCategory(""); }
  if (key === "subcategory") activeSubcategory = "";
  if (key === "brand" || key === "all") activeBrand = "";
  if (key === "event" || key === "all") activeEvent = "";
  if (key === "near" || key === "all") activeNear = "";
  if (key === "condition" || key === "all") activeCondition = "";
  if (key === "format" || key === "all") activeFormat = "";
  if (key === "all") activeView = "";
  refreshListing();
}

// Keep the address bar in step with the listing so it can be shared or bookmarked.
function syncListingUrl() {
  const params = new URLSearchParams();
  if (searchQuery) params.set("search", searchQuery);
  if (activeCategory !== "All") params.set("category", activeCategory);
  if (activeSubcategory) params.set("subcategory", activeSubcategory);
  if (activeView) params.set("view", activeView);
  if (activeBrand) params.set("brand", activeBrand);
  if (activeEvent) params.set("event", activeEvent);
  if (activeSort !== DEFAULT_SORT) params.set("sort", activeSort);
  if (activeNear) params.set("near", activeNear);
  if (activeCondition) params.set("condition", activeCondition);
  if (activeFormat) params.set("format", activeFormat);
  const query = params.toString();
  history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
}

// ── Hero slider ─────────────────────────────────────────────────────────────
// Sale slides come only from products with a real was price; the rest are category and brand promos.
const HERO_IMAGE = (id) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1200&h=520&q=70`;
const HERO_AUTOPLAY_MS = 6000;
const HERO_PROMOS = [
  { eyebrow: "Welcome to Lyrshop", offer: "🛍️", offerNote: "Shop", title: "Everyday picks and rare scores", text: "Fashion, tech, home and more from brands and stores worldwide.",
    cta: "Shop now", href: "#product-list", image: "1550009158-9ebf69173e03", tone: "#f7d7c4" },
  { eyebrow: "Auto & Moto", offer: "🚗", offerNote: "Parts", title: "Gear up your ride", text: "Parts, lighting, tires and garage tools.",
    cta: "Shop Auto & Moto", href: "index.html?category=Motors#product-list", image: "1492144534655-ae79c964c9d7", tone: "#dfe6f0" },
  { eyebrow: "Tech & Gadgets", offer: "📷", offerNote: "Tech", title: "Tech for every day", text: "Cameras, drones, smart home and clever gadgets.",
    cta: "Shop Tech & Gadgets", href: "index.html?category=Electronics#product-list", image: "1517336714731-489689fd1ca8", tone: "#e6e1f7" },
  { eyebrow: "Fashion & Apparel", offer: "👗", offerNote: "Style", title: "Style that fits", text: "Clothing for every day, every season and every culture.",
    cta: "Shop fashion", href: "index.html?category=Lifestyle#product-list", image: "1483985988355-763728e1935b", tone: "#f3e3e8" },
  { eyebrow: "Home & Living", offer: "🛋️", offerNote: "Home", title: "Refresh your space", text: "Furniture, decor, bedding and lighting.",
    cta: "Shop Home & Living", href: "index.html?category=Home#product-list", image: "1505693416388-ac5ce068fe85", tone: "#ece6dc" },
  { eyebrow: "Brands & Stores", offer: "🏷️", offerNote: "Brands", title: "Shop by brand", text: "From Nike to Toyota, and the stores near you.",
    cta: "Browse brands", href: "brands.html", image: "1441986300917-64674bd600d8", tone: "#e3efe6" },
];
let heroSlides = [];
// GET /calendar: the open sales-calendar event (if any) and the next one, which drive the banner and first slides.
let salesCalendar = null;
const UPCOMING_SLIDE_DAYS = 45;
const EVENT_FALLBACK_IMAGE = "1607082348824-0a96f2a4b9da";
let heroIndex = 0;
let heroTimer = null;

// The best discount the open event currently gives, from the listings the server marked down.
function bestEventDiscount(event) {
  return allProducts.reduce((best, product) => (product.event_name === event.name ? Math.max(best, Number(product.event_discount) || 0) : best), 0);
}

function eventDealsHref(event) {
  return `index.html?view=deals&event=${encodeURIComponent(event.name)}#product-list`;
}

function activeEventSlide() {
  const active = salesCalendar?.active;
  if (!active) return null;
  const best = bestEventDiscount(active) || active.max_discount;
  return {
    eyebrow: active.phase === "live" ? `${active.name} · ends in ${timeUntilEndOf(active.closes)}` : `Early ${active.name} deals`,
    title: `${active.headline || active.name}: up to ${best}% off`,
    text: active.phase === "live"
      ? `${active.message || ""} Trending and new items are marked down today.`.trim()
      : `${active.message || ""} Up to ${active.max_discount}% off on ${formatEventDate(active.date)}.`.trim(),
    cta: "Shop the sale",
    offer: `${best}%`,
    offerNote: "off",
    live: active.phase === "live",
    href: eventDealsHref(active),
    imageUrl: active.image_url || HERO_IMAGE(EVENT_FALLBACK_IMAGE),
    tone: active.tone,
  };
}

function upcomingEvent() {
  const next = salesCalendar?.upcoming;
  const daysAway = next ? (Date.parse(`${next.opens}T00:00:00Z`) - Date.now()) / 86400000 : Infinity;
  return daysAway <= UPCOMING_SLIDE_DAYS ? next : null;
}

function upcomingEventSlide() {
  const next = upcomingEvent();
  if (!next) return null;
  return {
    eyebrow: `Coming ${formatEventDate(next.date)}`,
    title: next.headline || next.name,
    text: `Deals up to ${next.max_discount}% off on trending and new items start ${formatEventDate(next.opens)}.`,
    cta: "Shop trending now",
    offer: `${next.max_discount}%`,
    offerNote: "soon",
    href: "index.html?sort=trending#product-list",
    imageUrl: next.image_url || HERO_IMAGE(EVENT_FALLBACK_IMAGE),
    tone: next.tone,
  };
}

function buildHeroSlides() {
  const events = new Map();
  // The open calendar event has its own slide, so its markdowns are not counted again below.
  allProducts.filter((product) => isOnSale(product) && !(salesCalendar?.active && product.sale_event === salesCalendar.active.name)).forEach((product) => {
    const name = product.sale_event || "Sale";
    const event = events.get(name) || { count: 0, best: 0 };
    event.count += 1;
    event.best = Math.max(event.best, getDiscountPercent(product.original_price, product.price));
    events.set(name, event);
  });
  const saleSlides = [...events.entries()]
    .sort(([, a], [, b]) => b.count - a.count)
    .map(([name, { best }]) => ({
      eyebrow: "Sale event",
      title: best ? `${name}: up to ${best}% off` : name,
      text: "Marked-down items from Lyrshop sellers.",
      cta: "Shop the sale",
      offer: best ? `${best}%` : "Sale",
      offerNote: best ? "off" : "",
      href: `index.html?view=deals${name === "Sale" ? "" : `&event=${encodeURIComponent(name)}`}#product-list`,
      image: "1607082348824-0a96f2a4b9da",
      tone: "#fde2e1",
    }));
  return [activeEventSlide(), ...saleSlides, upcomingEventSlide(), ...HERO_PROMOS].filter(Boolean);
}

async function loadSalesCalendar() {
  try {
    const response = await fetch(`${API_BASE_URL}/calendar`);
    // CloudFront answers unknown paths with the storefront page, so only JSON counts.
    if (!response.ok || !(response.headers.get("Content-Type") || "").includes("application/json")) return;
    salesCalendar = await response.json();
  } catch (error) {
    console.warn("Sales calendar unavailable.", error);
    return;
  }
  renderHeroSlider();
}

function goToHeroSlide(index) {
  const track = document.getElementById("hero-track");
  if (!track || !heroSlides.length) return;
  heroIndex = (index + heroSlides.length) % heroSlides.length;
  track.style.transform = `translateX(-${heroIndex * 100}%)`;
  track.querySelectorAll(".hero-slide").forEach((slide, i) => {
    const current = i === heroIndex;
    slide.setAttribute("aria-hidden", String(!current));
    slide.inert = !current;
    // Re-adding the class replays the entrance animation each time a slide comes back.
    slide.classList.remove("is-active");
    if (current) {
      void slide.offsetWidth;
      slide.classList.add("is-active");
    }
  });
  document.querySelectorAll("#hero-dots button").forEach((dot, i) => {
    dot.setAttribute("aria-selected", String(i === heroIndex));
  });
}

// The current dot fills up over the autoplay interval; restarting it keeps the bar in step with the timer.
function restartHeroProgress() {
  const dot = document.querySelector('#hero-dots button[aria-selected="true"]');
  if (!dot) return;
  dot.classList.remove("is-running");
  void dot.offsetWidth;
  if (heroTimer) dot.classList.add("is-running");
}

function stopHeroAutoplay() {
  window.clearInterval(heroTimer);
  heroTimer = null;
  document.getElementById("hero-slider")?.classList.add("is-paused");
}

function startHeroAutoplay() {
  window.clearInterval(heroTimer);
  heroTimer = null;
  document.getElementById("hero-slider")?.classList.remove("is-paused");
  if (heroSlides.length < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  heroTimer = window.setInterval(() => { goToHeroSlide(heroIndex + 1); restartHeroProgress(); }, HERO_AUTOPLAY_MS);
  restartHeroProgress();
}

function renderHeroSlider() {
  const track = document.getElementById("hero-track");
  const dots = document.getElementById("hero-dots");
  if (!track || !dots) return;
  heroSlides = buildHeroSlides();
  track.innerHTML = heroSlides.map((slide, i) => `
    <article class="market-hero hero-slide" style="--hero-tone: ${slide.tone}" data-href="${escapeHtml(slide.href)}" aria-roledescription="slide" aria-label="${i + 1} of ${heroSlides.length}">
      <div class="hero-offer ${slide.live ? "is-live" : ""}" aria-hidden="true">
        <strong>${escapeHtml(slide.offer || "")}</strong>${slide.offerNote ? `<small>${escapeHtml(slide.offerNote)}</small>` : ""}
      </div>
      <div class="market-hero-copy">
        <p class="eyebrow">${slide.live ? '<span class="hero-live-dot"></span>' : ""}${escapeHtml(slide.eyebrow)}</p>
        <h2>${escapeHtml(slide.title)}</h2>
        <p>${escapeHtml(slide.text)}</p>
      </div>
      <a href="${escapeHtml(slide.href)}" class="button button-dark hero-cta">${escapeHtml(slide.cta)}</a>
      <div class="market-hero-visual" aria-hidden="true">
        <img src="${escapeHtml(slide.imageUrl || HERO_IMAGE(slide.image))}" alt="" ${i === 0 ? "" : 'loading="lazy"'} />
      </div>
    </article>
  `).join("");
  dots.style.setProperty("--hero-autoplay", `${HERO_AUTOPLAY_MS}ms`);
  dots.innerHTML = heroSlides.map((slide, i) => `
    <button type="button" role="tab" aria-label="Slide ${i + 1}: ${escapeHtml(slide.title)}" data-slide="${i}"></button>
  `).join("");
  goToHeroSlide(0);
  startHeroAutoplay();
}

function bindHeroSlider() {
  const slider = document.getElementById("hero-slider");
  const track = document.getElementById("hero-track");
  if (!slider || !track) return;
  const step = (delta) => { goToHeroSlide(heroIndex + delta); startHeroAutoplay(); };
  document.getElementById("hero-prev").addEventListener("click", () => step(-1));
  document.getElementById("hero-next").addEventListener("click", () => step(1));
  document.getElementById("hero-dots").addEventListener("click", (event) => {
    const dot = event.target.closest("[data-slide]");
    if (!dot) return;
    goToHeroSlide(Number(dot.dataset.slide));
    startHeroAutoplay();
  });
  slider.addEventListener("mouseenter", stopHeroAutoplay);
  slider.addEventListener("mouseleave", startHeroAutoplay);
  slider.addEventListener("focusin", stopHeroAutoplay);
  slider.addEventListener("focusout", startHeroAutoplay);
  slider.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") step(-1);
    if (event.key === "ArrowRight") step(1);
  });
  document.addEventListener("visibilitychange", () => (document.hidden ? stopHeroAutoplay() : startHeroAutoplay()));

  // Drag or swipe: the strip follows the finger, then snaps to the next slide or back.
  // The browser's own link and image dragging would cancel the gesture, so it is switched off here.
  slider.addEventListener("dragstart", (event) => event.preventDefault());
  let dragStartX = null;
  let dragX = 0;
  let dragged = false;
  slider.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest(".hero-arrow, .hero-dots")) return;
    dragStartX = event.clientX;
    dragX = 0;
    dragged = false;
  });
  slider.addEventListener("pointermove", (event) => {
    if (dragStartX === null) return;
    dragX = event.clientX - dragStartX;
    if (!dragged && Math.abs(dragX) > 6) {
      dragged = true;
      slider.setPointerCapture(event.pointerId);
      slider.classList.add("is-dragging");
      stopHeroAutoplay();
    }
    if (dragged) track.style.transform = `translateX(calc(-${heroIndex * 100}% + ${dragX}px))`;
  });
  const endDrag = () => {
    if (dragStartX === null) return;
    dragStartX = null;
    slider.classList.remove("is-dragging");
    if (!dragged) return;
    if (Math.abs(dragX) > Math.min(80, slider.offsetWidth / 6)) step(dragX < 0 ? 1 : -1);
    else { goToHeroSlide(heroIndex); startHeroAutoplay(); }
  };
  slider.addEventListener("pointerup", endDrag);
  slider.addEventListener("pointercancel", endDrag);
  // A tap anywhere on the banner opens its offer; a drag does not.
  track.addEventListener("click", (event) => {
    if (dragged) {
      event.preventDefault();
      dragged = false;
      return;
    }
    const slide = event.target.closest(".hero-slide");
    if (slide && !event.target.closest("a")) window.location.href = slide.dataset.href;
  });
}

// keepCount re-renders with as many cards as were already showing (fresh data arriving), so the page doesn't jump.
function refreshListing(keepCount = false) {
  const products = getFilteredProducts();
  renderListingControls();
  renderProductCards(products, keepCount);
  syncListingUrl();
}

function getDiscountPercent(original, current) {
  if (!original || original <= current) return 0;
  return Math.round(((original - current) / original) * 100);
}

function renderSkeletonCards(count = 8) {
  productList.innerHTML = Array.from({ length: count }, () => `
    <div class="product-card skeleton-card" aria-hidden="true">
      <div class="skeleton skeleton-image"></div>
      <div class="card-content">
        <div class="skeleton skeleton-line short"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line price"></div>
      </div>
    </div>`).join("");
  productList.setAttribute("aria-busy", "true");
}

function renderEmptyState() {
  const watchlist = activeView === "watchlist";
  productList.innerHTML = `
    <div class="empty-state">
      <span class="empty-icon" aria-hidden="true">${watchlist ? "&#9825;" : "&#128269;"}</span>
      <h3>${watchlist ? "Your watchlist is empty" : "No items match"}</h3>
      <p>${watchlist ? "Tap the heart on any item to save it here." : "Try a different search or clear your filters."}</p>
      <button type="button" class="button button-primary" data-clear="all">${watchlist ? "Browse all items" : "Clear filters"}</button>
    </div>`;
}

// Cards are added a page at a time as the shopper scrolls: building all ~5,000 at once froze phones for seconds.
const CARD_PAGE_SIZE = 48;
let listedProducts = [];
let cardsShown = 0;
const cardSentinel = document.createElement("div");
cardSentinel.className = "card-sentinel";
cardSentinel.setAttribute("aria-hidden", "true");
productList.after(cardSentinel);

function showMoreCards() {
  if (cardsShown >= listedProducts.length) return;
  const next = listedProducts.slice(cardsShown, cardsShown + CARD_PAGE_SIZE);
  productList.insertAdjacentHTML("beforeend", next.map((product, offset) => productCardHtml(product, cardsShown + offset)).join(""));
  cardsShown += next.length;
  topUpCards();
}

// The observer only fires when the sentinel comes into view, so keep adding while it is still near the screen.
function topUpCards() {
  if (cardsShown >= listedProducts.length) return;
  window.requestAnimationFrame(() => {
    if (cardSentinel.getBoundingClientRect().top < window.innerHeight + 1200) showMoreCards();
  });
}

if ("IntersectionObserver" in window) {
  new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) showMoreCards();
  }, { rootMargin: "1200px 0px" }).observe(cardSentinel);
}

function renderProductCards(products, keepCount = false) {
  productList.removeAttribute("aria-busy");
  if (!productsLoaded) {
    renderSkeletonCards();
    return;
  }
  if (products.length === 0) {
    listedProducts = [];
    cardsShown = 0;
    renderEmptyState();
    return;
  }

  const count = "IntersectionObserver" in window
    ? Math.min(products.length, Math.max(CARD_PAGE_SIZE, keepCount ? cardsShown : 0))
    : products.length;
  listedProducts = products;
  cardsShown = count;
  productList.innerHTML = products.slice(0, count).map(productCardHtml).join("");
  topUpCards();
}

function productCardHtml(product, index) {
  const discount = getDiscountPercent(product.original_price, product.price);
  const productUrl = `product.html?id=${encodeURIComponent(product.id)}`;
  const watched = isWatched(product.id);
  return `
    <article class="product-card" data-product-id="${escapeHtml(product.id)}" style="--i: ${Math.min(index, 12)}">
      <a class="card-image product-card-link" href="${productUrl}" aria-label="View ${escapeHtml(product.name)}" data-photos="${escapeHtml(JSON.stringify(cardPhotos(product)))}">
        <img src="${escapeHtml(product.image_url)}" alt="${escapeHtml(product.name)}" loading="lazy" />
        ${discount > 0 ? `<span class="discount-badge">-${discount}%</span>` : ""}
      </a>
      <button type="button" class="watch-toggle${watched ? " is-watched" : ""}" data-watch="${escapeHtml(product.id)}"
        aria-pressed="${watched}" aria-label="${watched ? "Remove from" : "Add to"} watchlist: ${escapeHtml(product.name)}">${watched ? "&#9829;" : "&#9825;"}</button>
      <div class="card-content">
        ${product.brand ? `<p class="product-brand">${escapeHtml(product.brand)}</p>` : ""}
        <h3 class="product-name"><a href="${productUrl}">${escapeHtml(product.name)}</a></h3>
        <p class="product-desc">${escapeHtml(product.description)}</p>
        ${isOnSale(product) && product.sale_event ? `<span class="sale-event-badge">${escapeHtml(product.sale_event)}</span>` : ""}
        ${product.wholesale_tiers?.length ? `<span class="bulk-badge" title="Wholesale prices for approved business accounts">Bulk pricing</span>` : ""}
        ${product.local_label ? `<span class="local-badge" title="Shoppers where you are love this">${escapeHtml(product.local_label)}</span>` : ""}
        ${product.regional_factor ? `<span class="regional-badge" title="The seller lowered this price for shoppers in your country">Fair price for your country</span>` : ""}
        <p class="product-location${product.nearby >= 3 ? " is-local" : ""}" title="${escapeHtml(product.nearby_label || "Item location")}">&#128205; ${escapeHtml(itemLocationLabel(product))}</p>
        <div class="product-rating">${ratingStars(product.rating || 4)}</div>
        ${product.condition && product.condition !== "new" ? `<p class="product-condition">${escapeHtml(conditionLabel(product))}</p>` : ""}
        <div class="product-pricing">
          <span class="current-price">${formatPrice(product.price)}</span>
          ${isOnSale(product) ? `<span class="original-price">${formatPrice(product.original_price)}</span>` : ""}
        </div>
        ${cardSellingLine(product)}
        ${isAuctionListing(product)
          ? `<a class="button button-primary add-cart-btn" href="${productUrl}">${auctionLive(product) ? "Place bid" : "View auction"}</a>`
          : product.source === "affiliate"
          ? `<a class="button button-primary add-cart-btn" href="${productUrl}">View deal</a>`
          : product.category === "RealEstate"
          ? `<a class="button button-primary add-cart-btn" href="${productUrl}">View property</a>`
          : `<button type="button" class="button button-primary add-cart-btn" data-add="${escapeHtml(product.id)}">Add to Cart</button>`}
      </div>
    </article>`;
}

// eBay's line under the price: "3 bids · 2d 4h left" for auctions, "or Best Offer" for fixed prices.
function cardSellingLine(product) {
  if (isAuctionListing(product)) {
    const auction = product.auction;
    const bids = Number(auction.bid_count || 0);
    const buyNow = auction.buy_now_price ? ` · or Buy It Now ${formatPrice(auction.buy_now_price)}` : "";
    return `<p class="product-selling">${bids} bid${bids === 1 ? "" : "s"} · <span class="time-left">${escapeHtml(auctionTimeLeft(auction.ends_at))}</span>${auctionLive(product) ? " left" : ""}${buyNow}</p>`;
  }
  return product.best_offer?.enabled ? `<p class="product-selling">or Best Offer</p>` : "";
}

// ── Quick options ──────────────────────────────────────────────────────────────
// Add to Cart on a listing with options (size, colour, lens power...) asks for them in a small picker instead of
// sending the shopper to the product page. Cards carry only option names, so the full listing is read first.

let quickOptionsDialog = null;

function quickOptionsElement() {
  if (quickOptionsDialog) return quickOptionsDialog;
  quickOptionsDialog = document.createElement("dialog");
  quickOptionsDialog.className = "quick-options";
  quickOptionsDialog.setAttribute("aria-label", "Choose options");
  document.body.append(quickOptionsDialog);
  quickOptionsDialog.addEventListener("click", (event) => {
    // A click on the backdrop (the dialog itself, outside its panel) closes it.
    if (event.target === quickOptionsDialog || event.target.closest("[data-quick-close]")) quickOptionsDialog.close();
  });
  return quickOptionsDialog;
}

async function openQuickOptions(card, button) {
  const dialog = quickOptionsElement();
  button.disabled = true;
  let product = null;
  try {
    const response = await fetch(shopperProductsUrl(API_BASE_URL, undefined, `ids=${encodeURIComponent(card.id)}`));
    product = response.ok ? (await response.json()).products?.find((item) => String(item.id) === String(card.id)) : null;
  } catch {
    product = null;
  } finally {
    button.disabled = false;
  }
  const options = (product?.options || []).filter((option) => option?.name && option.values?.length);
  if (!product || !options.length) {
    window.location.href = `product.html?id=${encodeURIComponent(card.id)}`;
    return;
  }
  const unavailable = new Set(product.unavailable_variants || []);
  const photo = card.image_url || product.image_url || PLACEHOLDER_IMAGE_URL;
  dialog.innerHTML = `
    <form method="dialog" class="quick-options-panel">
      <div class="quick-options-head">
        <img src="${escapeHtml(photo)}" alt="">
        <div>
          <strong>${escapeHtml(product.name)}</strong>
          <span>${formatPrice(card.price)}</span>
        </div>
        <button type="button" class="quick-options-close" data-quick-close aria-label="Close">&times;</button>
      </div>
      ${options.map((option, index) => `
        <label class="quick-options-field">
          <span>${escapeHtml(option.name)}</span>
          <select name="option-${index}" required>
            <option value="">Choose ${escapeHtml(option.name.toLowerCase())}</option>
            ${option.values.map((value) => `<option>${escapeHtml(value)}</option>`).join("")}
          </select>
        </label>`).join("")}
      <p class="quick-options-error" role="alert" hidden></p>
      <button type="submit" class="button button-primary">Add to Cart</button>
      <a class="quick-options-more" href="product.html?id=${encodeURIComponent(product.id)}">See full details</a>
    </form>`;
  const form = dialog.querySelector("form");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const chosen = Object.fromEntries(options.map((option, index) => [option.name, form.elements[`option-${index}`].value]));
    const variant = options.map((option) => `${option.name}: ${chosen[option.name]}`).join(" · ");
    const error = dialog.querySelector(".quick-options-error");
    if (unavailable.has(variant)) {
      error.textContent = "That option is sold out. Please pick another.";
      error.hidden = false;
      return;
    }
    cart = readStoredCart();
    cart.push({ id: product.id, name: product.name, price: card.price, options: chosen, variant });
    saveCart();
    dialog.close();
    showToast(`${product.name} (${variant}) added to your cart`, { actionLabel: "View cart", actionHref: "cart.html" });
  });
  dialog.showModal();
  dialog.querySelector("select")?.focus();
}

// One delegated handler for every card: add to cart, watchlist hearts, and empty-state reset.
function bindProductListActions() {
  productList.addEventListener("click", (event) => {
    const addButton = event.target.closest("[data-add]");
    if (addButton) {
      const product = allProducts.find((item) => String(item.id) === addButton.dataset.add);
      if (!product) return;
      // A size, colour or lens power has to be picked first: a small picker opens over the page.
      if (product.options?.length) {
        openQuickOptions(product, addButton);
        return;
      }
      cart = readStoredCart(); // The cart page or another tab may have changed it.
      cart.push({ id: product.id, name: product.name, price: product.price });
      saveCart();
      addButton.classList.add("is-added");
      addButton.textContent = "Added \u2713";
      window.setTimeout(() => { addButton.classList.remove("is-added"); addButton.textContent = "Add to Cart"; }, 1400);
      showToast(`${product.name} added to your cart`, { actionLabel: "View cart", actionHref: "cart.html" });
      return;
    }
    const heart = event.target.closest("[data-watch]");
    if (heart) {
      const watched = toggleWatchlist(heart.dataset.watch);
      const product = allProducts.find((item) => String(item.id) === heart.dataset.watch);
      if (activeView === "watchlist" && !watched) {
        refreshListing();
      } else {
        heart.classList.toggle("is-watched", watched);
        heart.setAttribute("aria-pressed", String(watched));
        heart.innerHTML = watched ? "&#9829;" : "&#9825;";
        heart.setAttribute("aria-label", `${watched ? "Remove from" : "Add to"} watchlist: ${product?.name || ""}`);
      }
      showToast(watched ? "Saved to your watchlist" : "Removed from your watchlist",
        watched ? { actionLabel: "View watchlist", actionHref: "index.html?view=watchlist#product-list" } : {});
      return;
    }
    if (event.target.closest("[data-clear]")) clearFilter("all");
  });

  document.getElementById("active-filters")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-clear]");
    if (chip) clearFilter(chip.dataset.clear);
  });
  document.getElementById("sort-select")?.addEventListener("change", (event) => {
    activeSort = event.target.value;
    refreshListing();
  });
  document.getElementById("near-select")?.addEventListener("change", (event) => {
    activeNear = event.target.value;
    refreshListing();
  });
  document.getElementById("condition-select")?.addEventListener("change", (event) => {
    activeCondition = event.target.value;
    refreshListing();
  });
  document.getElementById("format-select")?.addEventListener("change", (event) => {
    activeFormat = event.target.value;
    refreshListing();
  });
}

// A listing from GET /products?view=cards as the page uses it, or null when it has no usable price.
function shopperProduct(p) {
  const price = Number(p.price);
  if (!Number.isFinite(price)) return null;
  rememberPhotoFallbacks(p);

  return {
    ...p,
    ...listingPrices(p),
    rating: Number(p.rating) || 4,
    created_at: Number(p.created_at) || 0,
    // Units sold in the last 30 days, counted by the server.
    trending: Number(p.trending) || 0,
    // How near the item is (0 abroad … 4 same city) and how well its price suits the shopper's country.
    nearby: Number(p.nearby) || 0,
    price_fit: Number(p.price_fit) || 0,
    // How much shoppers in the shopper's place favour it, from -0.4 (not followed there) to 1 (a local favourite).
    local_fit: Number(p.local_fit) || 0,
    // Picked for the shopper's country from CJ's trending products there.
    market_pick: p.market_pick ? 1 : 0,
    image_url: p.image_url || PLACEHOLDER_IMAGE_URL,
  };
}

// ── Live sourcing ───────────────────────────────────────────────────────────
// A search the shopper submits also asks Lyrshop's partner brand stores and CJ Dropshipping (GET /search/source).
// The server publishes what they find as Lyrshop listings at the supplier's price plus Lyrshop's margin, and the
// page adds them to the results as each source answers, ready for the cart.
const LIVE_SOURCES = ["stores", "cj"];
let liveSourceQuery = "";

async function sourceSearch(query) {
  query = query.trim();
  if (query.length < 2 || query.toLowerCase() === liveSourceQuery.toLowerCase()) return;
  liveSourceQuery = query;
  renderSourcingStatus(true);
  await Promise.all(LIVE_SOURCES.map(async (source) => {
    try {
      const country = encodeURIComponent(LyrLocale.country() || "");
      const reply = await fetch(`${API_BASE_URL}/search/source?source=${source}&q=${encodeURIComponent(query)}&country=${country}`);
      const all = (await reply.json()).ids || [];
      if (liveSourceQuery !== query) return;
      // Listings already on the page that the store matched count as results too.
      const tag = query.toLowerCase();
      allProducts = allProducts.map((p) => (all.includes(p.id) ? { ...p, sourced_for: tag } : p));
      const ids = all.filter((id) => !allProducts.some((p) => p.id === id));
      if (!ids.length) {
        if (all.length) refreshListing();
        return;
      }
      const cards = await fetch(shopperProductsUrl(API_BASE_URL, undefined, `view=cards&ids=${ids.map(encodeURIComponent).join(",")}`));
      const found = ((await cards.json()).products || []).map(shopperProduct).filter(Boolean)
        .map((p) => ({ ...p, sourced_for: tag }));
      allProducts = [...allProducts.filter((p) => !found.some((other) => other.id === p.id)), ...found];
      if (liveSourceQuery === query) refreshListing();
    } catch (error) {
      console.warn(`Live search (${source}) failed.`, error);
    }
  }));
  if (liveSourceQuery === query) renderSourcingStatus(false);
}

// A line over the results while the stores are being searched.
function renderSourcingStatus(searching) {
  const status = document.getElementById("sourcing-status");
  if (!status) return;
  status.hidden = !searching;
  status.innerHTML = searching
    ? '<span class="sourcing-spinner" aria-hidden="true"></span> Finding more from brand stores and suppliers…' : "";
}

// The last catalog this browser downloaded is kept in the Cache API, so a return visit shows listings at once while
// the fresh catalog loads behind it (about 1 MB). Copies older than a day aren't shown; prices are checked again at
// checkout either way.
const CATALOG_CACHE = "lyrshop-catalog-v1";
const CATALOG_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

async function readCachedCatalog(url) {
  try {
    const hit = await (await caches.open(CATALOG_CACHE)).match(url);
    const saved = Number(hit?.headers.get("x-saved-at") || 0);
    if (!hit || Date.now() - saved > CATALOG_CACHE_MAX_AGE_MS) return null;
    return await hit.json();
  } catch {
    return null;
  }
}

async function saveCachedCatalog(url, text) {
  try {
    const cache = await caches.open(CATALOG_CACHE);
    await cache.put(url, new Response(text, { headers: { "content-type": "application/json", "x-saved-at": String(Date.now()) } }));
  } catch {
    // Private windows and full storage just go without the copy.
  }
}

function showCatalog(json) {
  // Listings a live search found while the catalog was loading are kept.
  const found = allProducts.filter((p) => p.sourced_for);
  const products = (json.products || []).map(shopperProduct).filter(Boolean);
  const ids = new Set(products.map((product) => product.id));
  allProducts = [...products, ...found.filter((p) => !ids.has(p.id))];
  productsLoaded = true;
  refreshListing(true);
  fillCategoryPhotos();
  // Rebuild once products arrive so real sale events get their own slides.
  if (allProducts.some(isOnSale)) renderHeroSlider();
}

async function loadProducts() {
  const url = shopperProductsUrl(API_BASE_URL, undefined, "view=cards");
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), PRODUCT_REQUEST_TIMEOUT_MS);
  const network = fetch(url, { signal: controller.signal });
  const cached = await readCachedCatalog(url);
  if (cached?.products?.length && !productsLoaded) showCatalog(cached);

  try {
    const response = await network;
    if (!response.ok) {
      throw new Error(`Product request failed with ${response.status}`);
    }
    const text = await response.text();
    showCatalog(JSON.parse(text));
    saveCachedCatalog(url, text);
  } catch (error) {
    console.warn("Product request failed.", error);
    if (!cached?.products?.length) showCatalog({ products: [] });
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function renderAccountState() {
  const user = getCurrentUser();
  if (user) {
    accountLink.textContent = `Hi, ${String(user.name || "there").split(" ")[0]}`;
    accountLink.href = "dashboard.html";
    return;
  }

  accountLink.textContent = "Sign in";
  accountLink.href = "auth.html";
}

// ── Card photo preview ───────────────────────────────────────────────────────────
// Hovering a listing card with a mouse cycles through its first few photos; leaving it shows the main photo again.

const CARD_PHOTO_LIMIT = 5;
const CARD_PHOTO_MS = 1100;
let cardSlide = null;

function cardPhotos(product) {
  const photos = (Array.isArray(product.media) ? product.media : []).filter((item) => item?.type === "image" && item.url).map((item) => item.url);
  return [...new Set([product.image_url, ...photos].filter(Boolean))].slice(0, CARD_PHOTO_LIMIT);
}

function stopCardSlide() {
  if (!cardSlide) return;
  window.clearInterval(cardSlide.timer);
  cardSlide.image.src = cardSlide.photos[0];
  cardSlide = null;
}

if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  productList.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") return;
    const link = event.target.closest(".card-image[data-photos]");
    if (!link || cardSlide?.link === link) return;
    stopCardSlide();
    let photos = [];
    try { photos = JSON.parse(link.dataset.photos); } catch { return; }
    const image = link.querySelector("img");
    if (photos.length < 2 || !image) return;
    photos.slice(1).forEach((url) => { new Image().src = url; });
    let index = 0;
    cardSlide = {
      link, image, photos,
      timer: window.setInterval(() => {
        index = (index + 1) % photos.length;
        image.src = photos[index];
      }, CARD_PHOTO_MS),
    };
  });
  productList.addEventListener("pointerout", (event) => {
    if (cardSlide && !cardSlide.link.contains(event.relatedTarget)) stopCardSlide();
  });
}

productList.addEventListener("click", (event) => {
  if (event.target.matches(".button")) {
    // handled by product creation listener already
  }
});

function bindCategoryFilters() {
  navItems.forEach((item) => {
    item.addEventListener("click", () => {
      if (item.dataset.view) {
        setActiveView(item.dataset.view);
      } else {
        setActiveCategory(item.dataset.category);
      }
    });
  });

  categoryShortcuts.forEach((link) => {
    link.addEventListener("click", () => {
      setActiveCategory(link.dataset.shortcutCategory || "All");
    });
  });
}

function bindCategoryMenu() {
  if (!categoryMenuButton || !categoryMenuPanel) return;

  categoryMenuButton.addEventListener("click", () => {
    const isOpen = !categoryMenuPanel.hidden;
    categoryMenuPanel.hidden = isOpen;
    categoryMenuButton.setAttribute("aria-expanded", String(!isOpen));
  });

  categoryMenuPanel.addEventListener("click", (event) => {
    const button = event.target.closest("[data-menu-category]");
    if (!button) return;

    setActiveCategory(button.dataset.menuCategory || "All", button.dataset.menuSubcategory || "");
    categoryMenuPanel.hidden = true;
    categoryMenuButton.setAttribute("aria-expanded", "false");
    document.getElementById("product-list").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  document.addEventListener("click", (event) => {
    if (categoryMenuPanel.hidden) return;
    if (event.target.closest(".category-menu-wrap")) return;
    categoryMenuPanel.hidden = true;
    categoryMenuButton.setAttribute("aria-expanded", "false");
  });
}

function applySearch(query, category) {
  searchQuery = query;
  if (query) debouncedSearchInterest(query);
  const nextCategory = category || "All";
  if (nextCategory !== activeCategory) {
    activeCategory = nextCategory;
    activeSubcategory = "";
  }
  // Searching from a special view (deals, brands, watchlist) searches the whole store.
  if (query && activeView) {
    activeView = "";
    activeBrand = "";
    activeEvent = "";
  }
  updateNavActive();
  refreshListing();
}

// Typing searches as you go; only the search the shopper settles on is remembered for email updates.
const debouncedSearchInterest = debounce((query) => recordSearchInterest(query), 2500);

function bindListingFilters() {
  const filters = document.getElementById("listing-filters");
  if (!filters) return;
  filters.addEventListener("click", (event) => {
    const chip = event.target.closest(".filter-chip");
    if (!chip) return;
    if ("event" in chip.dataset) activeEvent = chip.dataset.event;
    if ("brand" in chip.dataset) activeBrand = chip.dataset.brand;
    refreshListing();
  });
}

function initStorefront() {
  renderStorefrontCategories();
  bindCategoryFilters();
  bindListingFilters();
  bindCategoryMenu();
  bindHeroSlider();
  renderHeroSlider();
  loadSalesCalendar();
  bindProductListActions();
  // Re-price the cards when the visitor's currency is detected or changed.
  LyrLocale.onChange(() => { if (productsLoaded) refreshListing(); });
  searchBox = initSearchBox({
    form: searchForm,
    getProducts: () => allProducts,
    getCategories: readStorefrontCategories,
    onChange: applySearch,
    onSubmit: (query, category) => {
      applySearch(query, category);
      sourceSearch(query);
      document.getElementById("product-list").scrollIntoView({ behavior: "smooth", block: "start" });
    },
    initialQuery: searchQuery,
    initialCategory: activeCategory === "All" ? "" : activeCategory,
  });
  refreshListing();
  renderAccountState();
  loadProducts();
  // Arriving with ?search= (from another page's search box) searches the stores too.
  if (searchQuery) sourceSearch(searchQuery);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initStorefront);
} else {
  initStorefront();
}
