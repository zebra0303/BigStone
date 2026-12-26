export interface ThemeSettingsPayload {
  theme?: string;
  primary_color?: string;
  font_family?: string;
}

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

// Map optional webfonts to their external stylesheet URLs so only the active font is fetched
const FONT_STYLESHEET_URLS: Record<string, string> = {
  "'Pretendard', sans-serif":
    "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css",
  "'NanumSquareNeo', sans-serif":
    "https://hangeul.pstatic.net/hangeul_static/css/nanum-square-neo.css",
  "'Noto Sans KR', sans-serif":
    "https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@100..900&display=swap",
  "'Nanum Myeongjo', serif":
    "https://fonts.googleapis.com/css2?family=Nanum+Myeongjo:wght@400;700;800&display=swap",
};

/** Dynamically inject only the selected webfont stylesheet once to keep initial page loads lean. */
export function ensureFontStylesheet(fontFamily?: string): void {
  if (!fontFamily || typeof document === "undefined") return;
  const href = FONT_STYLESHEET_URLS[fontFamily];
  if (!href) return;

  // Avoid CSS.escape for jsdom compatibility when checking whether the font link is already injected
  const existing = Array.from(
    document.head.querySelectorAll<HTMLLinkElement>("link[data-bigstone-font]"),
  ).some((el) => el.dataset.bigstoneFont === fontFamily);
  if (existing) return;

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.bigstoneFont = fontFamily;
  document.head.appendChild(link);
}

/** Convert a #RRGGBB hex color into a Tailwind-compatible HSL triplet ("H S% L%"). */
export function hexToHslTriplet(hex: string): string | null {
  if (!HEX_COLOR_REGEX.test(hex)) return null;
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (delta !== 0) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }

  return `${h} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%`;
}

/**
 * Apply theme, primary/ring/accent HSL color tokens, and font family consistently to documentElement
 * so Tailwind's `hsl(var(--primary))`, focus rings, and accents always stay cohesive.
 */
export function applyThemeSettings(settings: ThemeSettingsPayload): void {
  const isDark =
    settings.theme === "dark" ||
    (!settings.theme &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  document.documentElement.classList.toggle("dark", isDark);

  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute("content", isDark ? "#111827" : "#ffffff");
  }

  if (settings.primary_color) {
    const hslTriplet = hexToHslTriplet(settings.primary_color);
    if (hslTriplet) {
      document.documentElement.style.setProperty("--primary", hslTriplet);
      // Keep focus ring and accent tokens synchronized with the user's primary color
      document.documentElement.style.setProperty("--ring", hslTriplet);
      document.documentElement.style.setProperty(
        "--accent",
        `${hslTriplet} / ${isDark ? "0.15" : "0.1"}`,
      );
      document.documentElement.style.setProperty(
        "--accent-foreground",
        hslTriplet,
      );
      const r = Number.parseInt(settings.primary_color.slice(1, 3), 16);
      const g = Number.parseInt(settings.primary_color.slice(3, 5), 16);
      const b = Number.parseInt(settings.primary_color.slice(5, 7), 16);
      const brightness = (r * 299 + g * 587 + b * 114) / 1000;
      document.documentElement.style.setProperty(
        "--primary-foreground",
        brightness > 155 ? "0 0% 0%" : "0 0% 100%",
      );
    }
  }

  if (settings.font_family) {
    ensureFontStylesheet(settings.font_family);
    document.documentElement.style.setProperty(
      "--font-family",
      settings.font_family,
    );
  }

  try {
    if (settings.theme) localStorage.setItem("theme", settings.theme);
    if (settings.primary_color)
      localStorage.setItem("primary_color", settings.primary_color);
    if (settings.font_family)
      localStorage.setItem("font_family", settings.font_family);
  } catch {
    /* ignore storage quota errors */
  }
}
