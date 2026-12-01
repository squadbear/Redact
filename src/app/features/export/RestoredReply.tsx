import { Copy } from "lucide-react";
import Markdown from "markdown-to-jsx";
import { type ReactNode, useRef, useState } from "react";
import { plural } from "@/app/lib/format";
import { Button, Segmented, Textarea } from "@/app/ui";
import type { RestoreReplyResult } from "@/core/pseudo/restore";
import "./reply-markdown.css";

// A restored reply can hold real names inside a link target, put there by mistake or by a prompt injection. Links are
// therefore shown as text with their address visible, never as something one click sends to a website.
function ReplyLink({ href, children }: { href?: string; children?: ReactNode }) {
  if (href?.startsWith("#")) return <a href={href}>{children}</a>;
  if (!href || !/^https?:\/\//i.test(href)) return <>{children}</>;
  const shown = (() => {
    try {
      return decodeURI(href);
    } catch {
      return href;
    }
  })();
  const sameText =
    typeof children === "string" ? children === shown : Array.isArray(children) && children.join("") === shown;
  return (
    <span>
      {children}
      {!sameText && <span className="text-muted wrap-anywhere"> ({shown})</span>}
    </span>
  );
}

const markdownOptions = {
  disableParsingRawHTML: true,
  preserveFrontmatter: true,
  forceBlock: true,
  overrides: {
    a: ReplyLink,
    // A model reply can reference a tracking URL. Display its caption without fetching the image.
    img: ({ alt }: { alt?: string }) => <span>{alt || "Image"}</span>,
  },
};

type View = "markdown" | "txt";

export function RestoredReply({ result }: { result: RestoreReplyResult & { unknownTokens?: string[] } }) {
  const [view, setView] = useState<View>("markdown");
  const [copyStatus, setCopyStatus] = useState("");
  const raw = useRef<HTMLTextAreaElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(result.text);
      setCopyStatus("Copied.");
    } catch {
      setView("txt");
      setCopyStatus("Use your device’s Copy command to copy the selected text.");
      requestAnimationFrame(() => {
        raw.current?.focus();
        raw.current?.select();
      });
    }
  }

  return (
    <section className="grid min-w-0 gap-3">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-semibold">Restored reply</h2>
        <Segmented<View>
          aria-label="Reply view"
          value={view}
          options={[
            { value: "markdown", label: "Markdown" },
            { value: "txt", label: "TXT" },
          ]}
          onChange={(next) => {
            setView(next);
            setCopyStatus("");
          }}
        />
        <Button size="sm" onClick={() => void copy()}>
          <Copy /> Copy
        </Button>
      </header>
      {view === "markdown" ? (
        <article
          aria-label="Restored reply"
          className="reply-markdown min-w-0 rounded-lg border border-border bg-panel px-4 py-4 text-sm leading-relaxed text-text sm:px-5"
        >
          <Markdown options={markdownOptions}>{result.text}</Markdown>
        </article>
      ) : (
        <Textarea
          aria-label="Restored text"
          ref={raw}
          className="min-h-40 font-mono text-[13px]"
          readOnly
          spellCheck={false}
          value={result.text}
        />
      )}
      <p role="status" className="text-xs text-muted">
        {copyStatus && `${copyStatus} `}
        {result.restored ? `${plural(result.restored, "match", "matches")} restored.` : "No unique matches to restore."}
      </p>
      <RestoreWarnings result={result} />
    </section>
  );
}

/** Problems a reader must see before trusting the restored text. Each leaves the reply as the AI wrote it. */
function RestoreWarnings({ result }: { result: RestoreReplyResult & { unknownTokens?: string[] } }) {
  if (!result.unmapped && !result.ambiguous) return null;
  return (
    <div role="note" className="grid gap-2 rounded-md border border-warn/50 bg-warn/10 p-3 text-xs text-text">
      <ul className="grid list-disc gap-1 pl-4">
        {result.unmapped > 0 && (
          <li>
            {plural(result.unmapped, "unknown placeholder")} left as written. Check that this reply is about the
            documents you shared, and ask the AI to keep placeholders exactly as written.
          </li>
        )}
        {result.ambiguous > 0 && (
          <li>
            {plural(result.ambiguous, "ambiguous match", "ambiguous matches")} left as written because more than one
            original fits.
          </li>
        )}
      </ul>
      {!!result.unknownTokens?.length && (
        <ul aria-label="Unknown placeholders" className="flex flex-wrap gap-2">
          {result.unknownTokens.map((token) => (
            <li key={token}>
              <mark className="rounded bg-warn/15 px-1.5 py-0.5 font-mono text-xs text-text">{token}</mark>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
