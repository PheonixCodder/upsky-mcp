/**
 * Centralized URLs, DOM Selectors, and Forbidden Action Guards for https://upsky.pk.
 * All portal locators live here so frontend updates are isolated to one module.
 */

export const TICKET_CATEGORY_URLS = {
  umrah:
    "https://upsky.pk/groups-by-filter-new.php?top_filters=Umrah&fam_type=UMRAH&tn_type=UMRAH&db_type=Umrah",
  all: "https://upsky.pk/groups-by-filter-new.php?groups=all",
  uae_one_way:
    "https://upsky.pk/groups-by-filter-new.php?top_filters=UAE-One-Way&tn_type=UAE&fam_type=UAE&db_type=UAE-One-Way",
  ksa_one_way:
    "https://upsky.pk/groups-by-filter-new.php?top_filters=KSA-One-Way&fam_type=KSA%20ONEWAY&tn_type=KSA%20ONEWAY&db_type=KSA-One-Way",
  oman_one_way:
    "https://upsky.pk/groups-by-filter-new.php?top_filters=OM-One-Way&db_type=OMAN%20ONE%20WAY%20GROUP",
  uk_one_way:
    "https://upsky.pk/groups-by-filter-new.php?top_filters=UK-One-Way&db_type=UK%20ONE%20WAY%20GROUP",
} as const;

export type TicketCategory = keyof typeof TICKET_CATEGORY_URLS;

export const SELECTORS = {
  urls: {
    base: "https://upsky.pk",
    login: "https://upsky.pk/agent-login.php",
    dashboard: "https://upsky.pk/index.php",
    fullUmrahPackages: "https://upsky.pk/package2/index.php",
    packagePosterBase: "https://upsky.pk/package2/poster.php",
    groupTicketsV2: "https://upsky.pk/groups-by-filter-new.php",
    compactView: "https://upsky.pk/compact_view.php",
    makkahHotelsRates: "https://upsky.pk/makkah-hotels-rates.php",
    madinaHotelsRates: "https://upsky.pk/madina-hotels-rates.php",
    ticketCategories: TICKET_CATEGORY_URLS,
  },
  login: {
    agentCodeInput:
      'input[name="agent_id"], input[name*="code" i], input[id*="code" i], input[placeholder*="agent code" i]',
    emailInput:
      'input[type="email"], input[name*="email" i], input[placeholder*="email" i]',
    passwordInput:
      'input[type="password"], input[name*="pass" i], input[placeholder*="password" i]',
    submitButton:
      'button[type="submit"], input[type="submit"], button:has-text("Login")',
    errorBanner:
      '.alert-danger, .alert-error, .error-message, [role="alert"], .swal2-html-container',
    captchaFrame:
      'iframe[src*="recaptcha" i], iframe[src*="turnstile" i], iframe[src*="hcaptcha" i], .g-recaptcha, .cf-turnstile',
  },
  portalShell: {
    agencyNameBadge:
      "#accountWrap .account-name, #accountDropdown .dh-name, .user-pill .pill-text",
    loginNowLink: 'a:has-text("Login Now"), a[href*="agent-login.php"]',
    registerNowLink: 'a:has-text("Register Now")',
    makeTopUpLink: 'a:has-text("Make TopUp")',
  },
  packagesPage: {
    packagesList: "#packagesList",
    packageCard: "#packagesList .pkg.api-flight-card, .pkg.api-flight-card",
    nonCommissionTab: "#comTab0",
    commissionTab: "#comTab1",
    showDetailsButton: ".api-detail-toggle",
    makePosterButton: ".api-poster-btn",
    copyCardButton: ".pkg-copy-btn",
  },
  ticketsPage: {
    groupsData: "#groups-data",
    groupsContainer: ".groups-container",
    singleGroupRow: "tr.single-group",
    filterBookingToggle: "#filterBtn",
  },
} as const;

/**
 * Constitutional Hard-Ban Registry (CONST-SEC-01).
 * Runtime automation must never click or submit controls matching these labels or endpoints.
 */
export const FORBIDDEN_PORTAL_BUTTON_LABELS = [
  "Book Now",
  "Confirm Booking",
  "Make TopUp",
  "Submit TopUp",
  "confirm-package-old.php",
  "ajax-book1.php",
] as const;
