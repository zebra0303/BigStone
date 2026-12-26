import { useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { useClickOutside } from "@zebra/core/client";
import { PriorityXi, type TodoPriority } from "@/entities/todo";
import { cn } from "@/shared/lib";

interface PrioritySelectProps {
  value: TodoPriority;
  onChange: (value: TodoPriority) => void;
  className?: string;
}

const PRIORITY_VALUES: TodoPriority[] = ["HIGH", "MEDIUM", "LOW"];

export function PrioritySelect({
  value,
  onChange,
  className,
}: PrioritySelectProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(() =>
    Math.max(0, PRIORITY_VALUES.indexOf(value)),
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Reuse @zebra/core useClickOutside (supports pointerdown and ref-stable handlers)
  useClickOutside(containerRef, () => setIsOpen(false), isOpen);

  const options: { val: TodoPriority; label: string }[] = [
    {
      val: "HIGH",
      label: t("task.priority_high"),
    },
    {
      val: "MEDIUM",
      label: t("task.priority_medium"),
    },
    {
      val: "LOW",
      label: t("task.priority_low"),
    },
  ];

  const selected = options.find((o) => o.val === value) || options[1];

  // Focus the active listbox option when opened or navigated via keyboard
  useEffect(() => {
    if (isOpen) {
      optionRefs.current[focusedIndex]?.focus();
    }
  }, [isOpen, focusedIndex]);

  const openMenu = (index?: number) => {
    const startIdx = index ?? Math.max(0, PRIORITY_VALUES.indexOf(value));
    setFocusedIndex(startIdx);
    setIsOpen(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const currentIdx = Math.max(0, PRIORITY_VALUES.indexOf(value));
        const nextIdx =
          e.key === "ArrowDown"
            ? (currentIdx + 1) % options.length
            : (currentIdx - 1 + options.length) % options.length;
        openMenu(nextIdx);
      }
      return;
    }

    // Keyboard navigation inside the open listbox (WCAG 2.1 listbox pattern)
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setFocusedIndex((prev) => (prev + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setFocusedIndex((prev) => (prev - 1 + options.length) % options.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setFocusedIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setFocusedIndex(options.length - 1);
    }
  };

  return (
    <div
      className={cn("relative", className)}
      ref={containerRef}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (isOpen ? setIsOpen(false) : openMenu())}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label={`${t("task.priority_label", "우선순위")}: ${selected.label}`}
        className="flex h-10 w-full items-center justify-between rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
      >
        <span className="flex items-center gap-2">
          <PriorityXi priority={selected.val} />
          <span className="font-medium text-gray-700 dark:text-gray-200">
            {selected.label}
          </span>
        </span>
        <ChevronDown
          className="h-4 w-4 opacity-50 dark:text-gray-400"
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <div
          role="listbox"
          aria-label={t("task.priority_label", "우선순위")}
          className="absolute top-full left-0 z-50 mt-1 w-full rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 py-1 shadow-lg"
        >
          {options.map((opt, idx) => (
            <button
              key={opt.val}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={opt.val === value}
              onClick={() => {
                onChange(opt.val);
                setIsOpen(false);
                triggerRef.current?.focus();
              }}
              className={cn(
                "flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 focus:bg-gray-100 dark:focus:bg-gray-700 focus:outline-none",
                opt.val === value && "bg-primary/5 dark:bg-primary/10",
              )}
            >
              <PriorityXi priority={opt.val} />
              <span className="font-medium text-gray-700 dark:text-gray-200">
                {opt.label}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
