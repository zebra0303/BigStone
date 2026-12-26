import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { todoApi, type Todo } from "@/entities/todo";
import { tryRefreshToken } from "@/shared/lib";

export const TODO_QUERY_KEY = ["todos"];

// Removed redundant Zustand localStorage sync effect; TanStack Query PersistQueryClientProvider owns offline caching
export function useTodos() {
  return useQuery({
    queryKey: TODO_QUERY_KEY,
    queryFn: todoApi.getAll,
  });
}

export function useCreateTodo() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (newTodo: Omit<Todo, "id">) => todoApi.create(newTodo),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
      void tryRefreshToken();
    },
  });
}

export function useUpdateTodoStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, updates }: { id: string; updates: Partial<Todo> }) =>
      todoApi.updateStatus(id, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
      void tryRefreshToken();
    },
  });
}

export function useDeleteTodo() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => todoApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
      void tryRefreshToken();
    },
  });
}

export function useCompleteVirtualTodo() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, targetDate }: { id: string; targetDate: string }) =>
      todoApi.completeVirtual(id, targetDate),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
      void tryRefreshToken();
    },
  });
}

export function useCopyToToday() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => todoApi.copyToToday(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
      void tryRefreshToken();
    },
  });
}

export function useUploadAttachment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ groupId, file }: { groupId: string; file: File }) =>
      todoApi.uploadAttachment(groupId, file),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
      void tryRefreshToken();
    },
  });
}

export function useDeleteAttachment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (attachmentId: string) =>
      todoApi.deleteAttachment(attachmentId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: TODO_QUERY_KEY });
      void tryRefreshToken();
    },
  });
}
