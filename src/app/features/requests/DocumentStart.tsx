import { ClipboardPaste } from "lucide-react";
import { useState } from "react";
import { Dropzone, StartScreen } from "@/app/features/onboarding/Onboarding";
import { Button, Dialog, DialogContent, Textarea } from "@/app/ui";

export function DocumentStart({ onAddFiles, onPasteText }: { onAddFiles(): void; onPasteText(): void }) {
  return (
    <StartScreen
      title="Redact documents"
      description="Review the highlights in your originals before sharing the copies."
    >
      <Dropzone onChoose={onAddFiles} />
      <Button className="self-center" variant="ghost" onClick={onPasteText}>
        <ClipboardPaste /> Paste text
      </Button>
    </StartScreen>
  );
}

export function PasteSource({ onAdd, onClose }: { onAdd(file: File): void; onClose(): void }) {
  const [text, setText] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        title="Paste text"
        footer={
          <Button
            variant="primary"
            disabled={!text.trim()}
            onClick={() => {
              onAdd(new File([text], "Pasted text.txt", { type: "text/plain" }));
              onClose();
            }}
          >
            Add to review
          </Button>
        }
      >
        <Textarea
          aria-label="Text to redact"
          className="min-h-44"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </DialogContent>
    </Dialog>
  );
}
