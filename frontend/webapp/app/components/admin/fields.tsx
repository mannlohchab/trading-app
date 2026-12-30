// Form pieces shared by the admin dialogs.
import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { generatePassword } from "../../lib/admin";
import { Button } from "../ui/Button";

export const FIELD =
  "h-8 rounded-[7px] border border-ex-border-strong bg-ex-panel px-2.5 text-body text-ex-text outline-none placeholder:text-ex-muted hover:border-ex-field focus-visible:border-ex-accent-soft aria-invalid:border-ex-down";

export function Field({ label, error, className = "", ...input }: { label: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="mb-1 block text-label text-ex-muted">
        {label}
      </label>
      <input id={id} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} className={`${FIELD} w-full ${className}`} {...input} />
      {error && (
        <p id={`${id}-error`} className="mt-1 text-label text-ex-down">
          {error}
        </p>
      )}
    </div>
  );
}

/** Shown as text: the administrator has to read it to pass it on. */
export function PasswordField({ value, onChange, error }: { value: string; onChange: (value: string) => void; error?: string }) {
  return (
    <div className="flex items-start gap-2">
      <Field
        label="Password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        error={error}
        className="font-mono"
        placeholder="At least 8 characters"
        minLength={8}
        maxLength={128}
        required
        autoComplete="off"
        spellCheck={false}
      />
      <Button className="mt-5" onClick={() => onChange(generatePassword())}>
        Generate
      </Button>
    </div>
  );
}

/** The one time the sign-in details can be read: only a hash is stored. */
export function Credentials({ email, password, children }: { email: string; password: string; children?: ReactNode }) {
  const [copied, setCopied] = useState<"yes" | "failed">();
  return (
    <div className="space-y-3">
      <p className="text-body text-ex-text-2">Copy these now and pass them on. The password can't be shown again.</p>
      <dl className="space-y-2 rounded-lg border border-ex-border bg-ex-panel p-3 text-body">
        <div>
          <dt className="text-label text-ex-muted">Email</dt>
          <dd className="select-all break-all text-ex-text">{email}</dd>
        </div>
        <div>
          <dt className="text-label text-ex-muted">Password</dt>
          <dd className="select-all break-all font-mono text-ex-text">{password}</dd>
        </div>
      </dl>
      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(`Email: ${email}\nPassword: ${password}`);
              setCopied("yes");
            } catch {
              setCopied("failed");
            }
          }}
        >
          {copied === "yes" ? "Copied" : "Copy both"}
        </Button>
        {children}
        <span role="status" className="text-label text-ex-muted">
          {copied === "failed" ? "Couldn't copy. Select the text instead." : ""}
        </span>
      </div>
    </div>
  );
}
