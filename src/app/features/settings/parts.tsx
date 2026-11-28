import { type ReactNode, useCallback, useEffect, useState } from "react";
import { cn } from "@/app/lib/cn";
import { errorMessage } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { Input, type InputProps, toast } from "@/app/ui";
import { type ProjectRecord, type ProjectSettings, services, useProject } from "@/services";

export function SettingsSection({
  title,
  description,
  action,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-end justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-[13px] font-semibold">{title}</h3>
          {description && <p className="text-xs leading-relaxed text-muted">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** One setting: title + description on the left, control on the right. */
export function SettingRow({
  title,
  description,
  control,
  htmlFor,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-6 px-3 py-2.5", className)}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={htmlFor} className="text-[13px] font-medium">
          {title}
        </label>
        {description && <p className="text-xs leading-relaxed text-muted">{description}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{control}</div>
    </div>
  );
}

/** Bordered group of SettingRows with dividers. */
export function SettingCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("divide-y divide-border rounded-lg border border-border bg-panel", className)}>{children}</div>
  );
}

export interface ProjectSettingsHandle {
  project: ProjectRecord | undefined;
  settings: ProjectSettings | undefined;
  update(patch: Partial<ProjectSettings>): void;
}

/** Current collection + its settings; `update` persists through services and reports failures. */
export function useProjectSettings(): ProjectSettingsHandle {
  const projectId = useUi((s) => s.projectId);
  const project = useProject(projectId);
  const update = useCallback(
    (patch: Partial<ProjectSettings>) => {
      if (!projectId) return;
      services.updateProjectSettings(projectId, patch).catch((e: unknown) => {
        toast.error("Couldn't save the setting", { description: errorMessage(e) });
      });
    },
    [projectId],
  );
  return { project, settings: project?.settings, update };
}

/** Text input that keeps a local draft and commits on blur / Enter (avoids a DB write per keystroke). */
export function CommitInput({
  value,
  onCommit,
  validate,
  ...props
}: Omit<InputProps, "value" | "onChange"> & {
  value: string;
  onCommit(v: string): void;
  validate?(v: string): string | undefined;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setDraft(value);
  }, [value]);
  const commit = () => {
    if (draft === value) return;
    const err = validate?.(draft);
    if (err) {
      setError(err);
      return;
    }
    onCommit(draft);
  };
  return (
    <Input
      {...props}
      value={draft}
      aria-invalid={!!error || undefined}
      title={error}
      onChange={(e) => {
        setDraft(e.target.value);
        setError(undefined);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
        if (e.key === "Escape" && draft !== value) {
          e.stopPropagation();
          setDraft(value);
          setError(undefined);
        }
      }}
    />
  );
}

/** Numeric variant of CommitInput with bounds. */
export function NumberInput({
  value,
  min,
  max,
  step = 1,
  onCommit,
  className,
  ...props
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onCommit(v: number): void;
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  return (
    <CommitInput
      {...props}
      inputMode="decimal"
      size="sm"
      className={cn("tnum w-20 text-right", className)}
      value={String(value)}
      validate={(v) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return "Enter a number";
        if (n < min || n > max) return `Between ${min} and ${max}`;
        if (step >= 1 && !Number.isInteger(n)) return "Whole numbers only";
        return undefined;
      }}
      onCommit={(v) => onCommit(Number(v))}
    />
  );
}
