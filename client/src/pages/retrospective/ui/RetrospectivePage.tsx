import { useState, useMemo, useId } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, subDays } from "date-fns";
import {
  CheckCircle,
  XCircle,
  Save,
  Trash2,
  Clock,
  Pin,
  CopyPlus,
} from "lucide-react";
import { Button, ConfirmModal, Skeleton } from "@zebra/core/client";
import { Footer } from "@/widgets/footer";
import { PageHeader } from "@/widgets/page-header";
import { getDateLocale, safeParseDate } from "@/shared/lib";
import { retrospectiveApi, type Retrospective } from "@/entities/retrospective";
import { useToast } from "@/shared/ui";

type PeriodType = "7" | "14" | "30";

const RETROSPECTIVES_QUERY_KEY = ["retrospectives"];

export function RetrospectivePage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useToast((s) => s.showToast);
  const kptIdPrefix = useId();

  const [period, setPeriod] = useState<PeriodType>("7");
  const [keepText, setKeepText] = useState("");
  const [problemText, setProblemText] = useState("");
  const [tryText, setTryText] = useState("");

  // Past retrospectives selection & modal state
  const [activeRetro, setActiveRetro] = useState<Retrospective | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [expandedSection, setExpandedSection] = useState<"tasks" | null>(
    "tasks",
  );

  const periodDays = parseInt(period, 10);
  const defaultEndDate = format(new Date(), "yyyy-MM-dd");
  const defaultStartDate = format(
    subDays(new Date(), periodDays - 1),
    "yyyy-MM-dd",
  );

  // Display loaded retrospective's actual period when viewing a past entry
  const displayStartDate = activeRetro?.periodStart ?? defaultStartDate;
  const displayEndDate = activeRetro?.periodEnd ?? defaultEndDate;

  // Use TanStack Query for retrospective summary & history caching, cancellation, and retry states
  const {
    data: summary,
    isLoading: isSummaryLoading,
    isError: isSummaryError,
    refetch: refetchSummary,
  } = useQuery({
    queryKey: [
      ...RETROSPECTIVES_QUERY_KEY,
      "summary",
      displayStartDate,
      displayEndDate,
    ],
    queryFn: () =>
      retrospectiveApi.getTaskSummary(displayStartDate, displayEndDate),
  });

  const {
    data: pastRetros = [],
    isError: isHistoryError,
    refetch: refetchHistory,
  } = useQuery({
    queryKey: RETROSPECTIVES_QUERY_KEY,
    queryFn: retrospectiveApi.getAll,
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (activeRetro) {
        await retrospectiveApi.update(activeRetro.id, {
          keepText,
          problemText,
          tryText,
        });
        return activeRetro;
      }
      return retrospectiveApi.create({
        periodStart: defaultStartDate,
        periodEnd: defaultEndDate,
        keepText,
        problemText,
        tryText,
      });
    },
    onSuccess: (saved) => {
      setActiveRetro(saved);
      showToast(t("retro.saved", "회고가 저장되었습니다"), "success");
      void queryClient.invalidateQueries({
        queryKey: RETROSPECTIVES_QUERY_KEY,
      });
    },
    onError: () => {
      showToast(t("common.save_failed", "저장 실패"), "error");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => retrospectiveApi.delete(id),
    onSuccess: (_data, deletedId) => {
      if (activeRetro?.id === deletedId) {
        setActiveRetro(null);
        setKeepText("");
        setProblemText("");
        setTryText("");
      }
      showToast(t("retro.deleted", "회고가 삭제되었습니다"), "success");
      void queryClient.invalidateQueries({
        queryKey: RETROSPECTIVES_QUERY_KEY,
      });
    },
    onError: () => {
      showToast(t("common.delete_failed", "삭제 실패"), "error");
    },
  });

  const completionRate = useMemo(() => {
    if (!summary || summary.total === 0) return 0;
    return Math.round((summary.completed / summary.total) * 100);
  }, [summary]);

  // Group tasks by date
  const tasksByDate = useMemo(() => {
    if (!summary) return {};
    const grouped: Record<string, typeof summary.tasks> = {};
    summary.tasks.forEach((task) => {
      if (!grouped[task.dueDate]) grouped[task.dueDate] = [];
      grouped[task.dueDate].push(task);
    });
    return grouped;
  }, [summary]);

  const handleLoadRetro = (retro: Retrospective) => {
    setActiveRetro(retro);
    setKeepText(retro.keepText);
    setProblemText(retro.problemText);
    setTryText(retro.tryText);
  };

  const handleConfirmDeleteRetro = () => {
    if (!deleteTargetId) return;
    const id = deleteTargetId;
    setDeleteTargetId(null);
    deleteMutation.mutate(id);
  };

  const handleNewRetro = () => {
    setActiveRetro(null);
    setKeepText("");
    setProblemText("");
    setTryText("");
  };

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8 space-y-6 min-h-screen">
      <PageHeader
        title={t("retro.title")}
        subtitle={t("retro.subtitle")}
        rightSlot={
          <Button
            variant="outline"
            size="sm"
            onClick={handleNewRetro}
            className="dark:bg-gray-800 dark:border-gray-700"
          >
            {t("retro.new", "새 회고")}
          </Button>
        }
      />

      <main className="space-y-6">
        {/* Period Selector */}
        {!activeRetro && (
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-gray-400" aria-hidden="true" />
            <span className="text-sm text-gray-600 dark:text-gray-400">
              {t("retro.period", "기간")}:
            </span>
            {(["7", "14", "30"] as PeriodType[]).map((p) => (
              <Button
                key={p}
                variant={period === p ? "primary" : "outline"}
                size="xs"
                aria-pressed={period === p}
                onClick={() => setPeriod(p)}
                className="px-3"
                style={
                  period === p
                    ? {
                        backgroundColor: "hsl(var(--primary))",
                        color: "hsl(var(--primary-foreground))",
                      }
                    : {}
                }
              >
                {p}
                {t("retro.days_unit", "일")}
              </Button>
            ))}
          </div>
        )}

        {/* Summary Dashboard */}
        {isSummaryError ? (
          <div
            role="alert"
            className="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/50 dark:bg-red-950/20 p-6 text-center"
          >
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              {t("common.load_error", "데이터를 불러오지 못했습니다.")}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetchSummary()}
            >
              {t("common.retry", "다시 시도")}
            </Button>
          </div>
        ) : isSummaryLoading ? (
          <Skeleton className="h-48 w-full rounded-xl" />
        ) : summary ? (
          <section className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-600 dark:text-gray-300">
                {t("retro.summary", "요약")}
              </h2>
              <span className="text-xs text-gray-400">
                {displayStartDate} ~ {displayEndDate}
              </span>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-3 gap-3">
              <div className="text-center p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                <div className="text-2xl font-bold text-gray-800 dark:text-gray-100">
                  {summary.total}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {t("retro.total", "전체")}
                </div>
              </div>
              <div className="text-center p-3 bg-green-50 dark:bg-green-900/20 rounded-lg">
                <div className="text-2xl font-bold text-green-600 dark:text-green-400">
                  {summary.completed}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {t("retro.completed", "완료")}
                </div>
              </div>
              <div className="text-center p-3 bg-red-50 dark:bg-red-900/20 rounded-lg">
                <div className="text-2xl font-bold text-red-500 dark:text-red-400">
                  {summary.incomplete}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {t("retro.incomplete", "미완료")}
                </div>
              </div>
            </div>

            {/* Progress Bar with WCAG progressbar semantics */}
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-gray-500 dark:text-gray-400">
                  {t("retro.completion_rate", "달성률")}
                </span>
                <span className="font-bold text-gray-700 dark:text-gray-200">
                  {completionRate}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={t("retro.completion_rate", "달성률")}
                aria-valuenow={completionRate}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5"
              >
                <div
                  className="h-2.5 rounded-full transition-all duration-500"
                  style={{
                    width: `${completionRate}%`,
                    backgroundColor: "hsl(var(--primary))",
                  }}
                />
              </div>
            </div>

            {/* Task List (collapsible) */}
            <div>
              <button
                type="button"
                aria-expanded={expandedSection === "tasks"}
                onClick={() =>
                  setExpandedSection(
                    expandedSection === "tasks" ? null : "tasks",
                  )
                }
                className="text-sm font-medium text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100 transition-colors"
              >
                {expandedSection === "tasks" ? "▼" : "▶"}{" "}
                {t("retro.task_list", "일정 목록")}
              </button>
              {expandedSection === "tasks" && (
                <div className="mt-3 space-y-3 max-h-64 overflow-y-auto">
                  {Object.entries(tasksByDate).map(([date, tasks]) => (
                    <div key={date}>
                      <div className="text-xs font-semibold text-gray-400 dark:text-gray-500 mb-1">
                        {format(
                          safeParseDate(date),
                          t("task.date_format", "M월 d일"),
                          {
                            locale: getDateLocale(),
                          },
                        )}
                      </div>
                      {tasks.map((task) => (
                        <div
                          key={task.id}
                          className="flex items-center gap-2 py-1 text-sm"
                        >
                          {task.status === "DONE" ? (
                            <CheckCircle
                              className="h-4 w-4 text-green-500 shrink-0"
                              aria-hidden="true"
                            />
                          ) : task.status === "IN_PROGRESS" ? (
                            <Clock
                              className="h-4 w-4 text-blue-500 shrink-0"
                              aria-hidden="true"
                            />
                          ) : (
                            <XCircle
                              className="h-4 w-4 text-red-400 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span
                            className={`truncate ${task.status === "DONE" ? "text-gray-500 dark:text-gray-400 line-through" : task.status === "IN_PROGRESS" ? "text-blue-600 dark:text-blue-400" : "text-gray-800 dark:text-gray-200"}`}
                          >
                            {task.title}
                          </span>
                          {task.isPinned && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] rounded bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 shrink-0">
                              <Pin className="h-2.5 w-2.5" aria-hidden="true" />
                              {t("task.pinned", "고정")}
                            </span>
                          )}
                          {task.isCopied && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] rounded bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-400 shrink-0">
                              <CopyPlus
                                className="h-2.5 w-2.5"
                                aria-hidden="true"
                              />
                              {t("task.copied", "복사됨")}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        ) : null}

        {/* KPT Writing Section */}
        <div className="space-y-4">
          {/* Keep */}
          <section className="bg-white dark:bg-gray-800 rounded-xl border border-green-200 dark:border-green-900 p-5">
            <h2 className="text-sm font-bold text-green-600 dark:text-green-400 mb-2">
              <label
                htmlFor={`${kptIdPrefix}-keep`}
                className="flex items-center gap-2 cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className="w-6 h-6 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center text-xs"
                >
                  K
                </span>
                Keep - {t("retro.keep_label", "잘한 점, 계속 유지할 것")}
              </label>
            </h2>
            <textarea
              id={`${kptIdPrefix}-keep`}
              value={keepText}
              onChange={(e) => setKeepText(e.target.value)}
              placeholder={t(
                "retro.keep_placeholder",
                "이번 기간에 잘한 점, 앞으로도 계속하고 싶은 것을 적어보세요...",
              )}
              className="w-full min-h-[100px] p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-sm text-gray-800 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-green-300 dark:focus:ring-green-800 resize-y"
            />
          </section>

          {/* Problem */}
          <section className="bg-white dark:bg-gray-800 rounded-xl border border-red-200 dark:border-red-900 p-5">
            <h2 className="text-sm font-bold text-red-500 dark:text-red-400 mb-2">
              <label
                htmlFor={`${kptIdPrefix}-problem`}
                className="flex items-center gap-2 cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className="w-6 h-6 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center text-xs"
                >
                  P
                </span>
                Problem - {t("retro.problem_label", "아쉬운 점, 문제였던 것")}
              </label>
            </h2>
            <textarea
              id={`${kptIdPrefix}-problem`}
              value={problemText}
              onChange={(e) => setProblemText(e.target.value)}
              placeholder={t(
                "retro.problem_placeholder",
                "아쉬웠던 점, 개선이 필요하다고 느낀 것을 적어보세요...",
              )}
              className="w-full min-h-[100px] p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-sm text-gray-800 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-red-300 dark:focus:ring-red-800 resize-y"
            />
          </section>

          {/* Try */}
          <section className="bg-white dark:bg-gray-800 rounded-xl border border-blue-200 dark:border-blue-900 p-5">
            <h2 className="text-sm font-bold text-blue-600 dark:text-blue-400 mb-2">
              <label
                htmlFor={`${kptIdPrefix}-try`}
                className="flex items-center gap-2 cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className="w-6 h-6 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-xs"
                >
                  T
                </span>
                Try - {t("retro.try_label", "다음에 시도할 개선 사항")}
              </label>
            </h2>
            <textarea
              id={`${kptIdPrefix}-try`}
              value={tryText}
              onChange={(e) => setTryText(e.target.value)}
              placeholder={t(
                "retro.try_placeholder",
                "다음 기간에 새롭게 시도하거나 개선하고 싶은 것을 적어보세요...",
              )}
              className="w-full min-h-[100px] p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-sm text-gray-800 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-300 dark:focus:ring-blue-800 resize-y"
            />
          </section>

          {/* Save Button */}
          <div className="flex justify-end">
            <Button
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
              className="flex items-center gap-2"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              {saveMutation.isPending
                ? t("common.saving", "저장 중...")
                : t("common.save", "저장")}
            </Button>
          </div>
        </div>

        {/* Past Retrospectives */}
        {isHistoryError ? (
          <div
            role="alert"
            className="flex items-center justify-between rounded-lg border border-red-200 dark:border-red-900 bg-red-50/50 dark:bg-red-950/20 p-4"
          >
            <span className="text-sm text-red-600 dark:text-red-400">
              {t("common.load_error", "데이터를 불러오지 못했습니다.")}
            </span>
            <Button
              variant="outline"
              size="xs"
              onClick={() => void refetchHistory()}
            >
              {t("common.retry", "다시 시도")}
            </Button>
          </div>
        ) : (
          pastRetros.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-gray-600 dark:text-gray-300">
                {t("retro.history", "지난 회고")}
              </h2>
              {pastRetros.map((retro) => (
                <div
                  key={retro.id}
                  className={`flex items-center justify-between p-3 rounded-lg border transition-colors ${
                    activeRetro?.id === retro.id
                      ? "border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/20"
                      : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700/50"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleLoadRetro(retro)}
                    className="flex-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                  >
                    <div className="text-sm font-medium text-gray-800 dark:text-gray-200">
                      {retro.periodStart} ~ {retro.periodEnd}
                    </div>
                    <div className="text-xs text-gray-400 mt-0.5">
                      {t("retro.created_at", "작성")}:{" "}
                      {format(new Date(retro.createdAt), "yyyy-MM-dd HH:mm")}
                    </div>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("common.delete", "삭제")}
                    onClick={() => setDeleteTargetId(retro.id)}
                    className="h-7 w-7 text-gray-400 hover:text-red-500 shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </section>
          )
        )}
      </main>

      <ConfirmModal
        isOpen={deleteTargetId !== null}
        title={t("common.delete", "삭제")}
        message={t("retro.delete_confirm", "이 회고를 삭제하시겠습니까?")}
        variant="danger"
        confirmLabel={t("common.delete", "삭제")}
        cancelLabel={t("common.cancel", "취소")}
        onConfirm={handleConfirmDeleteRetro}
        onCancel={() => setDeleteTargetId(null)}
      />

      <Footer />
    </div>
  );
}
