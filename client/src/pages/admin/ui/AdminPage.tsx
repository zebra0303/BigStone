import { useState, useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { ApiClient, Button, Input, Skeleton } from "@zebra/core/client";
import { Select, useToast } from "@/shared/ui";
import {
  Lock,
  Globe,
  Save,
  Moon,
  Palette,
  Type,
  Bell,
  KeyRound,
} from "lucide-react";
import { Footer } from "@/widgets/footer";
import { PageHeader } from "@/widgets/page-header";
import { apiClient } from "@/shared/api";
import {
  AUTH_UNAUTHORIZED_EVENT,
  ApiError,
  applyThemeSettings,
  clearAuthSession,
  getErrorMessage,
} from "@/shared/lib";

// Dedicated client without global 401 session wipe so wrong-password typos on login/password-change do not log out active sessions
const authApiClient = new ApiClient({
  baseUrl: import.meta.env.VITE_API_URL || "/api",
  credentials: "include",
});

interface AdminConfigResponse {
  language?: string;
  timezone?: string;
  theme?: string;
  primary_color?: string;
  font_family?: string;
  slack_webhook_url?: string;
}

export function AdminPage() {
  const { t, i18n } = useTranslation();
  const showToast = useToast((s) => s.showToast);
  const fieldId = useId();

  const [isSetup, setIsSetup] = useState<boolean | null>(null);
  const [statusLoadError, setStatusLoadError] = useState(false);
  const [statusReloadTick, setStatusReloadTick] = useState(0);
  const [isAuthenticated, setIsAuthenticated] = useState(
    localStorage.getItem("is_admin_logged_in") === "true",
  );
  const [password, setPassword] = useState("");
  const [isSubmittingAuth, setIsSubmittingAuth] = useState(false);
  // Explicit statusType avoids locale-fragile substring matching on success vs error messages
  const [authNotice, setAuthNotice] = useState<{
    message: string;
    statusType: "success" | "error";
  } | null>(null);

  // Settings State
  const [language, setLanguage] = useState("ko");
  const [theme, setTheme] = useState(localStorage.getItem("theme") || "light");
  const [primaryColor, setPrimaryColor] = useState(
    localStorage.getItem("primary_color") || "#3b82f6",
  );
  const [fontFamily, setFontFamily] = useState(
    localStorage.getItem("font_family") ||
      'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
  );
  const [timezone, setTimezone] = useState("Asia/Seoul");
  const [slackWebhookUrl, setSlackWebhookUrl] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordNotice, setPasswordNotice] = useState<{
    message: string;
    statusType: "success" | "error";
  } | null>(null);
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const TIMEZONES = [
    { label: "Seoul (GMT+9)", value: "Asia/Seoul" },
    { label: "Tokyo (GMT+9)", value: "Asia/Tokyo" },
    { label: "UTC", value: "UTC" },
    { label: "London (GMT+0)", value: "Europe/London" },
    { label: "New York (GMT-5)", value: "America/New_York" },
    { label: "Los Angeles (GMT-8)", value: "America/Los_Angeles" },
    { label: "Beijing (GMT+8)", value: "Asia/Shanghai" },
    { label: "Sydney (GMT+11)", value: "Australia/Sydney" },
  ];

  const FONTS = [
    {
      label: t("admin.font_system", "System Default"),
      value:
        'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
    },
    { label: "Pretendard", value: "'Pretendard', sans-serif" },
    { label: "NanumSquare Neo", value: "'NanumSquareNeo', sans-serif" },
    { label: "Noto Sans KR", value: "'Noto Sans KR', sans-serif" },
    { label: "Nanum Myeongjo", value: "'Nanum Myeongjo', serif" },
  ];

  useEffect(() => {
    const handleUnauthorized = () => {
      setIsAuthenticated(localStorage.getItem("is_admin_logged_in") === "true");
    };
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => {
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
    };
  }, []);

  // Load admin setup status asynchronously with unmount cancellation guard
  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<{ isSetup: boolean }>("/settings/status")
      .then((data) => {
        if (cancelled) return;
        setStatusLoadError(false);
        setIsSetup(Boolean(data.isSetup));
      })
      .catch((e) => {
        if (cancelled) return;
        console.error("Failed to fetch admin status", e);
        setStatusLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [statusReloadTick]);

  // Load protected settings & refresh cookie when authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      try {
        const data =
          await apiClient.get<AdminConfigResponse>("/settings/config");
        if (cancelled) return;
        if (data.language) setLanguage(data.language);
        if (data.timezone) setTimezone(data.timezone);
        if (data.theme) setTheme(data.theme);
        if (data.primary_color) setPrimaryColor(data.primary_color);
        if (data.font_family) setFontFamily(data.font_family);
        if (data.slack_webhook_url) setSlackWebhookUrl(data.slack_webhook_url);

        await apiClient.post("/settings/refresh");
        if (!cancelled) {
          localStorage.setItem("admin_token_refreshed_at", String(Date.now()));
        }
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 401) {
          setIsAuthenticated(false);
          return;
        }
        console.error("Failed to fetch settings", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const handleSetupOrLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingAuth) return;
    setAuthNotice(null);

    const endpoint = isSetup ? "/settings/login" : "/settings/setup";
    setIsSubmittingAuth(true);

    try {
      await authApiClient.post(endpoint, { password });

      if (isSetup) {
        localStorage.setItem("is_admin_logged_in", "true");
        localStorage.setItem("admin_token_refreshed_at", String(Date.now()));
        setIsAuthenticated(true);
      } else {
        setIsSetup(true);
        setPassword("");
        setAuthNotice({
          message: t(
            "admin.setup_complete_msg",
            "비밀번호 설정이 완료되었습니다. 다시 로그인해주세요.",
          ),
          statusType: "success",
        });
      }
    } catch (e: unknown) {
      setAuthNotice({
        message: getErrorMessage(e, "Something went wrong"),
        statusType: "error",
      });
    } finally {
      setIsSubmittingAuth(false);
    }
  };

  const handleSaveSettings = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      await apiClient.put("/settings/config", {
        language,
        timezone,
        theme,
        primary_color: primaryColor,
        font_family: fontFamily,
        slack_webhook_url: slackWebhookUrl,
      });

      // Update local i18n instance and document lang immediately
      void i18n.changeLanguage(language);
      document.documentElement.lang = language;

      // Apply theme, HSL primary/ring/accent color tokens, and font uniformly
      applyThemeSettings({
        theme,
        primary_color: primaryColor,
        font_family: fontFamily,
      });

      showToast(t("admin.save_success"), "success");
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 401) {
        setIsAuthenticated(false);
        return;
      }
      showToast(
        `${t("common.save_failed", "저장 실패")}: ${getErrorMessage(e, t("common.save_failed", "저장 실패"))}`,
        "error",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiClient.post("/settings/logout");
    } catch (e) {
      console.error("Logout failed", e);
    }
    clearAuthSession();
    setIsAuthenticated(false);
    setPassword("");
  };

  const handleChangePassword = async () => {
    if (isChangingPassword) return;
    setPasswordNotice(null);

    if (!currentPassword || !newPassword) {
      setPasswordNotice({
        message: t(
          "admin.password_fields_required",
          "모든 필드를 입력해주세요.",
        ),
        statusType: "error",
      });
      return;
    }
    if (newPassword.length < 8) {
      setPasswordNotice({
        message: t(
          "admin.password_min_length",
          "새 비밀번호는 8자 이상이어야 합니다.",
        ),
        statusType: "error",
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordNotice({
        message: t(
          "admin.password_mismatch",
          "새 비밀번호가 일치하지 않습니다.",
        ),
        statusType: "error",
      });
      return;
    }

    setIsChangingPassword(true);
    try {
      await authApiClient.put("/settings/password", {
        currentPassword,
        newPassword,
      });

      setPasswordNotice({
        message: t("admin.password_changed", "비밀번호가 변경되었습니다."),
        statusType: "success",
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      showToast(
        t("admin.password_changed", "비밀번호가 변경되었습니다."),
        "success",
      );
    } catch (e: unknown) {
      if (
        e instanceof ApiError &&
        e.status === 401 &&
        e.message !== "Current password is incorrect"
      ) {
        clearAuthSession();
        setIsAuthenticated(false);
        return;
      }
      setPasswordNotice({
        message: getErrorMessage(e, t("common.save_failed", "저장 실패")),
        statusType: "error",
      });
    } finally {
      setIsChangingPassword(false);
    }
  };

  if (isSetup === null) {
    return (
      <div className="mx-auto max-w-4xl p-4 md:p-8 space-y-6 min-h-screen">
        <PageHeader title={t("admin.title")} />
        <main>
          {statusLoadError ? (
            <div
              role="alert"
              className="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/50 dark:bg-red-950/20 p-8 text-center"
            >
              <p className="text-sm font-medium text-red-600 dark:text-red-400">
                {t("common.load_error", "데이터를 불러오지 못했습니다.")}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setStatusLoadError(false);
                  setStatusReloadTick((n) => n + 1);
                }}
              >
                {t("common.retry", "다시 시도")}
              </Button>
            </div>
          ) : (
            <div className="space-y-4" aria-busy="true">
              <Skeleton className="h-48 w-full max-w-sm mx-auto rounded-xl" />
            </div>
          )}
        </main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8 space-y-8 min-h-screen">
      <PageHeader
        title={t("admin.title")}
        rightSlot={
          isAuthenticated ? (
            <Button
              variant="outline"
              size="sm"
              onClick={handleLogout}
              className="dark:bg-gray-800 dark:border-gray-700"
            >
              {t("admin.logout")}
            </Button>
          ) : undefined
        }
      />

      <main>
        {!isAuthenticated ? (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm max-w-sm mx-auto mt-12">
            <div className="flex flex-col items-center mb-6 text-center">
              <div className="bg-blue-50 dark:bg-blue-900/20 p-3 rounded-full mb-4">
                <Lock
                  className="h-6 w-6 text-blue-600 dark:text-blue-400"
                  aria-hidden="true"
                />
              </div>
              <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100">
                {isSetup ? t("admin.login_title") : t("admin.setup_title")}
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
                {isSetup ? t("admin.login_desc") : t("admin.setup_desc")}
              </p>
            </div>

            <form onSubmit={handleSetupOrLogin} className="space-y-4">
              <div>
                <Input
                  type="password"
                  placeholder={t("admin.password")}
                  aria-label={t("admin.password")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              {authNotice && (
                <p
                  role={authNotice.statusType === "error" ? "alert" : "status"}
                  className={`text-sm ${
                    authNotice.statusType === "success"
                      ? "text-green-600 dark:text-green-400"
                      : "text-red-500 dark:text-red-400"
                  }`}
                >
                  {authNotice.message}
                </p>
              )}
              <Button
                type="submit"
                disabled={isSubmittingAuth}
                className="w-full"
              >
                {isSetup ? t("admin.login_btn") : t("admin.setup_btn")}
              </Button>
            </form>
          </div>
        ) : (
          <div className="space-y-6">
            <section className="bg-white dark:bg-gray-800 p-6 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2 mb-6">
                <Globe
                  className="h-5 w-5 text-gray-400 dark:text-gray-500"
                  aria-hidden="true"
                />{" "}
                {t("admin.lang_title")}
              </h2>

              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <label
                  htmlFor={`${fieldId}-language`}
                  className="text-sm font-medium text-gray-700 dark:text-gray-300 w-32 shrink-0"
                >
                  {t("admin.lang_label")}
                </label>
                <Select
                  id={`${fieldId}-language`}
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="max-w-xs"
                >
                  <option value="ko">🇰🇷 한국어 (Korean)</option>
                  <option value="en">🇺🇸 영어 (English)</option>
                </Select>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-4 mt-6">
                <label
                  htmlFor={`${fieldId}-timezone`}
                  className="text-sm font-medium text-gray-700 dark:text-gray-300 w-32 shrink-0"
                >
                  {t("admin.timezone_label", "시스템 타임존")}
                </label>
                <Select
                  id={`${fieldId}-timezone`}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="max-w-xs"
                >
                  {TIMEZONES.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </Select>
              </div>
            </section>

            {/* Theme */}
            <section className="bg-white dark:bg-gray-800 p-6 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2 mb-6">
                <Moon
                  className="h-5 w-5 text-gray-400 dark:text-gray-500"
                  aria-hidden="true"
                />{" "}
                {t("admin.theme_title", "테마 설정")}
              </h2>

              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <label
                  htmlFor={`${fieldId}-theme`}
                  className="text-sm font-medium text-gray-700 dark:text-gray-300 w-32 shrink-0"
                >
                  {t("admin.theme_label", "화면 테마")}
                </label>
                <Select
                  id={`${fieldId}-theme`}
                  value={theme}
                  onChange={(e) => setTheme(e.target.value)}
                  className="max-w-xs"
                >
                  <option value="light">
                    ☀️ {t("admin.theme_light", "라이트")}
                  </option>
                  <option value="dark">
                    🌙 {t("admin.theme_dark", "다크")}
                  </option>
                </Select>
              </div>
            </section>

            {/* Color */}
            <section className="bg-white dark:bg-gray-800 p-6 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2 mb-6">
                <Palette
                  className="h-5 w-5 text-gray-400 dark:text-gray-500"
                  aria-hidden="true"
                />{" "}
                {t("admin.color_title", "색상 설정")}
              </h2>

              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <label
                  htmlFor={`${fieldId}-color`}
                  className="text-sm font-medium text-gray-700 dark:text-gray-300 w-32 shrink-0"
                >
                  {t("admin.primary_color_label", "대표 색상")}
                </label>
                <div className="flex items-center gap-3">
                  <input
                    id={`${fieldId}-color`}
                    type="color"
                    value={primaryColor}
                    onChange={(e) => setPrimaryColor(e.target.value)}
                    className="h-10 w-20 cursor-pointer rounded border border-gray-300 dark:border-gray-700 bg-transparent"
                  />
                  <span className="text-sm font-mono text-gray-500 uppercase">
                    {primaryColor}
                  </span>
                </div>
              </div>
            </section>

            {/* Font */}
            <section className="bg-white dark:bg-gray-800 p-6 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2 mb-6">
                <Type
                  className="h-5 w-5 text-gray-400 dark:text-gray-500"
                  aria-hidden="true"
                />{" "}
                {t("admin.font_title", "폰트 설정")}
              </h2>

              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <label
                  htmlFor={`${fieldId}-font`}
                  className="text-sm font-medium text-gray-700 dark:text-gray-300 w-32 shrink-0"
                >
                  {t("admin.font_label", "시스템 폰트")}
                </label>
                <Select
                  id={`${fieldId}-font`}
                  value={fontFamily}
                  onChange={(e) => setFontFamily(e.target.value)}
                  className="max-w-xs"
                >
                  {FONTS.map((font) => (
                    <option key={font.value} value={font.value}>
                      {font.label}
                    </option>
                  ))}
                </Select>
              </div>
            </section>

            {/* Slack */}
            <section className="bg-white dark:bg-gray-800 p-6 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2 mb-6">
                <Bell
                  className="h-5 w-5 text-gray-400 dark:text-gray-500"
                  aria-hidden="true"
                />{" "}
                {t("admin.slack_title", "슬랙 알림 설정")}
              </h2>

              <div className="flex flex-col gap-4">
                <label
                  htmlFor={`${fieldId}-slack`}
                  className="text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  {t("admin.slack_webhook_label", "슬랙 웹훅 URL")}
                </label>
                <Input
                  id={`${fieldId}-slack`}
                  type="text"
                  value={slackWebhookUrl}
                  onChange={(e) => setSlackWebhookUrl(e.target.value)}
                  placeholder="https://hooks.slack.com/services/..."
                  className="w-full"
                />
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {t(
                    "admin.slack_help",
                    "슬랙 워크스페이스의 Incoming Webhook URL을 입력하세요.",
                  )}
                </p>
              </div>
            </section>

            {/* Save Settings Button */}
            <div className="flex justify-end">
              <Button
                onClick={handleSaveSettings}
                disabled={isSaving}
                className="flex items-center gap-2"
              >
                <Save className="h-4 w-4" aria-hidden="true" />{" "}
                {isSaving ? t("common.saving") : t("common.save")}
              </Button>
            </div>

            {/* Password Change Section */}
            <section className="bg-white dark:bg-gray-800 p-6 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2 mb-6">
                <KeyRound
                  className="h-5 w-5 text-gray-400 dark:text-gray-500"
                  aria-hidden="true"
                />{" "}
                {t("admin.change_password_title", "비밀번호 변경")}
              </h2>

              <div className="flex flex-col gap-4 max-w-sm">
                <div>
                  <label
                    htmlFor={`${fieldId}-current-pw`}
                    className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5 block"
                  >
                    {t("admin.current_password", "현재 비밀번호")}
                  </label>
                  <Input
                    id={`${fieldId}-current-pw`}
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder={t("admin.current_password", "현재 비밀번호")}
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-new-pw`}
                    className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5 block"
                  >
                    {t("admin.new_password", "새 비밀번호")}
                  </label>
                  <Input
                    id={`${fieldId}-new-pw`}
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={t("admin.new_password", "새 비밀번호")}
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-confirm-pw`}
                    className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5 block"
                  >
                    {t("admin.confirm_password", "새 비밀번호 확인")}
                  </label>
                  <Input
                    id={`${fieldId}-confirm-pw`}
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={t(
                      "admin.confirm_password",
                      "새 비밀번호 확인",
                    )}
                  />
                </div>

                {passwordNotice && (
                  <p
                    role={
                      passwordNotice.statusType === "error" ? "alert" : "status"
                    }
                    className={`text-sm ${
                      passwordNotice.statusType === "error"
                        ? "text-red-500 dark:text-red-400"
                        : "text-green-600 dark:text-green-400"
                    }`}
                  >
                    {passwordNotice.message}
                  </p>
                )}

                <div className="flex justify-end">
                  <Button
                    onClick={handleChangePassword}
                    disabled={isChangingPassword}
                    className="flex items-center gap-2"
                  >
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    {isChangingPassword
                      ? t("common.saving", "저장 중...")
                      : t("admin.change_password_btn", "비밀번호 변경")}
                  </Button>
                </div>
              </div>
            </section>
          </div>
        )}
      </main>
      <Footer />
    </div>
  );
}
