/**
 * ReadStatusButtonGroup Component
 * Trace: spec_id: SPEC-frontend-001, task_id: TASK-read-status-component
 */
import { Box, Button } from '@mui/material';
import type { ReadStatus } from '../api';

interface ReadStatusButtonGroupProps {
  readStatus: ReadStatus;
  onReadStatusChange: (newStatus: ReadStatus) => void;
  size: 'small' | 'large';
  disabled?: boolean;
}

const choices = [
  ['unread', '읽는 중'],
  ['finished', '완독'],
  ['abandoned', '중단'],
] as const;

export function ReadStatusButtonGroup({
  readStatus,
  onReadStatusChange,
  size,
  disabled,
}: ReadStatusButtonGroupProps) {
  return (
    <Box
      role="group"
      aria-label="독서 상태"
      sx={{
        display: 'flex',
        border: 1,
        borderColor: 'text.secondary',
        borderRadius: '24px',
        overflow: 'hidden',
      }}
    >
      {choices.map(([value, label]) => {
        const selected = readStatus === value;
        return (
          <Button
            key={value}
            aria-pressed={selected}
            size={size}
            disabled={disabled}
            onClick={() => {
              if (selected && value === 'unread') return;
              onReadStatusChange(selected ? 'unread' : value);
            }}
            sx={{
              flex: 1,
              px: 0.5,
              minHeight: 46,
              borderRadius: 0,
              color: 'text.primary',
              fontWeight: 500,
              '&[aria-pressed="true"]': {
                bgcolor: 'text.primary',
                color: 'background.default',
                fontWeight: 700,
              },
              '&.Mui-focusVisible': { outlineOffset: -5 },
            }}
          >
            {label}
          </Button>
        );
      })}
    </Box>
  );
}
