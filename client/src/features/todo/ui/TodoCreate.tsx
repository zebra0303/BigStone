import React, { useState, useRef, useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import {
  todoApi,
  type RecurringType,
  type TodoStatus,
  type RecurringEndOption,
  type TodoPriority,
} from "@/entities/todo";
import { useCreateTodo, TODO_QUERY_KEY } from "../model/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Input, Modal, Textarea } from "@zebra/core/client";
import { Select, useToast } from "@/shared/ui";
import { PrioritySelect } from "./PrioritySelect";
import { format } from "date-fns";
import { X, Paperclip, Loader2, Pin } from "lucide-react";
import { getNextValidDueDate, getErrorMessage, cn } from "@/shared/lib";

interface TodoCreateProps {
  initialDate?: string;
  onSuccess?: () => void;
  onCancel?: () => void;
}

/** Parse numeric form inputs safely without ever storing NaN in state. */
function parseClampedInt(
  raw: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function TodoCreate({
  initialDate,
  onSuccess,
  onCancel,
}: TodoCreateProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const createTodo = useCreateTodo();
  const showToast = useToast((s) => s.showToast);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const formId = useId();

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TodoPriority>("MEDIUM");
  const [errors, setErrors] = useState<{ title?: string; weeklyDays?: string }>(
    {},
  );
  const [dueDate, setDueDate] = useState(
    initialDate || format(new Date(), "yyyy-MM-dd"),
  );
  // Track latest dueDate in ref so recurrence edits anchor on the user's chosen date instead of resetting to today
  const dueDateRef = useRef(dueDate);
  useEffect(() => {
    dueDateRef.current = dueDate;
  }, [dueDate]);

  const [recurring, setRecurring] = useState<RecurringType>("NONE");
  const [weeklyDays, setWeeklyDays] = useState<number[]>([]);

  // Advanced Recurring
  const [endOption, setEndOption] = useState<RecurringEndOption>("NONE");
  const [endDate, setEndDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [endOccurrences, setEndOccurrences] = useState<number>(10);

  const [monthlyType, setMonthlyType] = useState<"DATE" | "NTH">("DATE");
  const [monthlyDay, setMonthlyDay] = useState<number>(1);
  const [monthlyNthWeek, setMonthlyNthWeek] = useState<number>(1);
  const [monthlyDayOfWeek, setMonthlyDayOfWeek] = useState<number>(0);

  const [yearlyMonth, setYearlyMonth] = useState<number>(
    new Date().getMonth() + 1,
  );
  const [yearlyDay, setYearlyDay] = useState<number>(new Date().getDate());

  const [files, setFiles] = useState<File[]>([]);
  const [isUploading, setIsUploading] = useState(false);

  const [isPinned, setIsPinned] = useState(false);

  const [slackEnabled, setSlackEnabled] = useState(false);
  const [slackTime, setSlackTime] = useState("09:00");

  const DAYS_OF_WEEK = [
    { value: 0, label: t("common.days.sun", "일") },
    { value: 1, label: t("common.days.mon", "월") },
    { value: 2, label: t("common.days.tue", "화") },
    { value: 3, label: t("common.days.wed", "수") },
    { value: 4, label: t("common.days.thu", "목") },
    { value: 5, label: t("common.days.fri", "금") },
    { value: 6, label: t("common.days.sat", "토") },
  ];

  // Auto-focus title input when modal mounts
  useEffect(() => {
    titleInputRef.current?.focus();
  }, []);

  // Sync dueDate with recurrence rules using the user's selected/initial dueDate as anchor
  useEffect(() => {
    if (recurring === "NONE") return;
    const nextDate = getNextValidDueDate(dueDateRef.current, {
      type: recurring,
      weeklyDays: recurring === "WEEKLY" ? weeklyDays : undefined,
      monthlyDay:
        recurring === "MONTHLY" && monthlyType === "DATE"
          ? monthlyDay
          : undefined,
      monthlyNthWeek:
        recurring === "MONTHLY" && monthlyType === "NTH"
          ? monthlyNthWeek
          : undefined,
      monthlyDayOfWeek:
        recurring === "MONTHLY" && monthlyType === "NTH"
          ? monthlyDayOfWeek
          : undefined,
      yearlyMonth: recurring === "YEARLY" ? yearlyMonth : undefined,
      yearlyDay: recurring === "YEARLY" ? yearlyDay : undefined,
    });
    const nextDateStr = format(nextDate, "yyyy-MM-dd");
    if (nextDateStr !== dueDateRef.current) {
      setDueDate(nextDateStr);
    }
  }, [
    recurring,
    weeklyDays,
    monthlyType,
    monthlyDay,
    monthlyNthWeek,
    monthlyDayOfWeek,
    yearlyMonth,
    yearlyDay,
  ]);

  const handleDayToggle = (day: number) => {
    setWeeklyDays((prev) => {
      const next = prev.includes(day)
        ? prev.filter((d) => d !== day)
        : [...prev, day];
      if (next.length > 0) {
        setErrors((e) => ({ ...e, weeklyDays: undefined }));
      }
      return next;
    });
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const newFiles = Array.from(e.target.files);
    const validFiles = newFiles.filter((f) => {
      if (f.size > 10 * 1024 * 1024) {
        showToast(
          t("task.file_size_limit", "파일 크기는 10MB를 초과할 수 없습니다."),
          "error",
        );
        return false;
      }
      return true;
    });
    setFiles((prev) => [...prev, ...validFiles]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileRemove = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!title.trim()) {
      setErrors({ title: t("task.title_required", "제목을 입력해주세요.") });
      titleInputRef.current?.focus();
      return;
    }

    // Require at least one selected weekday for WEEKLY recurring tasks
    if (!isPinned && recurring === "WEEKLY" && weeklyDays.length === 0) {
      setErrors({
        weeklyDays: t(
          "task.weekly_days_required",
          "반복 요일을 하나 이상 선택해주세요.",
        ),
      });
      return;
    }

    if (createTodo.isPending || isUploading) return;

    createTodo.mutate(
      {
        title: title.trim(),
        description: description.trim(),
        isImportant: priority === "HIGH", // legacy fallback
        isPinned,
        priority,
        dueDate: getNextValidDueDate(dueDate, {
          type: recurring,
          weeklyDays: recurring === "WEEKLY" ? weeklyDays : undefined,
          monthlyDay:
            recurring === "MONTHLY" && monthlyType === "DATE"
              ? monthlyDay
              : undefined,
          monthlyNthWeek:
            recurring === "MONTHLY" && monthlyType === "NTH"
              ? monthlyNthWeek
              : undefined,
          monthlyDayOfWeek:
            recurring === "MONTHLY" && monthlyType === "NTH"
              ? monthlyDayOfWeek
              : undefined,
          yearlyMonth: recurring === "YEARLY" ? yearlyMonth : undefined,
          yearlyDay: recurring === "YEARLY" ? yearlyDay : undefined,
        }),
        status: "TODO" as TodoStatus,
        slackNotification: {
          enabled: slackEnabled,
          time: slackTime,
        },
        recurring: {
          type: recurring,
          weeklyDays: recurring === "WEEKLY" ? weeklyDays : undefined,
          monthlyDay:
            recurring === "MONTHLY" && monthlyType === "DATE"
              ? monthlyDay
              : undefined,
          monthlyNthWeek:
            recurring === "MONTHLY" && monthlyType === "NTH"
              ? monthlyNthWeek
              : undefined,
          monthlyDayOfWeek:
            recurring === "MONTHLY" && monthlyType === "NTH"
              ? monthlyDayOfWeek
              : undefined,
          yearlyMonth: recurring === "YEARLY" ? yearlyMonth : undefined,
          yearlyDay: recurring === "YEARLY" ? yearlyDay : undefined,
          startDate: recurring !== "NONE" ? dueDate : undefined,
          endOption: recurring !== "NONE" ? endOption : "NONE",
          endDate: endOption === "DATE" ? endDate : undefined,
          endOccurrences:
            endOption === "OCCURRENCES" ? endOccurrences : undefined,
        },
      },
      {
        onSuccess: async (data) => {
          if (files.length > 0 && data?.groupId) {
            setIsUploading(true);
            try {
              for (const file of files) {
                await todoApi.uploadAttachment(data.groupId, file);
              }
              queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
            } catch (err) {
              console.error("Failed to upload attachments", err);
              showToast(
                t("task.upload_failed", "일부 첨부파일 업로드에 실패했습니다."),
                "error",
              );
            } finally {
              setIsUploading(false);
            }
          }

          // Reset form and focus title for UX (Continuous entry)
          setTitle("");
          setDescription("");
          setPriority("MEDIUM");
          setDueDate(format(new Date(), "yyyy-MM-dd"));
          setRecurring("NONE");
          setWeeklyDays([]);
          setMonthlyType("DATE");
          setMonthlyDay(1);
          setMonthlyNthWeek(1);
          setMonthlyDayOfWeek(0);
          setYearlyMonth(new Date().getMonth() + 1);
          setYearlyDay(new Date().getDate());
          setEndOption("NONE");
          setEndDate(format(new Date(), "yyyy-MM-dd"));
          setEndOccurrences(10);
          setFiles([]);
          setIsPinned(false);
          setSlackEnabled(false);
          setSlackTime("09:00");
          setErrors({});

          if (onSuccess) {
            onSuccess();
          } else {
            titleInputRef.current?.focus();
          }
        },
        onError: (err) => {
          showToast(
            getErrorMessage(err, t("common.save_failed", "저장 실패")),
            "error",
          );
        },
      },
    );
  };

  return (
    <Modal
      isOpen={true}
      onClose={onCancel ?? (() => undefined)}
      title={t("home.add_task")}
      closeLabel={t("common.close", "닫기")}
      className="max-w-2xl"
    >
      <form
        id={formId}
        onSubmit={handleSubmit}
        className="flex flex-col gap-5 pt-1"
      >
        <div className="flex flex-col gap-4 sm:flex-row items-start">
          <div className="flex-1 w-full flex flex-col gap-1.5">
            <Input
              ref={titleInputRef}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (e.target.value.trim())
                  setErrors((prev) => ({ ...prev, title: undefined }));
              }}
              placeholder={t("task.title_placeholder")}
              aria-label={t("task.title_placeholder")}
              aria-invalid={Boolean(errors.title)}
              className={cn(
                "w-full",
                errors.title &&
                  "border-red-500 focus:ring-red-500 dark:border-red-500",
              )}
            />
            {errors.title && (
              <span
                role="alert"
                className="text-xs text-red-500 font-medium px-1 animate-in fade-in slide-in-from-top-1"
              >
                {errors.title}
              </span>
            )}
          </div>
          <PrioritySelect
            value={priority}
            onChange={(val) => setPriority(val)}
            className="w-full sm:w-32 shrink-0"
          />
        </div>

        <div className="flex flex-col gap-2">
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("task.desc_placeholder")}
            aria-label={t("task.desc_placeholder")}
            className="resize-y min-h-[100px]"
          />

          {/* Attachment Section */}
          <div className="flex items-center gap-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-gray-600 dark:text-gray-400 flex items-center gap-1.5"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading || createTodo.isPending}
            >
              {isUploading ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Paperclip className="h-4 w-4" aria-hidden="true" />
              )}
              {t("task.attach_file", "파일 첨부")}
            </Button>
            <input
              type="file"
              ref={fileInputRef}
              className="hidden"
              multiple
              onChange={handleFileUpload}
            />
          </div>

          {/* Attachment List */}
          {files.length > 0 && (
            <div className="mt-3 flex flex-col gap-2">
              {files.map((file, idx) => (
                <div
                  key={`${file.name}-${idx}`}
                  className="flex items-center justify-between bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md p-2 text-sm"
                >
                  <div className="flex items-center gap-2 overflow-hidden">
                    <Paperclip
                      className="h-4 w-4 text-gray-400 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-gray-700 dark:text-gray-300 truncate">
                      {file.name}
                    </span>
                    <span className="text-gray-400 text-xs shrink-0">
                      ({(file.size / 1024).toFixed(1)} KB)
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-gray-400 hover:text-red-500"
                    aria-label={`${t("task.remove_attachment", "첨부파일 제거")}: ${file.name}`}
                    onClick={() => handleFileRemove(idx)}
                    disabled={isUploading || createTodo.isPending}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Pin toggle - pinned tasks show at top every day until done */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-pressed={isPinned}
            onClick={() => {
              const next = !isPinned;
              setIsPinned(next);
              if (next) {
                setRecurring("NONE");
                setErrors((prev) => ({ ...prev, weeklyDays: undefined }));
              }
            }}
            className={cn(
              "flex items-center gap-2 px-3 py-2 rounded-lg border text-sm font-medium transition-all",
              isPinned
                ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                : "border-gray-200 bg-white text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 hover:border-gray-300 dark:hover:border-gray-600",
            )}
          >
            <Pin
              className={cn("h-4 w-4", isPinned && "fill-current")}
              aria-hidden="true"
            />
            {t("task.pin", "고정")}
          </button>
          {isPinned && (
            <span className="text-xs text-gray-500 dark:text-gray-400">
              {t("task.pin_desc", "완료할 때까지 매일 상단에 표시")}
            </span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-4 items-end sm:items-center">
          <div className="w-full sm:w-auto flex-1 sm:flex-none">
            <label
              htmlFor={`${formId}-due-date`}
              className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1.5 block uppercase tracking-wider"
            >
              {isPinned
                ? t("task.pin_start_date", "시작일")
                : t("common.date", "일자")}
            </label>
            <Input
              id={`${formId}-due-date`}
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full sm:w-40 [color-scheme:light] dark:[color-scheme:dark]"
            />
          </div>
          {!isPinned && (
            <div className="w-full sm:w-auto flex-1 sm:flex-none">
              <label
                htmlFor={`${formId}-repeat`}
                className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1.5 block uppercase tracking-wider"
              >
                {t("common.repeat", "반복")}
              </label>
              <Select
                id={`${formId}-repeat`}
                value={recurring}
                onChange={(e) => {
                  const nextType = e.target.value as RecurringType;
                  setRecurring(nextType);
                  setErrors((prev) => ({ ...prev, weeklyDays: undefined }));
                }}
                className="w-full sm:w-40"
              >
                <option value="NONE">{t("task.repeat_none")}</option>
                <option value="DAILY">{t("task.repeat_daily")}</option>
                <option value="WEEKLY">{t("task.repeat_weekly")}</option>
                <option value="MONTHLY">{t("task.repeat_monthly")}</option>
                <option value="YEARLY">{t("task.repeat_yearly")}</option>
              </Select>
            </div>
          )}
        </div>

        {recurring === "WEEKLY" && (
          <div className="flex flex-col gap-1.5 mt-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300 mr-2">
                {t("task.repeat_days", "반복 요일:")}
              </span>
              {DAYS_OF_WEEK.map((day) => (
                <button
                  key={day.value}
                  type="button"
                  aria-pressed={weeklyDays.includes(day.value)}
                  onClick={() => handleDayToggle(day.value)}
                  className={`h-8 w-8 rounded-full text-sm font-medium transition-colors ${
                    weeklyDays.includes(day.value)
                      ? "bg-primary text-primary-foreground"
                      : "bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700"
                  }`}
                >
                  {day.label}
                </button>
              ))}
            </div>
            {errors.weeklyDays && (
              <span role="alert" className="text-xs text-red-500 font-medium">
                {errors.weeklyDays}
              </span>
            )}
          </div>
        )}

        {recurring === "MONTHLY" && (
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            <span className="text-sm font-medium text-gray-700 dark:text-gray-300 mr-2">
              {t("task.repeat_monthly_label", "매월:")}
            </span>
            <Select
              value={monthlyType}
              onChange={(e) => setMonthlyType(e.target.value as "DATE" | "NTH")}
              className="w-32 bg-white dark:bg-gray-800"
            >
              <option value="DATE">
                {t("task.monthly_type_date", "특정 일자")}
              </option>
              <option value="NTH">
                {t("task.monthly_type_nth", "특정 요일")}
              </option>
            </Select>

            {monthlyType === "DATE" ? (
              <div className="flex items-center gap-1">
                <Input
                  type="number"
                  min={1}
                  max={31}
                  value={monthlyDay}
                  onChange={(e) =>
                    setMonthlyDay(
                      parseClampedInt(e.target.value, 1, 31, monthlyDay),
                    )
                  }
                  className="w-20"
                />
                <span className="text-sm text-gray-600 dark:text-gray-400">
                  {t("common.day_unit", "일")}
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-1">
                <Select
                  value={monthlyNthWeek}
                  onChange={(e) =>
                    setMonthlyNthWeek(
                      parseClampedInt(e.target.value, 1, 5, monthlyNthWeek),
                    )
                  }
                  className="w-24 bg-white dark:bg-gray-800"
                >
                  <option value={1}>{t("task.nth_1", "첫째 주")}</option>
                  <option value={2}>{t("task.nth_2", "둘째 주")}</option>
                  <option value={3}>{t("task.nth_3", "셋째 주")}</option>
                  <option value={4}>{t("task.nth_4", "넷째 주")}</option>
                  <option value={5}>{t("task.nth_5", "마지막 주")}</option>
                </Select>
                <Select
                  value={monthlyDayOfWeek}
                  onChange={(e) =>
                    setMonthlyDayOfWeek(
                      parseClampedInt(e.target.value, 0, 6, monthlyDayOfWeek),
                    )
                  }
                  className="w-24 bg-white dark:bg-gray-800"
                >
                  {DAYS_OF_WEEK.map((day) => (
                    <option key={day.value} value={day.value}>
                      {day.label}
                      {t("common.day_suffix", "요일")}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        )}

        {recurring === "YEARLY" && (
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            <span className="text-sm font-medium text-gray-700 dark:text-gray-300 mx-1">
              {t("task.repeat_yearly_label", "매년:")}
            </span>
            <div className="flex items-center gap-1">
              <Input
                type="number"
                min={1}
                max={12}
                value={yearlyMonth}
                onChange={(e) =>
                  setYearlyMonth(
                    parseClampedInt(e.target.value, 1, 12, yearlyMonth),
                  )
                }
                className="w-16"
              />
              <span className="text-sm text-gray-600 dark:text-gray-400">
                {t("common.month_unit", "월")}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Input
                type="number"
                min={1}
                max={31}
                value={yearlyDay}
                onChange={(e) =>
                  setYearlyDay(
                    parseClampedInt(e.target.value, 1, 31, yearlyDay),
                  )
                }
                className="w-16"
              />
              <span className="text-sm text-gray-600 dark:text-gray-400">
                {t("common.day_unit", "일")}
              </span>
            </div>
          </div>
        )}

        {recurring !== "NONE" && (
          <div className="flex flex-col gap-3 mt-4 border-t border-gray-100 dark:border-gray-800 pt-4">
            <div className="flex bg-gray-50 dark:bg-gray-800 p-4 rounded-lg flex-col gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <label
                  htmlFor={`${formId}-end-option`}
                  className="text-sm font-medium text-gray-700 dark:text-gray-300 w-20 shrink-0"
                >
                  {t("task.end_condition_label", "종료 조건:")}
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    id={`${formId}-end-option`}
                    value={endOption}
                    onChange={(e) =>
                      setEndOption(e.target.value as RecurringEndOption)
                    }
                    className="w-32 bg-white dark:bg-gray-900"
                  >
                    <option value="NONE">{t("task.end_condition_none")}</option>
                    <option value="DATE">{t("task.end_condition_date")}</option>
                    <option value="OCCURRENCES">
                      {t("task.end_condition_count")}
                    </option>
                  </Select>

                  {endOption === "DATE" && (
                    <Input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="w-40 bg-white dark:bg-gray-900 [color-scheme:light] dark:[color-scheme:dark]"
                    />
                  )}

                  {endOption === "OCCURRENCES" && (
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min={1}
                        max={1000}
                        value={endOccurrences}
                        onChange={(e) =>
                          setEndOccurrences(
                            parseClampedInt(
                              e.target.value,
                              1,
                              1000,
                              endOccurrences,
                            ),
                          )
                        }
                        className="w-20 bg-white dark:bg-gray-900"
                      />
                      <span className="text-sm text-gray-600 dark:text-gray-400">
                        {t("task.end_occurrences_suffix", "회 반복 후 종료")}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Slack Notification Section */}
        <div className="flex flex-col gap-3 mt-2 border-t border-gray-100 dark:border-gray-800 pt-4">
          <div className="flex bg-blue-50/50 dark:bg-blue-900/10 p-4 rounded-lg flex-col gap-4 border border-blue-100 dark:border-blue-900/20">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="flex items-center gap-3 w-40 shrink-0">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id={`${formId}-slack-enabled`}
                    checked={slackEnabled}
                    onChange={(e) => setSlackEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary dark:border-gray-700 dark:bg-gray-800"
                  />
                  <label
                    htmlFor={`${formId}-slack-enabled`}
                    className="text-sm font-semibold text-gray-700 dark:text-gray-200 cursor-pointer"
                  >
                    {t("task.slack_notification", "슬랙 알림 받기")}
                  </label>
                </div>
              </div>

              {slackEnabled && (
                <div className="flex items-center gap-2 animate-in fade-in slide-in-from-left-2 duration-200">
                  <label
                    htmlFor={`${formId}-slack-time`}
                    className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider"
                  >
                    {t("task.notification_time", "알림 시간:")}
                  </label>
                  <Input
                    id={`${formId}-slack-time`}
                    type="time"
                    value={slackTime}
                    onChange={(e) => setSlackTime(e.target.value)}
                    className="w-32 bg-white dark:bg-gray-900 [color-scheme:light] dark:[color-scheme:dark]"
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer actions associated directly with the form */}
        <div className="pt-4 border-t border-gray-100 dark:border-gray-800 flex justify-end gap-3">
          {onCancel && (
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
              className="dark:bg-gray-800 dark:border-gray-700 dark:text-gray-100"
            >
              {t("common.cancel")}
            </Button>
          )}
          <Button
            type="submit"
            form={formId}
            disabled={createTodo.isPending || isUploading}
          >
            {createTodo.isPending || isUploading
              ? t("common.saving", "저장 중...")
              : t("common.save", "저장")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
