import Link from "next/link";

export default function NotFound() {
  return (
    <div className="auth">
      <div className="auth-card">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        <h1>Nothing here</h1>
        <p>This page doesn&apos;t exist, or your login can&apos;t open it. If someone sent you a link, check you&apos;re signed in with the email they invited.</p>
        <Link className="btn" href="/">
          Go to the start
        </Link>
      </div>
    </div>
  );
}
