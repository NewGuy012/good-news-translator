import { type FormEvent, useState } from "react";
import { MAX_TEXT_LENGTH } from "../../../shared/protocol.ts";
import type { Strings } from "../../lib/i18n.ts";

interface HostComposerProps {
  translateReady: boolean;
  strings: Strings;
  onSend: (text: string) => Promise<boolean>;
}

export function HostComposer({
  translateReady,
  strings,
  onSend,
}: HostComposerProps) {
  const [textInput, setTextInput] = useState("");
  const [sending, setSending] = useState(false);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const text = textInput.trim();
    if (!text || sending || !translateReady) return;
    setSending(true);
    try {
      const sent = await onSend(text);
      if (sent) setTextInput("");
    } finally {
      setSending(false);
    }
  }

  return (
    <form
      className="composer-bar no-print"
      onSubmit={(e) => void handleSubmit(e)}
    >
      <label htmlFor="host-manual-text" className="sr-only">
        {strings.hostComposerTitle}
      </label>
      <input
        id="host-manual-text"
        type="text"
        value={textInput}
        onChange={(event) => setTextInput(event.target.value)}
        placeholder={
          translateReady
            ? strings.textInputPlaceholder
            : strings.textInputWaitingPlaceholder
        }
        maxLength={MAX_TEXT_LENGTH}
        enterKeyHint="send"
      />
      <button
        type="submit"
        className="btn-primary"
        disabled={!textInput.trim() || sending || !translateReady}
      >
        {strings.sendText}
      </button>
    </form>
  );
}
