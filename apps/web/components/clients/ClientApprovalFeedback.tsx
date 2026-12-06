import React, {type Ref} from 'react';

export function ClientApprovalFeedback({error,message,errorRef}: {
  error?:string|null;message?:string|null;errorRef?:Ref<HTMLParagraphElement>;
}) {
  if (error) return <p ref={errorRef} role="alert" aria-live="assertive" tabIndex={-1}
    className="rounded-lg border p-3 text-sm"
    style={{color:'var(--pr-danger-600)',borderColor:'var(--pr-danger-500)',background:'var(--pr-danger-subtle)'}}>{error}</p>;
  if (message) return <p role="status" aria-live="polite" className="rounded-lg border p-3 text-sm"
    style={{color:'var(--pr-text-secondary)',borderColor:'var(--pr-border)'}}>{message}</p>;
  return null;
}
