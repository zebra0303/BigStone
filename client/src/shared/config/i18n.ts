import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

import ko from "../locales/ko.json";
import en from "../locales/en.json";

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      ko: { translation: ko },
      en: { translation: en },
    },
    fallbackLng: "ko",
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ["localStorage", "navigator"],
      caches: ["localStorage"],
    },
  });

// Keep <html lang> synchronized with the active i18n language for screen readers and accessibility
if (typeof document !== "undefined") {
  document.documentElement.lang = i18n.language || "ko";
  i18n.on("languageChanged", (lng) => {
    document.documentElement.lang = lng || "ko";
  });
}

export default i18n;
