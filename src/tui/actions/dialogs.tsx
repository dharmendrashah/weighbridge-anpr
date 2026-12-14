import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { AdminSide } from '../../admin-contract/index.js';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const NEWLINE = /[\r\n]/;

function Frame({
  title,
  color,
  children,
}: {
  title: string;
  color?: string;
  children: React.ReactNode;
}) {
  return (
    <Box
      flexDirection="column"
      borderStyle="double"
      paddingX={1}
      {...(color === undefined ? {} : { borderColor: color })}
    >
      <Text bold {...(color === undefined ? {} : { color })}>
        {title}
      </Text>
      {children}
    </Box>
  );
}

/** `y` confirms, anything else cancels. */
export function Confirm({
  title,
  danger,
  onYes,
  onCancel,
}: {
  title: string;
  danger: boolean;
  onYes: () => void;
  onCancel: () => void;
}) {
  useInput((input) => {
    if (input.toLowerCase() === 'y') onYes();
    else onCancel();
  });
  return (
    <Frame title={title} {...(danger ? { color: 'red' } : {})}>
      <Text>[y] confirm, any other key cancels</Text>
    </Frame>
  );
}

/** `y` for yes, `n` for no, anything else cancels the whole action. */
export function YesNo({
  title,
  onAnswer,
  onCancel,
}: {
  title: string;
  onAnswer: (yes: boolean) => void;
  onCancel: () => void;
}) {
  useInput((input) => {
    const answer = input.toLowerCase();
    if (answer === 'y') onAnswer(true);
    else if (answer === 'n') onAnswer(false);
    else onCancel();
  });
  return (
    <Frame title={title}>
      <Text>[y] yes [n] no any other key cancels</Text>
    </Frame>
  );
}

export function PickSide({
  title,
  onPick,
  onCancel,
}: {
  title: string;
  onPick: (side: AdminSide) => void;
  onCancel: () => void;
}) {
  useInput((input) => {
    const side = input.toLowerCase();
    if (side === 'l') onPick('LEFT');
    else if (side === 'r') onPick('RIGHT');
    else onCancel();
  });
  return (
    <Frame title={title}>
      <Text>[L] left [R] right any other key cancels</Text>
    </Frame>
  );
}

/** A line of text. Enter submits, Escape cancels. Control keys are ignored. */
export function TextPrompt({
  title,
  hint,
  onSubmit,
  onCancel,
  danger = false,
  accept,
}: {
  title: string;
  hint: string;
  onSubmit: (text: string) => void;
  onCancel: () => void;
  danger?: boolean;
  /** When set, Enter only submits if this holds; otherwise the prompt cancels. */
  accept?: (text: string) => boolean;
}) {
  const [text, setText] = useState('');
  useInput((input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }
    if (key.backspace || key.delete) {
      setText((t) => t.slice(0, -1));
      return;
    }
    if (key.ctrl || key.meta) return;
    // A paste arrives as one chunk, a trailing newline included. Control characters never get in.
    const submit = key.return || NEWLINE.test(input);
    const typed = text + (input.split(NEWLINE)[0] ?? '').replace(CONTROL, '');
    if (submit) {
      if (accept && !accept(typed)) onCancel();
      else onSubmit(typed);
    } else setText(typed);
  });
  return (
    <Frame title={title} {...(danger ? { color: 'red' } : {})}>
      <Text>
        {text}
        <Text inverse> </Text>
      </Text>
      <Text dimColor>{hint}</Text>
    </Frame>
  );
}

/** Any key closes it. */
export function Overlay({
  title,
  lines,
  onClose,
}: {
  title: string;
  lines: readonly string[];
  onClose: () => void;
}) {
  useInput(() => {
    onClose();
  });
  return (
    <Frame title={title}>
      {lines.map((line, i) => (
        <Text key={i}>{line}</Text>
      ))}
      <Text dimColor>any key closes</Text>
    </Frame>
  );
}
