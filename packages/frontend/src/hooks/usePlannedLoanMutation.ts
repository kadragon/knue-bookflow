import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, createPlannedLoan, type PlannedLoanPayload } from '../api';
import type { FeedbackState } from '../components/FeedbackSnackbar';

// Trace: spec_id: SPEC-loan-plan-001, task_id: TASK-043

interface UsePlannedLoanMutationOptions {
  successMessage?: string;
}

export function usePlannedLoanMutation(
  options: UsePlannedLoanMutationOptions = {},
) {
  const { successMessage = '대출 예정에 추가했어요.' } = options;
  const queryClient = useQueryClient();

  const [feedback, setFeedback] = useState<FeedbackState>({
    open: false,
    message: '',
    severity: 'success',
  });

  const mutation = useMutation({
    mutationFn: (payload: PlannedLoanPayload) => createPlannedLoan(payload),
    onSuccess: async () => {
      // Refresh the 대출 예정 list so a book added from another page is visible
      // when the user opens it within the list's staleTime. A load that began
      // before the add would mark its older answer as fresh, so stop it first.
      await queryClient.cancelQueries({ queryKey: ['planned-loans'] });
      queryClient.invalidateQueries({ queryKey: ['planned-loans'] });
      setFeedback({ open: true, message: successMessage, severity: 'success' });
    },
    onError: (error) => {
      const message =
        error instanceof ApiError && error.code === 'DUPLICATE_PLANNED_LOAN'
          ? '이미 대출 예정에 있습니다.'
          : error instanceof Error
            ? error.message
            : '등록에 실패했습니다.';
      setFeedback({ open: true, message, severity: 'error' });
    },
  });

  const closeFeedback = () => setFeedback((prev) => ({ ...prev, open: false }));

  return {
    mutate: mutation.mutate,
    isPending: mutation.isPending,
    feedback,
    closeFeedback,
  };
}
