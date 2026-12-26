import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TodoCreate } from "../TodoCreate";
import { TodoEditModal } from "../TodoEditModal";
import type { Todo } from "@/entities/todo";

const mockCreateMutate = vi.fn();
const mockUpdateMutate = vi.fn();
const mockUploadMutate = vi.fn();
const mockDeleteAttachmentMutate = vi.fn();

vi.mock("../../model/hooks", () => ({
  TODO_QUERY_KEY: ["todos"],
  useCreateTodo: () => ({ mutate: mockCreateMutate, isPending: false }),
  useUpdateTodoStatus: () => ({ mutate: mockUpdateMutate, isPending: false }),
  useUploadAttachment: () => ({ mutate: mockUploadMutate, isPending: false }),
  useDeleteAttachment: () => ({
    mutate: mockDeleteAttachmentMutate,
    isPending: false,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback || key,
  }),
}));

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

describe("TodoCreate modal accessibility & validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders accessible dialog, validates empty title & empty weekly days, and preserves initialDate on recurrence change", () => {
    const onCancel = vi.fn();
    renderWithQuery(
      <TodoCreate initialDate="2099-07-15" onCancel={onCancel} />,
    );

    // Accessible dialog with close button
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "닫기" })).toBeInTheDocument();

    // Switching recurrence to DAILY must preserve the future initialDate instead of resetting to today
    const repeatSelect = screen.getByLabelText("반복");
    fireEvent.change(repeatSelect, { target: { value: "DAILY" } });
    const dateInput = screen.getByLabelText("일자") as HTMLInputElement;
    expect(dateInput.value).toBe("2099-07-15");

    // Empty title validation shows alert and blocks submit
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(screen.getByRole("alert")).toHaveTextContent("제목을 입력해주세요.");
    expect(mockCreateMutate).not.toHaveBeenCalled();

    // Fill title and choose WEEKLY without picking any day -> blocks submit with alert
    fireEvent.change(screen.getByPlaceholderText("task.title_placeholder"), {
      target: { value: "Weekly Review" },
    });
    fireEvent.change(repeatSelect, { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "반복 요일을 하나 이상 선택해주세요.",
    );
    expect(mockCreateMutate).not.toHaveBeenCalled();

    // Close button invokes onCancel
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("TodoEditModal accessibility & date initialization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("initializes dueDate from todo.dueDate (not startDate) and uses ConfirmModal for attachment deletion", () => {
    const onClose = vi.fn();
    const todo: Todo = {
      id: "todo-1",
      groupId: "grp-1",
      title: "Recurring Task",
      description: "Notes",
      isImportant: false,
      priority: "MEDIUM",
      dueDate: new Date(2026, 6, 20), // 2026-07-20
      status: "TODO",
      recurring: {
        type: "DAILY",
        startDate: "2026-01-01",
      },
      attachments: [
        {
          id: "att-1",
          groupId: "grp-1",
          originalName: "spec.pdf",
          filename: "uuid.pdf",
          size: 2048,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
    };

    renderWithQuery(<TodoEditModal todo={todo} onClose={onClose} />);

    // Must initialize from todo.dueDate (2026-07-20), NOT recurring.startDate (2026-01-01)
    const dateInput = screen.getByLabelText("일자") as HTMLInputElement;
    expect(dateInput.value).toBe("2026-07-20");

    // Clicking attachment delete button opens ConfirmModal instead of window.confirm
    const confirmSpy = vi.spyOn(window, "confirm");
    fireEvent.click(
      screen.getByRole("button", { name: "첨부파일 제거: spec.pdf" }),
    );
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(
      screen.getByText("이 첨부파일을 삭제하시겠습니까?"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    expect(mockDeleteAttachmentMutate).toHaveBeenCalledWith(
      "att-1",
      expect.any(Object),
    );
  });
});
