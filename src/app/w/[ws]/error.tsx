"use client";

export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div style={{ maxWidth: 560 }}>
      <div className="head">
        <div>
          <h1>That didn&apos;t load</h1>
          <p className="lede">The page hit a problem reading from the database. Nothing was changed. Try again, and if it keeps happening, send StatXD this code: {error.digest ?? "no code"}.</p>
        </div>
      </div>
      <button className="btn" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
